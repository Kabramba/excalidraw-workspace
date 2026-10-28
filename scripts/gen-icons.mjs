// Renders packaging/icons/excalidraw-workspace.svg to PNGs (dev-only; output is
// committed so package builds need no rasterizer). Uses a Chromium via Playwright.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packaging/icons');
const svg = readFileSync(path.join(dir, 'excalidraw-workspace.svg'), 'utf8');
const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
const browser = await chromium.launch(
  process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {},
);
const page = await browser.newPage();
mkdirSync(path.join(dir, 'png'), { recursive: true });
for (const s of sizes) {
  await page.setViewportSize({ width: s, height: s });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg.replace('width="256" height="256"', `width="${s}" height="${s}"`)}</body></html>`,
  );
  await page.screenshot({
    path: path.join(dir, 'png', `${s}.png`),
    omitBackground: true,
    clip: { x: 0, y: 0, width: s, height: s },
  });
}
await browser.close();
console.log('icons:', sizes.join(', '));
