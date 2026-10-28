import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  publicDir: 'src/renderer/public',
  worker: { format: 'es' },
  build: {
    target: 'esnext',
    sourcemap: true,
    chunkSizeWarningLimit: 8000,
  },
  // Excalidraw's prebuilt ESM bundle does not need pre-bundling in dev.
  optimizeDeps: { exclude: ['@excalidraw/excalidraw'] },
});
