import { describe, expect, it } from 'vitest';
import type { SaveResult } from '../../shared/model';
import {
  initialState,
  isUnsaved,
  retryDelay,
  transition,
  type Effect,
  type MachineEvent,
  type MachineState,
} from './save-machine';

function run(
  s: MachineState,
  ...events: MachineEvent[]
): { state: MachineState; effects: Effect[] } {
  let effects: Effect[] = [];
  for (const e of events) {
    const t = transition(s, e);
    s = t.state;
    effects = t.effects;
  }
  return { state: s, effects };
}

const types = (effects: Effect[]) => effects.map((e) => e.type);
const saved = (): SaveResult => ({
  status: 'saved',
  revision: { mtimeMs: 1, size: 1, sha256: 'x' },
  sceneKey: 'k',
  wrote: true,
});
const fileClean = () => run(initialState('file'), { type: 'LOADED', key: 'k0' }).state;

describe('loading', () => {
  it('ignores changes until loaded', () => {
    const r = run(initialState('file'), { type: 'CHANGED', key: 'x' });
    expect(r.state.status).toBe('loading');
    expect(r.effects).toEqual([]);
  });
  it('file docs become clean, untitled stay untitled, failures become load-error', () => {
    expect(fileClean().status).toBe('clean');
    expect(run(initialState('untitled'), { type: 'LOADED', key: 'k' }).state.status).toBe(
      'untitled',
    );
    expect(run(initialState('file'), { type: 'LOAD_FAILED' }).state.status).toBe('load-error');
  });
  it('recovered file docs start dirty without saving', () => {
    const r = run(initialState('file'), { type: 'LOADED', key: 'k', recovered: true });
    expect(r.state.status).toBe('dirty');
    expect(r.effects).toEqual([]);
    expect(isUnsaved(r.state)).toBe(true);
  });
});

describe('autosave', () => {
  it('change -> dirty + debounce -> save -> clean, clearing recovery if any', () => {
    let r = run(fileClean(), { type: 'CHANGED', key: 'k1' });
    expect(r.state.status).toBe('dirty');
    expect(types(r.effects)).toEqual(['armDebounce']);
    r = run(r.state, { type: 'DEBOUNCE' });
    expect(r.state.status).toBe('saving');
    expect(r.state.inflightKey).toBe('k1');
    expect(r.effects).toContainEqual({ type: 'save', reason: 'auto' });
    r = run(r.state, { type: 'SAVE_RESULT', key: 'k1', result: saved() });
    expect(r.state.status).toBe('clean');
    expect(r.state.savedKey).toBe('k1');
    expect(r.effects).toEqual([]);
  });

  it('changes during a save lead to another save', () => {
    let r = run(
      fileClean(),
      { type: 'CHANGED', key: 'k1' },
      { type: 'DEBOUNCE' },
      { type: 'CHANGED', key: 'k2' },
    );
    expect(r.state.status).toBe('saving');
    r = run(r.state, { type: 'SAVE_RESULT', key: 'k1', result: saved() });
    expect(r.state.status).toBe('dirty');
    expect(types(r.effects)).toContain('armDebounce');
  });

  it('undoing back to the saved key returns to clean', () => {
    const r = run(fileClean(), { type: 'CHANGED', key: 'k1' }, { type: 'CHANGED', key: 'k0' });
    expect(r.state.status).toBe('clean');
    expect(types(r.effects)).toEqual(['cancelDebounce']);
  });

  it('manual / blur / quit flush saves immediately', () => {
    for (const reason of ['manual', 'tab-blur', 'window-blur', 'quit'] as const) {
      const r = run(fileClean(), { type: 'CHANGED', key: 'k1' }, { type: 'FLUSH', reason });
      expect(r.state.status).toBe('saving');
      expect(r.effects).toContainEqual({ type: 'save', reason });
    }
    expect(run(fileClean(), { type: 'FLUSH', reason: 'manual' }).effects).toEqual([]);
  });

  it('ignores stale save results', () => {
    const r = run(fileClean(), { type: 'SAVE_RESULT', key: 'x', result: saved() });
    expect(r.state.status).toBe('clean');
  });

  it('re-checks the disk after a save if an external change arrived meanwhile', () => {
    const r = run(
      fileClean(),
      { type: 'CHANGED', key: 'k1' },
      { type: 'DEBOUNCE' },
      { type: 'EXTERNAL_MODIFIED' },
      { type: 'SAVE_RESULT', key: 'k1', result: saved() },
    );
    expect(types(r.effects)).toContain('recheckExternal');
  });
});

