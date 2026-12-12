import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from '@excalidraw/excalidraw/types';
import type { ExternalChange, OpenResult, SaveReason, ViewState } from '../../shared/model';
import { invoke } from '../ipc';
import { throttle } from '../lib/timing';
import {
  BLOCKED,
  initialState,
  isUnsaved,
  transition,
  type Effect,
  type MachineEvent,
  type MachineState,
} from '../state/save-machine';
import { getTab, patchTab, type Banner, type TabMeta } from '../state/ui-store';
import { stats } from '../test-hooks';
import {
  apiSceneKey,
  applyContent,
  restoreContent,
  serializeScene,
  settled,
  type RestoredScene,
} from './scene';

export interface DocControllerInit {
  tabId: string;
  docId: string;
  kind: 'file' | 'untitled';
  /** File content to show (file docs) or nothing for a new untitled doc. */
  content?: string;
  /** Unsaved content from the recovery buffer (wins over `content`). */
  recovered?: { content: string; updatedAt: string };
  view?: ViewState;
  /** Write an untitled doc's initial content to recovery right after loading. */
  persistOnLoad?: boolean;
}

export interface ControllerEnv {
  autosaveDelay(): number;
  onExternalHandled?(): void;
}

/**
 * One per tab: owns the save state machine, its timers, and the bridge to the
 * tab's <Excalidraw> instance.
 */
export class DocController {
  readonly tabId: string;
  readonly docId: string;
  api: ExcalidrawImperativeAPI | null = null;
  private state: MachineState;
  private initial: ExcalidrawInitialDataState | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pending = new Set<Promise<unknown>>();
  private loadStarted = false;
  /** Suppresses CHANGED while we programmatically replace the scene. */
  private applying = false;
  private recoveredFlag: { updatedAt: string; hasDisk: boolean } | null = null;
  private bannerInfo: {
    parseError?: string;
    shrink?: { onDiskCount: number; newCount: number; snapshotId: string };
    shrinkSaved?: string;
    error?: { message: string; retryable: boolean };
    renamedTo?: string;
  } = {};
  view: ViewState | null;
  disposed = false;
  private persistOnLoad: boolean;
  /** Disk changes reported before the editor loaded; replayed after LOADED. */
  private queuedExternal: ExternalChange | null = null;

  private readonly keyTick = throttle(() => this.syncKey(), 250);

  constructor(
    init: DocControllerInit,
    private readonly env: ControllerEnv,
  ) {
    this.tabId = init.tabId;
    this.docId = init.docId;
    this.state = initialState(init.kind);
    this.view = init.view ?? null;
    this.persistOnLoad = !!init.persistOnLoad;
    const text = init.recovered?.content ?? init.content;
    if (init.recovered) {
      this.recoveredFlag = { updatedAt: init.recovered.updatedAt, hasDisk: init.kind === 'file' };
    }
    try {
      this.initial = text ? this.toInitialData(restoreContent(text)) : this.toInitialData(null);
    } catch (err) {
      this.failLoad(String((err as Error).message ?? err));
    }
  }

  get status() {
    return this.state.status;
  }

  get machine(): Readonly<MachineState> {
    return this.state;
  }

  hasUnsavedContent(): boolean {
    return isUnsaved(this.state);
  }

  /** Opened with content from the recovery buffer that nobody has dealt with yet. */
  hasRecoveredContent(): boolean {
    return this.recoveredFlag !== null;
  }

  private toInitialData(r: RestoredScene | null): ExcalidrawInitialDataState {
    const view = this.view;
    return {
      elements: r?.elements ?? [],
      files: r?.files ?? {},
      appState: {
        ...r?.appState,
        ...(view
          ? { scrollX: view.scrollX, scrollY: view.scrollY, zoom: { value: view.zoom as never } }
          : {}),
      },
      scrollToContent: !view && !!r?.elements.length,
    };
  }

  initialData(): ExcalidrawInitialDataState | null {
    return this.initial;
  }

  private failLoad(message: string): void {
    this.dispatch({ type: 'LOAD_FAILED' });
    patchTab(this.tabId, {
      loadError: { reason: 'restore-failed', message, backupCount: 0 },
    });
    void invoke('docs:reportLoadFailure', { docId: this.docId, message }).catch(() => undefined);
  }

  // ------------------------------------------------------------ editor wiring

