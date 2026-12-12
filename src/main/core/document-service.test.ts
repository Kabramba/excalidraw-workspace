import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OpenResult, SaveRequest } from '../../shared/model';
import { scene, useTmpDir } from '../../test/tmp';
import { BackupStore } from './backup-store';
import { DocumentRegistry } from './document-registry';
import { DocumentService } from './document-service';

const tmp = useTmpDir();

async function setup(initial: string | null = scene(5)) {
  const root = tmp();
  const docs = path.join(root, 'docs');
  await fs.mkdir(docs);
  const file = path.join(docs, 'a.excalidraw');
  if (initial !== null) await fs.writeFile(file, initial);
  let t = Date.UTC(2026, 9, 28);
  const backups = new BackupStore(path.join(root, 'history'), { now: () => (t += 1000) });
  const registry = new DocumentRegistry();
  const events: string[] = [];
  const service = new DocumentService(registry, backups, {
    onOpened: (r) => events.push(`opened:${r.displayName}`),
    onClosed: (r) => events.push(`closed:${r.displayName}`),
    onRetargeted: (r) => events.push(`retargeted:${r.displayName}`),
    onDiskWritten: (r) => events.push(`written:${r.displayName}`),
  });
  return { root, docs, file, backups, registry, service, events };
}

function opened(r: OpenResult) {
  if (r.status !== 'opened') throw new Error(`expected opened, got ${JSON.stringify(r)}`);
  return r;
}

const req = (docId: string, content: string, extra: Partial<SaveRequest> = {}): SaveRequest => ({
  docId,
  content,
  sceneKey: 'k',
  reason: 'auto',
  ...extra,
});

describe('DocumentService.openPath', () => {
  it('opens a file and dedupes by realpath (symlinks included)', async () => {
    const { service, file, docs } = await setup();
    const a = opened(await service.openPath(file));
    expect(a.content).toBe(scene(5));
    expect(await service.openPath(file)).toMatchObject({ status: 'already-open', docId: a.docId });
    if (process.platform !== 'win32') {
      await fs.symlink(file, path.join(docs, 'link.excalidraw'));
      const b = await service.openPath(path.join(docs, 'link.excalidraw'));
      expect(b).toMatchObject({ status: 'already-open', docId: a.docId });
    }
  });

  it('reports a load error for corrupt JSON and never writes it', async () => {
    const { service, file, backups } = await setup('{"type":"excalidraw", "elements": [');
    const r = await service.openPath(file);
    expect(r).toMatchObject({ status: 'load-error', reason: 'invalid-json', backupCount: 0 });
    const docId = (r as { docId: string }).docId;
    expect(await service.save(req(docId, scene(1)))).toEqual({
      status: 'refused',
      reason: 'load-error-doc',
    });
    expect(await fs.readFile(file, 'utf8')).toBe('{"type":"excalidraw", "elements": [');
    expect(await backups.list(file)).toEqual([]);
  });

  it('rejects paths that fail the policy', async () => {
    const { service } = await setup();
    expect(await service.openPath(path.resolve('/etc/passwd'))).toMatchObject({
      status: 'rejected',
    });
    expect(await service.openPath('relative.excalidraw')).toMatchObject({ status: 'rejected' });
  });
});

