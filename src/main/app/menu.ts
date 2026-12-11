import { app, dialog, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { MenuCommand } from '../../shared/ipc';
import type { ThemePref } from '../../shared/model';
import type { AppController } from './controller';

const WIN = process.platform === 'win32';
const ISSUES_URL = 'https://github.com/Kabramba/excalidraw-workspace/issues';

/** Locations where THIRD_PARTY_NOTICES may live (packaged resources, deb doc dir, repo). */
function noticesPath(): string | null {
  const candidates = [
    path.join(process.resourcesPath ?? '', 'THIRD_PARTY_NOTICES'),
    '/usr/share/doc/excalidraw-workspace/THIRD_PARTY_NOTICES',
    path.join(app.getAppPath(), 'THIRD_PARTY_NOTICES'),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/**
 * Native menu (docs/PLAN.md §11). Items whose shortcuts are handled in
 * before-input-event use registerAccelerator: false so they show the key
 * without handling it twice.
 */
export function buildMenu(c: AppController): void {
  const cmd =
    (command: MenuCommand, arg?: number): MenuItemConstructorOptions['click'] =>
    () =>
      c.send('menu:command', { command, ...(arg !== undefined ? { arg } : {}) });
  const shown = (accelerator: string) => ({ accelerator, registerAccelerator: false });

  /** Edit commands Excalidraw handles itself: replay the keystroke into the canvas. */
  const replayKey = (keyCode: string, modifiers: Array<'control' | 'shift'>) => () => {
    const wc = c.win?.webContents;
    if (!wc) return;
    c.send('menu:command', { command: 'focusEditor' });
    setTimeout(() => {
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    }, 50);
  };

  const recent = c.recent.list();
  const theme = c.prefs.get().theme;
  const setTheme = (t: ThemePref) => () => void c.setTheme(t);

  const template: MenuItemConstructorOptions[] = [
    {
      label: '&File',
      submenu: [
        { label: 'New Tab', ...shown('CmdOrCtrl+N'), click: cmd('new') },
        { label: 'Open…', ...shown('CmdOrCtrl+O'), click: cmd('open') },
        {
          label: 'Open Recent',
          submenu: recent.length
            ? [
                ...recent.map(
                  (p): MenuItemConstructorOptions => ({
                    label: `${path.basename(p)}  —  ${path.dirname(p)}`,
                    click: () => void c.openFromOutside([p]),
                  }),
                ),
                { type: 'separator' },
                { label: 'Clear Recent', click: () => void c.clearRecent() },
              ]
            : [{ label: 'No recent files', enabled: false }],
        },
        { type: 'separator' },
        { label: 'Save', ...shown('CmdOrCtrl+S'), click: cmd('save') },
        { label: 'Save As…', ...shown('CmdOrCtrl+Shift+S'), click: cmd('saveAs') },
        { label: 'Save a Copy…', click: cmd('saveCopy') },
        { label: 'Restore Previous Version…', click: cmd('restoreVersion') },
        {
          label: 'Export Image…',
          ...shown('CmdOrCtrl+Shift+E'),
          click: replayKey('E', ['control', 'shift']),
        },
        { type: 'separator' },
        { label: WIN ? 'Show in Explorer' : 'Show in File Manager', click: cmd('reveal') },
        { type: 'separator' },
        { label: 'Close Tab', ...shown('CmdOrCtrl+W'), click: cmd('close') },
        // Windows convention: "Exit", closed with Alt+F4 rather than Ctrl+Q.
        WIN
          ? { role: 'quit', label: 'Exit' }
          : { role: 'quit', label: 'Quit', accelerator: 'CmdOrCtrl+Q' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { label: 'Undo', ...shown('CmdOrCtrl+Z'), click: replayKey('Z', ['control']) },
        {
          label: 'Redo',
          ...shown('CmdOrCtrl+Shift+Z'),
          click: replayKey('Z', ['control', 'shift']),
        },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { label: 'Select All', ...shown('CmdOrCtrl+A'), click: replayKey('A', ['control']) },
      ],
    },
    {
      label: '&View',
      submenu: [
        { label: 'Next Tab', ...shown('Ctrl+Tab'), click: cmd('nextTab') },
        { label: 'Previous Tab', ...shown('Ctrl+Shift+Tab'), click: cmd('prevTab') },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map(
          (n): MenuItemConstructorOptions => ({
            label: `Tab ${n}`,
            ...shown(`CmdOrCtrl+${n}`),
            click: cmd('gotoTab', n - 1),
            visible: n <= 3,
          }),
        ),
        { label: 'Last Tab', ...shown('CmdOrCtrl+9'), click: cmd('lastTab') },
        { type: 'separator' },
        { label: 'Zoom In', ...shown('CmdOrCtrl+='), click: replayKey('=', ['control']) },
        { label: 'Zoom Out', ...shown('CmdOrCtrl+-'), click: replayKey('-', ['control']) },
        { label: 'Reset Zoom', ...shown('CmdOrCtrl+0'), click: replayKey('0', ['control']) },
        { type: 'separator' },
        {
          label: 'Theme',
          submenu: [
            {
              label: 'Follow System',
              type: 'radio',
              checked: theme === 'system',
              click: setTheme('system'),
            },
            { label: 'Light', type: 'radio', checked: theme === 'light', click: setTheme('light') },
            { label: 'Dark', type: 'radio', checked: theme === 'dark', click: setTheme('dark') },
          ],
        },
        { role: 'togglefullscreen' },
        ...(app.isPackaged && !c.isTest
          ? []
          : [{ role: 'toggleDevTools' } as MenuItemConstructorOptions]),
      ],
    },
    {
      label: '&Help',
      submenu: [
        {
          label: 'About Excalidraw Workspace',
          click: () => {
            const opts = {
              type: 'info' as const,
              title: 'About',
              message: `Excalidraw Workspace ${app.getVersion()}`,
              detail: [
                `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}`,
                'Editor: @excalidraw/excalidraw 0.18.1 (MIT)',
                `Data: ${c.dirs.data}`,
                `Settings: ${c.dirs.config}`,
              ].join('\n'),
            };
            void (c.win ? dialog.showMessageBox(c.win, opts) : dialog.showMessageBox(opts));
          },
        },
        { label: 'Open Backups Folder', click: () => void shell.openPath(c.dirs.history) },
        { label: 'Open Data Folder', click: () => void shell.openPath(c.dirs.data) },
        {
          label: 'Third-Party Licenses',
          click: () => {
            const p = noticesPath();
            if (p) void shell.openPath(p);
          },
        },
        { type: 'separator' },
        { label: 'Report an Issue…', click: () => void shell.openExternal(ISSUES_URL) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
