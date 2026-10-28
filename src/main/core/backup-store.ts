import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  SNAPSHOT_ID_RE,
  type RetentionPolicy,
  type SnapshotInfo,
  type SnapshotKind,
} from '../../shared/model';
import { atomicWrite } from './atomic-write';
import { sha256 } from './excalidraw-file';
import { historyKeyForPath } from './paths';
import { DEFAULT_RETENTION, planRetention } from './retention';

const EXT = '.excalidraw.gz';
const NAME_RE =
  /^(\d{8}T\d{9}Z)_(save|pre-session|pre-shrink|pre-reload|pre-restore|recovered|corrupt)_e(\d{6})_([0-9a-f]{16})$/;

function compactIso(ms: number): string {
  // 2026-10-28T15:04:05.123Z -> 20261028T150405123Z
  return new Date(ms).toISOString().replace(/[-:.]/g, '');
}

function parseCompactIso(s: string): number {
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.${s.slice(15, 18)}Z`;
  return Date.parse(iso);
}

export function parseSnapshotName(file: string, bytes = 0): SnapshotInfo | null {
  if (!file.endsWith(EXT)) return null;
  const id = file.slice(0, -EXT.length);
  const m = NAME_RE.exec(id);
  if (!m) return null;
  const createdMs = parseCompactIso(m[1]!);
  if (Number.isNaN(createdMs)) return null;
  return {
    id,
    createdMs,
    createdAt: new Date(createdMs).toISOString(),
    kind: m[2] as SnapshotKind,
    elementCount: Number(m[3]),
    hash: m[4]!,
    bytes,
  };
}

export interface BackupStoreOptions {
  now?: () => number;
}

/** Rolling, gzip-compressed snapshots per document path (docs/PLAN.md §8). */
export class BackupStore {
  private readonly now: () => number;

  constructor(
    readonly root: string,
    opts: BackupStoreOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
  }

  dirFor(realPath: string): string {
    return path.join(this.root, historyKeyForPath(realPath));
  }

  private async ensureDir(realPath: string): Promise<string> {
    const dir = this.dirFor(realPath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const meta = path.join(dir, 'meta.json');
    let current: { path?: string } | null = null;
    try {
      current = JSON.parse(await fs.readFile(meta, 'utf8'));
    } catch {
      /* missing or unreadable: rewrite */
    }
    if (current?.path !== realPath) {
      await atomicWrite(
        meta,
        JSON.stringify({ path: realPath, createdAt: new Date(this.now()).toISOString() }, null, 2),
        { newFileMode: 0o600 },
      );
    }
    return dir;
  }

  /**
   * Stores a snapshot unless the newest snapshot of the same kind already has
   * identical content. Returns the snapshot (new or existing duplicate).
   */
  async snapshot(
    realPath: string,
    content: string | Uint8Array,
    kind: SnapshotKind,
    elementCount: number,
  ): Promise<SnapshotInfo> {
    const dir = await this.ensureDir(realPath);
    const hash = sha256(content).slice(0, 16);
    const existing = await this.list(realPath);
    const sameKind = existing.find((s) => s.kind === kind);
    if (sameKind && sameKind.hash === hash) return sameKind;

    let ms = this.now();
    // Keep names unique and strictly ordered even within one millisecond.
    const newest = existing[0];
    if (newest && ms <= newest.createdMs) ms = newest.createdMs + 1;
    const count = Math.max(0, Math.min(999_999, Math.floor(elementCount)));
    const id = `${compactIso(ms)}_${kind}_e${String(count).padStart(6, '0')}_${hash}`;
    const gz = gzipSync(typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
    await atomicWrite(path.join(dir, id + EXT), gz, { newFileMode: 0o600 });
    return parseSnapshotName(id + EXT, gz.byteLength)!;
  }

  /** Snapshots for a path, newest first. Unrecognised files are ignored. */
  async list(realPath: string): Promise<SnapshotInfo[]> {
    const dir = this.dirFor(realPath);
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      return [];
    }
    const out: SnapshotInfo[] = [];
    for (const name of names) {
      const parsed = parseSnapshotName(name);
      if (!parsed) continue;
      try {
        parsed.bytes = (await fs.stat(path.join(dir, name))).size;
      } catch {
        continue;
      }
      out.push(parsed);
    }
    return out.sort((a, b) => b.createdMs - a.createdMs);
  }

  async read(realPath: string, id: string): Promise<Buffer> {
    if (!SNAPSHOT_ID_RE.test(id)) throw new Error('Invalid snapshot id');
    const file = path.join(this.dirFor(realPath), id + EXT);
    return gunzipSync(await fs.readFile(file));
  }

  async prune(realPath: string, policy: RetentionPolicy = DEFAULT_RETENTION): Promise<string[]> {
    const plan = planRetention(await this.list(realPath), this.now(), policy);
    const dir = this.dirFor(realPath);
    for (const s of plan.drop) {
      await fs.rm(path.join(dir, s.id + EXT), { force: true });
    }
    return plan.drop.map((s) => s.id);
  }

  /** Prunes every history directory (startup housekeeping). */
  async pruneAll(policy: RetentionPolicy = DEFAULT_RETENTION): Promise<number> {
    let dirs: string[];
    try {
      dirs = await fs.readdir(this.root);
    } catch {
      return 0;
    }
    let dropped = 0;
    for (const d of dirs) {
      if (!/^[0-9a-f]{16}$/.test(d)) continue;
      try {
        const meta = JSON.parse(await fs.readFile(path.join(this.root, d, 'meta.json'), 'utf8'));
        if (typeof meta.path === 'string') dropped += (await this.prune(meta.path, policy)).length;
      } catch {
        /* skip broken dirs */
      }
    }
    return dropped;
  }
}
