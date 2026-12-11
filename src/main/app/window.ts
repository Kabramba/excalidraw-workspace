import { app, BrowserWindow, nativeTheme, screen } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { APP_ORIGIN } from '../core/url-policy';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export interface CreateWindowOptions {
  preloadPath: string;
  devServerUrl?: string;
  bounds?: WindowBounds;
  maximized?: boolean;
}

export function createMainWindow(opts: CreateWindowOptions): BrowserWindow {
  let bounds: WindowBounds = opts.bounds ?? { width: 1400, height: 900 };
  // Drop a saved position that is no longer on any connected display.
  if (bounds.x !== undefined && bounds.y !== undefined) {
    const { x, y, width, height } = bounds as Required<WindowBounds>;
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return x < a.x + a.width && x + width > a.x && y < a.y + a.height && y + height > a.y;
    });
    if (!visible) bounds = { width, height };
  }
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: 'Excalidraw Workspace',
    ...(windowIcon() ? { icon: windowIcon() } : {}),
    // Avoid a white flash in dark mode before the renderer paints.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121212' : '#ffffff',
    webPreferences: {
      preload: opts.preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      spellcheck: false,
      // We drive zoom from Excalidraw; Ctrl+= etc. must not zoom the page.
      zoomFactor: 1,
    },
  });
  if (opts.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  // Page-level zoom would fight Excalidraw's own canvas zoom.
  win.webContents.on('zoom-changed', () => win.webContents.setZoomFactor(1));
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);

  if (opts.devServerUrl) {
    void win.loadURL(opts.devServerUrl);
  } else {
    void win.loadURL(`${APP_ORIGIN}/index.html`);
  }
  return win;
}

function windowIcon(): string | undefined {
  const p = app.isPackaged
    ? path.join(process.resourcesPath, '256.png')
    : path.join(app.getAppPath(), 'packaging/icons/png/256.png');
  return existsSync(p) ? p : undefined;
}

export function rendererRoot(mainDir: string): string {
  return path.join(mainDir, `../renderer/${MAIN_WINDOW_VITE_NAME}`);
}
