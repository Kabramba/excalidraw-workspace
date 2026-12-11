import { expect, type Page } from '@playwright/test';

type W = {
  __exw: {
    ws: {
      controllers: Map<string, { api: any; status: string; machine: any; docId: string }>;
      command(cmd: string, arg?: number): Promise<void>;
      activate(id: string): void;
      closeTab(id: string, o?: { discard?: boolean }): Promise<void>;
      reorder(a: string, b: string): void;
      flushAll(r: string): Promise<void>;
      writeSessionNow(): Promise<void>;
    };
    ui: {
      get(): {
        tabs: Array<{
          tabId: string;
          docId: string;
          title: string;
          status: string;
          path: string | null;
          banner: any;
          kind: string;
        }>;
        activeTabId: string | null;
      };
    };
    stats: { snapshot(): { changes: Record<string, number>; renders: Record<string, number> } };
  };
};

export async function tabs(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as W).__exw.ui.get();
    return s.tabs.map((t) => ({ ...t, active: t.tabId === s.activeTabId }));
  });
}

export async function activeTab(page: Page) {
  return (await tabs(page)).find((t) => t.active)!;
}

export async function tabTitles(page: Page): Promise<string[]> {
  return (await tabs(page)).map((t) => t.title);
}

/** Waits until the active tab's editor has loaded (machine left 'loading'). */
export async function waitActiveReady(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const w = window as unknown as W;
          const id = w.__exw.ui.get().activeTabId!;
          const c = w.__exw.ws.controllers.get(id);
          return !!c?.api && c.status !== 'loading';
        }),
      { timeout: 20_000 },
    )
    .toBe(true);
}

export async function activeStatus(page: Page): Promise<string> {
  return page.evaluate(() => {
    const w = window as unknown as W;
    return w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId!)!.status;
  });
}

export async function elementCount(page: Page, tabId?: string): Promise<number> {
  return page.evaluate((id) => {
    const w = window as unknown as W;
    const tid = id ?? w.__exw.ui.get().activeTabId!;
    return w.__exw.ws.controllers.get(tid)!.api.getSceneElements().length;
  }, tabId);
}

export async function command(page: Page, cmd: string, arg?: number): Promise<void> {
  await page.evaluate(
    ([c, a]) => (window as unknown as W).__exw.ws.command(c as string, a as number | undefined),
    [cmd, arg] as const,
  );
}

/** Draws a rectangle in the active editor using real pointer input. */
export async function drawRect(page: Page, x: number, y: number, w = 120, h = 80): Promise<void> {
  const tabId = (await activeTab(page)).tabId;
  const canvas = page.locator(`[data-tab-id="${tabId}"] canvas.excalidraw__canvas.interactive`);
  await canvas.focus().catch(() => undefined);
  await page.keyboard.press('r');
  await page.mouse.move(x - 5, y - 5);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + w / 2, y + h / 2, { steps: 4 });
  await page.mouse.move(x + w, y + h, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
}

/** Draws a rectangle and waits until the document has registered the edit. */
export async function drawEdit(page: Page, x: number, y: number): Promise<void> {
  const before = await page.evaluate(() => {
    const w = window as unknown as W;
    return w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId!)!.machine.currentKey;
  });
  await drawRect(page, x, y);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const w = window as unknown as W;
        return w.__exw.ws.controllers.get(w.__exw.ui.get().activeTabId!)!.machine.currentKey;
      }),
    )
    .not.toBe(before);
}

export async function bannerKind(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const w = window as unknown as W;
    const s = w.__exw.ui.get();
    return s.tabs.find((t) => t.tabId === s.activeTabId)?.banner?.kind ?? null;
  });
}

export async function invokeIpc<T = unknown>(
  page: Page,
  channel: string,
  payload: unknown,
): Promise<T> {
  return page.evaluate(([c, p]) => (window as any).exw.invoke(c, p), [
    channel,
    payload,
  ] as const) as Promise<T>;
}

export async function selectAllAndDelete(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as W;
    const id = w.__exw.ui.get().activeTabId;
    (document.querySelector(`[data-tab-id="${id}"] .excalidraw`) as HTMLElement).focus();
  });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
}

/**
 * Real X11 key presses via xdotool. Playwright's CDP-injected keys skip
 * Electron's before-input-event, which is where app shortcuts live.
 */
export async function xkey(
  app: import('@playwright/test').ElectronApplication,
  combo: string,
): Promise<void> {
  const { execFileSync } = await import('node:child_process');
  const id = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.focus();
    return win.getNativeWindowHandle().readUInt32LE(0);
  });
  if (process.platform === 'win32') {
    // SendKeys goes through SendInput, i.e. real keyboard input for the focused window.
    const keys = toSendKeys(combo);
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -Namespace W -Name U -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);\'',
      `[W.U]::SetForegroundWindow([System.IntPtr]${id}) | Out-Null`,
      'Start-Sleep -Milliseconds 150',
      `[System.Windows.Forms.SendKeys]::SendWait('${keys}')`,
    ].join('; ');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    return;
  }
  execFileSync('xdotool', ['windowfocus', '--sync', String(id)]);
  execFileSync('xdotool', ['key', '--clearmodifiers', combo]);
}

/** xdotool-style "ctrl+shift+Tab" -> SendKeys "^+{TAB}". */
export function toSendKeys(combo: string): string {
  const parts = combo.split('+');
  const key = parts.pop()!;
  const mods = parts
    .map((m) => ({ ctrl: '^', shift: '+', alt: '%' })[m.toLowerCase()] ?? '')
    .join('');
  const named: Record<string, string> = {
    tab: '{TAB}',
    prior: '{PGUP}',
    next: '{PGDN}',
    escape: '{ESC}',
  };
  return mods + (named[key.toLowerCase()] ?? key.toLowerCase());
}
