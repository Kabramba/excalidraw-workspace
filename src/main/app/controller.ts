import { app, BrowserWindow, dialog, nativeTheme, shell } from 'electron';
import path from 'node:path';
import type { BootTab, BootstrapState, EventMap, EventName } from '../../shared/ipc';
import type { OpenResult, RecoveryEntry, SessionV1, ThemePref } from '../../shared/model';
import { IPC_PREFIX } from '../../shared/channels';
import { BackupStore } from '../core/backup-store';
import { DocumentRegistry } from '../core/document-registry';
import { DocumentService } from '../core/document-service';
import { checkOpenPath, LIBRARY_EXTENSIONS } from '../core/path-policy';
import type { AppDirs } from '../core/paths';
import { LibraryStore, PrefsStore, RecentStore, RecoveryStore, SessionStore } from '../core/stores';
import { isSafeExternalUrl } from '../core/url-policy';
import { fileArgs } from '../core/argv';
import type { Handlers } from '../ipc/router';
import { readFile } from 'node:fs/promises';
import { FileWatcher } from './watcher';

const FILE_FILTERS = [
  { name: 'Excalidraw drawings', extensions: ['excalidraw', 'json'] },
  { name: 'All files', extensions: ['*'] },
];

export { fileArgs } from '../core/argv';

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
  /** Session read at startup (window bounds are applied before the renderer asks). */
  startSession: SessionV1 | null = null;
  readonly flushWaiters = new Map<string, () => void>();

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
    this.startSession = await this.session.load();
    nativeTheme.themeSource = this.prefs.get().theme;
    this.pendingArgs = fileArgs(argv, cwd);
    // Startup housekeeping; never blocks the window.
    setTimeout(() => void this.backups.pruneAll(this.prefs.get().backups).catch(() => 0), 30_000);
  }

  /** Persists the renderer's tab list together with the window geometry. */
  async writeSession(session: SessionV1): Promise<void> {
    const win = this.win;
    if (win && !win.isDestroyed()) {
      const b = win.getNormalBounds();
      session = {
        ...session,
        window: {
          bounds: {
            x: b.x,
            y: b.y,
            width: Math.max(200, b.width),
            height: Math.max(200, b.height),
          },
          maximized: win.isMaximized(),
        },
      };
    }
    await this.session.save(session);
  }

  /** Moves a recovery entry to a new docId (file docs get a new id per launch). */
  private async rekeyRecovery(
    entry: RecoveryEntry,
    docId: string,
    patch: Partial<RecoveryEntry> = {},
  ) {
    if (entry.docId === docId && !Object.keys(patch).length) return;
    await this.recovery.put({ ...entry, ...patch, docId });
    if (entry.docId !== docId) await this.recovery.delete(entry.docId);
  }

  /**
   * Builds the ordered list of tabs to restore: the previous session, then
   * orphaned recovery entries, then files from the command line.
   */
  async bootstrapTabs(): Promise<{ tabs: BootTab[]; activeIndex: number | null }> {
    const session = this.startSession;
    const recovered = await this.recovery.list();
    const used = new Set<string>();
    const tabs: BootTab[] = [];
    let activeIndex: number | null = null;

    const recoveredForPath = (p: string) => {
      const e = [...recovered]
        .reverse()
        .find((r) => r.kind === 'file' && r.originalPath === p && !used.has(r.docId));
      if (e) used.add(e.docId);
      return e;
    };

    const addFile = async (
      p: string,
      extra: { tabId?: string; view?: SessionV1['tabs'][number]['view'] },
      entry?: RecoveryEntry,
    ) => {
      const r = await this.docs.openPath(p);
      // Unsaved content for a file we cannot show as a normal file tab: keep it
      // as an untitled "(recovered)" tab instead of orphaning the entry.
      const asUntitled = async (e: RecoveryEntry) => {
        const title = `${path.basename(p)} (recovered)`;
        this.docs.newUntitled(title, e.docId);
        await this.rekeyRecovery(e, e.docId, { kind: 'untitled', originalPath: null, title });
        tabs.push({
          kind: 'untitled',
          ...extra,
          docId: e.docId,
          title,
          recovered: { content: e.content, updatedAt: e.updatedAt },
        });
        return tabs.length - 1;
      };
      if (r.status === 'already-open') {
        const idx = tabs.findIndex(
          (t) => t.kind === 'file' && 'docId' in t.open && t.open.docId === r.docId,
        );
        const existing = tabs[idx];
        if (entry && existing?.kind === 'file' && existing.open.status === 'opened') {
          if (!existing.recovered) {
            await this.rekeyRecovery(entry, r.docId);
            existing.recovered = { content: entry.content, updatedAt: entry.updatedAt };
            return idx;
          }
          return asUntitled(entry);
        }
        if (entry) return asUntitled(entry);
        return idx;
      }
      if (r.status === 'rejected') return entry ? asUntitled(entry) : -1;
      if (r.status === 'load-error' && entry) return asUntitled(entry);
      const e = entry ?? (r.status === 'opened' ? recoveredForPath(r.path) : undefined);
      if (e && r.status === 'opened') await this.rekeyRecovery(e, r.docId);
      tabs.push({
        kind: 'file',
        ...extra,
        open: r,
        ...(e && r.status === 'opened'
          ? { recovered: { content: e.content, updatedAt: e.updatedAt } }
          : {}),
      });
      return tabs.length - 1;
    };

    for (const t of session?.tabs ?? []) {
      const extra = { tabId: t.tabId, ...(t.view ? { view: t.view } : {}) };
      let idx = -1;
      if (t.kind === 'file' && t.path) {
        idx = await addFile(t.path, extra);
      } else if (t.kind === 'untitled' && t.docId) {
        const e = recovered.find((r) => r.docId === t.docId);
        if (e && !used.has(e.docId)) {
          used.add(e.docId);
          this.docs.newUntitled(e.title, e.docId);
          tabs.push({
            kind: 'untitled',
            ...extra,
            docId: e.docId,
            title: e.title,
            recovered: { content: e.content, updatedAt: e.updatedAt },
          });
          idx = tabs.length - 1;
        }
      }
      if (idx >= 0 && t.tabId === session?.activeTabId) activeIndex = idx;
    }

    // Recovery entries the session did not mention (e.g. after a crash).
    for (const e of recovered) {
      if (used.has(e.docId)) continue;
      used.add(e.docId);
      if (e.kind === 'file' && e.originalPath) {
        await addFile(e.originalPath, {}, e);
      } else {
        this.docs.newUntitled(e.title, e.docId);
        tabs.push({
          kind: 'untitled',
          docId: e.docId,
          title: e.title,
          recovered: { content: e.content, updatedAt: e.updatedAt },
        });
      }
    }

    // Files passed on the command line win the focus.
    for (const p of this.pendingArgs) {
      const idx = await addFile(p, {});
      if (idx >= 0) activeIndex = idx;
      const last = tabs[idx];
      if (
        last?.kind === 'file' &&
        (last.open.status === 'opened' || last.open.status === 'load-error')
      ) {
        void this.addRecent(last.open.path);
      }
    }
    this.pendingArgs = [];
    return { tabs, activeIndex };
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

  /** Called whenever the menu must reflect new state (recent files, theme). */
  onMenuStateChanged: () => void = () => undefined;

  private async addRecent(p: string): Promise<void> {
    if (this.recent.list()[0] === p) return;
    await this.recent.add(p);
    this.send('recent:changed', { paths: this.recent.list() });
    this.onMenuStateChanged();
  }

  async clearRecent(): Promise<void> {
    await this.recent.clear();
    this.onMenuStateChanged();
  }

  async setTheme(theme: ThemePref): Promise<void> {
    await this.prefs.set({ theme });
    nativeTheme.themeSource = theme;
    this.onMenuStateChanged();
  }

  /** nativeTheme 'updated' (system change or themeSource change). */
  broadcastTheme(): void {
    this.send('theme:changed', {
      effective: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      source: this.prefs.get().theme,
    });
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
    for (const r of results) {
      if (r.status === 'rejected' && this.recent.list().includes(r.path)) {
        await this.recent.remove(r.path);
        this.onMenuStateChanged();
      }
    }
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
      'session:update': async ({ session }) => this.writeSession(session as SessionV1),
      'prefs:get': async () => this.prefs.get(),
      'prefs:set': async ({ patch }) => {
        const next = await this.prefs.set(patch);
        nativeTheme.themeSource = next.theme;
        this.onMenuStateChanged();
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
      'app:bootstrap': async (): Promise<BootstrapState> => {
        const { tabs, activeIndex } = await this.bootstrapTabs();
        this.rendererReady = true;
        return {
          tabs,
          activeIndex,
          prefs: this.prefs.get(),
          effectiveTheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
          isTest: this.isTest,
        };
      },
      'app:flushDone': async ({ requestId }) => {
        this.flushWaiters.get(requestId)?.();
        this.flushWaiters.delete(requestId);
      },
    };
  }
}
