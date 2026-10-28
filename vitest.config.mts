import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    testTimeout: 20_000,
    // Excalidraw's ESM build uses extensionless deep imports; let Vite resolve them.
    server: { deps: { inline: ['@excalidraw/excalidraw'] } },
  },
});
