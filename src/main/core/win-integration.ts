import path from 'node:path';

// Windows install integration for the Squirrel build: file association for
// .excalidraw, the Programs-and-Features icon and Start Menu shortcuts. Pure
// functions that produce the reg.exe / Update.exe invocations, so they can be
// unit-tested on any platform; src/main/app/squirrel.ts executes them.

const w = path.win32;

/** Squirrel package id (no dashes: Squirrel parses "<id>-<version>-full.nupkg"). */
export const SQUIRREL_ID = 'excalidraw_workspace';
export const PROG_ID = 'ExcalidrawWorkspace.Drawing';
export const EXTENSION = '.excalidraw';
export const MIME_TYPE = 'application/vnd.excalidraw+json';
/** Squirrel shortcuts carry this AppUserModelID; the app must use the same one. */
export const APP_USER_MODEL_ID = `com.squirrel.${SQUIRREL_ID}.excalidraw-workspace`;

const CLASSES = 'HKCU\\Software\\Classes';
const UNINSTALL_KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${SQUIRREL_ID}`;

export type SquirrelEvent = 'install' | 'updated' | 'uninstall' | 'obsolete' | 'firstrun';

export function squirrelEvent(argv: readonly string[]): SquirrelEvent | null {
  const m = /^--squirrel-(install|updated|uninstall|obsolete|firstrun)$/.exec(argv[1] ?? '');
  return m ? (m[1] as SquirrelEvent) : null;
}

export interface SquirrelLayout {
  /** %LOCALAPPDATA%\excalidraw_workspace */
  root: string;
  /** <root>\Update.exe — Squirrel's updater, also manages shortcuts. */
  updateExe: string;
  /** <root>\excalidraw-workspace.exe — stub that always starts the newest app-x.y.z. */
  stubExe: string;
  exeName: string;
}

/** execPath is <root>\app-<version>\excalidraw-workspace.exe in a Squirrel install. */
export function squirrelLayout(execPath: string): SquirrelLayout {
  const root = w.dirname(w.dirname(execPath));
  const exeName = w.basename(execPath);
  return {
    root,
    updateExe: w.join(root, 'Update.exe'),
    stubExe: w.join(root, exeName),
    exeName,
  };
}

export function isSquirrelInstall(execPath: string): boolean {
  return /^app-\d+\.\d+\.\d+/.test(w.basename(w.dirname(execPath)));
}

export function createShortcutArgs(layout: SquirrelLayout, locations: string): string[] {
  return [`--createShortcut=${layout.exeName}`, `--shortcut-locations=${locations}`];
}

export function removeShortcutArgs(layout: SquirrelLayout): string[] {
  return [`--removeShortcut=${layout.exeName}`];
}

const regAdd = (key: string, name: string | null, value: string, type = 'REG_SZ') => [
  'add',
  key,
  ...(name === null ? ['/ve'] : ['/v', name]),
  '/t',
  type,
  '/d',
  value,
  '/f',
];

/**
 * Per-user (HKCU) registration: .excalidraw -> our ProgID, opening with the
 * Squirrel stub so the association survives updates. Windows only lets the
 * user pick defaults; this makes us the handler when nothing else claims the
 * extension and lists us under "Open with" otherwise.
 */
export function registerCommands(layout: SquirrelLayout): string[][] {
  const exe = layout.stubExe;
  const prog = `${CLASSES}\\${PROG_ID}`;
  const ext = `${CLASSES}\\${EXTENSION}`;
  const appKey = `${CLASSES}\\Applications\\${layout.exeName}`;
  return [
    regAdd(prog, null, 'Excalidraw drawing'),
    regAdd(prog, 'FriendlyTypeName', 'Excalidraw drawing'),
    regAdd(`${prog}\\DefaultIcon`, null, `"${exe}",0`),
    regAdd(`${prog}\\shell\\open\\command`, null, `"${exe}" "%1"`),
    regAdd(ext, null, PROG_ID),
    regAdd(ext, 'Content Type', MIME_TYPE),
    regAdd(ext, 'PerceivedType', 'document'),
    regAdd(`${ext}\\OpenWithProgids`, PROG_ID, ''),
    regAdd(appKey, 'FriendlyAppName', 'Excalidraw Workspace'),
    regAdd(`${appKey}\\shell\\open\\command`, null, `"${exe}" "%1"`),
    regAdd(`${appKey}\\SupportedTypes`, EXTENSION, ''),
    regAdd(UNINSTALL_KEY, 'DisplayIcon', `"${exe}",0`),
  ];
}

/** The .excalidraw default value is only removed if it still points at us. */
export function unregisterCommands(layout: SquirrelLayout): string[][] {
  return [
    ['delete', `${CLASSES}\\${PROG_ID}`, '/f'],
    ['delete', `${CLASSES}\\${EXTENSION}\\OpenWithProgids`, '/v', PROG_ID, '/f'],
    ['delete', `${CLASSES}\\Applications\\${layout.exeName}`, '/f'],
  ];
}

export const extensionKey = `${CLASSES}\\${EXTENSION}`;
export const uninstallKey = UNINSTALL_KEY;

/** Parses `reg query <key> /ve` output and returns the (Default) value, if any. */
export function parseRegDefault(stdout: string): string | null {
  const m = /\(Default\)\s+REG_\w+\s+(.*)$/m.exec(stdout);
  return m ? m[1]!.trim() : null;
}
