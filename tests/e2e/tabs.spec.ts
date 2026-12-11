import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fixture, launchApp, makeProfile, removeProfile, repoRoot } from './helpers/launch';
import {
  activeTab,
  command,
  drawRect,
  elementCount,
  tabs,
  tabTitles,
  waitActiveReady,
} from './helpers/ui';

test('opens files from argv with title, tooltip and clean state', async () => {
  const profile = makeProfile();
  const basic = fixture(profile, 'basic.excalidraw');
  const { app, page } = await launchApp({ profile, args: [basic] });
  await waitActiveReady(page);
  const t = await activeTab(page);
  expect(t.title).toBe('basic.excalidraw');
  expect(t.path).toBe(basic);
  expect(t.status).toBe('clean');
  await expect(page.locator(`.tab[data-tab-id="${t.tabId}"]`)).toHaveAttribute(
    'title',
    new RegExp(basic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
  expect(await elementCount(page)).toBe(4);
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/basic.png') });
  await app.close();
  removeProfile(profile);
});

test('tab switching, lazy mount, per-tab undo and zoom, close and reorder', async () => {
  const profile = makeProfile();
  const files = ['basic.excalidraw', 'many.excalidraw', 'unknown-fields.excalidraw'].map((f) =>
    fixture(profile, f),
  );
  const { app, page } = await launchApp({ profile, args: files });
  await waitActiveReady(page);
  expect(await tabTitles(page)).toEqual([
    'basic.excalidraw',
    'many.excalidraw',
    'unknown-fields.excalidraw',
  ]);
  // The last argv file is active; the others are not mounted yet (lazy mount).
  const all = await tabs(page);
  expect((await activeTab(page)).title).toBe('unknown-fields.excalidraw');
  await expect(page.locator(`.editor-host[data-tab-id="${all[0]!.tabId}"]`)).toHaveCount(0);

  // Switch to the first tab and draw right away (first stroke must not be lost).
  await command(page, 'gotoTab', 0);
  await waitActiveReady(page);
  const a = await activeTab(page);
  expect(a.title).toBe('basic.excalidraw');
  await drawRect(page, 700, 500);
  expect(await elementCount(page)).toBe(5);

  // Zoom tab A, go to B, draw there, then back to A.
  await page.evaluate((id) => {
    const w = window as any;
    w.__exw.ws.controllers.get(id).api.updateScene({ appState: { zoom: { value: 1.5 } } });
  }, a.tabId);
  await command(page, 'nextTab');
  await waitActiveReady(page);
  const b = await activeTab(page);
  expect(b.title).toBe('many.excalidraw');
  await drawRect(page, 300, 600);
  await command(page, 'prevTab');
  await waitActiveReady(page);
  expect((await activeTab(page)).tabId).toBe(a.tabId);
  const zoom = await page.evaluate(
    (id) => (window as any).__exw.ws.controllers.get(id).api.getAppState().zoom.value,
    a.tabId,
  );
  expect(zoom).toBeCloseTo(1.5);
  // Undo in A removes A's rectangle only.
  await page.keyboard.press('Control+z');
  expect(await elementCount(page, a.tabId)).toBe(4);
  expect(await elementCount(page, b.tabId)).toBe(41);

  // Already-open file focuses its tab instead of opening a second copy.
  await page.evaluate(
    (p) =>
      (window as any).exw
        .invoke('docs:openPaths', { paths: [p] })
        .then((r: any) => (window as any).__exw.ws.handleOpenResults(r, true)),
    files[1],
  );
  expect((await activeTab(page)).tabId).toBe(b.tabId);
  expect((await tabs(page)).length).toBe(3);

  // Drag tab 3 onto tab 1 to reorder.
  const third = (await tabs(page))[2]!;
  await page
    .locator(`.tab[data-tab-id="${third.tabId}"]`)
    .dragTo(page.locator(`.tab[data-tab-id="${a.tabId}"]`));
  expect(await tabTitles(page)).toEqual([
    'unknown-fields.excalidraw',
    'basic.excalidraw',
    'many.excalidraw',
  ]);

  // Middle-click closes a tab.
  await page.locator(`.tab[data-tab-id="${third.tabId}"]`).click({ button: 'middle' });
  await expect.poll(() => tabTitles(page)).toEqual(['basic.excalidraw', 'many.excalidraw']);
  await app.close();
  removeProfile(profile);
});

test('hidden tabs do no work while the active tab is edited', async () => {
  const profile = makeProfile();
  const files = ['basic.excalidraw', 'many.excalidraw'].map((f) => fixture(profile, f));
  const { app, page } = await launchApp({ profile, args: files });
  await waitActiveReady(page);
  await command(page, 'gotoTab', 0);
  await waitActiveReady(page);
  await command(page, 'gotoTab', 1);
  await waitActiveReady(page);
  const hidden = (await tabs(page))[0]!.tabId;
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => (window as any).__exw.stats.snapshot());
  for (let i = 0; i < 4; i++) await drawRect(page, 200 + i * 150, 600, 100, 60);
  // Plenty of pointer moves with nothing drawn.
  for (let i = 0; i < 100; i++) await page.mouse.move(100 + i * 8, 400 + (i % 10) * 5);
  const after = await page.evaluate(() => (window as any).__exw.stats.snapshot());
  expect(after.changes[hidden] ?? 0).toBe(before.changes[hidden] ?? 0);
  expect(after.renders[hidden] ?? 0).toBe(before.renders[hidden] ?? 0);
  const active = (await activeTab(page)).tabId;
  expect(after.changes[active]).toBeGreaterThan(before.changes[active] ?? 0);
  await app.close();
  removeProfile(profile);
});

test('corrupt file opens an error pane and is never modified', async () => {
  const profile = makeProfile();
  const corrupt = fixture(profile, 'corrupt.excalidraw');
  const before = readFileSync(corrupt);
  const { app, page } = await launchApp({ profile, args: [corrupt] });
  await expect(page.getByTestId('error-pane')).toBeVisible();
  await expect(page.getByTestId('error-pane')).toContainText('not valid JSON');
  expect((await activeTab(page)).status).toBe('load-error');
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/corrupt.png') });
  await command(page, 'save');
  await page.waitForTimeout(2500);
  expect(readFileSync(corrupt).equals(before)).toBe(true);
  await app.close();
  removeProfile(profile);
});
