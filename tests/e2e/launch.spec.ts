import { test, expect } from '@playwright/test';
import { launchApp, repoRoot } from './helpers/launch';
import path from 'node:path';

test('app launches and shows the Excalidraw canvas', async () => {
  const { app, page } = await launchApp();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await expect(page.locator('canvas.excalidraw__canvas.interactive')).toBeVisible();
  expect(await page.evaluate(() => location.origin)).toBe('app://excalidraw-workspace');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/m1-launch.png') });
  expect(errors).toEqual([]);
  await app.close();
});