describe('DocumentService.save', () => {
  it('writes atomically, snapshots the original once per session, then saves', async () => {
    const { service, file, backups, events } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    const r1 = await service.save(req(docId, scene(6)));
    expect(r1).toMatchObject({ status: 'saved', wrote: true });
    expect(await fs.readFile(file, 'utf8')).toBe(scene(6));
    await service.save(req(docId, scene(7)));
    await service.idle();
    const kinds = (await backups.list(file)).map((s) => `${s.kind}:${s.elementCount}`);
    expect(kinds.filter((k) => k.startsWith('pre-session'))).toEqual(['pre-session:5']);
    expect(kinds).toContain('save:7');
    expect(events).toContain('written:a.excalidraw');
    // Pre-session snapshot holds the original bytes.
    const pre = (await backups.list(file)).find((s) => s.kind === 'pre-session')!;
    expect((await backups.read(file, pre.id)).toString()).toBe(scene(5));
  });

  it('does not rewrite identical bytes', async () => {
    const { service, file } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    const before = (await fs.stat(file)).mtimeMs;
    expect(await service.save(req(docId, scene(5)))).toMatchObject({
      status: 'saved',
      wrote: false,
    });
    expect((await fs.stat(file)).mtimeMs).toBe(before);
  });

  it('preserves file mode and unknown top-level fields', async () => {
    const { service, file } = await setup(scene(5, { customData: { pinned: 1 } }));
    if (process.platform !== 'win32') await fs.chmod(file, 0o640);
    const { docId } = opened(await service.openPath(file));
    await service.save(req(docId, scene(6)));
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
    expect(JSON.parse(await fs.readFile(file, 'utf8')).customData).toEqual({ pinned: 1 });
  });

  it('guards drastic shrink: snapshot, no write, then explicit confirmation', async () => {
    const { service, file, backups } = await setup(scene(20));
    const { docId } = opened(await service.openPath(file));
    const r = await service.save(req(docId, scene(0)));
    expect(r).toMatchObject({ status: 'needs-confirmation', onDiskCount: 20, newCount: 0 });
    expect(await fs.readFile(file, 'utf8')).toBe(scene(20));
    const snapId = (r as { snapshotId: string }).snapshotId;
    expect((await backups.list(file)).find((s) => s.id === snapId)?.kind).toBe('pre-shrink');
    // A wrong confirmation id does not bypass the guard.
    const wrong = await service.save(
      req(docId, scene(0), { confirm: { shrink: snapId.replace(/.$/, 'x') } }),
    );
    expect(wrong.status).not.toBe('saved');
    const ok = await service.save(req(docId, scene(0), { confirm: { shrink: snapId } }));
    expect(ok).toMatchObject({ status: 'saved', wrote: true });
    expect(JSON.parse(await fs.readFile(file, 'utf8')).elements).toEqual([]);
    // Shrink from an empty file is never guarded.
    expect(await service.save(req(docId, scene(3)))).toMatchObject({ status: 'saved' });
  });

  it('detects external modification as a conflict and can overwrite after snapshotting', async () => {
    const { service, file, backups } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    await fs.writeFile(file, scene(8));
    const c = await service.save(req(docId, scene(6)));
    expect(c).toMatchObject({ status: 'conflict' });
    expect(await fs.readFile(file, 'utf8')).toBe(scene(8));
    const o = await service.save(req(docId, scene(6), { confirm: { overwriteExternal: true } }));
    expect(o).toMatchObject({ status: 'saved', wrote: true });
    const kinds = (await backups.list(file)).map((s) => `${s.kind}:${s.elementCount}`);
    expect(kinds).toContain('pre-reload:8');
  });

  it('treats a deleted file as a conflict unless recreation is requested', async () => {
    const { service, file } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    await fs.rm(file);
    expect(await service.save(req(docId, scene(6)))).toEqual({
      status: 'conflict',
      diskRevision: null,
    });
    const r = await service.save(req(docId, scene(6), { confirm: { recreateMissing: true } }));
    expect(r).toMatchObject({ status: 'saved', wrote: true });
    expect(await fs.readFile(file, 'utf8')).toBe(scene(6));
  });

  it('refuses invalid content, unknown docs and untitled docs', async () => {
    const { service, file } = await setup();
    const { docId } = opened(await service.openPath(file));
    expect(await service.save(req(docId, '{"type":"nope"}'))).toMatchObject({
      reason: 'invalid-content',
    });
    expect(await service.save(req('d_' + '0'.repeat(32), scene(1)))).toMatchObject({
      reason: 'unknown-doc',
    });
    const u = service.newUntitled('Untitled 1');
    expect(await service.save(req(u.docId, scene(1)))).toMatchObject({ reason: 'untitled' });
  });

  it.skipIf(process.platform === 'win32')(
    'maps write errors without touching the file',
    async () => {
      if (process.getuid?.() === 0) return;
      const { service, file, docs } = await setup(scene(5));
      const { docId } = opened(await service.openPath(file));
      await service.save(req(docId, scene(6)));
      await fs.chmod(docs, 0o555);
      try {
        const r = await service.save(req(docId, scene(7)));
        expect(r).toMatchObject({ status: 'error', code: 'EACCES', retryable: true });
        expect(await fs.readFile(file, 'utf8')).toBe(scene(6));
      } finally {
        await fs.chmod(docs, 0o755);
      }
    },
  );

  it('serializes concurrent saves for the same document', async () => {
    const { service, file } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    const results = await Promise.all([6, 7, 8, 9].map((n) => service.save(req(docId, scene(n)))));
    expect(results.every((r) => r.status === 'saved')).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toBe(scene(9));
  });
});

describe('DocumentService.saveAs', () => {
  it('retargets the document and snapshots an overwritten target', async () => {
    const { service, file, docs, backups, events } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    const target = path.join(docs, 'b.excalidraw');
    await fs.writeFile(target, scene(2));
    const r = await service.saveAs(docId, target, scene(6), false);
    expect(r).toMatchObject({ status: 'saved', displayName: 'b.excalidraw' });
    expect(await fs.readFile(target, 'utf8')).toBe(scene(6));
    expect(await fs.readFile(file, 'utf8')).toBe(scene(5));
    expect(service.get(docId)!.path).toBe(await fs.realpath(target));
    expect(events).toContain('retargeted:b.excalidraw');
    expect(
      (await backups.list(target)).some((s) => s.kind === 'pre-session' && s.elementCount === 2),
    ).toBe(true);
    // Later saves go to the new path.
    await service.save(req(docId, scene(7)));
    expect(await fs.readFile(target, 'utf8')).toBe(scene(7));
    expect(await fs.readFile(file, 'utf8')).toBe(scene(5));
  });

  it('adds the extension, supports copies and untitled docs, refuses open targets', async () => {
    const { service, file, docs } = await setup(scene(5));
    const a = opened(await service.openPath(file));
    const u = service.newUntitled('Untitled 1');
    const r = await service.saveAs(u.docId, path.join(docs, 'new'), scene(3), false);
    expect(r).toMatchObject({ status: 'saved', displayName: 'new.excalidraw' });
    expect(service.get(u.docId)!.kind).toBe('file');
    expect(await service.saveAs(u.docId, file, scene(3), false)).toEqual({
      status: 'refused',
      reason: 'target-open',
    });
    const copy = await service.saveAs(a.docId, path.join(docs, 'copy.excalidraw'), scene(5), true);
    expect(copy.status).toBe('saved');
    expect(service.get(a.docId)!.path).toBe(await fs.realpath(file));
  });
});

