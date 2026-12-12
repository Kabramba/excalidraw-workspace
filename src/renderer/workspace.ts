import type { BootTab, MenuCommand } from '../shared/ipc';
import type { OpenResult, SaveReason, SessionTab, SessionV1 } from '../shared/model';
import { DocController, type DocControllerInit } from './editor/doc-controller';
import { libraryHub } from './editor/library';
import { invoke, onEvent } from './ipc';
import { getTab, patchTab, toast, ui, type TabMeta } from './state/ui-store';
import { probes, stats } from './test-hooks';

let tabSeq = 0;
const newTabId = () => `t${Date.now().toString(36)}${(tabSeq++).toString(36)}`;

const DOC_EXT = /\.(excalidraw|json)$/i;
const LIB_EXT = /\.excalidrawlib$/i;

/** Renderer-side orchestrator: tabs, commands, flushing, session sync. */
export class Workspace {
  readonly controllers = new Map<string, DocController>();
  private autosaveDelay = 1500;
  isTest = false;
  private sessionTimer: ReturnType<typeof setTimeout> | null = null;

  controller(tabId: string): DocController | undefined {
    return this.controllers.get(tabId);
  }

  activeController(): DocController | undefined {
    const id = ui.get().activeTabId;
    return id ? this.controllers.get(id) : undefined;
  }

  // ------------------------------------------------------------ startup

  async bootstrap(): Promise<void> {
    const boot = await invoke('app:bootstrap', {});
    this.isTest = boot.isTest;
    this.autosaveDelay = boot.prefs.autosaveDelayMs;
    ui.set((s) => ({ ...s, theme: boot.effectiveTheme }));
    if (boot.isTest) {
      (window as unknown as { __exw: unknown }).__exw = { ws: this, ui, stats, probes };
    }

    onEvent('docs:opened', (results) => this.handleOpenResults(results, true));
    onEvent('docs:externalChange', (ev) => {
      for (const c of this.controllers.values()) if (c.docId === ev.docId) c.handleExternal(ev);
    });
    onEvent('theme:changed', ({ effective }) => ui.set((s) => ({ ...s, theme: effective })));
    onEvent('menu:command', ({ command, arg }) => void this.command(command, arg));
    onEvent('app:flushRequest', async ({ requestId, reason }) => {
      await this.flushAll(reason === 'quit' ? 'quit' : 'window-blur');
      if (reason === 'quit') await this.writeSessionNow();
      await invoke('app:flushDone', { requestId });
    });
    window.addEventListener('blur', () => void this.flushAll('window-blur'));

    const ids = boot.tabs.map((t) => this.addBootTab(t));
    const wanted = boot.activeIndex !== null ? ids[boot.activeIndex] : null;
    if (ui.get().tabs.length === 0) await this.newTab();
    const active = wanted ?? ui.get().tabs[ui.get().tabs.length - 1]?.tabId;
    if (active) this.activate(active);
  }

  /** Creates the tab for one entry of the startup list; returns its id. */
  private addBootTab(t: BootTab): string | null {
    const tabId = t.tabId ?? newTabId();
    const view = t.view ? { view: t.view } : {};
    if (t.kind === 'untitled') {
      return this.addTab(
        { tabId, docId: t.docId, kind: 'untitled', recovered: t.recovered, ...view },
        { title: t.title, path: null },
      );
    }
    const r = t.open;
    if (r.status === 'opened') {
      return this.addTab(
        {
          tabId,
          docId: r.docId,
          kind: 'file',
          content: r.content,
          ...(t.recovered ? { recovered: t.recovered } : {}),
          ...view,
        },
        { title: r.displayName, path: r.path },
      );
    }
    if (r.status === 'load-error') {
      this.addTab({ tabId, docId: r.docId, kind: 'file' }, { title: r.displayName, path: r.path });
      this.controllers.get(tabId)!.dispatch({ type: 'LOAD_FAILED' });
      patchTab(tabId, {
        status: 'load-error',
        loadError: { reason: r.reason, message: r.message, backupCount: r.backupCount },
      });
      return tabId;
    }
    if (r.status === 'already-open') return this.tabForDoc(r.docId)?.tabId ?? null;
    toast(`Could not open ${r.path}: ${r.reason}`, 'error', 6000);
    return null;
  }

  // ------------------------------------------------------------ tabs

