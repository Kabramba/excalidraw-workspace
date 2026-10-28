// Copies Excalidraw's self-hostable assets (fonts) into the renderer's public
// dir so the app never touches a CDN. See docs/PLAN.md D26.
import { cp, rm, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts');
const dest = path.join(root, 'src/renderer/public/excalidraw-assets/fonts');

await rm(dest, { recursive: true, force: true });
await mkdir(path.dirname(dest), { recursive: true });
await cp(src, dest, { recursive: true });

let count = 0;
let bytes = 0;
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(p);
    else {
      count++;
      bytes += (await stat(p)).size;
    }
  }
}
await walk(dest);
console.log(
  `excalidraw assets: ${count} files, ${(bytes / 1e6).toFixed(1)} MB -> ${path.relative(root, dest)}`,
);
