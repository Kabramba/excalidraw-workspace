import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { useTmpDir } from '../../test/tmp';
import { atomicWrite, cleanupStaleTemps, isTempFor, renameWithRetry } from './atomic-write';

const posixOnly = it.skipIf(process.platform === 'win32');

const tmp = useTmpDir();

describe('atomicWrite', () => {
  it('writes new files with umask-respecting mode', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    const real = await atomicWrite(f, 'hello');
    expect(real).toBe(await fs.realpath(f));
    expect(await fs.readFile(f, 'utf8')).toBe('hello');
    if (process.platform !== 'win32') {
      expect((await fs.stat(f)).mode & 0o777).toBe(0o666 & ~process.umask());
    }
  });

  posixOnly.each([0o600, 0o644, 0o664, 0o640, 0o755])(
    'preserves existing mode %o',
    async (mode) => {
      const d = tmp();
      const f = path.join(d, 'a.excalidraw');
      await fs.writeFile(f, 'old');
      await fs.chmod(f, mode);
      await atomicWrite(f, 'new');
      expect(await fs.readFile(f, 'utf8')).toBe('new');
      expect((await fs.stat(f)).mode & 0o7777).toBe(mode);
    },
  );

  posixOnly('writes through a symlink and keeps the link', async () => {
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

  posixOnly('fails cleanly when the directory is not writable', async () => {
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

describe('read-only files', () => {
  // root can write anything, so POSIX permission checks cannot fail as root.
  const isRoot = process.getuid?.() === 0;
  it.skipIf(isRoot || process.platform === 'win32')(
    'refuses a read-only target on POSIX too (rename would bypass the mode)',
    async () => {
      const d = tmp();
      const f = path.join(d, 'a.excalidraw');
      await fs.writeFile(f, 'original');
      await fs.chmod(f, 0o444);
      try {
        await expect(atomicWrite(f, 'new')).rejects.toMatchObject({ code: 'EACCES' });
        expect(await fs.readFile(f, 'utf8')).toBe('original');
        expect(await fs.readdir(d)).toEqual(['a.excalidraw']);
      } finally {
        await fs.chmod(f, 0o644);
      }
    },
  );
});

describe('stale temp files', () => {
  it("recognises only this file's temp names", () => {
    expect(isTempFor('.a.excalidraw.exw-0123456789ab.tmp', '/x/a.excalidraw')).toBe(true);
    expect(isTempFor('.b.excalidraw.exw-0123456789ab.tmp', '/x/a.excalidraw')).toBe(false);
    expect(isTempFor('.a.excalidraw.exw-0123.tmp', '/x/a.excalidraw')).toBe(false);
    expect(isTempFor('a.excalidraw', '/x/a.excalidraw')).toBe(false);
  });

  it('removes old ones and keeps young ones', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, 'x');
    const old = path.join(d, '.a.excalidraw.exw-0123456789ab.tmp');
    const young = path.join(d, '.a.excalidraw.exw-aaaaaaaaaaaa.tmp');
    await fs.writeFile(old, 'p');
    await fs.writeFile(young, 'p');
    const t = new Date(Date.now() - 3_600_000);
    await fs.utimes(old, t, t);
    expect(await cleanupStaleTemps(f)).toBe(1);
    expect((await fs.readdir(d)).sort()).toEqual([
      '.a.excalidraw.exw-aaaaaaaaaaaa.tmp',
      'a.excalidraw',
    ]);
  });
});

describe('Windows rules (exercised on every platform)', () => {
  it('refuses a read-only target up front and leaves it untouched', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, 'original');
    await fs.chmod(f, 0o444);
    try {
      await expect(atomicWrite(f, 'new', { platform: 'win32' })).rejects.toMatchObject({
        code: 'EACCES',
      });
      expect(await fs.readFile(f, 'utf8')).toBe('original');
      expect(await fs.readdir(d)).toEqual(['a.excalidraw']);
    } finally {
      await fs.chmod(f, 0o644);
    }
  });

  it('retries a rename blocked by a transient lock (antivirus, OneDrive)', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, 'original');
    let calls = 0;
    const flaky = async (a: string, b: string) => {
      if (++calls <= 3) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      await fs.rename(a, b);
    };
    await atomicWrite(f, 'new', { platform: 'win32', rename: flaky });
    expect(calls).toBe(4);
    expect(await fs.readFile(f, 'utf8')).toBe('new');
  });

  it('gives up after the retry budget and cleans up', async () => {
    const d = tmp();
    const f = path.join(d, 'a.excalidraw');
    await fs.writeFile(f, 'original');
    const locked = async () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    };
    await expect(
      atomicWrite(f, 'new', { platform: 'win32', rename: locked }),
    ).rejects.toMatchObject({
      code: 'EPERM',
    });
    expect(await fs.readFile(f, 'utf8')).toBe('original');
    expect(await fs.readdir(d)).toEqual(['a.excalidraw']);
  }, 15_000);

  it('does not retry on POSIX', async () => {
    let calls = 0;
    const busy = async () => {
      calls++;
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    };
    await expect(renameWithRetry('a', 'b', 'linux', busy)).rejects.toMatchObject({ code: 'EBUSY' });
    expect(calls).toBe(1);
  });
});
