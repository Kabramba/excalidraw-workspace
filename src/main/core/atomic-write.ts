import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface AtomicWriteOptions {
  /** Mode for a newly created file (umask applies). Existing files keep their mode. */
  newFileMode?: number;
  /** Test hook: runs after the temp file is synced, before the rename. */
  beforeRename?: () => Promise<void> | void;
  /** Defaults to process.platform; tests use it to exercise the Windows rules. */
  platform?: NodeJS.Platform;
  /** Test hook: replaces fs.rename. */
  rename?: (from: string, to: string) => Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Windows refuses to replace a file that another process (antivirus, OneDrive,
 * search indexer, an editor) briefly holds open, with EPERM/EACCES/EBUSY. Those
 * locks are usually gone within milliseconds, so retry for about 3 seconds.
 */
export async function renameWithRetry(
  from: string,
  to: string,
  platform: NodeJS.Platform,
  rename: (a: string, b: string) => Promise<void> = fs.rename,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      const transient = platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(code);
      if (!transient || attempt >= 8) throw err;
      await sleep(Math.min(25 * 2 ** attempt, 800));
    }
  }
}

const TEMP_RE = /^\.(.+)\.exw-[0-9a-f]{12}\.tmp$/;

/** The temp-file name pattern for `target` (see atomicWrite). */
export function isTempFor(name: string, target: string): boolean {
  const m = TEMP_RE.exec(name);
  return !!m && m[1] === path.basename(target);
}

/**
 * Removes temp files that a crash or power loss left next to `target`.
 * Only files older than `minAgeMs` go, so a write in progress is never hit.
 * Best effort: errors are ignored. Returns how many were removed.
 */
export async function cleanupStaleTemps(target: string, minAgeMs = 10 * 60_000): Promise<number> {
  const dir = path.dirname(target);
  let removed = 0;
  try {
    const now = Date.now();
    for (const name of await fs.readdir(dir)) {
      if (!isTempFor(name, target)) continue;
      const p = path.join(dir, name);
      const st = await fs.lstat(p).catch(() => null);
      if (!st?.isFile() || now - st.mtimeMs < minAgeMs) continue;
      await fs.rm(p, { force: true });
      removed++;
    }
  } catch {
    /* folder unreadable: nothing to do */
  }
  return removed;
}

function readOnlyError(target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`EACCES: file is read-only, '${target}'`), {
    code: 'EACCES',
    path: target,
  });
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
  const win = (opts.platform ?? process.platform) === 'win32';

  let existingMode: number | null = null;
  try {
    existingMode = (await fs.stat(real)).mode & 0o7777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  // A read-only file is refused on every platform. On Windows the only mode bit
  // is "read-only" and replacing such a file fails anyway (report it up front
  // instead of after the retries). On POSIX the rename would succeed, because
  // it only needs a writable folder, and silently replace a file the user
  // marked read-only.
  if (existingMode !== null) {
    if (win) {
      if ((existingMode & 0o200) === 0) throw readOnlyError(real);
    } else {
      try {
        await fs.access(real, constants.W_OK);
      } catch {
        throw readOnlyError(real);
      }
    }
  }

  const tmp = path.join(dir, `.${path.basename(real)}.exw-${randomBytes(6).toString('hex')}.tmp`);
  const createMode = existingMode === null ? (opts.newFileMode ?? 0o666) : 0o600;
  let fh: fs.FileHandle | undefined = await fs.open(tmp, 'wx', createMode);
  try {
    await fh.writeFile(data);
    // chmod is not subject to umask, so an existing file's mode is preserved
    // exactly. (Windows has no POSIX modes to preserve.)
    if (existingMode !== null && !win) await fh.chmod(existingMode);
    await fh.sync();
    await fh.close();
    fh = undefined;
    await opts.beforeRename?.();
    await renameWithRetry(tmp, real, win ? 'win32' : 'linux', opts.rename);
  } catch (err) {
    await fh?.close().catch(() => undefined);
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  // Windows cannot open a directory for fsync; NTFS journals the rename.
  if (!win) await fsyncDir(dir);
  return real;
}
