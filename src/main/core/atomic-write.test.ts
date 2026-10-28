import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { useTmpDir } from '../../test/tmp';
import { atomicWrite } from './atomic-write';

const tmp = useTmpDir();

describe('atomicWrite', () => {
  it('writes new files with umask-respecting mode', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    const real = await atomicWrite(f, 'hello');
    expect(real).toBe(await fs.realpath(f));
    expect(await fs.readFile(f, 'utf8')).toBe('hello');
    const mode = (await fs.stat(f)).mode & 0o777;
    expect(mode).toBe(0o666 & ~process.umask());
  });

  it.each([0o600, 0o644, 0o664, 0o640, 0o755])('preserves existing mode %o', async (mode) => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, 'old');
    await fs.chmod(f, mode);
    await atomicWrite(f, 'new');
    expect(await fs.readFile(f, 'utf8')).toBe('new');
    expect((await fs.stat(f)).mode & 0o7777).toBe(mode);
  });

  it('writes through a symlink and keeps the link', async () => {
    const d = tmp();
    const target = path.join(d, 'real.excalidraw');
    const link = path.join(d, 'link.excalidraw');
    await fs.writeFile(target, 'old');
    await fs.symlink(target, link);
    const real = await atomicWrite(link, 'new');
    expect(real).toBe(await fs.realpath(target));
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(target, 'utf8')).toBe('new');
  });

  it('leaves the target untouched and no temp file on failure', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, 'original');
    await expect(
      atomicWrite(f, 'partial', {
        beforeRename: () => {
          throw new Error('simulated crash');
        },
      }),
    ).rejects.toThrow('simulated crash');
    expect(await fs.readFile(f, 'utf8')).toBe('original');
    expect(await fs.readdir(d)).toEqual(['a.excalidraw']);
  });

  it('fails cleanly when the directory is not writable', async () => {
    if (process.getuid?.() === 0) return; // root bypasses permission bits
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, 'original');
    await fs.chmod(d, 0o555);
    try {
      await expect(atomicWrite(f, 'new')).rejects.toMatchObject({ code: 'EACCES' });
      expect(await fs.readFile(f, 'utf8')).toBe('original');
    } finally {
      await fs.chmod(d, 0o755);
    }
  });

  it('fails when the directory does not exist', async () => {
    const d = tmp();
    await expect(atomicWrite(path.join(d, 'nope', 'a.excalidraw'), 'x')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('handles large payloads', async () => {
    const d = tmp();
    const f = path.join(d, 'big.excalidraw');
    const big = 'x'.repeat(20 * 1024 * 1024);
    await atomicWrite(f, big);
    expect((await fs.stat(f)).size).toBe(big.length);
  });
});
