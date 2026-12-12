import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DiskRevision,
  DocId,
  ExternalChange,
  OpenResult,
  RetentionPolicy,
  SaveAsResult,
  SaveErrorCode,
  SaveRequest,
  SaveResult,
  SnapshotInfo,
} from '../../shared/model';
import { atomicWrite, cleanupStaleTemps, resolveWriteTarget } from './atomic-write';
import type { BackupStore } from './backup-store';
import type { DocumentRecord, DocumentRegistry } from './document-registry';
import { countNonDeleted, mergeExtras, parseExcalidraw, sha256 } from './excalidraw-file';
import { KeyedMutex } from './mutex';
import { checkOpenPath, DOC_EXTENSIONS, withExcalidrawExtension } from './path-policy';
import { DEFAULT_RETENTION } from './retention';
import { shouldGuardShrink } from './shrink-guard';

export interface DocumentServiceHooks {
  /** A file doc was registered (start watching). */
  onOpened?(rec: DocumentRecord): void;
  /** A doc was closed (stop watching). */
  onClosed?(rec: DocumentRecord): void;
  /** A doc now points at a different file (re-watch, update title). */
  onRetargeted?(rec: DocumentRecord, oldPath: string | null): void;
  /** We just wrote rec.path with rec.disk; lets the watcher ignore its own event. */
  onDiskWritten?(rec: DocumentRecord): void;
  /** A file was saved (recent files). */
  onSaved?(rec: DocumentRecord): void;
  log?(msg: string): void;
}

interface DiskState {
  revision: DiskRevision;
  bytes(): Promise<Buffer>;
}

export function mapFsError(err: unknown): Extract<SaveResult, { status: 'error' }> {
  const e = err as NodeJS.ErrnoException;
  const table: Record<string, SaveErrorCode> = {
    EACCES: 'EACCES',
    EPERM: 'EACCES',
    EROFS: 'EROFS',
    ENOSPC: 'ENOSPC',
    EDQUOT: 'ENOSPC',
    EIO: 'EIO',
    EBUSY: 'EBUSY',
    ENOENT: 'ENOENT_DIR',
    ENOTDIR: 'ENOENT_DIR',
  };
  const code = table[e?.code ?? ''] ?? 'UNKNOWN';
  const messages: Record<SaveErrorCode, string> = {
    EACCES:
      process.platform === 'win32'
        ? 'Permission denied (the file may be read-only or open in another program)'
        : 'Permission denied',
    EBUSY: 'The file is in use by another program',
    EROFS: 'The file system is read-only',
    ENOSPC: 'The disk is full',
    EIO: 'Input/output error',
    ENOENT_DIR: 'The folder no longer exists',
    UNKNOWN: e?.message ?? String(err),
  };
  return { status: 'error', code, message: messages[code], retryable: code !== 'EROFS' };
}

