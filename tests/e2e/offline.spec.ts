import { test, expect } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  appEnv,
  electronArgs,
  fixture,
  launchApp,
  makeProfile,
  removeProfile,
  repoRoot,
} from './helpers/launch';
import { invokeIpc, waitActiveReady } from './helpers/ui';
import { recordingProxy } from './helpers/proxy';

const EXPECTED_FAMILIES = [
  'Virgil',
  'Excalifont',
  'Cascadia',
  'Nunito',
  'Lilita One',
  'Comic Shanns',
  'Liberation Sans',
];

test('fonts render from bundled assets with every network request blocked', async () => {
  const profile = makeProfile();
  const fonts = fixture(profile, 'fonts.excalidraw');
  const L = await launchApp({ profile, args: [fonts] });
  const { page } = L;
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await waitActiveReady(page);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  const loaded = await page.evaluate(() => (window as any).__exw.probes.loadedFonts());
  const families = new Set(
    loaded.filter((f: any) => f.status === 'loaded').map((f: any) => f.family),
  );
  for (const f of EXPECTED_FAMILIES) expect(families, `font ${f}`).toContain(f);
  // Exporting an SVG subsets and embeds fonts (worker + wasm) - still offline.
  const svg = await page.evaluate(async () => {
    const w = window as any;
    return w.__exw.probes.exportSvg(w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId).api);
  });
  expect(svg.fontFaces).toBeGreaterThanOrEqual(EXPECTED_FAMILIES.length);
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/fonts-offline.png') });
  // Nothing tried to leave the machine, and nothing violated the CSP.
  expect(existsSync(profile.netlog) ? readFileSync(profile.netlog, 'utf8') : '').toBe('');
  expect(requests.filter((u) => !/^(app|data|blob):/.test(u))).toEqual([]);
  expect(await page.evaluate(() => (window as any).__exw.probes.cspViolations())).toEqual([]);
  await L.app.close();
  removeProfile(profile);
});

test('no connection attempts at all, including from the browser process', async () => {
  const proxy = await recordingProxy();
  const profile = makeProfile();
  const fonts = fixture(profile, 'fonts.excalidraw');
  const L = await launchApp({
    profile,
    args: [`--proxy-server=${proxy.url}`, '--proxy-bypass-list=<-loopback>', fonts],
  });
  await waitActiveReady(L.page);
  await L.page.evaluate(() => document.fonts.ready);
  // Exercise export, a new tab, typing in a text element and the library.
  await L.page.evaluate(async () => {
    const w = window as any;
    await w.__exw.probes.exportSvg(w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId).api);
  });
  await L.page.keyboard.press('t');
  await L.page.mouse.click(700, 700);
  await L.page.keyboard.type('spellcheck me pls');
  await L.page.keyboard.press('Escape');
  // Give background services (spellcheck, component updater, ...) time to try.
  await L.page.waitForTimeout(8000);
  await L.app.close();
  await proxy.close();
  expect(proxy.attempts).toEqual([]);
  removeProfile(profile);
});

test('runs with no network at all (network namespace)', async () => {
  const probe = spawnSync('unshare', ['-n', 'true']);
  test.skip(probe.status !== 0, 'unshare -n not permitted here');
  const profile = makeProfile();
  const fonts = fixture(profile, 'fonts.excalidraw');
  const report = path.join(profile.root, 'report.json');
  const electronBin = require('electron') as unknown as string;
  execFileSync('unshare', ['-n', '--', electronBin, ...electronArgs([fonts])], {
    cwd: profile.docs,
    env: appEnv(profile, { EXW_TEST_REPORT: report }),
    timeout: 60_000,
    stdio: 'ignore',
  });
  const r = JSON.parse(readFileSync(report, 'utf8'));
  expect(r.error).toBeUndefined();
  expect(r.tabs).toEqual([{ title: 'fonts.excalidraw', status: 'clean' }]);
  expect(r.elements).toBe(8);
  const families = new Set(
    r.fonts.filter((f: any) => f.status === 'loaded').map((f: any) => f.family),
  );
  for (const f of EXPECTED_FAMILIES) expect(families, `font ${f}`).toContain(f);
  expect(r.svg.fontFaces).toBeGreaterThanOrEqual(EXPECTED_FAMILIES.length);
  expect(r.csp).toEqual([]);
  removeProfile(profile);
});

