import { app, BrowserWindow, dialog, nativeTheme, shell } from 'electron';
import path from 'node:path';
import type { EventMap, EventName } from '../../shared/ipc';
import type { OpenResult } from '../../shared/model';
import { IPC_PREFIX } from '../../shared/channels';
import { BackupStore } from '../core/backup-store';
import { DocumentRegistry } from '../core/document-registry';
import { DocumentService } from '../core/document-service';
import { checkOpenPath, LIBRARY_EXTENSIONS } from '../core/path-policy';
import type { AppDirs } from '../core/paths';
import { LibraryStore, PrefsStore, RecentStore, RecoveryStore, SessionStore } from '../core/stores';
import { isSafeExternalUrl } from '../core/url-policy';
import type { Handlers } from '../ipc/router';
import { readFile } from 'node:fs/promises';
import { FileWatcher } from './watcher';

const FILE_FILTERS = [
  { name: 'Excalidraw drawings', extensions: ['excalidraw', 'json'] },
  { name: 'All files', extensions: ['*'] },
];

/** Picks file arguments out of a command line (skips switches and the app path). */
export function fileArgs(argv: readonly string[], cwd: string): string[] {
  return argv
    .slice(1)
    .filter((a) => !a.startsWith('-'))
    .filter((a) => /\.(excalidraw|json)$/i.test(a))
    .map((a) => (a.startsWith('file://') ? decodeURIComponent(new URL(a).pathname) : a))
    .map((a) => path.resolve(cwd, a));
}

/** Owns all main-process state and implements the IPC handlers. */
export class AppController {
  readonly registry = new DocumentRegistry();
  readonly backups: BackupStore;
  readonly docs: DocumentService;
  readonly recovery: RecoveryStore;
  readonly session: SessionStore;
  readonly prefs: PrefsStore;
  readonly recent: RecentStore;
  readonly library: LibraryStore;
  readonly watcher: FileWatcher;
  win: BrowserWindow | null = null;
  private pendingArgs: string[] = [];
  private rendererReady = false;

  constructor(
    readonly dirs: AppDirs,
    readonly isTest: boolean,
  ) {
    this.backups = new BackupStore(dirs.history);
    this.recovery = new RecoveryStore(dirs.recovery);
    this.session = new SessionStore(dirs.config);
    this.prefs = new PrefsStore(dirs.config);
    this.recent = new RecentStore(dirs.config);
    this.library = new LibraryStore(dirs.library);
    this.docs = new DocumentService(
      this.registry,
      this.backups,
      {
        onOpened: (rec) => rec.path && this.watcher.watch(rec.docId, rec.path),
        onClosed: (rec) => this.watcher.unwatch(rec.docId),
        onRetargeted: (rec) => rec.path && this.watcher.watch(rec.docId, rec.path),
        onSaved: (rec) => {
          if (rec.path) void this.addRecent(rec.path);
        },
        log: (m) => console.warn(`[docs] ${m}`),
      },
      () => this.prefs.get().backups,
    );
    this.watcher = new FileWatcher(this.docs, (ev) => this.send('docs:externalChange', ev));
  }

  async init(argv: readonly string[], cwd: string): Promise<void> {
    await Promise.all([this.prefs.load(), this.recent.load()]);
    nativeTheme.themeSource = this.prefs.get().theme;
    this.pendingArgs = fileArgs(argv, cwd);
  }

  send<E extends EventName>(event: E, payload: EventMap[E]): void {
    const wc = this.win?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(IPC_PREFIX + event, payload);
  }

  focusWindow(): void {
    if (!this.win) return;
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
  }

  private async addRecent(p: string): Promise<void> {
    await this.recent.add(p);
    this.send('recent:changed', { paths: this.recent.list() });
  }

  async openPaths(paths: readonly string[]): Promise<OpenResult[]> {
    const results: OpenResult[] = [];
    for (const p of paths) {
      const r = await this.docs.openPath(p);
      if (r.status === 'opened' || r.status === 'load-error') void this.addRecent(r.path);
      results.push(r);
    }
    return results;
  }

  /** Files arriving from argv / second instance / recent menu. */
  async openFromOutside(paths: readonly string[]): Promise<void> {
    if (!this.rendererReady) {
      this.pendingArgs.push(...paths);
      return;
    }
    const results = await this.openPaths(paths);
    if (results.length) this.send('docs:opened', results);
    this.focusWindow();
  }

