import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { useTmpDir } from '../../test/tmp';
import { checkOpenPath, checkPathSyntax, withExcalidrawExtension } from './path-policy';

const tmp = useTmpDir();

const posixOnly = it.skipIf(process.platform === 'win32');

describe('checkPathSyntax (POSIX)', () => {
  it.each([
    [42, false],
    ['', false],
    ['relative/a.excalidraw', false],
    ['/a/../b.excalidraw', false],
    ['/a//b.excalidraw', false],
    ['/a/b\0.excalidraw', false],
    ['/' + 'a'.repeat(5000), false],
    ['/home/k/a.excalidraw', true],
  ])('%s -> %s', (p, ok) => {
    expect(checkPathSyntax(p, path.posix).ok).toBe(ok);
  });
});

describe('checkPathSyntax (Windows)', () => {
  it.each([
    ['C:\\Users\\k\\a.excalidraw', 'C:\\Users\\k\\a.excalidraw'],
    ['c:/Users/k/a.excalidraw', 'c:\\Users\\k\\a.excalidraw'],
    ['C:\\Users\\k\\..\\k\\a.excalidraw', 'C:\\Users\\k\\a.excalidraw'],
    ['\\\\server\\share\\dir\\a.excalidraw', '\\\\server\\share\\dir\\a.excalidraw'],
  ])('accepts %s', (raw, normalized) => {
    expect(checkPathSyntax(raw, path.win32)).toEqual({ ok: true, path: normalized });
  });

  it.each([
    ['relative\\a.excalidraw', 'path is not absolute'],
    ['\\rooted-without-drive.excalidraw', 'path is not absolute'],
    ['C:a.excalidraw', 'path is not absolute'],
    ['\\\\.\\PhysicalDrive0', 'device path'],
    ['\\\\?\\GLOBALROOT\\Device\\x.excalidraw', 'device path'],
    ['//./COM1', 'device path'],
    ['C:\\docs\\a.txt:hidden.excalidraw', 'path contains ":"'],
    ['C:\\a\0.excalidraw', 'path contains NUL'],
  ])('rejects %s', (raw, reason) => {
    expect(checkPathSyntax(raw, path.win32)).toEqual({ ok: false, reason });
  });
});

describe('checkOpenPath', () => {
  it('accepts a regular .excalidraw file and returns its realpath', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, '{}');
    const r = await checkOpenPath(f);
    expect(r).toEqual({ ok: true, realPath: await fs.realpath(f), size: 2 });
  });

  posixOnly(
    'rejects system paths, directories, fifos, wrong extensions, missing and large files',
    async () => {
      const d = tmp();
      expect((await checkOpenPath('/proc/self/environ')).ok).toBe(false);
      expect((await checkOpenPath('/etc/passwd')).ok).toBe(false);
      await fs.mkdir(path.join(d, 'dir.excalidraw'));
      expect(await checkOpenPath(path.join(d, 'dir.excalidraw'))).toMatchObject({
        ok: false,
        reason: 'not a regular file',
      });
      execFileSync('mkfifo', [path.join(d, 'fifo.excalidraw')]);
      expect((await checkOpenPath(path.join(d, 'fifo.excalidraw'))).ok).toBe(false);
      expect((await checkOpenPath(path.join(d, 'missing.excalidraw'))).ok).toBe(false);
      await fs.writeFile(path.join(d, 'big.excalidraw'), 'x'.repeat(100));
      expect(
        await checkOpenPath(path.join(d, 'big.excalidraw'), ['.excalidraw'], 10),
      ).toMatchObject({
        ok: false,
        reason: 'file too large',
      });
    },
  );

  posixOnly('follows symlinks but refuses ones into /proc', async () => {
    const d = tmp();
    const link = path.join(d, 'evil.excalidraw');
    await fs.symlink('/proc/self/environ', link);
    expect(await checkOpenPath(link)).toMatchObject({ ok: false, reason: 'system path' });
  });
});

describe('checkOpenPath (all platforms)', () => {
  it('rejects directories, wrong extensions, missing and large files', async () => {
    const d = tmp();
    await fs.mkdir(path.join(d, 'dir.excalidraw'));
    expect(await checkOpenPath(path.join(d, 'dir.excalidraw'))).toMatchObject({
      ok: false,
      reason: 'not a regular file',
    });
    await fs.writeFile(path.join(d, 'a.txt'), 'x');
    expect((await checkOpenPath(path.join(d, 'a.txt'))).ok).toBe(false);
    expect((await checkOpenPath(path.join(d, 'missing.excalidraw'))).ok).toBe(false);
    await fs.writeFile(path.join(d, 'big.excalidraw'), 'x'.repeat(100));
    expect(await checkOpenPath(path.join(d, 'big.excalidraw'), ['.excalidraw'], 10)).toMatchObject({
      ok: false,
      reason: 'file too large',
    });
  });
});

describe('withExcalidrawExtension', () => {
  it('appends the extension only when missing', () => {
    expect(withExcalidrawExtension('/a/b')).toBe('/a/b.excalidraw');
    expect(withExcalidrawExtension('/a/b.excalidraw')).toBe('/a/b.excalidraw');
    expect(withExcalidrawExtension('/a/b.json')).toBe('/a/b.json');
  });
});
