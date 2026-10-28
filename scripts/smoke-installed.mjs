// Smoke test for the INSTALLED package: launches /usr/bin/excalidraw-workspace
// with a fixture, attaches over CDP (works with the production fuses) and checks
// the window, the tab, fonts and the page sandbox. (Offline behaviour is proven
// by the e2e suite; Chromium records no resource timings for app:// URLs.)
// Usage: node scripts/smoke-installed.mjs <fixture.excalidraw> <screenshot.png> [extra switches...]
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [fixture, shot, ...extra] = process.argv.slice(2);
const port = 9300 + Math.floor(Math.random() * 500);
const home = mkdtempSync(path.join(os.tmpdir(), 'exw-smoke-'));
const env = {
  ...process.env,
  HOME: home,
  XDG_CONFIG_HOME: `${home}/.config`,
  XDG_DATA_HOME: `${home}/.local/share`,
};
delete env.EXW_TEST;
const child = spawn(
  '/usr/bin/excalidraw-workspace',
  [`--remote-debugging-port=${port}`, ...extra, fixture],
  {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
const exited = new Promise((r) => child.once('exit', (code, sig) => r({ code, sig })));

const fail = (msg) => {
  console.error(`SMOKE FAIL: ${msg}\n--- app output ---\n${log.slice(-3000)}`);
  child.kill('SIGKILL');
  process.exit(1);
};

let browser;
for (let i = 0; i < 60 && !browser; i++) {
  await new Promise((r) => setTimeout(r, 500));
  if (child.exitCode !== null) fail(`app exited early (code ${child.exitCode})`);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
}
if (!browser) fail('could not attach over CDP');
const page =
  browser
    .contexts()[0]
    ?.pages()
    .find((p) => p.url().startsWith('app://')) ?? fail('no app page');
await page.waitForSelector('.tab', { timeout: 30_000 });
await page.waitForSelector('.editor-host.active canvas.excalidraw__canvas', { timeout: 30_000 });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(1500);
const info = await page.evaluate(() => ({
  url: location.href,
  tabs: [...document.querySelectorAll('.tab .tab-title')].map((e) => e.textContent),
  title: document.title,
  fonts: [...document.fonts]
    .filter((f) => f.status === 'loaded')
    .map((f) => f.family.replace(/"/g, '')),
  sandboxed: typeof process === 'undefined' && typeof require === 'undefined',
}));
await page.screenshot({ path: shot });

let wmClass = '';
try {
  const wid = execFileSync('xdotool', [
    'search',
    '--pid',
    String(child.pid),
    '--name',
    'Excalidraw Workspace',
  ])
    .toString()
    .trim()
    .split('\n')[0];
  wmClass = execFileSync('xprop', ['-id', wid, 'WM_CLASS']).toString().trim();
} catch {
  wmClass = '(xdotool/xprop unavailable)';
}

const expectedTab = path.basename(fixture);
if (info.url !== 'app://excalidraw-workspace/index.html') fail(`unexpected url ${info.url}`);
if (!info.tabs.includes(expectedTab)) fail(`tab ${expectedTab} not open: ${info.tabs}`);
if (!info.fonts.includes('Excalifont')) fail(`Excalifont not loaded: ${info.fonts}`);
if (!info.sandboxed) fail('Node globals visible in the page');

await browser.close().catch(() => undefined);
child.kill('SIGTERM');
const res = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 10_000))]);
if (!res) fail('app did not exit within 10 s of SIGTERM');
console.log(
  JSON.stringify({
    ok: true,
    tabs: info.tabs,
    title: info.title,
    fonts: info.fonts.length,
    wmClass,
    exit: res,
  }),
);
