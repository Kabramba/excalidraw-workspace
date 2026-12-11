import { describe, expect, it } from 'vitest';
import {
  APP_USER_MODEL_ID,
  createShortcutArgs,
  isSquirrelInstall,
  parseRegDefault,
  PROG_ID,
  registerCommands,
  removeShortcutArgs,
  squirrelEvent,
  squirrelLayout,
  unregisterCommands,
} from './win-integration';

const exe =
  'C:\\Users\\k\\AppData\\Local\\excalidraw_workspace\\app-0.1.0\\excalidraw-workspace.exe';
const layout = squirrelLayout(exe);

describe('Squirrel layout and events', () => {
  it('derives the install root, Update.exe and the version-independent stub', () => {
    expect(layout).toEqual({
      root: 'C:\\Users\\k\\AppData\\Local\\excalidraw_workspace',
      updateExe: 'C:\\Users\\k\\AppData\\Local\\excalidraw_workspace\\Update.exe',
      stubExe: 'C:\\Users\\k\\AppData\\Local\\excalidraw_workspace\\excalidraw-workspace.exe',
      exeName: 'excalidraw-workspace.exe',
    });
    expect(isSquirrelInstall(exe)).toBe(true);
    expect(isSquirrelInstall('C:\\dev\\node_modules\\electron\\dist\\electron.exe')).toBe(false);
    expect(APP_USER_MODEL_ID).toBe('com.squirrel.excalidraw_workspace.excalidraw-workspace');
  });

  it.each([
    [['x', '--squirrel-install', '0.1.0'], 'install'],
    [['x', '--squirrel-updated', '0.2.0'], 'updated'],
    [['x', '--squirrel-uninstall'], 'uninstall'],
    [['x', '--squirrel-obsolete'], 'obsolete'],
    [['x', '--squirrel-firstrun'], 'firstrun'],
    [['x', 'C:\\a.excalidraw'], null],
    [['x'], null],
  ])('%j -> %s', (argv, ev) => {
    expect(squirrelEvent(argv)).toBe(ev);
  });

  it('builds Update.exe shortcut arguments', () => {
    expect(createShortcutArgs(layout, 'Desktop,StartMenu')).toEqual([
      '--createShortcut=excalidraw-workspace.exe',
      '--shortcut-locations=Desktop,StartMenu',
    ]);
    expect(removeShortcutArgs(layout)).toEqual(['--removeShortcut=excalidraw-workspace.exe']);
  });
});

describe('file association', () => {
  const cmds = registerCommands(layout);
  const find = (key: string, name: string | null) =>
    cmds.find(
      (c) => c[1] === key && (name === null ? c.includes('/ve') : c[c.indexOf('/v') + 1] === name),
    );

  it('registers the ProgID per-user, opening through the stub', () => {
    const stub = '"C:\\Users\\k\\AppData\\Local\\excalidraw_workspace\\excalidraw-workspace.exe"';
    expect(
      cmds.every((c) => c[0] === 'add' && c.at(-1) === '/f' && c[1]!.startsWith('HKCU\\')),
    ).toBe(true);
    expect(find(`HKCU\\Software\\Classes\\${PROG_ID}\\shell\\open\\command`, null)).toContain(
      `${stub} "%1"`,
    );
    expect(find(`HKCU\\Software\\Classes\\${PROG_ID}\\DefaultIcon`, null)).toContain(`${stub},0`);
    expect(find('HKCU\\Software\\Classes\\.excalidraw', null)).toContain(PROG_ID);
    expect(find('HKCU\\Software\\Classes\\.excalidraw', 'Content Type')).toContain(
      'application/vnd.excalidraw+json',
    );
    expect(find('HKCU\\Software\\Classes\\.excalidraw\\OpenWithProgids', PROG_ID)).toBeDefined();
    expect(
      find(
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\excalidraw_workspace',
        'DisplayIcon',
      ),
    ).toContain(`${stub},0`);
  });

  it('unregisters only our own keys', () => {
    const un = unregisterCommands(layout);
    expect(un.every((c) => c[0] === 'delete' && c.at(-1) === '/f')).toBe(true);
    expect(un.map((c) => c[1])).toEqual([
      `HKCU\\Software\\Classes\\${PROG_ID}`,
      'HKCU\\Software\\Classes\\.excalidraw\\OpenWithProgids',
      'HKCU\\Software\\Classes\\Applications\\excalidraw-workspace.exe',
    ]);
  });

  it('parses reg query output', () => {
    const out = `\r\nHKEY_CURRENT_USER\\Software\\Classes\\.excalidraw\r\n    (Default)    REG_SZ    ${PROG_ID}\r\n\r\n`;
    expect(parseRegDefault(out)).toBe(PROG_ID);
    expect(
      parseRegDefault('ERROR: The system was unable to find the specified registry key'),
    ).toBeNull();
  });
});
