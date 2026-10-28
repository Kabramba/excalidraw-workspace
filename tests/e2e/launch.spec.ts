import { test, expect } from '@playwright/test';
import path from 'node:path';
import { launchApp, removeProfile, repoRoot } from './helpers/launch';
import { tabTitles, waitActiveReady } from './helpers/ui';

test('app launches with an Untitled tab and the Excalidraw canvas', async () => {
  const { app, page, profile } = await launchApp();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await waitActiveReady(page);
  await expect(
    page.locator('.editor-host.active canvas.excalidraw__canvas.interactive'),
  ).toBeVisible();
  expect(await page.evaluate(() => location.origin)).toBe('app://excalidraw-workspace');
  expect(await tabTitles(page)).toEqual(['Untitled 1']);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/empty.png') });
  expect(errors).toEqual([]);
  await app.close();
  removeProfile(profile);
});
