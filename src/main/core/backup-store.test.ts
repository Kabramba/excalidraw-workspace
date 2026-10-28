import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SNAPSHOT_ID_RE } from '../../shared/model';
import { scene, useTmpDir } from '../../test/tmp';
import { BackupStore, parseSnapshotName } from './backup-store';

const tmp = useTmpDir();

describe('BackupStore', () => {
  it('round-trips snapshots and encodes metadata in the name', async () => {
    let t = Date.UTC(2026, 9, 28, 15, 4, 5, 123);
    const store = new BackupStore(tmp(), { now: () => t });
    const doc = '/home/k/a.excalidraw';
    const content = scene(41);
    const s = await store.snapshot(doc, content, 'save', 41);
    expect(s.id).toMatch(SNAPSHOT_ID_RE);
    expect(s.id.startsWith('20261028T150405123Z_save_e000041_')).toBe(true);
    expect(s.createdAt).toBe('2026-10-28T15:04:05.123Z');
    expect((await store.read(doc, s.id)).toString('utf8')).toBe(content);
    const meta = JSON.parse(await fs.readFile(path.join(store.dirFor(doc), 'meta.json'), 'utf8'));
    expect(meta.path).toBe(doc);
    t += 1000;
    const list = await store.list(doc);
    expect(list).toHaveLength(1);
    expect(list[0]!.bytes).toBeGreaterThan(0);
  });

  it('dedupes identical content of the same kind but not across kinds', async () => {
    let t = 1_000_000;
    const store = new BackupStore(tmp(), { now: () => t++ });
    const doc = '/x/a.excalidraw';
    const a = await store.snapshot(doc, scene(2), 'save', 2);
    const b = await store.snapshot(doc, scene(2), 'save', 2);
    expect(b.id).toBe(a.id);
    await store.snapshot(doc, scene(2), 'pre-shrink', 2);
    expect(await store.list(doc)).toHaveLength(2);
  });

  it('keeps names ordered within the same millisecond', async () => {
    const store = new BackupStore(tmp(), { now: () => 5_000 });
    const doc = '/x/a.excalidraw';
    await store.snapshot(doc, scene(1), 'save', 1);
    await store.snapshot(doc, scene(2), 'save', 2);
    await store.snapshot(doc, scene(3), 'save', 3);
    const list = await store.list(doc);
    expect(list.map((s) => s.elementCount)).toEqual([3, 2, 1]);
  });

  it('ignores junk files and rejects bad ids', async () => {
    const store = new BackupStore(tmp(), { now: () => 1 });
    const doc = '/x/a.excalidraw';
    await store.snapshot(doc, scene(1), 'save', 1);
    await fs.writeFile(path.join(store.dirFor(doc), 'garbage.txt'), 'x');
    await fs.writeFile(path.join(store.dirFor(doc), 'bad_name.excalidraw.gz'), 'x');
    expect(await store.list(doc)).toHaveLength(1);
    await expect(store.read(doc, '../../etc/passwd')).rejects.toThrow('Invalid snapshot id');
    expect(
      parseSnapshotName('20261028T150405123Z_bogus_e000001_0123456789abcdef.excalidraw.gz'),
    ).toBeNull();
  });

  it('prunes according to the retention policy', async () => {
    let t = Date.UTC(2026, 0, 1);
    const store = new BackupStore(tmp(), { now: () => t });
    const doc = '/x/a.excalidraw';
    for (let i = 0; i < 30; i++) {
      await store.snapshot(doc, scene(i + 1), 'save', i + 1);
      t += 60_000;
    }
    const dropped = await store.prune(doc, {
      keepLast: 5,
      hourlyForHours: 0,
      dailyForDays: 0,
      protectedKindsDays: 0,
      maxBytesPerFile: 1e9,
    });
    expect(dropped).toHaveLength(25);
    expect((await store.list(doc)).map((s) => s.elementCount)).toEqual([30, 29, 28, 27, 26]);
  });
});