describe('external changes', () => {
  it('ignores our own writes and touches, reports real modifications', async () => {
    const { service, file } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    await service.save(req(docId, scene(6)));
    expect(await service.checkExternal(docId)).toBeNull();
    const now = new Date();
    await fs.utimes(file, now, now);
    expect(await service.checkExternal(docId)).toBeNull();
    await fs.writeFile(file, scene(9));
    expect(await service.checkExternal(docId)).toMatchObject({ kind: 'modified' });
    await fs.writeFile(file, '{oops');
    expect(await service.checkExternal(docId)).toMatchObject({
      kind: 'modified',
      parseError: expect.any(String),
    });
  });

  it('distinguishes delete, rename and atomic replace', async () => {
    const { service, file, docs } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    const renamed = path.join(docs, 'renamed.excalidraw');
    await fs.rename(file, renamed);
    expect(await service.checkUnlinked(docId)).toEqual({
      docId,
      kind: 'renamed',
      newPath: renamed,
    });
    expect(service.followRename(docId)).toEqual({
      path: renamed,
      displayName: 'renamed.excalidraw',
    });
    expect(service.get(docId)!.path).toBe(renamed);
    await fs.rm(renamed);
    expect(await service.checkUnlinked(docId)).toEqual({ docId, kind: 'deleted' });
    await fs.writeFile(renamed, scene(5));
    // Back with the same bytes after being reported gone: the tab must leave
    // its "missing" state, so this is reported (once).
    expect(await service.checkUnlinked(docId)).toEqual({ docId, kind: 'restored' });
    expect(await service.checkExternal(docId)).toBeNull();
  });

  it('removes stale temp files next to a file when it is opened', async () => {
    const { service, file, docs } = await setup(scene(5));
    const stale = path.join(docs, `.${path.basename(file)}.exw-0123456789ab.tmp`);
    const fresh = path.join(docs, `.${path.basename(file)}.exw-ba9876543210.tmp`);
    const other = path.join(docs, '.other.excalidraw.exw-0123456789ab.tmp');
    for (const f of [stale, fresh, other]) await fs.writeFile(f, 'partial');
    const old = new Date(Date.now() - 60 * 60_000);
    await fs.utimes(stale, old, old);
    await fs.utimes(other, old, old);
    opened(await service.openPath(file));
    await expect
      .poll(async () => (await fs.readdir(docs)).includes(path.basename(stale)))
      .toBe(false);
    const left = await fs.readdir(docs);
    expect(left).toContain(path.basename(fresh)); // too young: may be a write in progress
    expect(left).toContain(path.basename(other)); // belongs to another file
  });

  it('reload makes the disk version the new baseline', async () => {
    const { service, file } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    await fs.writeFile(file, scene(8));
    const r = opened(await service.reload(docId));
    expect(r.content).toBe(scene(8));
    expect(await service.save(req(docId, scene(9)))).toMatchObject({ status: 'saved' });
  });
});

describe('restoring backups', () => {
  it('restores over a broken file after keeping the broken bytes', async () => {
    const { service, file, backups } = await setup(scene(5));
    const { docId } = opened(await service.openPath(file));
    await service.save(req(docId, scene(6)));
    await service.idle();
    service.close(docId);
    await fs.writeFile(file, 'garbage{');
    const broken = await service.openPath(file);
    expect(broken).toMatchObject({ status: 'load-error', backupCount: 2 });
    const id2 = (broken as { docId: string }).docId;
    const good = (await backups.list(file)).find((s) => s.kind === 'save')!;
    const r = opened(await service.restoreOverBroken(id2, good.id));
    expect(r.content).toBe(scene(6));
    expect((await backups.list(file)).some((s) => s.kind === 'corrupt')).toBe(true);
    const corrupt = (await backups.list(file)).find((s) => s.kind === 'corrupt')!;
    expect((await backups.read(file, corrupt.id)).toString()).toBe('garbage{');
    expect(await service.save(req(id2, scene(7)))).toMatchObject({ status: 'saved' });
  });
});