describe('blocked states', () => {
  const saving = () => run(fileClean(), { type: 'CHANGED', key: 'k1' }, { type: 'DEBOUNCE' }).state;

  it('conflict pauses autosave and buffers to recovery', () => {
    let r = run(saving(), {
      type: 'SAVE_RESULT',
      key: 'k1',
      result: { status: 'conflict', diskRevision: { mtimeMs: 2, size: 2, sha256: 'y' } },
    });
    expect(r.state.status).toBe('conflict');
    expect(types(r.effects)).toEqual(['putRecovery']);
    r = run(
      r.state,
      { type: 'RECOVERY_WRITTEN', key: 'k1' },
      { type: 'CHANGED', key: 'k2' },
      { type: 'DEBOUNCE' },
    );
    expect(r.state.status).toBe('conflict');
    expect(types(r.effects)).toEqual(['putRecovery']);
    r = run(r.state, { type: 'USER_KEEP_MINE' });
    expect(r.effects).toContainEqual({
      type: 'save',
      reason: 'manual',
      confirm: { overwriteExternal: true },
    });
  });

  it('missing file: recreate on manual save', () => {
    let r = run(saving(), {
      type: 'SAVE_RESULT',
      key: 'k1',
      result: { status: 'conflict', diskRevision: null },
    });
    expect(r.state.status).toBe('missing');
    r = run(r.state, { type: 'FLUSH', reason: 'manual' });
    expect(r.effects).toContainEqual({
      type: 'save',
      reason: 'manual',
      confirm: { recreateMissing: true },
    });
    r = run(r.state, { type: 'SAVE_RESULT', key: 'k1', result: saved() });
    expect(r.state.status).toBe('clean');
    expect(types(r.effects)).toEqual([]);
  });

  it('shrink guard: confirm sends the snapshot id; edits retry without confirmation', () => {
    let r = run(saving(), {
      type: 'SAVE_RESULT',
      key: 'k1',
      result: {
        status: 'needs-confirmation',
        kind: 'shrink',
        snapshotId: 'snap',
        onDiskCount: 20,
        newCount: 0,
      },
    });
    expect(r.state.status).toBe('confirm-shrink');
    expect(types(r.effects)).toEqual(['putRecovery']);
    const confirm = run(r.state, { type: 'USER_CONFIRM_SHRINK' });
    expect(confirm.effects).toContainEqual({
      type: 'save',
      reason: 'manual',
      confirm: { shrink: 'snap' },
    });
    const edited = run(r.state, { type: 'CHANGED', key: 'k3' }, { type: 'DEBOUNCE' });
    expect(edited.effects).toContainEqual({ type: 'save', reason: 'auto' });
    // quit never confirms on the user's behalf
    expect(
      types(
        run(
          r.state,
          { type: 'RECOVERY_WRITTEN', key: 'k1' },
          { type: 'CHANGED', key: 'k4' },
          { type: 'FLUSH', reason: 'quit' },
        ).effects,
      ),
    ).toEqual(['putRecovery']);
  });

  it('errors retry with exponential backoff capped at 60s', () => {
    let s = saving();
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = run(s, {
        type: 'SAVE_RESULT',
        key: 'k1',
        result: { status: 'error', code: 'EIO', message: 'x', retryable: true },
      });
      const retry = r.effects.find((e) => e.type === 'scheduleRetry') as { delayMs: number };
      delays.push(retry.delayMs);
      s = run(r.state, { type: 'RETRY' }).state;
      expect(s.status).toBe('saving');
    }
    expect(delays).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000]);
    expect(retryDelay(20)).toBe(60000);
  });

  it('non-retryable errors do not schedule retries', () => {
    const r = run(saving(), {
      type: 'SAVE_RESULT',
      key: 'k1',
      result: { status: 'error', code: 'EROFS', message: 'ro', retryable: false },
    });
    expect(types(r.effects)).toEqual(['putRecovery']);
  });

  it('refused load-error docs go to load-error', () => {
    const r = run(saving(), {
      type: 'SAVE_RESULT',
      key: 'k1',
      result: { status: 'refused', reason: 'load-error-doc' },
    });
    expect(r.state.status).toBe('load-error');
  });
});

