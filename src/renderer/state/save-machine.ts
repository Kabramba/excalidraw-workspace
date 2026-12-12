import type { SaveReason, SaveRequest, SaveResult } from '../../shared/model';

// Pure save-pipeline state machine (docs/PLAN.md §7.1). The DocController
// feeds it events and executes the effects it returns; nothing here touches
// timers, IPC or Excalidraw, so every transition is unit-testable.

export type SaveStatus =
  | 'loading'
  | 'load-error'
  | 'clean'
  | 'dirty'
  | 'saving'
  | 'conflict'
  | 'confirm-shrink'
  | 'error'
  | 'missing'
  | 'untitled';

export interface MachineState {
  status: SaveStatus;
  kind: 'file' | 'untitled';
  /** Scene key known to be on disk. */
  savedKey: string | null;
  /** Latest scene key reported by the editor. */
  currentKey: string | null;
  /** Key being saved right now. */
  inflightKey: string | null;
  /** Key last written to the recovery buffer (null: no recovery entry). */
  recoveryKey: string | null;
  retryCount: number;
  shrinkSnapshot: string | null;
  /** The disk changed while a save was in flight; re-check afterwards. */
  externalPending: boolean;
  /** A flush arrived while a save was in flight; save again right after it. */
  flushPending: SaveReason | null;
  /**
   * Recovered changes over a file: nothing is written until the user picks
   * Keep (a manual save) or Discard, or edits the drawing (PLAN §9.3 step 5).
   */
  awaitingUser: boolean;
}

export type MachineEvent =
  | { type: 'LOADED'; key: string; recovered?: boolean }
  | { type: 'LOAD_FAILED' }
  | { type: 'CHANGED'; key: string }
  | { type: 'DEBOUNCE' }
  | { type: 'FLUSH'; reason: SaveReason }
  | { type: 'SAVE_RESULT'; key: string; result: SaveResult }
  | { type: 'RETRY' }
  | { type: 'EXTERNAL_MODIFIED'; parseError?: boolean }
  | { type: 'EXTERNAL_DELETED' }
  | { type: 'RELOADED'; key: string }
  | { type: 'RELOAD_FAILED' }
  /** A reload of a mounted editor found the file gone: keep the user's content. */
  | { type: 'RELOAD_MISSING' }
  /** A reload of a mounted editor found the file unreadable: keep the user's content. */
  | { type: 'RELOAD_INVALID' }
  /** A reload succeeded before the editor was mounted: load again from scratch. */
  | { type: 'RELOADED_UNMOUNTED' }
  | { type: 'USER_RELOAD' }
  | { type: 'USER_KEEP_MINE' }
  | { type: 'USER_CONFIRM_SHRINK' }
  | { type: 'USER_RECREATE' }
  | { type: 'FOLLOWED_RENAME' }
  | { type: 'SAVED_AS'; key: string }
  | { type: 'RECOVERY_WRITTEN'; key: string }
  | { type: 'RECOVERY_CLEARED' };

export type Effect =
  | { type: 'armDebounce' }
  | { type: 'cancelDebounce' }
  | { type: 'save'; reason: SaveReason; confirm?: SaveRequest['confirm'] }
  | { type: 'putRecovery' }
  | { type: 'clearRecovery' }
  | { type: 'scheduleRetry'; delayMs: number }
  | { type: 'cancelRetry' }
  | { type: 'reload' }
  | { type: 'recheckExternal' };

export interface Transition {
  state: MachineState;
  effects: Effect[];
}

export function initialState(kind: 'file' | 'untitled'): MachineState {
  return {
    status: 'loading',
    kind,
    savedKey: null,
    currentKey: null,
    inflightKey: null,
    recoveryKey: null,
    retryCount: 0,
    shrinkSnapshot: null,
    externalPending: false,
    flushPending: null,
    awaitingUser: false,
  };
}

export function retryDelay(n: number): number {
  return Math.min(2000 * 2 ** n, 60_000);
}

/** States where the latest content is not safely on disk and autosave is paused. */
export const BLOCKED: ReadonlySet<SaveStatus> = new Set([
  'conflict',
  'confirm-shrink',
  'error',
  'missing',
]);

export function isUnsaved(s: MachineState): boolean {
  if (s.status === 'loading' || s.status === 'load-error') return false;
  if (s.kind === 'untitled') return s.currentKey !== null && s.currentKey !== s.recoveryKey;
  return s.currentKey !== s.savedKey;
}

function startSave(
  s: MachineState,
  reason: SaveReason,
  confirm?: SaveRequest['confirm'],
): Transition {
  return {
    state: { ...s, status: 'saving', inflightKey: s.currentKey, flushPending: null },
    effects: [
      { type: 'cancelDebounce' },
      { type: 'cancelRetry' },
      { type: 'save', reason, ...(confirm ? { confirm } : {}) },
    ],
  };
}

function needsRecovery(s: MachineState): Effect[] {
  return s.currentKey !== null && s.currentKey !== s.recoveryKey ? [{ type: 'putRecovery' }] : [];
}

const same = (state: MachineState): Transition => ({ state, effects: [] });

