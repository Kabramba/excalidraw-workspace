import { app, session } from 'electron';
import path from 'node:path';
import { resolveAppDirs } from './core/paths';
import { PROD_CSP } from './core/url-policy';
import { installAppProtocol, registerSchemePrivileges } from './app/protocol';
import { hardenSession, installGlobalHardening } from './app/security';
import { createMainWindow, rendererRoot } from './app/window';
import { AppController } from './app/controller';
import { installQuitHandling } from './app/quit';
import { registerIpc } from './ipc/router';

const devServerUrl: string | undefined = MAIN_WINDOW_VITE_DEV_SERVER_URL || undefined;
const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;
const isTest = process.env.EXW_TEST === '1';

const dirs = resolveAppDirs();
app.setPath('userData', dirs.config);
// `--no-sandbox` is only used by the e2e harness when running as root;
// enableSandbox() would otherwise override it and crash child processes.
if (!app.commandLine.hasSwitch('no-sandbox')) app.enableSandbox();
registerSchemePrivileges();
installGlobalHardening(devOrigin);

const controller = new AppController(dirs, isTest);
const quit = installQuitHandling(controller);

app.whenReady().then(async () => {
  hardenSession(session.defaultSession, {
    devOrigin,
    netLogPath: process.env.EXW_TEST_NETLOG,
  });
  installAppProtocol(session.defaultSession, rendererRoot(__dirname), PROD_CSP);
  await controller.init(process.argv, process.cwd());
  registerIpc(controller.handlers(), devOrigin);
  const geometry = controller.startSession?.window;
  const win = createMainWindow({
    preloadPath: path.join(__dirname, 'preload.cjs'),
    devServerUrl,
    ...(geometry?.bounds ? { bounds: geometry.bounds } : {}),
    maximized: !!geometry?.maximized,
  });
  controller.win = win;
  quit.attachWindow(win);
  win.on('closed', () => {
    controller.win = null;
  });
});

app.on('window-all-closed', () => app.quit());
