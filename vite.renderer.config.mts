import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Files of Excalidraw's prod build that its font-subsetting worker imports
 * (transitively). They must stay out of the app's entry chunk, otherwise the
 * worker would import the whole app (React, DOM code) and crash on load.
 */
function subsetWorkerDeps(): string[] {
  const dir = path.resolve(__dirname, 'node_modules/@excalidraw/excalidraw/dist/prod');
  const seen = new Set<string>();
  const queue = ['subset-worker.chunk.js', 'subset-shared.chunk.js'];
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/(?:import|from)\s*"\.\/([^"]+\.js)"/g)) queue.push(m[1]!);
  }
  seen.delete('subset-worker.chunk.js');
  return [...seen];
}
const workerDeps = subsetWorkerDeps();

/**
 * Excalidraw always appends an esm.sh CDN URL after EXCALIDRAW_ASSET_PATH when
 * it builds @font-face sources. We serve every font locally, so drop that
 * fallback at build time (docs/PLAN.md §12). Fails the build if the pattern is
 * not found, so an Excalidraw upgrade cannot silently reintroduce the CDN.
 */
function excalidrawOffline(opts: { strict: boolean } = { strict: true }): Plugin {
  let patched = 0;
  const push = /(\w+)\.push\(\s*new URL\(\s*(\w+)\s*,\s*([\w$]+)\.ASSETS_FALLBACK_URL\s*\)\s*\)/g;
  return {
    name: 'excalidraw-offline',
    enforce: 'pre',
    transform(code, rawId) {
      const id = rawId.replace(/\\/g, '/'); // Windows module ids may use backslashes
      if (!id.includes('@excalidraw/excalidraw/dist/') || !code.includes('ASSETS_FALLBACK_URL'))
        return null;
      const out = code
        .replace(push, '$1')
        .replace(/https:\/\/esm\.sh\//g, '/excalidraw-assets/cdn-disabled/');
      if (out !== code) patched++;
      return { code: out, map: null };
    },
    buildEnd() {
      if (opts.strict && this.environment?.config.command === 'build' && patched === 0) {
        this.error('excalidraw-offline: CDN font fallback pattern not found; update the patch');
      }
    },
  };
}

export default defineConfig({
  plugins: [excalidrawOffline(), react()],
  publicDir: 'src/renderer/public',
  worker: { format: 'es' },
  build: {
    target: 'esnext',
    sourcemap: true,
    chunkSizeWarningLimit: 8000,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'excalidraw-subset',
              test: (id: string) => {
                const posix = id.replace(/\\/g, '/'); // Windows module ids may use backslashes
                return workerDeps.some((f) => posix.endsWith(`/dist/prod/${f}`));
              },
            },
          ],
        },
      },
    },
  },
  // Dev only: Excalidraw is pre-bundled so its CommonJS dependencies work in
  // the dev server; apply the same offline patch to that pre-bundle.
  optimizeDeps: {
    rolldownOptions: { plugins: [excalidrawOffline({ strict: false })] },
  },
});
