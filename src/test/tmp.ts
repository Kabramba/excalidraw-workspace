import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';

/** A fresh temp directory per test, removed afterwards. */
export function useTmpDir(): () => string {
  let dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs = [];
  });
  return () => {
    // realpath: Windows temp dirs can be 8.3 short names (RUNNER~1) while the app
    // works with real long paths (backup keys, rename detection).
    const d = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'exw-unit-')));
    dirs.push(d);
    return d;
  };
}

export function scene(count: number, extra: Record<string, unknown> = {}, deleted = 0): string {
  const elements = [];
  for (let i = 0; i < count + deleted; i++) {
    elements.push({
      id: `el${i}`,
      type: 'rectangle',
      x: i * 10,
      y: 0,
      width: 10,
      height: 10,
      version: 1,
      versionNonce: i,
      isDeleted: i >= count,
    });
  }
  return JSON.stringify(
    {
      type: 'excalidraw',
      version: 2,
      source: 'https://excalidraw.com',
      elements,
      appState: { viewBackgroundColor: '#ffffff', gridSize: 20 },
      files: {},
      ...extra,
    },
    null,
    2,
  );
}
