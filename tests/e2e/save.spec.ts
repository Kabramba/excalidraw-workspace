import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  fixture,
  launchApp,
  makeProfile,
  removeProfile,
  repoRoot,
  type Launched,
} from './helpers/launch';
import { externalWrite, liveCount, mtime, readJson, withExtraRect } from './helpers/files';
import {
  activeStatus,
  activeTab,
  bannerKind,
  command,
  drawEdit,
  elementCount,
  invokeIpc,
  selectAllAndDelete,
  waitActiveReady,
} from './helpers/ui';

let L: Launched | null = null;
test.afterEach(async () => {
  if (L) {
    await L.app.close().catch(() => undefined);
    removeProfile(L.profile);
    L = null;
  }
});

async function open(...names: string[]) {
  const profile = makeProfile();
  const paths = names.map((n) => fixture(profile, n));
  L = await launchApp({ profile, args: paths });
  await waitActiveReady(L.page);
  return { ...L, paths };
}

test('opening and idling never rewrites files (round-trip fidelity)', async () => {
  const { page, paths } = await open(
    'basic.excalidraw',
    'fonts.excalidraw',
    'with-image.excalidraw',
    'unknown-fields.excalidraw',
  );
  const before = paths.map((p) => ({ bytes: readFileSync(p), mtime: mtime(p) }));
  for (let i = 0; i < paths.length; i++) {
    await command(page, 'gotoTab', i);
    await waitActiveReady(page);
    expect(await activeStatus(page)).toBe('clean');
  }
  // Blur flushes, tab switches and the autosave delay all pass without writes.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(3000);
  paths.forEach((p, i) => {
    expect(readFileSync(p).equals(before[i]!.bytes)).toBe(true);
    expect(mtime(p)).toBe(before[i]!.mtime);
  });
});

test('autosave writes to the original file, preserving files and unknown fields', async () => {
  const { page, paths } = await open('with-image.excalidraw', 'unknown-fields.excalidraw');
  for (const [i, p] of paths.entries()) {
    await command(page, 'gotoTab', i);
    await waitActiveReady(page);
    const original = readJson(p);
    await drawEdit(page, 800, 600);
    await expect.poll(() => activeStatus(page), { timeout: 10_000 }).toBe('clean');
    const saved = readJson(p);
    expect(saved.type).toBe('excalidraw');
    expect(saved.version).toBe(2);
    expect(typeof saved.source).toBe('string');
    expect(saved.elements.length).toBe(original.elements.length + 1);
    const ids = new Set(saved.elements.map((e: { id: string }) => e.id));
    for (const e of original.elements) expect(ids.has(e.id)).toBe(true);
    expect(Object.keys(saved.files)).toEqual(Object.keys(original.files));
    for (const [k, f] of Object.entries<any>(original.files))
      expect(saved.files[k].dataURL).toBe(f.dataURL);
    for (const k of Object.keys(original)) expect(saved).toHaveProperty(k);
    if (original.customData) {
      expect(saved.customData).toEqual(original.customData);
      expect(saved['x-plugin-state']).toEqual(original['x-plugin-state']);
    }
  }
});

test('debounce timing and Ctrl+S immediate save', async () => {
  const { page, paths } = await open('basic.excalidraw');
  const p = paths[0]!;
  await drawEdit(page, 800, 600);
  expect(await activeStatus(page)).toBe('dirty');
  await page.waitForTimeout(700);
  expect(liveCount(p)).toBe(4); // still debouncing
  await expect.poll(() => liveCount(p), { timeout: 5000 }).toBe(5);

  await drawEdit(page, 300, 650);
  const t0 = Date.now();
  await command(page, 'save');
  expect(liveCount(p)).toBe(6);
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(await activeStatus(page)).toBe('clean');
  // A pre-session backup of the original was taken before the first overwrite.
  const docId = (await activeTab(page)).docId;
  const snaps = await invokeIpc<any[]>(page, 'backups:list', { docId });
  expect(snaps.some((s) => s.kind === 'pre-session' && s.elementCount === 4)).toBe(true);
});

