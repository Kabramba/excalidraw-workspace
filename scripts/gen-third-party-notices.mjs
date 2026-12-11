// Builds THIRD_PARTY_NOTICES: Excalidraw's MIT license, the bundled fonts'
// licenses and the license text of every production npm dependency.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const rule = (c = '=') => c.repeat(78);

function licenseText(dir) {
  if (!existsSync(dir)) return null;
  const f = readdirSync(dir).find((n) => /^(licen[sc]e|copying)(\.|$|-)/i.test(n));
  return f ? readFileSync(path.join(dir, f), 'utf8').replace(/\r\n?/g, '\n').trim() : null;
}

// npm exits non-zero for peer-range warnings (Excalidraw pins an old
// @radix-ui/react-tabs that predates React 19); the JSON is still complete.
let raw;
try {
  // On Windows npm is npm.cmd, which Node only runs through a shell.
  const win = process.platform === 'win32';
  raw = execFileSync(win ? 'npm.cmd' : 'npm', ['ls', '--omit=dev', '--all', '--json', '--long'], {
    cwd: root,
    maxBuffer: 64 << 20,
    stdio: ['ignore', 'pipe', 'ignore'],
    shell: win,
  });
} catch (err) {
  raw = err.stdout;
}
const tree = JSON.parse(raw.toString());
const deps = new Map();
(function walk(node) {
  for (const [name, d] of Object.entries(node.dependencies ?? {})) {
    if (!d.version || d.extraneous) continue;
    const key = `${name}@${d.version}`;
    if (!deps.has(key)) {
      deps.set(key, { name, version: d.version, path: d.path, license: d.license ?? '' });
      walk(d);
    }
  }
})(tree);

const out = [
  `THIRD-PARTY NOTICES — Excalidraw Workspace ${pkg.version}`,
  rule(),
  '',
  'Excalidraw Workspace itself is MIT licensed (see /usr/share/doc/excalidraw-workspace/copyright).',
  'It bundles the following third-party software.',
  '',
  'Electron and Chromium are shipped unmodified next to the app executable',
  '(Linux: /usr/lib/excalidraw-workspace/); their licenses are in the LICENSE and',
  'LICENSES.chromium.html files there.',
  '',
  rule(),
  '@excalidraw/excalidraw 0.18.1 — MIT',
  rule(),
  readFileSync(path.join(root, 'packaging/licenses/excalidraw.LICENSE.txt'), 'utf8').trim(),
  '',
  readFileSync(path.join(root, 'packaging/licenses/fonts.txt'), 'utf8').trim(),
  '',
  rule(),
  'NPM PACKAGES (production dependency tree)',
  rule(),
  '',
];
const sorted = [...deps.values()].sort((a, b) => a.name.localeCompare(b.name));
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function author(dir) {
  try {
    const a = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).author;
    return typeof a === 'string' ? a : a?.name;
  } catch {
    return undefined;
  }
}

let missing = 0;
for (const d of sorted) {
  if (d.name === '@excalidraw/excalidraw') continue;
  out.push(rule('-'), `${d.name}@${d.version} — ${d.license || 'see text'}`, rule('-'));
  const text = licenseText(d.path);
  if (text) out.push(text, '');
  else if (d.license === 'MIT') {
    out.push('(The package ships no license file; package.json declares MIT.)', '');
    out.push(
      `MIT License\n\nCopyright (c) ${author(d.path) ?? `the ${d.name} authors`}\n\n${MIT}`,
      '',
    );
  } else {
    missing++;
    out.push(`(no license file in the package; package.json declares: ${d.license || 'none'})`, '');
  }
}
if (missing) console.warn(`warning: ${missing} packages without license text`);
writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES'), `${out.join('\n')}\n`);
console.log(`THIRD_PARTY_NOTICES: ${sorted.length} npm packages + Excalidraw + fonts`);
