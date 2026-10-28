import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const APP_ID = 'excalidraw-workspace';

export interface AppDirs {
  /** ~/.config/excalidraw-workspace — Electron userData, prefs, session. */
  config: string;
  /** ~/.local/share/excalidraw-workspace — durable user data. */
  data: string;
  history: string;
  recovery: string;
  library: string;
}

/** Resolves XDG base directories (honours XDG_CONFIG_HOME / XDG_DATA_HOME). */
export function resolveAppDirs(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): AppDirs {
  const xdg = (name: string, fallback: string): string => {
    const v = env[name];
    // The XDG spec says relative values must be ignored.
    return v && path.isAbsolute(v) ? v : path.join(home, fallback);
  };
  const config = path.join(xdg('XDG_CONFIG_HOME', '.config'), APP_ID);
  const data = path.join(xdg('XDG_DATA_HOME', '.local/share'), APP_ID);
  return {
    config,
    data,
    history: path.join(data, 'history'),
    recovery: path.join(data, 'recovery'),
    library: path.join(data, 'library'),
  };
}

/** Per-file history directory name: first 16 hex chars of sha256(realpath). */
export function historyKeyForPath(realPath: string): string {
  return createHash('sha256').update(realPath).digest('hex').slice(0, 16);
}
