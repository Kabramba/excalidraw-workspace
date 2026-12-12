import { app } from 'electron';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  APP_USER_MODEL_ID,
  createShortcutArgs,
  extensionKey,
  isSquirrelInstall,
  parseRegDefault,
  PROG_ID,
  registerCommands,
  removeShortcutArgs,
  squirrelEvent,
  squirrelLayout,
  unregisterCommands,
} from '../core/win-integration';

const REG = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');

function run(cmd: string, args: string[]): { ok: boolean; stdout: string } {
  const r = spawnSync(cmd, args, { windowsHide: true, encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0)
    console.warn(`[squirrel] ${path.basename(cmd)} ${args.join(' ')} -> ${r.status}`);
  return { ok: r.status === 0, stdout: r.stdout ?? '' };
}

function register(execPath: string): void {
  for (const args of registerCommands(squirrelLayout(execPath))) run(REG, args);
}

function unregister(execPath: string): void {
  const layout = squirrelLayout(execPath);
  for (const args of unregisterCommands(layout)) run(REG, args);
  const current = parseRegDefault(run(REG, ['query', extensionKey, '/ve']).stdout);
  if (current === PROG_ID) {
    // The extension still points at us, so the values we wrote next to it are
    // ours too. (OpenWithProgids may hold other apps' entries: left alone.)
    run(REG, ['delete', extensionKey, '/ve', '/f']);
    run(REG, ['delete', extensionKey, '/v', 'Content Type', '/f']);
    run(REG, ['delete', extensionKey, '/v', 'PerceivedType', '/f']);
  }
}

/**
 * Handles Squirrel.Windows lifecycle events (--squirrel-install etc.), which
 * run the app briefly with a 15 s budget. Returns true when the process must
 * exit instead of starting the UI. Also sets the AppUserModelID so taskbar
 * pinning matches the Squirrel shortcuts.
 */
export function handleSquirrelEvent(): boolean {
  if (process.platform !== 'win32') return false;
  // The portable ZIP is not a Squirrel install: --squirrel-* flags passed to it
  // must not touch shortcuts, Update.exe or another install's association.
  if (!isSquirrelInstall(process.execPath)) return false;
  app.setAppUserModelId(APP_USER_MODEL_ID);
  const event = squirrelEvent(process.argv);
  if (!event) return false;
  const layout = squirrelLayout(process.execPath);
  switch (event) {
    case 'install':
      run(layout.updateExe, createShortcutArgs(layout, 'Desktop,StartMenu'));
      register(process.execPath);
      break;
    case 'updated':
      // Re-point the association at the stub and keep only the Start Menu
      // shortcut (re-creating a desktop icon the user deleted is rude).
      run(layout.updateExe, createShortcutArgs(layout, 'StartMenu'));
      register(process.execPath);
      break;
    case 'uninstall':
      run(layout.updateExe, removeShortcutArgs(layout));
      unregister(process.execPath);
      break;
    case 'obsolete':
      break;
    case 'firstrun':
      // Squirrel writes its Programs-and-Features entry after the install hook;
      // set our icon on it now. Then start normally.
      register(process.execPath);
      return false;
  }
  app.exit(0);
  return true;
}
