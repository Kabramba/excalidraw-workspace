import { test, expect } from '@playwright/test';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fixture, launchApp, makeProfile, removeProfile } from './helpers/launch';
import { externalWrite, liveCount, withExtraRect } from './helpers/files';
import {
  activeStatus,
  activeTab,
  bannerKind,
  command,
  drawEdit,
  elementCount,
  tabTitles,
  tabs,
  waitActiveReady,
} from './helpers/ui';

const recoveryFiles = (data: string) => {
  try {
    return readdirSync(path.join(data, 'excalidraw-workspace/recovery'));
  } catch {
    return [];
  }
};

/**
 * Simulates a crash: kills the main process and (on Windows, where killing the
 * parent leaves Chromium's child processes briefly alive and still holding the
 * single-instance lock) the whole process tree, then waits until it is gone.
 */
async function crash(proc: ChildProcess): Promise<void> {
  const gone = new Promise((r) => proc.once('exit', r));
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/F', '/T', '/PID', String(proc.pid)], { windowsHide: true });
  } else {
    proc.kill('SIGKILL');
  }
  await gone;
  await new Promise((r) => setTimeout(r, process.platform === 'win32' ? 2000 : 500));
}

test('untitled drawings survive a crash (SIGKILL)', async () => {
  const profile = makeProfile();
  let L = await launchApp({ profile });
  await waitActiveReady(L.page);
  await drawEdit(L.page, 400, 300);
  await drawEdit(L.page, 700, 300);
  // Recovery is written ~1.5 s after the last change.
  await expect.poll(() => recoveryFiles(profile.data).length, { timeout: 5000 }).toBe(1);
  await crash(L.app.process());

  L = await launchApp({ profile });
  await waitActiveReady(L.page);
  expect(await tabTitles(L.page)).toEqual(['Untitled 1']);
  expect(await elementCount(L.page)).toBe(2);
  expect(await bannerKind(L.page)).toBe('recovered');
  await L.app.close();
  removeProfile(profile);
});

test('closing a restored tab that was never shown asks before dropping its content', async () => {
  const profile = makeProfile();
  let L = await launchApp({ profile });
  await waitActiveReady(L.page);
  await drawEdit(L.page, 400, 300);
  await command(L.page, 'new');
  await waitActiveReady(L.page);
  await drawEdit(L.page, 500, 300);
  await expect.poll(() => recoveryFiles(profile.data).length, { timeout: 5000 }).toBe(2);
  await crash(L.app.process());

  L = await launchApp({ profile });
  await waitActiveReady(L.page);
  const restored = (await tabs(L.page)).find((t) => !t.active)!;
  expect(restored.mounted).toBeFalsy();
  // The close button stops mousedown, so the tab is never activated first.
  await L.page.locator(`.tab[data-tab-id="${restored.tabId}"] .tab-close`).click();
  await expect
    .poll(() =>
      L.page.evaluate(
        () => (window as unknown as { __exw: any }).__exw.ui.get().dialog?.kind ?? null,
      ),
    )
    .toBe('close-untitled');
  expect(recoveryFiles(profile.data).length).toBe(2);
  await L.app.close();
  removeProfile(profile);
});