test('security boundaries hold', async () => {
  const profile = makeProfile();
  const L = await launchApp({ profile });
  const { page } = L;
  await waitActiveReady(page);
  // No Node in the page, and only the narrow bridge.
  expect(await page.evaluate(() => typeof (window as any).require)).toBe('undefined');
  expect(await page.evaluate(() => typeof (window as any).process)).toBe('undefined');
  expect(await page.evaluate(() => Object.keys((window as any).exw).sort())).toEqual([
    'getPathForFile',
    'invoke',
    'on',
  ]);
  // Remote fetches fail; window.open is denied; navigation away is blocked.
  expect(
    await page.evaluate(() =>
      fetch('https://example.com').then(
        () => 'ok',
        () => 'blocked',
      ),
    ),
  ).toBe('blocked');
  expect(await page.evaluate(() => window.open('https://example.com') === null)).toBe(true);
  // Inline scripts are refused by the CSP.
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__inlineRan = true';
    document.body.appendChild(s);
  });
  expect(await page.evaluate(() => (window as any).__inlineRan)).toBeUndefined();
  // IPC validation: bad paths, unknown keys, unknown channels.
  const r = await invokeIpc<any[]>(page, 'docs:openPaths', { paths: ['/etc/passwd'] });
  expect(r[0].status).toBe('rejected');
  await expect(
    invokeIpc(page, 'docs:openPaths', { paths: ['/x.excalidraw'], extra: 1 }),
  ).rejects.toThrow(/invalid payload/);
  await expect(invokeIpc(page, 'docs:reload', { docId: '../../etc' })).rejects.toThrow(
    /invalid payload/,
  );
  await expect(invokeIpc(page, 'fs:readFile', { path: '/etc/passwd' })).rejects.toThrow(
    /unknown channel/,
  );
  await expect(
    invokeIpc(page, 'backups:read', {
      docId: `d_${'0'.repeat(32)}`,
      snapshotId: '../../../etc/passwd',
    }),
  ).rejects.toThrow(/invalid payload/);
  // The app protocol refuses path traversal.
  expect(
    await page.evaluate(() =>
      fetch('app://excalidraw-workspace/../../../../etc/passwd').then((x) => x.status),
    ),
  ).not.toBe(200);
  // Web-only chrome is gone.
  await page.locator('.editor-host.active [data-testid="main-menu-trigger"]').click();
  const menuText = await page.locator('.editor-host.active .dropdown-menu').innerText();
  expect(menuText).not.toMatch(/Excalidraw\+|Sign up|Live collaboration|GitHub|Discord|Follow us/i);
  expect(menuText).toMatch(/Open…/);
  await page.keyboard.press('Escape');
  const shareButtons = await page
    .locator('.editor-host.active')
    .getByText(/Share|Live collaboration/i)
    .count();
  expect(shareButtons).toBe(0);
  // Navigating away is blocked (checked from main, since the page may start a navigation).
  await page.evaluate(() => setTimeout(() => (location.href = 'https://example.com'), 0));
  await page.waitForTimeout(800);
  const url = await L.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.webContents.getURL(),
  );
  expect(url).toBe('app://excalidraw-workspace/index.html');
  await L.app.close();
  removeProfile(profile);
});

test('Mermaid to Excalidraw works offline under the CSP', async () => {
  const profile = makeProfile();
  const L = await launchApp({ profile });
  const { page } = L;
  await waitActiveReady(page);
  await page.locator('.editor-host.active .App-toolbar__extra-tools-trigger').click();
  await page.getByText('Mermaid to Excalidraw').click();
  await expect(page.getByText('Mermaid Syntax')).toBeVisible();
  await page.getByRole('button', { name: /Insert/ }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const w = window as any;
        return w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId).api.getSceneElements()
          .length;
      }),
    )
    .toBeGreaterThan(5);
  expect(await page.evaluate(() => (window as any).__exw.probes.cspViolations())).toEqual([]);
  expect(existsSync(profile.netlog) ? readFileSync(profile.netlog, 'utf8') : '').toBe('');
  await L.app.close();
  removeProfile(profile);
});