  handlers(): Handlers {
    return {
      'docs:openDialog': async () => {
        const opts = {
          title: 'Open drawing',
          properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
          filters: FILE_FILTERS,
        };
        const res = this.win
          ? await dialog.showOpenDialog(this.win, opts)
          : await dialog.showOpenDialog(opts);
        if (res.canceled) return [];
        return this.openPaths(res.filePaths);
      },
      'docs:openPaths': async ({ paths }) => this.openPaths(paths),
      'docs:openRecent': async ({ path: p }) => {
        if (!this.recent.list().includes(p)) {
          return { status: 'rejected', path: p, reason: 'not in recent files' };
        }
        const [r] = await this.openPaths([p]);
        if (r!.status === 'rejected') await this.recent.remove(p);
        return r!;
      },
      'docs:newUntitled': async ({ title }) => ({ docId: this.docs.newUntitled(title).docId }),
      'docs:save': async (req) => this.docs.save(req),
      'docs:saveAs': async ({ docId, content, asCopy }) => {
        const rec = this.docs.get(docId);
        if (!rec) return { status: 'refused', reason: 'unknown-doc' };
        const base =
          rec.path ?? path.join(app.getPath('documents'), `${rec.displayName}.excalidraw`);
        const opts = {
          title: asCopy ? 'Save a copy' : 'Save as',
          defaultPath: asCopy ? base.replace(/(\.excalidraw)?$/, ' copy.excalidraw') : base,
          filters: FILE_FILTERS,
          properties: ['showOverwriteConfirmation', 'createDirectory'] as Array<
            'showOverwriteConfirmation' | 'createDirectory'
          >,
        };
        const res = this.win
          ? await dialog.showSaveDialog(this.win, opts)
          : await dialog.showSaveDialog(opts);
        if (res.canceled || !res.filePath) return { status: 'cancelled' };
        const out = await this.docs.saveAs(docId, res.filePath, content, asCopy);
        if (out.status === 'saved') {
          void this.addRecent(out.path);
          if (!asCopy) await this.recovery.delete(docId);
        }
        return out;
      },
      'docs:reload': async ({ docId }) => this.docs.reload(docId),
      'docs:close': async ({ docId, discardRecovery }) => {
        this.docs.close(docId);
        if (discardRecovery) await this.recovery.delete(docId);
      },
      'docs:reportLoadFailure': async ({ docId, message }) => {
        console.warn(`[docs] renderer could not load ${docId}: ${message}`);
        this.docs.markLoadFailure(docId);
      },
      'docs:reveal': async ({ docId }) => {
        const rec = this.docs.get(docId);
        if (rec?.path) shell.showItemInFolder(rec.path);
      },
      'docs:followRename': async ({ docId }) => this.docs.followRename(docId),
      'docs:checkExternal': async ({ docId }) => this.docs.checkExternal(docId),
      'docs:snapshotBeforeRestore': async ({ docId }) => this.docs.snapshotBeforeRestore(docId),
      'docs:restoreOverBroken': async ({ docId, snapshotId }) =>
        this.docs.restoreOverBroken(docId, snapshotId),
      'backups:list': async ({ docId }) => this.docs.listBackups(docId),
      'backups:read': async ({ docId, snapshotId }) => ({
        content: await this.docs.readBackup(docId, snapshotId),
      }),
      'recovery:put': async ({ docId, content, sceneKey, title }) => {
        const rec = this.docs.get(docId);
        if (!rec) return;
        await this.recovery.put({
          schema: 1,
          docId,
          kind: rec.kind,
          originalPath: rec.path,
          title,
          updatedAt: new Date().toISOString(),
          sceneKey,
          content,
        });
      },
      'recovery:clear': async ({ docId }) => this.recovery.delete(docId),
      'session:update': async () => undefined,
      'prefs:get': async () => this.prefs.get(),
      'prefs:set': async ({ patch }) => {
        const next = await this.prefs.set(patch);
        nativeTheme.themeSource = next.theme;
        return next;
      },
      'library:load': async () => this.library.load(),
      'library:save': async ({ content }) => this.library.save(content),
      'library:importPath': async ({ path: p }) => {
        const check = await checkOpenPath(p, LIBRARY_EXTENSIONS, 64 * 1024 * 1024);
        if (!check.ok) return { error: check.reason };
        return { content: await readFile(check.realPath, 'utf8') };
      },
      'shell:openExternal': async ({ url }) => {
        if (isSafeExternalUrl(url)) await shell.openExternal(url);
      },
      'app:bootstrap': async () => {
        this.rendererReady = true;
        const args = this.pendingArgs;
        this.pendingArgs = [];
        return {
          session: null,
          recovered: [],
          prefs: this.prefs.get(),
          effectiveTheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
          initialOpens: await this.openPaths(args),
          isTest: this.isTest,
        };
      },
      'app:flushDone': async () => undefined,
      'app:setDirtyCount': async () => undefined,
    };
  }
}
