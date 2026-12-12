import { app, nativeTheme, session } from 'electron';
import path from 'node:path';
import { resolveAppDirs } from './core/paths';
import { matchShortcut } from './core/shortcuts';
import { installAppProtocol, registerSchemePrivileges } from './app/protocol';
import { hardenSession, installGlobalHardening } from './app/security';
import { createMainWindow, rendererRoot } from './app/window';
import { AppController, fileArgs } from './app/controller';
import { buildMenu } from './app/menu';
import { installQuitHandling } from './app/quit';
import { registerIpc } from './ipc/router';
import { installTestReport } from './app/test-report';
import { handleSquirrelEvent } from './app/squirrel';

const devServerUrl: string | undefined = MAIN_WINDOW_VITE_DEV_SERVER_URL || undefined;
const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
const isTest = process.env.EXW_TEST === '1';

const dirs = resolveAppDirs();
// userData must be set before the single-instance lock (the lock lives there).
app.setPath('userData', dirs.config);
app.setName('excalidraw-workspace');

if (handleSquirrelEvent()) {
  // Windows installer lifecycle hook (shortcuts, file association); exiting.
} else if (!app.requestSingleInstanceLock()) {
  // Another instance owns this profile; it receives our argv via 'second-instance'.
  app.exit(0);
} else {
  start();
}

function start(): void {
  // `--no-sandbox` is only used by the e2e harness when running as root;
  // enableSandbox() would otherwise override it and crash child processes.
  if (!app.commandLine.hasSwitch('no-sandbox')) app.enableSandbox();
  registerSchemePrivileges();
  installGlobalHardening(devOrigin);

  const controller = new AppController(dirs, isTest);
  const quit = installQuitHandling(controller);

  app.on('second-instance', (_event, argv, workingDirectory) => {
    const files = fileArgs(argv, workingDirectory);
    if (files.length) void controller.openFromOutside(files);
    else controller.focusWindow();
  });

  app.whenReady().then(async () => {
    hardenSession(session.defaultSession, {
      devOrigin,
      // Test hook: only honoured with EXW_TEST=1, like EXW_TEST_REPORT.
      netLogPath: isTest ? process.env.EXW_TEST_NETLOG : undefined,
    });
    installAppProtocol(session.defaultSession, rendererRoot(__dirname));
    await controller.init(process.argv, process.cwd());
    registerIpc(controller.handlers(), devOrigin);
    controller.onMenuStateChanged = () => buildMenu(controller);
    buildMenu(controller);
    nativeTheme.on('updated', () => controller.broadcastTheme());

    const geometry = controller.startSession?.window;
    const win = createMainWindow({
      preloadPath: path.join(__dirname, 'preload.cjs'),
      devServerUrl,
      ...(geometry?.bounds ? { bounds: geometry.bounds } : {}),
      maximized: !!geometry?.maximized,
    });
    controller.win = win;
    quit.attachWindow(win);
    if (isTest && process.env.EXW_TEST_REPORT) installTestReport(win, process.env.EXW_TEST_REPORT);
    win.webContents.on('before-input-event', (event, input) => {
      const hit = matchShortcut(input);
      if (!hit) return;
      event.preventDefault();
      controller.send('menu:command', hit);
    });
    win.on('closed', () => {
      controller.win = null;
    });
  });

  app.on('window-all-closed', () => app.quit());
}
