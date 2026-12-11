import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { computeSceneKey, type KeyElement } from './scene-key';

type E = KeyElement & { id: string; version: number; versionNonce: number };
// Stand-ins with the same contract as Excalidraw's helpers.
const hashString = (s: string) => createHash('sha1').update(s).digest().readUInt32BE(0);
const hashElementsVersion = (els: readonly E[]) =>
  hashString(els.map((e) => `${e.id}:${e.versionNonce}`).join(','));
const key = (els: E[], app = appState, files = {}) =>
  computeSceneKey(els, app, files, { hashElementsVersion, hashString });

const appState = {
  viewBackgroundColor: '#ffffff',
  gridModeEnabled: false,
  gridSize: 20,
  gridStep: 5,
};
const el = (id: string, version: number, extra: Partial<E> = {}): E => ({
  id,
  type: 'rectangle',
  version,
  versionNonce: version * 7 + id.length,
  isDeleted: false,
  ...extra,
});

describe('computeSceneKey', () => {
  it('changes when elements change, are added or deleted', () => {
    const base = key([el('a', 1)]);
    expect(key([el('a', 2)])).not.toBe(base);
    expect(key([el('a', 1), el('b', 1)])).not.toBe(base);
    expect(key([el('a', 2, { isDeleted: true })])).not.toBe(base);
    expect(key([el('a', 1)])).toBe(base);
  });

  it('changes with the appState fields stored in the file', () => {
    const base = key([el('a', 1)]);
    expect(key([el('a', 1)], { ...appState, viewBackgroundColor: '#000' })).not.toBe(base);
    expect(key([el('a', 1)], { ...appState, gridModeEnabled: true })).not.toBe(base);
    expect(key([el('a', 1)], { ...appState, gridSize: 10 })).not.toBe(base);
  });

  it('ignores view-only appState (scroll, zoom, selection)', () => {
    const viewOnly = {
      ...appState,
      scrollX: 100,
      zoom: { value: 2 },
      selectedElementIds: { a: true },
    };
    expect(key([el('a', 1)], viewOnly)).toBe(key([el('a', 1)]));
  });

  it('changes when an image file finishes loading, not for deleted images', () => {
    const img = el('i', 1, { type: 'image', fileId: 'f1' });
    const pending = key([img]);
    expect(key([img], appState, { f1: { dataURL: 'data:image/png;base64,AA' } })).not.toBe(pending);
    const deleted = el('i', 1, { type: 'image', fileId: 'f1', isDeleted: true });
    expect(key([deleted], appState, { f1: { dataURL: 'x' } })).toBe(key([deleted]));
  });
});
