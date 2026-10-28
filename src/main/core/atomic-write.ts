import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface AtomicWriteOptions {
  /** Mode for a newly created file (umask applies). Existing files keep their mode. */
  newFileMode?: number;
  /** Test hook: runs after the temp file is synced, before the rename. */
  beforeRename?: () => Promise<void> | void;
}

/**
 * Resolves where bytes for `target` should really go: through symlinks for an
 * existing file, or realpath(dir)/basename for a new one.
 */
export async function resolveWriteTarget(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const dir = await fs.realpath(path.dirname(target));
    return path.join(dir, path.basename(target));
  }
}

async function fsyncDir(dir: string): Promise<void> {
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(dir, constants.O_RDONLY | constants.O_DIRECTORY);
    await fh.sync();
  } catch {
    // Some filesystems (e.g. certain FUSE mounts) refuse directory fsync.
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/**
 * Writes `data` to `target` atomically: temp file in the same directory,
 * fsync, rename over the target, fsync the directory. On failure the target
 * is untouched and the temp file is removed. Returns the real path written.
 */
export async function atomicWrite(
  target: string,
  data: string | Uint8Array,
  opts: AtomicWriteOptions = {},
): Promise<string> {
  const real = await resolveWriteTarget(target);
  const dir = path.dirname(real);

  let existingMode: number | null = null;
  try {
    existingMode = (await fs.stat(real)).mode & 0o7777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  const tmp = path.join(dir, `.${path.basename(real)}.exw-${randomBytes(6).toString('hex')}.tmp`);
  const createMode = existingMode === null ? (opts.newFileMode ?? 0o666) : 0o600;
  let fh: fs.FileHandle | undefined = await fs.open(tmp, 'wx', createMode);
  try {
    await fh.writeFile(data);
    // chmod is not subject to umask, so an existing file's mode is preserved exactly.
    if (existingMode !== null) await fh.chmod(existingMode);
    await fh.sync();
    await fh.close();
    fh = undefined;
    await opts.beforeRename?.();
    await fs.rename(tmp, real);
  } catch (err) {
    await fh?.close().catch(() => undefined);
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  await fsyncDir(dir);
  return real;
}
