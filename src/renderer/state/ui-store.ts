import type { LoadErrorReason } from '../../shared/model';
import { Store, useSelector } from '../lib/store';
import type { SaveStatus } from './save-machine';

export type Banner =
  | { kind: 'conflict'; parseError?: string }
  | { kind: 'shrink'; onDiskCount: number; newCount: number; snapshotId: string }
  | { kind: 'shrink-saved'; snapshotId: string }
  | { kind: 'missing'; renamedTo?: string }
  | { kind: 'error'; message: string; retryable: boolean }
  | { kind: 'recovered'; updatedAt: string; hasDisk: boolean };

export interface TabMeta {
  tabId: string;
  docId: string;
  kind: 'file' | 'untitled';
  title: string;
  path: string | null;
  mounted: boolean;
  status: SaveStatus;
  banner: Banner | null;
  loadError: {
    reason: LoadErrorReason | 'restore-failed';
    message: string;
    backupCount: number;
  } | null;
  savedAt: number | null;
}

export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
}

export type Dialog =
  | { kind: 'restore'; tabId: string }
  | { kind: 'close-untitled'; tabId: string }
  | null;

export interface UiState {
  tabs: TabMeta[];
  activeTabId: string | null;
  theme: 'light' | 'dark';
  toasts: Toast[];
  dialog: Dialog;
}

export const ui = new Store<UiState>({
  tabs: [],
  activeTabId: null,
  theme: 'light',
  toasts: [],
  dialog: null,
});

export function useUi<T>(selector: (s: UiState) => T): T {
  return useSelector(ui, selector);
}

export function getTab(tabId: string): TabMeta | undefined {
  return ui.get().tabs.find((t) => t.tabId === tabId);
}

export function patchTab(tabId: string, patch: Partial<TabMeta>): void {
  ui.set((s) => {
    const i = s.tabs.findIndex((t) => t.tabId === tabId);
    if (i < 0) return s;
    const cur = s.tabs[i]!;
    let changed = false;
    for (const k of Object.keys(patch) as (keyof TabMeta)[]) {
      if (cur[k] !== patch[k]) changed = true;
    }
    if (!changed) return s;
    const tabs = s.tabs.slice();
    tabs[i] = { ...cur, ...patch };
    return { ...s, tabs };
  });
}

let toastSeq = 0;
export function toast(message: string, kind: Toast['kind'] = 'info', ms = 4000): void {
  const id = ++toastSeq;
  ui.set((s) => ({ ...s, toasts: [...s.toasts, { id, message, kind }] }));
  setTimeout(() => ui.set((s) => ({ ...s, toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}
