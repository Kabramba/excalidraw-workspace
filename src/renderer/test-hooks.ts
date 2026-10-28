import { exportToSvg } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';

// Counters and probes used by e2e tests. The counters are cheap enough to keep
// in production builds; the probes are only exposed on window when EXW_TEST=1.

const changes = new Map<string, number>();
const renders = new Map<string, number>();
const cspViolations: string[] = [];

export const stats = {
  change(tabId: string): void {
    changes.set(tabId, (changes.get(tabId) ?? 0) + 1);
  },
  render(tabId: string): void {
    renders.set(tabId, (renders.get(tabId) ?? 0) + 1);
  },
  snapshot(): { changes: Record<string, number>; renders: Record<string, number> } {
    return { changes: Object.fromEntries(changes), renders: Object.fromEntries(renders) };
  },
};

document.addEventListener('securitypolicyviolation', (e) => {
  cspViolations.push(
    `${e.violatedDirective} ${e.blockedURI} @${e.sourceFile}:${e.lineNumber}:${e.columnNumber}`,
  );
});

export const probes = {
  cspViolations: () => [...cspViolations],
  /** Exports the scene to SVG with embedded (subset) fonts, like "Export image". */
  async exportSvg(api: ExcalidrawImperativeAPI): Promise<{ length: number; fontFaces: number }> {
    const svg = await exportToSvg({
      elements: api.getSceneElements(),
      appState: { ...api.getAppState(), exportEmbedScene: false },
      files: api.getFiles(),
    });
    const html = svg.outerHTML;
    return { length: html.length, fontFaces: (html.match(/@font-face/g) ?? []).length };
  },
  /** Font faces the document has actually loaded, with their source URLs. */
  loadedFonts(): Array<{ family: string; status: string }> {
    return [...document.fonts].map((f) => ({
      family: f.family.replace(/"/g, ''),
      status: f.status,
    }));
  },
};