test('window blur flushes pending edits', async () => {
  const { page, paths } = await open('basic.excalidraw');
  await drawEdit(page, 800, 600);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(() => liveCount(paths[0]!), { timeout: 1000 }).toBe(5);
});

test('Save As re-targets the tab; later autosaves go to the new path', async () => {
  const { app, page, paths, profile } = await open('basic.excalidraw');
  const target = path.join(profile.docs, 'renamed copy.excalidraw');
  await app.evaluate(({ dialog }, t) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as never;
  }, target);
  await command(page, 'saveAs');
  await expect.poll(async () => (await activeTab(page)).title).toBe('renamed copy.excalidraw');
  expect((await activeTab(page)).path).toBe(target);
  expect(liveCount(target)).toBe(4);
  const originalBytes = readFileSync(paths[0]!);
  await drawEdit(page, 800, 600);
  await expect.poll(() => liveCount(target), { timeout: 5000 }).toBe(5);
  expect(readFileSync(paths[0]!).equals(originalBytes)).toBe(true);
});

test('Untitled → Save As becomes a file document', async () => {
  const profile = makeProfile();
  L = await launchApp({ profile });
  const { app, page } = L;
  await waitActiveReady(page);
  await drawEdit(page, 500, 400);
  expect(await activeStatus(page)).toBe('untitled');
  const target = path.join(profile.docs, 'fresh');
  await app.evaluate(({ dialog }, t) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as never;
  }, target);
  await command(page, 'save'); // Ctrl+S on untitled = Save As
  await expect.poll(async () => (await activeTab(page)).title).toBe('fresh.excalidraw');
  expect(liveCount(`${target}.excalidraw`)).toBe(1);
  expect(await activeStatus(page)).toBe('clean');
});

test('shrink guard: mass deletion is not written without confirmation', async () => {
  const { page, paths } = await open('many.excalidraw');
  const p = paths[0]!;
  const original = readFileSync(p);
  await selectAllAndDelete(page);
  expect(await elementCount(page)).toBe(0);
  await expect.poll(() => bannerKind(page), { timeout: 5000 }).toBe('shrink');
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/shrink-guard.png') });
  expect(readFileSync(p).equals(original)).toBe(true);
  const docId = (await activeTab(page)).docId;
  const snaps = await invokeIpc<any[]>(page, 'backups:list', { docId });
  expect(snaps.some((s) => s.kind === 'pre-shrink' && s.elementCount === 40)).toBe(true);

  // Undo deletion brings everything back; the banner clears once saved.
  await page.getByRole('button', { name: 'Undo deletion' }).click();
  await expect.poll(() => elementCount(page)).toBe(40);
  await expect.poll(() => activeStatus(page), { timeout: 5000 }).toBe('clean');
  expect(await bannerKind(page)).toBeNull();

  // Delete again and confirm.
  await selectAllAndDelete(page);
  await expect.poll(() => bannerKind(page), { timeout: 5000 }).toBe('shrink');
  await page.getByRole('button', { name: 'Save anyway' }).click();
  await expect.poll(() => liveCount(p), { timeout: 5000 }).toBe(0);
  await expect.poll(() => bannerKind(page)).toBe('shrink-saved');
  // ...and the follow-up Undo restores the drawing, which autosaves.
  await page.locator('.banner').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => liveCount(p), { timeout: 5000 }).toBe(40);
});