describe('external changes', () => {
  it('clean docs reload silently; dirty docs get a conflict', () => {
    expect(types(run(fileClean(), { type: 'EXTERNAL_MODIFIED' }).effects)).toEqual(['reload']);
    const dirty = run(fileClean(), { type: 'CHANGED', key: 'k1' }).state;
    const r = run(dirty, { type: 'EXTERNAL_MODIFIED' });
    expect(r.state.status).toBe('conflict');
    expect(types(r.effects)).toEqual(['cancelDebounce', 'cancelRetry', 'putRecovery']);
  });

  it('an unparseable external version is a conflict even for clean docs', () => {
    expect(run(fileClean(), { type: 'EXTERNAL_MODIFIED', parseError: true }).state.status).toBe(
      'conflict',
    );
  });

  it('deletion always buffers the content', () => {
    const r = run(fileClean(), { type: 'EXTERNAL_DELETED' });
    expect(r.state.status).toBe('missing');
    expect(types(r.effects)).toContain('putRecovery');
  });

  it('reload makes the disk version the baseline', () => {
    const r = run(
      fileClean(),
      { type: 'CHANGED', key: 'k1' },
      { type: 'EXTERNAL_MODIFIED' },
      { type: 'USER_RELOAD' },
    );
    expect(r.state.status).toBe('loading');
    expect(types(r.effects)).toContain('reload');
    const done = run(
      r.state,
      { type: 'RECOVERY_WRITTEN', key: 'k1' },
      { type: 'RELOADED', key: 'disk' },
    );
    expect(done.state).toMatchObject({ status: 'clean', savedKey: 'disk', currentKey: 'disk' });
    expect(types(done.effects)).toEqual(['clearRecovery']);
  });

  it('following a rename restores normal operation', () => {
    const r = run(fileClean(), { type: 'EXTERNAL_DELETED' }, { type: 'FOLLOWED_RENAME' });
    expect(r.state.status).toBe('clean');
  });
});

describe('untitled documents', () => {
  const untitled = () => run(initialState('untitled'), { type: 'LOADED', key: 'u0' }).state;

  it('changes go to the recovery buffer, never to a file', () => {
    let r = run(untitled(), { type: 'CHANGED', key: 'u1' });
    expect(types(r.effects)).toEqual(['armDebounce']);
    r = run(r.state, { type: 'DEBOUNCE' });
    expect(types(r.effects)).toEqual(['putRecovery']);
    r = run(r.state, { type: 'RECOVERY_WRITTEN', key: 'u1' }, { type: 'DEBOUNCE' });
    expect(r.effects).toEqual([]);
    expect(isUnsaved(r.state)).toBe(false);
    expect(
      types(
        run(r.state, { type: 'CHANGED', key: 'u2' }, { type: 'FLUSH', reason: 'quit' }).effects,
      ),
    ).toEqual(['cancelDebounce', 'putRecovery']);
  });

  it('Save As turns it into a clean file doc and clears recovery', () => {
    const r = run(
      untitled(),
      { type: 'CHANGED', key: 'u1' },
      { type: 'RECOVERY_WRITTEN', key: 'u1' },
      { type: 'SAVED_AS', key: 'u1' },
    );
    expect(r.state).toMatchObject({ status: 'clean', kind: 'file', savedKey: 'u1' });
    expect(types(r.effects)).toContain('clearRecovery');
  });
});