  private addTab(init: DocControllerInit, meta: { title: string; path: string | null }): string {
    const ctrl = new DocController(init, {
      autosaveDelay: () => this.autosaveDelay,
      onExternalHandled: () => this.scheduleSession(),
    });
    this.controllers.set(init.tabId, ctrl);
    const tab: TabMeta = {
      tabId: init.tabId,
      docId: init.docId,
      kind: init.kind,
      title: meta.title,
      path: meta.path,
      mounted: false,
      status: ctrl.status,
      banner: null,
      loadError: null,
      savedAt: null,
    };
    ui.set((s) => ({ ...s, tabs: [...s.tabs, tab] }));
    ctrl.syncMeta();
    this.scheduleSession();
    return init.tabId;
  }

  /** Adds tabs for open results; returns the tab id of the last one. */
  handleOpenResults(
    results: OpenResult[],
    activate: boolean,
    sessionTabs?: SessionTab[],
  ): string | null {
    let last: string | null = null;
    for (const r of results) {
      if (r.status === 'already-open') {
        last = this.tabForDoc(r.docId)?.tabId ?? last;
        continue;
      }
      if (r.status === 'rejected') {
        toast(`Could not open ${r.path}: ${r.reason}`, 'error', 6000);
        continue;
      }
      const st = sessionTabs?.find((t) => t.path === r.path);
      const tabId = st?.tabId ?? newTabId();
      if (r.status === 'opened') {
        last = this.addTab(
          {
            tabId,
            docId: r.docId,
            kind: 'file',
            content: r.content,
            ...(st?.view ? { view: st.view } : {}),
          },
          { title: r.displayName, path: r.path },
        );
      } else {
        last = this.addTab(
          { tabId, docId: r.docId, kind: 'file' },
          { title: r.displayName, path: r.path },
        );
        this.controllers.get(tabId)!.dispatch({ type: 'LOAD_FAILED' });
        patchTab(tabId, {
          status: 'load-error',
          loadError: { reason: r.reason, message: r.message, backupCount: r.backupCount },
        });
      }
    }
    if (activate && last) this.activate(last);
    return last;
  }

  tabForDoc(docId: string): TabMeta | undefined {
    return ui.get().tabs.find((t) => t.docId === docId);
  }

  async newTab(): Promise<string> {
    const used = new Set(ui.get().tabs.map((t) => t.title));
    let n = 1;
    while (used.has(`Untitled ${n}`)) n++;
    const title = `Untitled ${n}`;
    const { docId } = await invoke('docs:newUntitled', { title });
    const tabId = this.addTab(
      { tabId: newTabId(), docId, kind: 'untitled' },
      { title, path: null },
    );
    this.activate(tabId);
    return tabId;
  }

  activate(tabId: string): void {
    const prev = ui.get().activeTabId;
    if (!getTab(tabId)) return;
    if (prev && prev !== tabId) void this.controllers.get(prev)?.flush('tab-blur');
    patchTab(tabId, { mounted: true });
    ui.set((s) => (s.activeTabId === tabId ? s : { ...s, activeTabId: tabId }));
    this.focusActiveEditor();
    this.scheduleSession();
  }

  focusActiveEditor(): void {
    const tabId = ui.get().activeTabId;
    requestAnimationFrame(() => {
      const host = document.querySelector<HTMLElement>(`[data-tab-id="${tabId}"] .excalidraw`);
      if (host) {
        this.controllers.get(tabId!)?.api?.refresh();
        host.focus({ preventScroll: true });
      }
    });
  }

  async closeTab(tabId: string, opts: { discard?: boolean } = {}): Promise<void> {
    const ctrl = this.controllers.get(tabId);
    const tab = getTab(tabId);
    if (!ctrl || !tab) return;
    if (tab.kind === 'untitled' && !ctrl.api && ctrl.hasRecoveredContent() && !opts.discard) {
      // A restored tab that was never shown: mount it so the Save As / Discard
      // dialog has an editor to save from. Closing it silently would delete
      // the only copy of its content from the recovery buffer.
      this.activate(tabId);
      if (!(await this.waitForApi(ctrl))) {
        toast(`${tab.title} is still loading; try closing it again.`);
        return;
      }
    }
    const untitledWithContent =
      tab.kind === 'untitled' && !!ctrl.api && ctrl.api.getSceneElements().length > 0;
    if (untitledWithContent && !opts.discard) {
      ui.set((s) => ({ ...s, dialog: { kind: 'close-untitled', tabId } }));
      return;
    }
    if (tab.kind === 'file') await ctrl.flush('tab-blur');
    // Keep recovery for file docs whose latest content is not on disk: blocked
    // saves, recovered changes the user has not answered yet, and restored
    // tabs that were never mounted (their machine is still 'loading').
    const keepRecovery =
      tab.kind === 'file' &&
      (ctrl.isBlocked() || ctrl.hasUnsavedContent() || (!ctrl.api && ctrl.hasRecoveredContent()));
    ctrl.dispose();
    this.controllers.delete(tabId);
    const tabs = ui.get().tabs;
    const idx = tabs.findIndex((t) => t.tabId === tabId);
    ui.set((s) => ({
      ...s,
      tabs: s.tabs.filter((t) => t.tabId !== tabId),
      activeTabId: s.activeTabId === tabId ? null : s.activeTabId,
      dialog: null,
    }));
    await invoke('docs:close', { docId: tab.docId, discardRecovery: !keepRecovery });
    if (keepRecovery) toast(`Unsaved changes to ${tab.title} were kept in recovery.`);
    const rest = ui.get().tabs;
    if (rest.length === 0) {
      await this.newTab();
    } else if (!ui.get().activeTabId) {
      this.activate(rest[Math.min(idx, rest.length - 1)]!.tabId);
    }
    this.scheduleSession();
  }