test('external change: silent reload when clean, conflict banner when dirty', async () => {
  const { page, paths } = await open('basic.excalidraw');
  const p = paths[0]!;
  externalWrite(p, withExtraRect(p, 'ext1'));
  await expect.poll(() => elementCount(page), { timeout: 5000 }).toBe(5);
  expect(await activeStatus(page)).toBe('clean');
  expect(await bannerKind(page)).toBeNull();

  // Atomic replace by another tool is a change too.
  externalWrite(p, withExtraRect(p, 'ext2'), true);
  await expect.poll(() => elementCount(page), { timeout: 5000 }).toBe(6);

  // Now edit locally and change the file before autosave runs.
  await drawEdit(page, 300, 650);
  externalWrite(p, withExtraRect(p, 'ext3'));
  await expect.poll(() => bannerKind(page), { timeout: 5000 }).toBe('conflict');
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/conflict.png') });
  await page.waitForTimeout(2000);
  expect(liveCount(p)).toBe(7); // autosave paused
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await expect.poll(() => activeStatus(page), { timeout: 5000 }).toBe('clean');
  const ids = readJson(p).elements.map((e: { id: string }) => e.id);
  expect(ids).not.toContain('ext3');
  expect(liveCount(p)).toBe(7); // 6 + my rectangle
  const docId = (await activeTab(page)).docId;
  const snaps = await invokeIpc<any[]>(page, 'backups:list', { docId });
  expect(snaps.some((s) => s.kind === 'pre-reload')).toBe(true);

  // Conflict again, this time reload from disk.
  await drawEdit(page, 500, 650);
  externalWrite(p, withExtraRect(p, 'ext4'));
  await expect.poll(() => bannerKind(page), { timeout: 5000 }).toBe('conflict');
  await page.getByRole('button', { name: 'Reload from disk' }).click();
  await expect.poll(() => activeStatus(page), { timeout: 5000 }).toBe('clean');
  expect(await elementCount(page)).toBe(8);
});

test('deleted and renamed files show the missing banner', async () => {
  const { page, paths, profile } = await open('basic.excalidraw');
  const p = paths[0]!;
  const moved = path.join(profile.docs, 'moved.excalidraw');
  renameSync(p, moved);
  await expect.poll(() => bannerKind(page), { timeout: 6000 }).toBe('missing');
  await expect(page.getByRole('button', { name: 'Follow to new name' })).toBeVisible();
  await page.getByRole('button', { name: 'Follow to new name' }).click();
  await expect.poll(async () => (await activeTab(page)).title).toBe('moved.excalidraw');
  expect(await bannerKind(page)).toBeNull();
  await drawEdit(page, 800, 600);
  await expect.poll(() => liveCount(moved), { timeout: 5000 }).toBe(5);

  rmSync(moved);
  await expect.poll(() => bannerKind(page), { timeout: 6000 }).toBe('missing');
  await expect(page.getByRole('button', { name: 'Follow to new name' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save again here' }).click();
  await expect.poll(() => existsSync(moved), { timeout: 5000 }).toBe(true);
  expect(liveCount(moved)).toBe(5);
});

test('restore previous version dialog', async () => {
  const { page, paths } = await open('basic.excalidraw');
  const p = paths[0]!;
  await drawEdit(page, 800, 600);
  await command(page, 'save');
  await drawEdit(page, 300, 650);
  await command(page, 'save');
  expect(liveCount(p)).toBe(6);
  // Post-save snapshots are written in the background.
  const docId = (await activeTab(page)).docId;
  await expect
    .poll(async () => (await invokeIpc<any[]>(page, 'backups:list', { docId })).length)
    .toBe(3);
  await command(page, 'restoreVersion');
  const dialog = page.getByRole('dialog', { name: 'Restore previous version' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('tbody tr')).toHaveCount(3);
  await page.screenshot({ path: path.join(repoRoot, 'docs/screenshots/restore-dialog.png') });
  // Restore the original (pre-session) version.
  await dialog
    .locator('tbody tr', { hasText: 'Before first save' })
    .getByRole('button', { name: 'Restore' })
    .click();
  await expect.poll(() => elementCount(page)).toBe(4);
  await expect.poll(() => liveCount(p), { timeout: 5000 }).toBe(4);
  // ...which is undoable.
  await page.keyboard.press('Control+z');
  await expect.poll(() => elementCount(page)).toBe(6);
});

test('selection, scrolling and zooming do not mark the document dirty', async () => {
  const { page, paths } = await open('basic.excalidraw');
  const before = mtime(paths[0]!);
  await page.mouse.click(550, 450); // select the rectangle
  await page.mouse.wheel(0, 300); // scroll
  await page.keyboard.press('Control+='); // zoom in
  await page.keyboard.press('Escape');
  await page.waitForTimeout(2500);
  expect(await activeStatus(page)).toBe('clean');
  expect(mtime(paths[0]!)).toBe(before);
});