async function readDisk(p: string): Promise<{ bytes: Buffer; revision: DiskRevision } | null> {
  let fh: fs.FileHandle;
  try {
    fh = await fs.open(p, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    const st = await fh.stat();
    const bytes = await fh.readFile();
    return { bytes, revision: { mtimeMs: st.mtimeMs, size: st.size, sha256: sha256(bytes) } };
  } finally {
    await fh.close();
  }
}

/**
 * Main-side document lifecycle: open, reload, save (docs/PLAN.md §7.3),
 * Save As, external-change classification and backups. Electron-free.
 */
export class DocumentService {
  private mutex = new KeyedMutex();
  private background = new Set<Promise<unknown>>();
  private renameCandidates = new Map<DocId, string>();
  /** Docs reported as deleted or renamed, so their reappearance is reported too. */
  private reportedGone = new Set<DocId>();

  constructor(
    private readonly registry: DocumentRegistry,
    private readonly backups: BackupStore,
    private readonly hooks: DocumentServiceHooks = {},
    private readonly retention: () => RetentionPolicy = () => DEFAULT_RETENTION,
  ) {}

  get(docId: DocId): DocumentRecord | undefined {
    return this.registry.get(docId);
  }

  /** Resolves when background snapshot/prune work has finished (tests, quit). */
  async idle(): Promise<void> {
    while (this.background.size) await Promise.allSettled(this.background);
  }

  private track(work: () => Promise<unknown>): void {
    const p = work().catch((err) => this.hooks.log?.(`background task failed: ${String(err)}`));
    this.background.add(p);
    void p.finally(() => this.background.delete(p));
  }

  private async diskState(rec: DocumentRecord): Promise<DiskState | null> {
    const p = rec.path!;
    let st;
    try {
      st = await fs.stat(p);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    // Fast path: unchanged mtime+size means it is still the revision we know.
    if (rec.disk && st.mtimeMs === rec.disk.mtimeMs && st.size === rec.disk.size) {
      const known = rec.disk;
      let cached: Buffer | undefined;
      return {
        revision: known,
        bytes: async () => (cached ??= await fs.readFile(p)),
      };
    }
    const read = await readDisk(p);
    if (!read) return null;
    return { revision: read.revision, bytes: async () => read.bytes };
  }

  // ---------------------------------------------------------------- open

  async openPath(raw: unknown): Promise<OpenResult> {
    const check = await checkOpenPath(raw, DOC_EXTENSIONS);
    if (!check.ok) return { status: 'rejected', path: String(raw), reason: check.reason };
    const existing = this.registry.findByPath(check.realPath);
    if (existing) return { status: 'already-open', docId: existing.docId, path: check.realPath };
    // Leftovers of a write interrupted by a crash or power loss (best effort).
    void cleanupStaleTemps(check.realPath);

    let read: Awaited<ReturnType<typeof readDisk>>;
    try {
      read = await readDisk(check.realPath);
    } catch (err) {
      const rec = this.registry.addFile(check.realPath, {
        disk: null,
        diskElementCount: 0,
        extras: {},
        writable: false,
      });
      this.hooks.onOpened?.(rec);
      return {
        status: 'load-error',
        docId: rec.docId,
        path: check.realPath,
        displayName: rec.displayName,
        reason: 'unreadable',
        message: (err as Error).message,
        backupCount: (await this.backups.list(check.realPath)).length,
      };
    }
    if (!read) return { status: 'rejected', path: check.realPath, reason: 'file not found' };
    const text = read.bytes.toString('utf8');
    const parsed = parseExcalidraw(text);
    const rec = this.registry.addFile(check.realPath, {
      disk: read.revision,
      diskElementCount: parsed.ok ? parsed.elementCount : 0,
      extras: parsed.ok ? parsed.extras : {},
      writable: parsed.ok,
    });
    this.hooks.onOpened?.(rec);
    return this.openResultFor(rec, text, parsed.ok ? null : parsed);
  }

  private async openResultFor(
    rec: DocumentRecord,
    text: string,
    error: { reason: 'invalid-json' | 'not-excalidraw'; message: string } | null,
  ): Promise<OpenResult> {
    if (error) {
      return {
        status: 'load-error',
        docId: rec.docId,
        path: rec.path!,
        displayName: rec.displayName,
        reason: error.reason,
        message: error.message,
        backupCount: (await this.backups.list(rec.path!)).length,
      };
    }
    return {
      status: 'opened',
      docId: rec.docId,
      path: rec.path!,
      displayName: rec.displayName,
      content: text,
      revision: rec.disk!,
    };
  }

  /** Re-reads the file from disk and makes it the document's baseline. */
  reload(docId: DocId): Promise<OpenResult> {
    return this.mutex.run(docId, async () => {
      const rec = this.registry.get(docId);
      if (!rec?.path) return { status: 'rejected', path: '', reason: 'unknown document' };
      let read;
      try {
        read = await readDisk(rec.path);
      } catch (err) {
        rec.writable = false;
        return {
          status: 'load-error',
          docId,
          path: rec.path,
          displayName: rec.displayName,
          reason: 'unreadable',
          message: (err as Error).message,
          backupCount: (await this.backups.list(rec.path)).length,
        };
      }
      if (!read) return { status: 'rejected', path: rec.path, reason: 'file not found' };
      const text = read.bytes.toString('utf8');
      const parsed = parseExcalidraw(text);
      rec.disk = read.revision;
      rec.pendingShrinkSnapshot = null;
      rec.writable = parsed.ok;
      if (parsed.ok) {
        rec.diskElementCount = parsed.elementCount;
        rec.extras = parsed.extras;
      }
      return this.openResultFor(rec, text, parsed.ok ? null : parsed);
    });
  }

  newUntitled(title: string, docId?: DocId): DocumentRecord {
    return this.registry.addUntitled(title, docId);
  }

  /** The renderer could not restore() the content: never write this doc. */
  markLoadFailure(docId: DocId): void {
    const rec = this.registry.get(docId);
    if (rec) rec.writable = false;
  }

  close(docId: DocId): void {
    const rec = this.registry.remove(docId);
    this.renameCandidates.delete(docId);
    if (rec) this.hooks.onClosed?.(rec);
  }

  // ---------------------------------------------------------------- save

  save(req: SaveRequest): Promise<SaveResult> {
    return this.mutex.run(req.docId, () => this.saveLocked(req));
  }

  private async saveLocked(req: SaveRequest): Promise<SaveResult> {
    const rec = this.registry.get(req.docId);
    if (!rec) return { status: 'refused', reason: 'unknown-doc' };
    if (rec.kind === 'untitled' || !rec.path) return { status: 'refused', reason: 'untitled' };
    if (!rec.writable) return { status: 'refused', reason: 'load-error-doc' };
    const parsed = parseExcalidraw(req.content);
    if (!parsed.ok) return { status: 'refused', reason: 'invalid-content' };
    const newCount = parsed.elementCount;
    const p = rec.path;

    try {
      // 1. What is on disk right now?
      const disk = await this.diskState(rec);
      if (!disk) {
        if (!req.confirm?.recreateMissing) return { status: 'conflict', diskRevision: null };
      } else if (!rec.disk || disk.revision.sha256 !== rec.disk.sha256) {
        if (!req.confirm?.overwriteExternal) {
          return { status: 'conflict', diskRevision: disk.revision };
        }
        const bytes = await disk.bytes();
        const parsedDisk = parseExcalidraw(bytes.toString('utf8'));
        const count = parsedDisk.ok ? parsedDisk.elementCount : 0;
        await this.backups.snapshot(p, bytes, 'pre-reload', count);
        rec.snapshottedThisSession = true;
        rec.diskElementCount = count;
        rec.disk = disk.revision;
      }

      // 2. Drastic shrink needs explicit confirmation; snapshot first.
      if (disk && shouldGuardShrink(rec.diskElementCount, newCount)) {
        const confirmed = !!req.confirm?.shrink && req.confirm.shrink === rec.pendingShrinkSnapshot;
        if (!confirmed) {
          const snap = await this.backups.snapshot(
            p,
            await disk.bytes(),
            'pre-shrink',
            rec.diskElementCount,
          );
          rec.pendingShrinkSnapshot = snap.id;
          rec.snapshottedThisSession = true;
          return {
            status: 'needs-confirmation',
            kind: 'shrink',
            snapshotId: snap.id,
            onDiskCount: rec.diskElementCount,
            newCount,
          };
        }
      }

      // 3. First overwrite in this session keeps the original on-disk version.
      if (disk && !rec.snapshottedThisSession) {
        await this.backups.snapshot(p, await disk.bytes(), 'pre-session', rec.diskElementCount);
        rec.snapshottedThisSession = true;
      }

      // 4. Skip identical bytes.
      const out = mergeExtras(req.content, rec.extras);
      const hash = sha256(out);
      if (disk && hash === disk.revision.sha256) {
        rec.disk = disk.revision;
        rec.pendingShrinkSnapshot = null;
        return { status: 'saved', revision: disk.revision, sceneKey: req.sceneKey, wrote: false };
      }

      // 5. Write.
      await atomicWrite(p, out);
      const st = await fs.stat(p);
      const revision: DiskRevision = { mtimeMs: st.mtimeMs, size: st.size, sha256: hash };
      rec.disk = revision;
      rec.diskElementCount = newCount;
      rec.pendingShrinkSnapshot = null;
      this.hooks.onDiskWritten?.(rec);
      this.hooks.onSaved?.(rec);
      this.track(async () => {
        await this.backups.snapshot(p, out, 'save', newCount);
        await this.backups.prune(p, this.retention());
      });
      return { status: 'saved', revision, sceneKey: req.sceneKey, wrote: true };
    } catch (err) {
      return mapFsError(err);
    }
  }

  saveAs(docId: DocId, target: string, content: string, asCopy: boolean): Promise<SaveAsResult> {
    return this.mutex.run(docId, async () => {
      const rec = this.registry.get(docId);
      if (!rec) return { status: 'refused', reason: 'unknown-doc' };
      const parsed = parseExcalidraw(content);
      if (!parsed.ok) return { status: 'refused', reason: 'invalid-content' };
      let real: string;
      try {
        real = await resolveWriteTarget(withExcalidrawExtension(target));
      } catch {
        return { status: 'refused', reason: 'bad-path' };
      }
      const other = this.registry.findByPath(real);
      if (other && other.docId !== docId) return { status: 'refused', reason: 'target-open' };
      try {
        const existing = await readDisk(real);
        const sameDoc = other?.docId === docId;
        if (existing && !(sameDoc && rec.snapshottedThisSession)) {
          const ep = parseExcalidraw(existing.bytes.toString('utf8'));
          await this.backups.snapshot(
            real,
            existing.bytes,
            'pre-session',
            ep.ok ? ep.elementCount : 0,
          );
        }
        const out = mergeExtras(content, rec.extras);
        await atomicWrite(real, out);
        const st = await fs.stat(real);
        const revision: DiskRevision = { mtimeMs: st.mtimeMs, size: st.size, sha256: sha256(out) };
        if (!asCopy) {
          const oldPath = rec.path;
          this.registry.retarget(docId, real);
          rec.disk = revision;
          rec.diskElementCount = parsed.elementCount;
          rec.writable = true;
          rec.snapshottedThisSession = true;
          rec.pendingShrinkSnapshot = null;
          this.renameCandidates.delete(docId);
          this.hooks.onRetargeted?.(rec, oldPath);
          this.hooks.onDiskWritten?.(rec);
          this.hooks.onSaved?.(rec);
        }
        this.track(() => this.backups.snapshot(real, out, 'save', parsed.elementCount));
        return {
          status: 'saved',
          docId,
          path: real,
          displayName: path.basename(real),
          revision,
        };
      } catch (err) {
        return mapFsError(err);
      }
    });
  }

  // ---------------------------------------------------------------- external changes

  /** Classifies a watcher change/add event. Null means "nothing new" (e.g. our own write). */
  checkExternal(docId: DocId): Promise<ExternalChange | null> {
    return this.mutex.run(docId, async () => {
      const rec = this.registry.get(docId);
      if (!rec?.path) return null;
      let read;
      try {
        read = await readDisk(rec.path);
      } catch {
        return null;
      }
      if (!read) return null;
      const wasGone = this.reportedGone.delete(docId);
      if (rec.disk && read.revision.sha256 === rec.disk.sha256) {
        rec.disk = read.revision; // touch without content change
        // Deleted and put back unchanged (e.g. restored from the trash): the
        // tab is showing "missing" and must hear about it.
        return wasGone ? { docId, kind: 'restored' } : null;
      }
      const parsed = parseExcalidraw(read.bytes.toString('utf8'));
      return {
        docId,
        kind: 'modified',
        revision: read.revision,
        ...(parsed.ok ? {} : { parseError: parsed.message }),
      };
    });
  }

  /**
   * Called a moment after an unlink event: distinguishes an atomic replace by
   * another tool, a rename within the same folder, and a real deletion.
   */
  async checkUnlinked(docId: DocId): Promise<ExternalChange | null> {
    const rec = this.registry.get(docId);
    if (!rec?.path) return null;
    try {
      await fs.access(rec.path);
      return this.checkExternal(docId);
    } catch {
      /* gone */
    }
    const known = rec.disk;
    if (known) {
      const dir = path.dirname(rec.path);
      try {
        const names = (await fs.readdir(dir)).slice(0, 2000);
        for (const name of names) {
          const ext = path.extname(name).toLowerCase();
          if (ext !== '.excalidraw' && ext !== '.json') continue;
          const candidate = path.join(dir, name);
          if (candidate === rec.path || this.registry.findByPath(candidate)) continue;
          const st = await fs.stat(candidate).catch(() => null);
          if (!st?.isFile() || st.size !== known.size) continue;
          const bytes = await fs.readFile(candidate);
          if (sha256(bytes) === known.sha256) {
            this.renameCandidates.set(docId, candidate);
            this.reportedGone.add(docId);
            return { docId, kind: 'renamed', newPath: candidate };
          }
        }
      } catch {
        /* folder gone too */
      }
    }
    this.reportedGone.add(docId);
    return { docId, kind: 'deleted' };
  }

  /** Follows a rename previously reported by checkUnlinked. */
  followRename(docId: DocId): { path: string; displayName: string } | null {
    const target = this.renameCandidates.get(docId);
    const rec = this.registry.get(docId);
    if (!target || !rec || this.registry.findByPath(target)) return null;
    const oldPath = rec.path;
    this.registry.retarget(docId, target);
    this.renameCandidates.delete(docId);
    this.reportedGone.delete(docId);
    this.hooks.onRetargeted?.(rec, oldPath);
    return { path: target, displayName: rec.displayName };
  }

  // ---------------------------------------------------------------- backups

  async listBackups(docId: DocId): Promise<SnapshotInfo[]> {
    const rec = this.registry.get(docId);
    return rec?.path ? this.backups.list(rec.path) : [];
  }

  async readBackup(docId: DocId, id: string): Promise<string> {
    const rec = this.registry.get(docId);
    if (!rec?.path) throw new Error('document has no file');
    return (await this.backups.read(rec.path, id)).toString('utf8');
  }

  /** Before restoring an old version into a tab, keep what is on disk now. */
  snapshotBeforeRestore(docId: DocId): Promise<void> {
    return this.mutex.run(docId, async () => {
      const rec = this.registry.get(docId);
      if (!rec?.path) return;
      const read = await readDisk(rec.path);
      if (!read) return;
      const parsed = parseExcalidraw(read.bytes.toString('utf8'));
      await this.backups.snapshot(
        rec.path,
        read.bytes,
        'pre-restore',
        parsed.ok ? parsed.elementCount : 0,
      );
      rec.snapshottedThisSession = true;
    });
  }

  /**
   * For a document that failed to load: keep the broken bytes as a `corrupt`
   * snapshot, write the chosen backup over the file and reload it.
   */
  async restoreOverBroken(docId: DocId, id: string): Promise<OpenResult> {
    const result = await this.mutex.run(docId, async (): Promise<OpenResult | null> => {
      const rec = this.registry.get(docId);
      if (!rec?.path || rec.writable) {
        return { status: 'rejected', path: rec?.path ?? '', reason: 'document is not broken' };
      }
      const backup = await this.backups.read(rec.path, id);
      if (!parseExcalidraw(backup.toString('utf8')).ok) {
        return { status: 'rejected', path: rec.path, reason: 'backup is not valid' };
      }
      const current = await readDisk(rec.path).catch(() => null);
      if (current) await this.backups.snapshot(rec.path, current.bytes, 'corrupt', 0);
      await atomicWrite(rec.path, backup);
      return null;
    });
    if (result) return result;
    const reloaded = await this.reload(docId);
    const rec = this.registry.get(docId);
    if (rec) {
      rec.snapshottedThisSession = true;
      this.hooks.onDiskWritten?.(rec);
    }
    return reloaded;
  }

  /** Live element count of serialized content (for recovery/listing). */
  static countElements(content: string): number {
    const p = parseExcalidraw(content);
    return p.ok ? countNonDeleted(p.data.elements) : 0;
  }
}