  private async waitForApi(ctrl: DocController, timeoutMs = 5000): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (!ctrl.api && !ctrl.disposed && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return !!ctrl.api;
  }

  cycle(delta: number): void {
    const { tabs, activeTabId } = ui.get();
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.tabId === activeTabId);
    this.activate(tabs[(i + delta + tabs.length) % tabs.length]!.tabId);
  }

  goto(index: number): void {
    const tabs = ui.get().tabs;
    const t = index < 0 ? tabs[tabs.length - 1] : tabs[index];
    if (t) this.activate(t.tabId);
  }

  reorder(fromId: string, toId: string): void {
    if (fromId === toId) return;
    ui.set((s) => {
      const tabs = s.tabs.slice();
      const from = tabs.findIndex((t) => t.tabId === fromId);
      const to = tabs.findIndex((t) => t.tabId === toId);
      if (from < 0 || to < 0) return s;
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved!);
      return { ...s, tabs };
    });
    this.scheduleSession();
  }

  // ------------------------------------------------------------ files

  async openDialog(): Promise<void> {
    const results = await invoke('docs:openDialog', {});
    this.handleOpenResults(results, true);
  }

  async openDroppedFiles(files: File[]): Promise<void> {
    const docPaths: string[] = [];
    for (const f of files) {
      const p = window.exw.getPathForFile(f);
      if (!p) continue;
      if (LIB_EXT.test(p)) {
        const r = await invoke('library:importPath', { path: p });
        if ('content' in r) this.importLibrary(r.content);
        else toast(`Could not import library: ${r.error}`, 'error');
      } else if (DOC_EXT.test(p)) docPaths.push(p);
    }
    if (docPaths.length) {
      this.handleOpenResults(
        await invoke('docs:openPaths', { paths: docPaths.slice(0, 64) }),
        true,
      );
    }
  }

  async save(tabId = ui.get().activeTabId): Promise<void> {
    const tab = tabId ? getTab(tabId) : undefined;
    const ctrl = tabId ? this.controllers.get(tabId) : undefined;
    if (!tab || !ctrl) return;
    if (tab.kind === 'untitled') return this.saveAs(tabId!, false);
    await ctrl.flush('manual');
  }

  async saveAs(tabId = ui.get().activeTabId, asCopy = false): Promise<void> {
    const tab = tabId ? getTab(tabId) : undefined;
    const ctrl = tabId ? this.controllers.get(tabId) : undefined;
    const snap = ctrl?.serialize();
    if (!tab || !ctrl || !snap) return;
    const r = await invoke('docs:saveAs', {
      docId: tab.docId,
      content: snap.content,
      sceneKey: snap.key,
      asCopy,
    });
    if (r.status === 'saved') {
      if (asCopy) toast(`Saved a copy as ${r.displayName}`);
      else ctrl.markSavedAs(r, snap.key);
      this.scheduleSession();
    } else if (r.status === 'refused') {
      toast(
        r.reason === 'target-open'
          ? 'That file is open in another tab.'
          : `Save As refused (${r.reason}).`,
        'error',
      );
    } else if (r.status === 'error') {
      toast(`Could not save: ${r.message}`, 'error', 6000);
    }
  }

  async newTabWithContent(content: string, title: string): Promise<void> {
    const { docId } = await invoke('docs:newUntitled', { title });
    const tabId = this.addTab(
      { tabId: newTabId(), docId, kind: 'untitled', content, persistOnLoad: true },
      { title, path: null },
    );
    this.activate(tabId);
  }

  readBackup(tabId: string, snapshotId: string): Promise<{ content: string }> {
    const tab = getTab(tabId);
    if (!tab) return Promise.reject(new Error('no such tab'));
    return invoke('backups:read', { docId: tab.docId, snapshotId });
  }

  /** Replaces a never-mounted (broken) tab's controller after a successful reload. */
  private remount(tabId: string, r: OpenResult): void {
    const tab = getTab(tabId);
    if (!tab) return;
    if (r.status === 'opened') {
      this.controllers.get(tabId)?.dispose();
      const ctrl = new DocController(
        { tabId, docId: tab.docId, kind: 'file', content: r.content },
        {
          autosaveDelay: () => this.autosaveDelay,
          onExternalHandled: () => this.scheduleSession(),
        },
      );
      this.controllers.set(tabId, ctrl);
      patchTab(tabId, { loadError: null, mounted: tab.tabId === ui.get().activeTabId });
      ctrl.syncMeta();
      if (ui.get().activeTabId === tabId) this.focusActiveEditor();
    } else if (r.status === 'load-error') {
      patchTab(tabId, {
        loadError: { reason: r.reason, message: r.message, backupCount: r.backupCount },
      });
      toast('The file still cannot be opened.', 'error');
    } else if (r.status === 'rejected') {
      toast(`Could not open: ${r.reason}`, 'error');
    }
  }

  async retryLoad(tabId: string): Promise<void> {
    const tab = getTab(tabId);
    if (tab) this.remount(tabId, await invoke('docs:reload', { docId: tab.docId }));
  }

  async restoreBroken(tabId: string, snapshotId: string): Promise<void> {
    const tab = getTab(tabId);
    if (!tab) return;
    this.remount(tabId, await invoke('docs:restoreOverBroken', { docId: tab.docId, snapshotId }));
  }

  async flushAll(reason: SaveReason): Promise<void> {
    await Promise.all([...this.controllers.values()].map((c) => c.flush(reason)));
  }

  // ------------------------------------------------------------ library

  importLibrary(content: string): void {
    const ctrl = this.activeController();
    if (ctrl) void libraryHub.importInto(ctrl, content);
  }

  // ------------------------------------------------------------ session

  scheduleSession(): void {
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    this.sessionTimer = setTimeout(() => void this.writeSessionNow(), 1000);
  }

  sessionSnapshot(): SessionV1 {
    const s = ui.get();
    return {
      schema: 1,
      savedAt: new Date().toISOString(),
      activeTabId: s.activeTabId,
      tabs: s.tabs
        .filter((t) => t.kind === 'untitled' || t.path)
        .map((t): SessionTab => {
          const view = this.controllers.get(t.tabId)?.view;
          const base: SessionTab =
            t.kind === 'file'
              ? { tabId: t.tabId, kind: 'file', path: t.path! }
              : { tabId: t.tabId, kind: 'untitled', docId: t.docId, title: t.title };
          return view ? { ...base, view } : base;
        }),
    };
  }

  async writeSessionNow(): Promise<void> {
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    this.sessionTimer = null;
    try {
      await invoke('session:update', { session: this.sessionSnapshot() });
    } catch (err) {
      console.error('session write failed', err);
    }
  }

  // ------------------------------------------------------------ commands

  async command(cmd: MenuCommand, arg?: number): Promise<void> {
    const active = ui.get().activeTabId;
    switch (cmd) {
      case 'new':
        await this.newTab();
        return;
      case 'open':
        await this.openDialog();
        return;
      case 'save':
        await this.save();
        return;
      case 'saveAs':
        await this.saveAs(active, false);
        return;
      case 'saveCopy':
        await this.saveAs(active, true);
        return;
      case 'close':
        if (active) await this.closeTab(active);
        return;
      case 'nextTab':
        this.cycle(1);
        return;
      case 'prevTab':
        this.cycle(-1);
        return;
      case 'gotoTab':
        this.goto(arg ?? 0);
        return;
      case 'lastTab':
        this.goto(-1);
        return;
      case 'restoreVersion':
        if (active) ui.set((s) => ({ ...s, dialog: { kind: 'restore', tabId: active } }));
        return;
      case 'reveal': {
        const tab = active ? getTab(active) : undefined;
        if (tab?.path) await invoke('docs:reveal', { docId: tab.docId });
        return;
      }
      case 'focusEditor':
        this.focusActiveEditor();
        return;
    }
  }
}

export const workspace = new Workspace();
