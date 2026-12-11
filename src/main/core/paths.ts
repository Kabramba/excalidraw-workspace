import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const APP_ID = 'excalidraw-workspace';

export interface AppDirs {
  /** Settings, session, recent files (Electron userData). Linux: ~/.config/…, Windows: %APPDATA%\… */
  config: string;
  /** Durable user data. Linux: ~/.local/share/…, Windows: %LOCALAPPDATA%\… */
  data: string;
  history: string;
  recovery: string;
  library: string;
}

/**
 * Resolves the app's directories. Explicit XDG_CONFIG_HOME / XDG_DATA_HOME win on
 * every platform (tests use them); otherwise Linux follows XDG and Windows uses
 * %APPDATA% (roaming settings) and %LOCALAPPDATA% (backups and recovery stay on
 * this machine).
 */
export function resolveAppDirs(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): AppDirs {
  const p = platform === 'win32' ? path.win32 : path.posix;
  // Relative values must be ignored (XDG spec; same rule for the Windows variables).
  const abs = (v: string | undefined) => (v && p.isAbsolute(v) ? v : undefined);
  let configBase = abs(env.XDG_CONFIG_HOME);
  let dataBase = abs(env.XDG_DATA_HOME);
  if (platform === 'win32') {
    configBase ??= abs(env.APPDATA) ?? p.join(home, 'AppData', 'Roaming');
    dataBase ??= abs(env.LOCALAPPDATA) ?? p.join(home, 'AppData', 'Local');
  } else {
    configBase ??= p.join(home, '.config');
    dataBase ??= p.join(home, '.local', 'share');
  }
  const config = p.join(configBase, APP_ID);
  const data = p.join(dataBase, APP_ID);
  return {
    config,
    data,
    history: p.join(data, 'history'),
    recovery: p.join(data, 'recovery'),
    library: p.join(data, 'library'),
  };
}

/** Per-file history directory name: first 16 hex chars of sha256(realpath). */
export function historyKeyForPath(realPath: string): string {
  return createHash('sha256').update(realPath).digest('hex').slice(0, 16);
}
