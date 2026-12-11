import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Picks drawing files out of a command line: skips argv[0], switches (Chromium,
 * Playwright and Squirrel add their own) and anything that is not a drawing;
 * resolves relative paths against the launching process's cwd.
 */
export function fileArgs(
  argv: readonly string[],
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return argv
    .slice(1)
    .filter((a) => !a.startsWith('-'))
    .filter((a) => /\.(excalidraw|json)$/i.test(a))
    .map((a) => {
      if (!/^file:\/\//i.test(a)) return a;
      try {
        return fileURLToPath(a, { windows: platform === 'win32' });
      } catch {
        return '';
      }
    })
    .filter(Boolean)
    .map((a) => p.resolve(cwd, a));
}
