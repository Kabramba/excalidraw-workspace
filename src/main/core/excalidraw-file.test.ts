import { describe, expect, it } from 'vitest';
import { scene } from '../../test/tmp';
import { countNonDeleted, mergeExtras, parseExcalidraw } from './excalidraw-file';

describe('parseExcalidraw', () => {
  it('accepts valid documents and counts live elements', () => {
    const r = parseExcalidraw(scene(3, {}, 2));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.elementCount).toBe(3);
  });

  it('accepts a BOM and missing elements', () => {
    const r = parseExcalidraw('﻿{"type":"excalidraw"}');
    expect(r.ok && r.elementCount).toBe(0);
  });

  it('rejects invalid JSON', () => {
    const r = parseExcalidraw('{"type": "excalidraw", "elements": [');
    expect(r).toMatchObject({ ok: false, reason: 'invalid-json' });
  });

  it.each([
    ['[]', 'not-excalidraw'],
    ['null', 'not-excalidraw'],
    ['{"type":"excalidrawlib","libraryItems":[]}', 'not-excalidraw'],
    ['{"type":"excalidraw","elements":{}}', 'not-excalidraw'],
    ['{"type":"excalidraw","appState":[]}', 'not-excalidraw'],
  ])('rejects %s', (text, reason) => {
    expect(parseExcalidraw(text)).toMatchObject({ ok: false, reason });
  });

  it('collects unknown top-level fields', () => {
    const r = parseExcalidraw(scene(1, { customData: { a: 1 }, obsidian: true }));
    expect(r.ok && r.extras).toEqual({ customData: { a: 1 }, obsidian: true });
  });
});

describe('countNonDeleted', () => {
  it('ignores junk and deleted elements', () => {
    expect(countNonDeleted([{ isDeleted: false }, { isDeleted: true }, null, {}])).toBe(2);
    expect(countNonDeleted('nope')).toBe(0);
  });
});

describe('mergeExtras', () => {
  it('returns serialized output unchanged when there are no extras', () => {
    const s = scene(2);
    expect(mergeExtras(s, {})).toBe(s);
  });

  it('adds unknown fields without overriding standard ones', () => {
    const s = scene(1);
    const merged = JSON.parse(mergeExtras(s, { customData: { keep: true }, elements: 'evil' }));
    expect(merged.customData).toEqual({ keep: true });
    expect(Array.isArray(merged.elements)).toBe(true);
    expect(Object.keys(merged).slice(0, 6)).toEqual([
      'type',
      'version',
      'source',
      'elements',
      'appState',
      'files',
    ]);
  });

  it('preserves files byte-for-byte', () => {
    const files = {
      abc: {
        mimeType: 'image/png',
        id: 'abc',
        dataURL: 'data:image/png;base64,iVBORw0KGgo=',
        created: 1,
      },
    };
    const s = scene(1, { files });
    expect(JSON.parse(mergeExtras(s, { x: 1 })).files).toEqual(files);
  });
});
