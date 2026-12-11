import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  appEnv,
  electronArgs,
  fixture,
  fixturesDir,
  launchApp,
  makeProfile,
  removeProfile,
  repoRoot,
} from './helpers/launch';
import { liveCount } from './helpers/files';
import {
  activeTab,
  drawEdit,
  elementCount,
  tabs,
  tabTitles,
  waitActiveReady,
  xkey,
} from './helpers/ui';

test('a second launch with a file opens it in the running instance', async () => {
  const profile = makeProfile();
  const a = fixture(profile, 'basic.excalidraw');
  const b = fixture(profile, 'many.excalidraw');
  const L = await launchApp({ profile, args: [a] });
  await waitActiveReady(L.page);
  // Launch a plain second process (not via Playwright: it exits immediately).
  const { spawn } = await import('node:child_process');
  const electronBin = require('electron') as unknown as string;
  const second = spawn(electronBin, electronArgs([path.basename(b)]), {
    cwd: profile.docs,
    env: appEnv(profile),
  });
  const code = await new Promise<number | null>((r) => second.once('exit', r));
  expect(code).toBe(0);
  await expect
    .poll(() => tabTitles(L.page), { timeout: 10_000 })
    .toEqual(['basic.excalidraw', 'many.excalidraw']);
  expect((await activeTab(L.page)).title).toBe('many.excalidraw');
  await L.app.close();
  removeProfile(profile);
});

test('keyboard shortcuts are handled by the app, whatever has focus', async () => {
  const profile = makeProfile();
  const files = ['basic.excalidraw', 'many.excalidraw', 'unknown-fields.excalidraw'].map((f) =>
    fixture(profile, f),
  );
  const L = await launchApp({ profile, args: files });
  const { page } = L;
  await waitActiveReady(page);
  const title = async () => (await activeTab(page)).title;
  await xkey(L.app, 'ctrl+1');
  await expect.poll(title).toBe('basic.excalidraw');
  await xkey(L.app, 'ctrl+Tab');
  await expect.poll(title).toBe('many.excalidraw');
  await xkey(L.app, 'ctrl+shift+Tab');
  await expect.poll(title).toBe('basic.excalidraw');
  await xkey(L.app, 'ctrl+9');
  await expect.poll(title).toBe('unknown-fields.excalidraw');
  await xkey(L.app, 'ctrl+Prior');
  await expect.poll(title).toBe('many.excalidraw');
  await xkey(L.app, 'ctrl+n');
  await expect.poll(title).toBe('Untitled 1');
  await xkey(L.app, 'ctrl+t');
  await expect.poll(title).toBe('Untitled 2');
  await xkey(L.app, 'ctrl+w');
  await expect.poll(() => tabs(page).then((t) => t.length)).toBe(4);

  // Ctrl+S saves immediately; Excalidraw never sees it.
  await xkey(L.app, 'ctrl+1');
  await waitActiveReady(page);
  await drawEdit(page, 800, 600);
  await xkey(L.app, 'ctrl+s');
  await expect.poll(() => liveCount(files[0]!), { timeout: 1000 }).toBe(5);

  // Ctrl+Z still belongs to Excalidraw.
  await xkey(L.app, 'ctrl+z');
  await expect.poll(() => elementCount(page)).toBe(4);

  // Window title tracks the active tab and dirty state.
  await expect.poll(() => page.title()).toMatch(/basic\.excalidraw — Excalidraw Workspace/);
  await L.app.close();
  removeProfile(profile);
});

test('native menu has File/Edit/View/Help and recent files', async () => {
  const profile = makeProfile();
  const a = fixture(profile, 'basic.excalidraw');
  const L = await launchApp({ profile, args: [a] });
  await waitActiveReady(L.page);
  const menu = await L.app.evaluate(({ Menu }) => {
    const m = Menu.getApplicationMenu()!;
    const walk = (items: Electron.MenuItem[]): any[] =>
      items.map((i) => ({
        label: i.label,
        accel: i.accelerator,
        sub: i.submenu ? walk(i.submenu.items) : undefined,
      }));
    return walk(m.items);
  });
  expect(menu.map((m: any) => m.label)).toEqual(['&File', '&Edit', '&View', '&Help']);
  const file = menu[0].sub;
  const recent = file.find((i: any) => i.label === 'Open Recent').sub;
  expect(recent[0].label).toContain('basic.excalidraw');
  expect(file.find((i: any) => i.label === 'Save As…').accel).toBe('CmdOrCtrl+Shift+S');
  // Clicking a menu item reaches the renderer.
  await L.app.evaluate(({ Menu }) => {
    const fileMenu = Menu.getApplicationMenu()!.items[0]!.submenu!;
    fileMenu.items.find((i) => i.label === 'New Tab')!.click();
  });
  await expect.poll(async () => (await activeTab(L.page)).title).toBe('Untitled 1');
  // Edit > Undo replays Ctrl+Z into the focused editor.
  await waitActiveReady(L.page);
  await drawEdit(L.page, 500, 400);
  expect(await elementCount(L.page)).toBe(1);
  await L.app.evaluate(({ Menu }) => {
    const edit = Menu.getApplicationMenu()!.items[1]!.submenu!;
    edit.items.find((i) => i.label === 'Undo')!.click();
  });
  await expect.poll(() => elementCount(L.page)).toBe(0);
  await L.app.close();
  removeProfile(profile);
});

test('theme follows the menu choice and persists', async () => {
  const profile = makeProfile();
  let L = await launchApp({ profile });
  await waitActiveReady(L.page);
  await L.app.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()!.items[2]!.submenu!;
    view.items
      .find((i) => i.label === 'Theme')!
      .submenu!.items.find((i) => i.label === 'Dark')!
      .click();
  });
  const editorTheme = () =>
    L.page.evaluate(() => {
      const w = window as any;
      return w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId).api.getAppState().theme;
    });
  await expect.poll(editorTheme).toBe('dark');
  await expect(L.page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await L.page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/dark.png') });
  await L.app.close();
  L = await launchApp({ profile });
  await waitActiveReady(L.page);
  await expect.poll(editorTheme).toBe('dark');
  await L.app.close();
  removeProfile(profile);
});

test('shape library persists across restarts and imports .excalidrawlib', async () => {
  const profile = makeProfile();
  let L = await launchApp({ profile });
  await waitActiveReady(L.page);
  const libFile = path.join(profile.data, 'excalidraw-workspace/library/library.excalidrawlib');
  const lib = readFileSync(path.join(fixturesDir, 'library.excalidrawlib'), 'utf8');
  await L.page.evaluate((content) => (window as any).__exw.ws.importLibrary(content), lib);
  await expect.poll(() => existsSync(libFile), { timeout: 5000 }).toBe(true);
  expect(JSON.parse(readFileSync(libFile, 'utf8')).libraryItems).toHaveLength(1);
  await L.app.close();

  L = await launchApp({ profile });
  await waitActiveReady(L.page);
  const count = await L.page.evaluate(async () => {
    const w = window as any;
    const api = w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId).api;
    const items = await api.updateLibrary({ libraryItems: [], merge: true });
    return items.length;
  });
  expect(count).toBe(1);
  // A second tab sees the same library.
  await xkey(L.app, 'ctrl+n');
  await waitActiveReady(L.page);
  const count2 = await L.page.evaluate(async () => {
    const w = window as any;
    const api = w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId).api;
    await new Promise((r) => setTimeout(r, 300));
    return (await api.updateLibrary({ libraryItems: [], merge: true })).length;
  });
  expect(count2).toBe(1);
  await L.app.close();
  removeProfile(profile);
});
