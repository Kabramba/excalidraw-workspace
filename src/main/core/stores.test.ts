import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RecoveryEntry, SessionV1 } from '../../shared/model';
import { scene, useTmpDir } from '../../test/tmp';
import {
  DEFAULT_PREFS,
  LibraryStore,
  PrefsStore,
  RecentStore,
  RecoveryStore,
  SessionStore,
} from './stores';

const tmp = useTmpDir();
const id = (n: number) => `d_${n.toString(16).padStart(32, '0')}`;

describe('RecoveryStore', () => {
  const entry = (n: number, updatedAt: string): RecoveryEntry => ({
    schema: 1,
    docId: id(n),
    kind: 'untitled',
    originalPath: null,
    title: `Untitled ${n}`,
    updatedAt,
    sceneKey: 'k',
    content: scene(n),
  });

  it('puts, lists (oldest first), gets and deletes', async () => {
    const store = new RecoveryStore(path.join(tmp(), 'recovery'));
    await store.put(entry(2, '2026-10-28T10:00:02Z'));
    await store.put(entry(1, '2026-10-28T10:00:01Z'));
    expect((await store.list()).map((e) => e.title)).toEqual(['Untitled 1', 'Untitled 2']);
    expect((await store.get(id(2)))?.content).toBe(scene(2));
    await store.delete(id(2));
    expect(await store.get(id(2))).toBeNull();
  });

  it('skips corrupt and foreign files, refuses unsafe ids', async () => {
    const dir = path.join(tmp(), 'recovery');
    const store = new RecoveryStore(dir);
    await store.put(entry(1, 'x'));
    await fs.writeFile(path.join(dir, `${id(3)}.json`), '{broken');
    await fs.writeFile(path.join(dir, 'notes.txt'), 'hi');
    expect(await store.list()).toHaveLength(1);
    await expect(store.delete('../../etc/passwd')).rejects.toThrow('invalid doc id');
  });
});

describe('SessionStore', () => {
  const session: SessionV1 = {
    schema: 1,
    savedAt: '2026-10-28T15:04:05.123Z',
    window: { bounds: { x: 0, y: 0, width: 1400, height: 900 }, maximized: false },
    activeTabId: 't1',
    tabs: [
      {
        tabId: 't1',
        kind: 'file',
        path: '/home/k/a.excalidraw',
        view: { scrollX: -1, scrollY: 2, zoom: 1.25 },
      },
      { tabId: 't2', kind: 'untitled', docId: id(9), title: 'Untitled 2' },
    ],
  };

  it('round-trips and quarantines a corrupt file', async () => {
    const dir = tmp();
    const store = new SessionStore(dir);
    expect(await store.load()).toBeNull();
    await store.save(session);
    expect(await store.load()).toEqual(session);
    await fs.writeFile(store.file, '{"schema": 2}');
    expect(await store.load()).toBeNull();
    expect((await fs.readdir(dir)).some((n) => n.startsWith('session.json.corrupt-'))).toBe(true);
  });

  it('rejects invalid sessions on save', async () => {
    const store = new SessionStore(tmp());
    await expect(
      store.save({ ...session, tabs: [{ tabId: 't', kind: 'file', path: 'rel' }] }),
    ).rejects.toThrow();
  });
});

describe('PrefsStore', () => {
  it('defaults, merges patches, validates and persists', async () => {
    const dir = tmp();
    const store = new PrefsStore(dir);
    expect(await store.load()).toEqual(DEFAULT_PREFS);
    await store.set({ theme: 'dark', backups: { keepLast: 5 } });
    const reloaded = await new PrefsStore(dir).load();
    expect(reloaded.theme).toBe('dark');
    expect(reloaded.backups.keepLast).toBe(5);
    expect(reloaded.backups.dailyForDays).toBe(14);
    await expect(store.set({ theme: 'purple' })).rejects.toThrow();
    await expect(store.set({ unknown: 1 })).rejects.toThrow();
  });
});

describe('RecentStore', () => {
  it('keeps most recent first, deduped and capped', async () => {
    const dir = tmp();
    const store = new RecentStore(dir, 3);
    for (const p of ['/a', '/b', '/c', '/a', '/d']) await store.add(p);
    expect(store.list()).toEqual(['/d', '/a', '/c']);
    expect(await new RecentStore(dir, 3).load()).toEqual(['/d', '/a', '/c']);
    await store.clear();
    expect(store.list()).toEqual([]);
  });
});

describe('LibraryStore', () => {
  it('saves valid libraries with a one-step backup', async () => {
    const dir = tmp();
    const store = new LibraryStore(dir);
    expect(await store.load()).toBeNull();
    const lib = (n: number) =>
      JSON.stringify({ type: 'excalidrawlib', version: 2, libraryItems: Array(n).fill({}) });
    await store.save(lib(1));
    await store.save(lib(2));
    expect(await store.load()).toBe(lib(2));
    expect(await fs.readFile(`${store.file}.bak`, 'utf8')).toBe(lib(1));
    await expect(store.save(scene(1))).rejects.toThrow('not an excalidrawlib');
  });
});
