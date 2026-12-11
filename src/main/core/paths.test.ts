import { describe, expect, it } from 'vitest';
import { resolveAppDirs } from './paths';

describe('resolveAppDirs', () => {
  it('follows XDG defaults on Linux', () => {
    const d = resolveAppDirs({}, '/home/k', 'linux');
    expect(d.config).toBe('/home/k/.config/excalidraw-workspace');
    expect(d.data).toBe('/home/k/.local/share/excalidraw-workspace');
    expect(d.history).toBe('/home/k/.local/share/excalidraw-workspace/history');
  });

  it('honours absolute XDG variables and ignores relative ones', () => {
    const d = resolveAppDirs({ XDG_CONFIG_HOME: '/c', XDG_DATA_HOME: 'rel' }, '/home/k', 'linux');
    expect(d.config).toBe('/c/excalidraw-workspace');
    expect(d.data).toBe('/home/k/.local/share/excalidraw-workspace');
  });

  it('uses APPDATA for settings and LOCALAPPDATA for data on Windows', () => {
    const env = {
      APPDATA: 'C:\\Users\\k\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\k\\AppData\\Local',
    };
    const d = resolveAppDirs(env, 'C:\\Users\\k', 'win32');
    expect(d.config).toBe('C:\\Users\\k\\AppData\\Roaming\\excalidraw-workspace');
    expect(d.data).toBe('C:\\Users\\k\\AppData\\Local\\excalidraw-workspace');
    expect(d.recovery).toBe('C:\\Users\\k\\AppData\\Local\\excalidraw-workspace\\recovery');
  });

  it('falls back to the profile folder on Windows and lets XDG variables win (tests)', () => {
    expect(resolveAppDirs({}, 'C:\\Users\\k', 'win32').config).toBe(
      'C:\\Users\\k\\AppData\\Roaming\\excalidraw-workspace',
    );
    const d = resolveAppDirs(
      { XDG_DATA_HOME: 'D:\\t\\data', APPDATA: 'C:\\x' },
      'C:\\Users\\k',
      'win32',
    );
    expect(d.data).toBe('D:\\t\\data\\excalidraw-workspace');
    expect(d.config).toBe('C:\\x\\excalidraw-workspace');
  });
});