  attach = (api: ExcalidrawImperativeAPI): void => {
    this.api = api;
    // Normally the first onChange starts the load; this is a fallback.
    setTimeout(() => {
      if (!this.loadStarted && this.api && !this.disposed) {
        this.loadStarted = true;
        void this.finishLoad();
      }
    }, 500);
  };

  onChange = (): void => {
    if (this.disposed) return;
    stats.change(this.tabId);
    if (!this.loadStarted && this.api) {
      this.loadStarted = true;
      void this.finishLoad();
      return;
    }
    this.keyTick();
  };

  onScrollChange = (scrollX: number, scrollY: number, zoom: { value: number }): void => {
    this.view = { scrollX, scrollY, zoom: zoom.value };
    this.env.onExternalHandled?.();
  };

  private async finishLoad(): Promise<void> {
    await settled();
    if (!this.api || this.disposed || this.state.status !== 'loading') return;
    this.initial = null; // release memory; Excalidraw owns the scene now
    this.dispatch({ type: 'LOADED', key: apiSceneKey(this.api), recovered: !!this.recoveredFlag });
    if (this.persistOnLoad) this.dispatch({ type: 'FLUSH', reason: 'auto' });
    const queued = this.queuedExternal;
    this.queuedExternal = null;
    if (queued) this.handleExternal(queued);
  }

  /** Computes the current key and reports it if it changed. */
  private syncKey(): void {
    if (!this.api || this.applying || this.disposed) return;
    this.dispatch({ type: 'CHANGED', key: apiSceneKey(this.api) });
  }

  // ------------------------------------------------------------ machine

  dispatch(event: MachineEvent): void {
    if (this.disposed) return;
    if (
      (event.type === 'DEBOUNCE' ||
        event.type === 'FLUSH' ||
        event.type.startsWith('USER_') ||
        event.type.startsWith('EXTERNAL_')) &&
      this.api &&
      !this.applying
    ) {
      // Make sure the machine knows the latest key before it decides to save
      // or to silently reload (an edit inside the throttle window must count).
      this.keyTick.cancel();
      const key = apiSceneKey(this.api);
      if (key !== this.state.currentKey && this.state.status !== 'loading') {
        this.step({ type: 'CHANGED', key });
      }
    }
    this.step(event);
  }

