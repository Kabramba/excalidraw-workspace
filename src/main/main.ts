import { app, session } from 'electron';
import path from 'node:path';
import { resolveAppDirs } from './core/paths';
import { installAppProtocol, registerSchemePrivileges } from './app/protocol';
import { hardenSession, installGlobalHardening } from './app/security';
import { PROD_CSP } from './core/url-policy';
import { createMainWindow, rendererRoot } from './app/window';

const devServerUrl: string | undefined = MAIN_WINDOW_VITE_DEV_SERVER_URL || undefined;
const devOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined;

const dirs = resolveAppDirs();
app.setPath('userData', dirs.config);
// `--no-sandbox` is only used by the e2e harness when running as root;
// enableSandbox() would otherwise override it and crash child processes.
if (!app.commandLine.hasSwitch('no-sandbox')) app.enableSandbox();
registerSchemePrivileges();
installGlobalHardening(devOrigin);

app.whenReady().then(() => {
  hardenSession(session.defaultSession, {
    devOrigin,
    netLogPath: process.env.EXW_TEST_NETLOG,
  });
  installAppProtocol(session.defaultSession, rendererRoot(__dirname), PROD_CSP);
  createMainWindow({
    preloadPath: path.join(__dirname, 'preload.cjs'),
    devServerUrl,
  });
});

app.on('window-all-closed', () => app.quit());