export function transition(s: MachineState, e: MachineEvent): Transition {
  switch (e.type) {
    case 'LOADED': {
      if (s.kind === 'untitled') {
        return same({
          ...s,
          status: 'untitled',
          currentKey: e.key,
          savedKey: null,
          recoveryKey: e.recovered ? e.key : null,
        });
      }
      if (e.recovered) {
        // Recovered unsaved changes over a file: dirty, but wait for the user.
        return same({
          ...s,
          status: 'dirty',
          currentKey: e.key,
          recoveryKey: e.key,
          awaitingUser: true,
        });
      }
      return same({ ...s, status: 'clean', currentKey: e.key, savedKey: e.key });
    }

    case 'LOAD_FAILED':
      return same({ ...s, status: 'load-error' });

    case 'CHANGED': {
      if (s.status === 'loading' || s.status === 'load-error') return same(s);
      if (e.key === s.currentKey) return same(s);
      // An edit is the user's answer to the recovered banner: autosave resumes.
      const next = { ...s, currentKey: e.key, awaitingUser: false };
      switch (s.status) {
        case 'untitled':
          return { state: next, effects: [{ type: 'armDebounce' }] };
        case 'clean':
          return e.key === s.savedKey
            ? same(next)
            : { state: { ...next, status: 'dirty' }, effects: [{ type: 'armDebounce' }] };
        case 'dirty':
          return e.key === s.savedKey && s.recoveryKey === null
            ? { state: { ...next, status: 'clean' }, effects: [{ type: 'cancelDebounce' }] }
            : { state: next, effects: [{ type: 'armDebounce' }] };
        case 'saving':
          return same(next);
        default: // blocked states: keep recovery fresh
          return { state: next, effects: [{ type: 'armDebounce' }] };
      }
    }

    case 'DEBOUNCE':
      switch (s.status) {
        case 'untitled':
          return { state: s, effects: needsRecovery(s) };
        case 'dirty':
          return s.awaitingUser ? { state: s, effects: needsRecovery(s) } : startSave(s, 'auto');
        case 'confirm-shrink':
          // The user may have undone the deletion; trying again is harmless
          // (main re-checks the guard and dedupes the snapshot).
          return startSave(s, 'auto');
        case 'conflict':
        case 'missing':
        case 'error':
          return { state: s, effects: needsRecovery(s) };
        default:
          return same(s);
      }

    case 'FLUSH':
      switch (s.status) {
        case 'untitled':
          return { state: s, effects: [{ type: 'cancelDebounce' }, ...needsRecovery(s)] };
        case 'dirty':
          if (s.awaitingUser && e.reason !== 'manual')
            return { state: s, effects: [{ type: 'cancelDebounce' }, ...needsRecovery(s)] };
          return startSave({ ...s, awaitingUser: false }, e.reason);
        case 'saving':
          // Edits made during this save must not wait for the debounce once the
          // caller wants everything out (Ctrl+S, close, quit).
          return same({ ...s, flushPending: e.reason });
        case 'error':
          return e.reason === 'quit'
            ? { state: s, effects: needsRecovery(s) }
            : startSave(s, e.reason);
        case 'confirm-shrink':
          return e.reason === 'manual'
            ? startSave(s, 'manual')
            : { state: s, effects: needsRecovery(s) };
        case 'missing':
          return e.reason === 'manual'
            ? startSave(s, 'manual', { recreateMissing: true })
            : { state: s, effects: needsRecovery(s) };
        case 'conflict':
          return { state: s, effects: needsRecovery(s) };
        default:
          return same(s);
      }

    case 'SAVE_RESULT': {
      if (s.status !== 'saving') return same(s);
      const r = e.result;
      const base = { ...s, inflightKey: null, flushPending: null };
      switch (r.status) {
        case 'saved': {
          const saved: MachineState = {
            ...base,
            savedKey: e.key,
            retryCount: 0,
            shrinkSnapshot: null,
          };
          const effects: Effect[] = [];
          if (s.recoveryKey !== null) effects.push({ type: 'clearRecovery' });
          if (s.externalPending) effects.push({ type: 'recheckExternal' });
          saved.externalPending = false;
          if (saved.currentKey !== e.key) {
            const dirty: MachineState = { ...saved, status: 'dirty' };
            // Safe even with an external change pending: main re-checks the disk
            // hash and answers "conflict" (which buffers to recovery) if needed.
            if (s.flushPending) {
              const next = startSave(dirty, s.flushPending);
              return { state: next.state, effects: [...effects, ...next.effects] };
            }
            effects.push({ type: 'armDebounce' });
            return { state: { ...dirty, flushPending: null }, effects };
          }
          saved.flushPending = null;
          return { state: { ...saved, status: 'clean' }, effects };
        }
        case 'conflict':
          return {
            state: {
              ...base,
              status: r.diskRevision ? 'conflict' : 'missing',
              externalPending: false,
            },
            effects: [{ type: 'putRecovery' }],
          };
        case 'needs-confirmation':
          return {
            state: { ...base, status: 'confirm-shrink', shrinkSnapshot: r.snapshotId },
            effects: [{ type: 'putRecovery' }],
          };
        case 'error':
          return {
            state: { ...base, status: 'error', retryCount: s.retryCount + 1 },
            effects: [
              { type: 'putRecovery' },
              ...(r.retryable
                ? [{ type: 'scheduleRetry', delayMs: retryDelay(s.retryCount) } as Effect]
                : []),
            ],
          };
        case 'refused':
          if (r.reason === 'load-error-doc') return same({ ...base, status: 'load-error' });
          if (r.reason === 'untitled')
            return same({ ...base, status: 'untitled', kind: 'untitled' });
          return {
            state: { ...base, status: 'error' },
            effects: [{ type: 'putRecovery' }],
          };
      }
      return same(s);
    }

    case 'RETRY':
      return s.status === 'error' ? startSave(s, 'auto') : same(s);

    case 'EXTERNAL_MODIFIED':
      switch (s.status) {
        case 'clean':
          return e.parseError
            ? { state: { ...s, status: 'conflict' }, effects: [] }
            : { state: s, effects: [{ type: 'reload' }] };
        case 'dirty':
        case 'error':
        case 'confirm-shrink':
        case 'missing':
          return {
            state: { ...s, status: 'conflict' },
            effects: [{ type: 'cancelDebounce' }, { type: 'cancelRetry' }, ...needsRecovery(s)],
          };
        case 'saving':
          return same({ ...s, externalPending: true });
        case 'load-error':
          return { state: s, effects: [{ type: 'reload' }] };
        default:
          return same(s);
      }

    case 'EXTERNAL_DELETED':
      if (s.kind === 'untitled' || s.status === 'load-error' || s.status === 'loading')
        return same(s);
      return {
        state: { ...s, status: 'missing' },
        // The file is gone, so the editor holds the only copy: always buffer it.
        effects: [{ type: 'cancelDebounce' }, { type: 'cancelRetry' }, { type: 'putRecovery' }],
      };

    case 'USER_RELOAD':
      return {
        state: { ...s, status: 'loading', awaitingUser: false },
        effects: [{ type: 'cancelDebounce' }, { type: 'cancelRetry' }, { type: 'reload' }],
      };

    case 'RELOADED': {
      const effects: Effect[] = s.recoveryKey !== null ? [{ type: 'clearRecovery' }] : [];
      return {
        state: {
          ...s,
          status: 'clean',
          savedKey: e.key,
          currentKey: e.key,
          retryCount: 0,
          shrinkSnapshot: null,
        },
        effects,
      };
    }

    case 'RELOAD_FAILED':
      return same({ ...s, status: 'load-error' });

    case 'RELOAD_INVALID':
      return {
        state: { ...s, status: 'conflict', awaitingUser: false },
        effects: [{ type: 'cancelDebounce' }, { type: 'cancelRetry' }, { type: 'putRecovery' }],
      };

    case 'RELOADED_UNMOUNTED':
      return same({ ...s, status: 'loading', savedKey: null, currentKey: null });

    case 'RELOAD_MISSING':
      return {
        state: { ...s, status: 'missing', awaitingUser: false },
        effects: [{ type: 'cancelDebounce' }, { type: 'cancelRetry' }, { type: 'putRecovery' }],
      };

    case 'USER_KEEP_MINE':
      return s.status === 'conflict'
        ? startSave(s, 'manual', { overwriteExternal: true })
        : same(s);

    case 'USER_CONFIRM_SHRINK':
      return s.status === 'confirm-shrink' && s.shrinkSnapshot
        ? startSave(s, 'manual', { shrink: s.shrinkSnapshot })
        : same(s);

    case 'USER_RECREATE':
      return s.status === 'missing' ? startSave(s, 'manual', { recreateMissing: true }) : same(s);

    case 'FOLLOWED_RENAME':
      if (s.status !== 'missing') return same(s);
      return s.currentKey === s.savedKey
        ? {
            state: { ...s, status: 'clean' },
            effects: s.recoveryKey !== null ? [{ type: 'clearRecovery' }] : [],
          }
        : { state: { ...s, status: 'dirty' }, effects: [{ type: 'armDebounce' }] };

    case 'SAVED_AS':
      return {
        state: {
          ...s,
          kind: 'file',
          status: s.currentKey === e.key ? 'clean' : 'dirty',
          savedKey: e.key,
          retryCount: 0,
          shrinkSnapshot: null,
          inflightKey: null,
        },
        effects: [
          { type: 'cancelRetry' },
          ...(s.recoveryKey !== null ? [{ type: 'clearRecovery' } as Effect] : []),
          ...(s.currentKey !== e.key ? [{ type: 'armDebounce' } as Effect] : []),
        ],
      };

    case 'RECOVERY_WRITTEN':
      // A recovery write that lands after a save of the same content leaves a
      // stale entry behind; clear it at once.
      if (s.kind === 'file' && s.status === 'clean' && e.key === s.savedKey)
        return { state: { ...s, recoveryKey: e.key }, effects: [{ type: 'clearRecovery' }] };
      return same({ ...s, recoveryKey: e.key });

    case 'RECOVERY_CLEARED':
      return same({ ...s, recoveryKey: null });
  }
}