  private step(event: MachineEvent): void {
    const prev = this.state;
    const { state, effects } = transition(this.state, event);
    this.state = state;
    if (event.type === 'CHANGED' && this.bannerInfo.shrinkSaved)
      this.bannerInfo.shrinkSaved = undefined;
    if (this.recoveredFlag && state.status === 'clean') this.recoveredFlag = null;
    for (const effect of effects) this.run(effect);
    if (prev !== state || effects.length) this.syncMeta();
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p)).catch(() => undefined);
    return p;
  }

  /** Resolves once in-flight saves/recovery writes are done. */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled(this.pending);
  }

  private run(effect: Effect): void {
    switch (effect.type) {
      case 'armDebounce':
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          this.dispatch({ type: 'DEBOUNCE' });
        }, this.env.autosaveDelay());
        return;
      case 'cancelDebounce':
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        return;
      case 'scheduleRetry':
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.dispatch({ type: 'RETRY' });
        }, effect.delayMs);
        return;
      case 'cancelRetry':
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        return;
      case 'save':
        this.doSave(effect.reason, effect.confirm);
        return;
      case 'putRecovery':
        this.doPutRecovery();
        return;
      case 'clearRecovery':
        void this.track(
          invoke('recovery:clear', { docId: this.docId }).then(() =>
            this.dispatch({ type: 'RECOVERY_CLEARED' }),
          ),
        );
        return;
      case 'reload':
        void this.track(this.doReload());
        return;
      case 'recheckExternal':
        void this.track(
          invoke('docs:checkExternal', { docId: this.docId }).then((ev) => {
            if (ev) this.handleExternal(ev);
          }),
        );
        return;
    }
  }

  private doSave(
    reason: SaveReason,
    confirm?: Parameters<typeof invoke<'docs:save'>>[1]['confirm'],
  ): void {
    const api = this.api;
    const key = this.state.inflightKey;
    if (!api || key === null) return;
    let content: string;
    try {
      content = serializeScene(api);
    } catch (err) {
      this.step({
        type: 'SAVE_RESULT',
        key,
        result: { status: 'error', code: 'UNKNOWN', message: String(err), retryable: false },
      });
      return;
    }
    const p = invoke('docs:save', {
      docId: this.docId,
      content,
      sceneKey: key,
      reason,
      ...(confirm ? { confirm } : {}),
    })
      .catch((err) => ({
        status: 'error' as const,
        code: 'UNKNOWN' as const,
        message: String(err),
        retryable: true,
      }))
      .then((result) => {
        if (result.status === 'saved') {
          if (confirm?.shrink) this.bannerInfo.shrinkSaved = confirm.shrink;
          patchTab(this.tabId, { savedAt: Date.now() });
        } else if (result.status === 'needs-confirmation') {
          this.bannerInfo.shrink = {
            onDiskCount: result.onDiskCount,
            newCount: result.newCount,
            snapshotId: result.snapshotId,
          };
        } else if (result.status === 'error') {
          this.bannerInfo.error = { message: result.message, retryable: result.retryable };
        } else if (result.status === 'refused') {
          this.bannerInfo.error = { message: `Save refused (${result.reason})`, retryable: false };
        }
        this.step({ type: 'SAVE_RESULT', key, result });
      });
    void this.track(p);
  }

  private doPutRecovery(): void {
    const api = this.api;
    if (!api) return;
    const key = apiSceneKey(api);
    const content = serializeScene(api);
    const title = getTab(this.tabId)?.title ?? 'Untitled';
    void this.track(
      invoke('recovery:put', { docId: this.docId, content, sceneKey: key, title })
        .then(() => this.dispatch({ type: 'RECOVERY_WRITTEN', key }))
        .catch((err) => console.error('recovery write failed', err)),
    );
  }

  private async doReload(): Promise<void> {
    const r: OpenResult = await invoke('docs:reload', { docId: this.docId });
    if (r.status === 'opened') {
      await this.replaceScene(r.content, true);
      this.bannerInfo = {};
      this.recoveredFlag = null;
      patchTab(this.tabId, { loadError: null, savedAt: Date.now() });
      if (this.api) this.step({ type: 'RELOADED', key: apiSceneKey(this.api) });
      else this.step({ type: 'RELOADED_UNMOUNTED' });
    } else if (r.status === 'load-error') {
      patchTab(this.tabId, {
        loadError: { reason: r.reason, message: r.message, backupCount: r.backupCount },
      });
      if (this.api) {
        // Mounted editor: keep the user's content, report the broken file.
        // (After [Reload] the machine is in 'loading', which ignores
        // EXTERNAL_MODIFIED, so this needs its own event.)
        this.bannerInfo.parseError = r.message;
        this.step({ type: 'RELOAD_INVALID' });
      } else {
        this.step({ type: 'RELOAD_FAILED' });
      }
    } else if (r.status === 'rejected') {
      if (this.api) this.step({ type: 'RELOAD_MISSING' });
      else this.step({ type: 'EXTERNAL_DELETED' });
    }
  }

  /** Replaces the scene programmatically without it counting as a user edit. */
  async replaceScene(content: string, undoable: boolean): Promise<void> {
    if (!this.api) {
      this.initial = this.toInitialData(restoreContent(content));
      return;
    }
    this.applying = true;
    this.keyTick.cancel();
    try {
      applyContent(this.api, content, undoable);
      await settled();
    } finally {
      this.applying = false;
    }
  }

  /** Loads content (e.g. a backup) as an ordinary, undoable edit. */
  async loadAsEdit(content: string): Promise<void> {
    if (!this.api) return;
    applyContent(this.api, content, true);
    await settled();
    this.syncKey();
  }

  // ------------------------------------------------------------ external events

  handleExternal(ev: ExternalChange): void {
    if (this.state.status === 'loading' && !this.api && this.state.kind === 'file') {
      // Not mounted yet: the machine would drop this and later show stale
      // content as clean. Keep the latest change and apply it after LOADED.
      this.queuedExternal = ev;
      return;
    }
    if (ev.kind === 'modified') {
      if (ev.parseError) this.bannerInfo.parseError = ev.parseError;
      else this.bannerInfo.parseError = undefined;
      this.dispatch({ type: 'EXTERNAL_MODIFIED', parseError: !!ev.parseError });
    } else if (ev.kind === 'deleted') {
      this.bannerInfo.renamedTo = undefined;
      this.dispatch({ type: 'EXTERNAL_DELETED' });
    } else if (ev.kind === 'restored') {
      // Same bytes as before: equivalent to following a rename back home.
      this.bannerInfo.renamedTo = undefined;
      this.dispatch({ type: 'FOLLOWED_RENAME' });
    } else {
      this.bannerInfo.renamedTo = ev.newPath;
      this.dispatch({ type: 'EXTERNAL_DELETED' });
    }
  }

  async followRename(): Promise<void> {
    const r = await invoke('docs:followRename', { docId: this.docId });
    if (!r) return;
    this.bannerInfo.renamedTo = undefined;
    patchTab(this.tabId, { path: r.path, title: r.displayName });
    this.dispatch({ type: 'FOLLOWED_RENAME' });
  }

  // ------------------------------------------------------------ commands

  /** Forces pending work out (Ctrl+S, blur, quit) and waits for it. */
  async flush(reason: SaveReason): Promise<void> {
    if (this.state.status === 'loading' && !this.api) return;
    if (reason === 'quit' && this.api && !this.applying && this.state.kind === 'file') {
      // Buffer first: if the save below outlives main's quit timeout, the
      // content is still in recovery. A successful save clears it again.
      this.keyTick.cancel();
      this.syncKey();
      const s = this.state;
      if (isUnsaved(s) && s.currentKey !== s.recoveryKey) this.doPutRecovery();
    }
    this.dispatch({ type: 'FLUSH', reason });
    await this.idle();
  }

  userAction(
    type: 'USER_RELOAD' | 'USER_KEEP_MINE' | 'USER_CONFIRM_SHRINK' | 'USER_RECREATE',
  ): void {
    if (type === 'USER_RELOAD') this.recoveredFlag = null;
    this.dispatch({ type });
  }

  dismissBanner(): void {
    this.bannerInfo.shrinkSaved = undefined;
    if (this.recoveredFlag) this.recoveredFlag = null;
    this.syncMeta();
  }

  /** `savedKey` is the key of the content that was written (from serialize()). */
  markSavedAs(info: { path: string; displayName: string }, savedKey: string): void {
    // Bring the machine up to date first: a throttled key may still be pending,
    // and edits made while the Save As dialog was open must leave the doc dirty.
    if (this.api && !this.applying) {
      this.keyTick.cancel();
      const now = apiSceneKey(this.api);
      if (now !== this.state.currentKey) this.step({ type: 'CHANGED', key: now });
    }
    const key = savedKey;
    this.bannerInfo = {};
    this.recoveredFlag = null;
    patchTab(this.tabId, {
      kind: 'file',
      path: info.path,
      title: info.displayName,
      savedAt: Date.now(),
      loadError: null,
    });
    this.step({ type: 'SAVED_AS', key });
  }

  /** The content of the editor right now (for Save As / copies). */
  serialize(): { content: string; key: string } | null {
    if (!this.api) return null;
    return { content: serializeScene(this.api), key: apiSceneKey(this.api) };
  }

  dispose(): void {
    this.disposed = true;
    this.keyTick.cancel();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.api = null;
  }

  // ------------------------------------------------------------ UI projection

  private banner(): Banner | null {
    const s = this.state;
    const info = this.bannerInfo;
    switch (s.status) {
      case 'conflict':
        return { kind: 'conflict', ...(info.parseError ? { parseError: info.parseError } : {}) };
      case 'confirm-shrink':
        return info.shrink ? { kind: 'shrink', ...info.shrink } : null;
      case 'error':
        return {
          kind: 'error',
          message: info.error?.message ?? 'Unknown error',
          retryable: info.error?.retryable ?? true,
        };
      case 'missing':
        return { kind: 'missing', ...(info.renamedTo ? { renamedTo: info.renamedTo } : {}) };
      default:
        if (info.shrinkSaved) return { kind: 'shrink-saved', snapshotId: info.shrinkSaved };
        if (this.recoveredFlag) return { kind: 'recovered', ...this.recoveredFlag };
        return null;
    }
  }

  private lastBannerJson = '';

  syncMeta(): void {
    const banner = this.banner();
    const json = JSON.stringify(banner);
    const patch: Partial<TabMeta> = { status: this.state.status };
    if (json !== this.lastBannerJson) {
      this.lastBannerJson = json;
      patch.banner = banner;
    }
    patchTab(this.tabId, patch);
  }

  isBlocked(): boolean {
    return BLOCKED.has(this.state.status);
  }
}
