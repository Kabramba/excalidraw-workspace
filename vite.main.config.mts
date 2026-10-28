import { defineConfig } from 'vite';

// Forge supplies entry/format/externals; everything else is bundled.
export default defineConfig({
  build: { sourcemap: true },
});