test('quit flushes everything without a dialog and the session is restored', async () => {
  const profile = makeProfile();
  const a = fixture(profile, 'basic.excalidraw');
  const b = fixture(profile, 'many.excalidraw');
  let L = await launchApp({ profile, args: [a, b] });
  await waitActiveReady(L.page);
  // Untitled tab with content, a dirty file tab, a zoomed file tab.
  await command(L.page, 'new');
  await waitActiveReady(L.page);
  await drawEdit(L.page, 400, 300);
  await command(L.page, 'gotoTab', 0);
  await waitActiveReady(L.page);
  await L.page.evaluate(() => {
    const w = window as any;
    const c = w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId);
    c.api.updateScene({ appState: { zoom: { value: 1.75 }, scrollX: 123, scrollY: -45 } });
    c.onScrollChange(123, -45, { value: 1.75 });
  });
  await command(L.page, 'gotoTab', 1);
  await waitActiveReady(L.page);
  await drawEdit(L.page, 900, 700); // dirty, inside the debounce window
  const t0 = Date.now();
  await L.app.close(); // must not hang on a dialog
  expect(Date.now() - t0).toBeLessThan(8000);
  expect(liveCount(b)).toBe(41); // flushed on quit
  expect(recoveryFiles(profile.data)).toHaveLength(1); // the untitled drawing

  L = await launchApp({ profile });
  await waitActiveReady(L.page);
  expect(await tabTitles(L.page)).toEqual(['basic.excalidraw', 'many.excalidraw', 'Untitled 1']);
  expect((await activeTab(L.page)).title).toBe('many.excalidraw');
  await command(L.page, 'gotoTab', 0);
  await waitActiveReady(L.page);
  const view = await L.page.evaluate(() => {
    const w = window as any;
    const s = w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId).api.getAppState();
    return { zoom: s.zoom.value, scrollX: s.scrollX, scrollY: s.scrollY };
  });
  expect(view.zoom).toBeCloseTo(1.75);
  expect(view.scrollX).toBeCloseTo(123);
  expect(view.scrollY).toBeCloseTo(-45);
  await command(L.page, 'gotoTab', 2);
  await waitActiveReady(L.page);
  expect(await elementCount(L.page)).toBe(1);

  // Save As on the recovered drawing clears its recovery entry.
  const target = path.join(profile.docs, 'kept.excalidraw');
  await L.app.evaluate(({ dialog }, t) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: t })) as never;
  }, target);
  await command(L.page, 'saveAs');
  await expect.poll(() => recoveryFiles(profile.data).length).toBe(0);
  expect(liveCount(target)).toBe(1);
  await L.app.close();
  removeProfile(profile);
});

test('SIGTERM flushes pending edits', async () => {
  // Windows has no catchable SIGTERM (kill() is TerminateProcess); its log-off and
  // shutdown path (query-session-end) cannot be triggered from a test.
  test.skip(process.platform === 'win32', 'POSIX signals only');
  const profile = makeProfile();
  const a = fixture(profile, 'basic.excalidraw');
  const L = await launchApp({ profile, args: [a] });
  await waitActiveReady(L.page);
  await drawEdit(L.page, 800, 600);
  const proc = L.app.process();
  const exited = new Promise((r) => proc.once('exit', r));
  proc.kill('SIGTERM');
  await exited;
  expect(liveCount(a)).toBe(5);
  removeProfile(profile);
});

test('unsaved changes to a file in conflict are recovered on next launch', async () => {
  const profile = makeProfile();
  const a = fixture(profile, 'basic.excalidraw');
  let L = await launchApp({ profile, args: [a] });
  await waitActiveReady(L.page);
  await drawEdit(L.page, 800, 600);
  externalWrite(a, withExtraRect(a, 'ext'));
  await expect.poll(() => bannerKind(L.page), { timeout: 5000 }).toBe('conflict');
  await L.app.close();
  expect(recoveryFiles(profile.data)).toHaveLength(1);
  expect(liveCount(a)).toBe(5); // the external version is untouched

  L = await launchApp({ profile });
  await waitActiveReady(L.page);
  expect(await bannerKind(L.page)).toBe('recovered');
  expect(await activeStatus(L.page)).toBe('dirty');
  expect(await elementCount(L.page)).toBe(5); // 4 original + my rectangle
  await L.page.getByRole('button', { name: 'Keep recovered (save)' }).click();
  await expect.poll(() => activeStatus(L.page), { timeout: 5000 }).toBe('clean');
  const ids = (await import('./helpers/files'))
    .readJson(a)
    .elements.map((e: { id: string }) => e.id);
  expect(ids).not.toContain('ext');
  expect(recoveryFiles(profile.data)).toHaveLength(0);
  await L.app.close();
  removeProfile(profile);
});
