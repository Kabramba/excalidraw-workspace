import { app, type BrowserWindow } from 'electron';
import { writeFileSync } from 'node:fs';

/**
 * Test-only (EXW_TEST=1 + EXW_TEST_REPORT=<file>): once the active tab has
 * loaded and fonts settled, write a JSON report of the renderer state and
 * quit. Used where Playwright cannot attach, e.g. inside `unshare -n`.
 */
export function installTestReport(win: BrowserWindow, file: string): void {
  const script = `(async () => {
    const w = window;
    for (let i = 0; i < 200; i++) {
      const id = w.__exw?.ui.get().activeTabId;
      const c = id && w.__exw.ws.controllers.get(id);
      if (c && c.api && c.status !== 'loading') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await document.fonts.ready;
    const s = w.__exw.ui.get();
    const c = w.__exw.ws.controllers.get(s.activeTabId);
    const svg = await w.__exw.probes.exportSvg(c.api);
    return {
      tabs: s.tabs.map((t) => ({ title: t.title, status: t.status })),
      elements: c.api.getSceneElements().length,
      fonts: w.__exw.probes.loadedFonts(),
      csp: w.__exw.probes.cspViolations(),
      svg,
    };
  })()`;
  win.webContents.once('did-finish-load', () => {
    void win.webContents
      .executeJavaScript(script)
      .then((report) => writeFileSync(file, JSON.stringify(report, null, 2)))
      .catch((err) => writeFileSync(file, JSON.stringify({ error: String(err) })))
      .finally(() => app.quit());
  });
}
