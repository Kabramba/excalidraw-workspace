// End-to-end verification of the Windows build (run on Windows after `npm run make`,
// on a disposable machine such as a CI runner: it installs and uninstalls for the
// current user). Mirrors scripts/verify-deb.sh.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.error('verify-windows.mjs runs on Windows only');
  process.exit(2);
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sqDir = path.join(repo, 'out/make/squirrel.windows/x64');
const zipDir = path.join(repo, 'out/make/zip/win32/x64');
const LOCAL = process.env.LOCALAPPDATA;
const ROAMING = process.env.APPDATA;
const installRoot = path.join(LOCAL, 'excalidraw_workspace');
const stubExe = path.join(installRoot, 'excalidraw-workspace.exe');
const updateExe = path.join(installRoot, 'Update.exe');
const PROG_ID = 'ExcalidrawWorkspace.Drawing';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;

function step(name) {
  console.log(`\n==> ${name}`);
}
function ok(msg) {
  console.log(`ok: ${msg}`);
}
function fail(msg) {
  failed++;
  console.log(`FAIL: ${msg}`);
}
function check(cond, msg) {
  if (cond) ok(msg);
  else fail(msg);
}
function reg(args) {
  const r = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true });
  return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
}
function regDefault(key, name) {
  const r = reg(['query', key, ...(name ? ['/v', name] : ['/ve'])]);
  if (r.status !== 0) return null;
  const m = /REG_\w+\s+(.*)$/m.exec(r.out);
  return m ? m[1].trim() : '';
}
function killApp() {
  spawnSync('taskkill.exe', ['/F', '/T', '/IM', 'excalidraw-workspace.exe'], { windowsHide: true });
}
function listArchive(file) {
  // Windows 10+ ships bsdtar, which reads .zip / .nupkg.
  return execFileSync('tar.exe', ['-tf', file], { encoding: 'utf8', maxBuffer: 64 << 20 })
    .split(/\r?\n/)
    .filter(Boolean);
}
function findLnk(dir, depth = 3) {
  if (!existsSync(dir) || depth < 0) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...findLnk(p, depth - 1));
    else if (/excalidraw/i.test(e.name) && e.name.endsWith('.lnk')) out.push(p);
  }
  return out;
}

// ----------------------------------------------------------------------------
step('Build artifacts');
const setupExe = path.join(sqDir, 'ExcalidrawWorkspaceSetup.exe');
check(existsSync(setupExe), `installer exists (${setupExe})`);
const nupkg = existsSync(sqDir)
  ? readdirSync(sqDir).find((f) => f.endsWith('-full.nupkg'))
  : undefined;
check(!!nupkg && nupkg.startsWith('excalidraw_workspace-'), `Squirrel package ${nupkg}`);
if (nupkg) {
  const entries = listArchive(path.join(sqDir, nupkg));
  for (const f of [
    'lib/net45/excalidraw-workspace.exe',
    'lib/net45/resources/app.asar',
    'lib/net45/resources/THIRD_PARTY_NOTICES',
    'lib/net45/LICENSE',
    'lib/net45/LICENSES.chromium.html',
  ]) {
    check(entries.includes(f), `package contains ${f}`);
  }
  const nuspec = execFileSync(
    'tar.exe',
    ['-xOf', path.join(sqDir, nupkg), 'excalidraw_workspace.nuspec'],
    {
      encoding: 'utf8',
    },
  );
  check(
    !/<iconUrl>/i.test(nuspec),
    'no remote iconUrl in the package (installs make no network request)',
  );
}
const zip = existsSync(zipDir) ? readdirSync(zipDir).find((f) => f.endsWith('.zip')) : undefined;
check(!!zip, `portable ZIP ${zip}`);
if (zip) {
  const entries = listArchive(path.join(zipDir, zip));
  for (const f of [
    'excalidraw-workspace.exe',
    'resources/app.asar',
    'resources/THIRD_PARTY_NOTICES',
  ]) {
    check(
      entries.some((e) => e.endsWith(`/${f}`) || e === f),
      `ZIP contains ${f}`,
    );
  }
}
const packaged = path.join(repo, 'out/excalidraw-workspace-win32-x64/excalidraw-workspace.exe');
if (existsSync(packaged)) {
  const info = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `(Get-Item '${packaged}').VersionInfo | Select-Object ProductName,FileDescription,CompanyName | ConvertTo-Json`,
    ],
    { encoding: 'utf8' },
  );
  const v = JSON.parse(info);
  check(v.ProductName === 'Excalidraw Workspace', `exe ProductName "${v.ProductName}"`);
  check(v.CompanyName === 'Kabir Raval', `exe CompanyName "${v.CompanyName}"`);
}

// ----------------------------------------------------------------------------
step('Silent install (per user, no admin)');
killApp();
const inst = spawnSync(setupExe, ['--silent'], { windowsHide: true, timeout: 180_000 });
console.log(`Setup.exe exit code ${inst.status}`);
for (let i = 0; i < 60 && !existsSync(stubExe); i++) await sleep(1000);
const appDir = existsSync(installRoot)
  ? readdirSync(installRoot).find((d) => /^app-\d/.test(d))
  : undefined;
check(existsSync(stubExe), `stub launcher installed at ${stubExe}`);
check(!!appDir, `app folder ${appDir}`);
check(existsSync(updateExe), 'Update.exe installed');
await sleep(8000); // Squirrel may start the app after installing
killApp();

step('Shortcuts');
const startMenu = path.join(ROAMING, 'Microsoft/Windows/Start Menu/Programs');
const desktop = path.join(os.homedir(), 'Desktop');
const startLinks = findLnk(startMenu);
check(startLinks.length > 0, `Start Menu shortcut: ${startLinks.join(', ') || 'none'}`);
check(findLnk(desktop, 0).length > 0, 'Desktop shortcut');

step('File association (HKCU)');
check(regDefault('HKCU\\Software\\Classes\\.excalidraw') === PROG_ID, `.excalidraw -> ${PROG_ID}`);
check(
  regDefault('HKCU\\Software\\Classes\\.excalidraw', 'Content Type') ===
    'application/vnd.excalidraw+json',
  'Content Type registered',
);
const command = regDefault(`HKCU\\Software\\Classes\\${PROG_ID}\\shell\\open\\command`);
check(command === `"${stubExe}" "%1"`, `open command: ${command}`);
const icon = regDefault(
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\excalidraw_workspace',
  'DisplayIcon',
);
check(
  icon !== null && icon.includes('excalidraw-workspace.exe'),
  `Programs and Features icon: ${icon}`,
);

step('Double-click a .excalidraw file (shell association, real profile)');
const assocDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'exw-assoc-')));
const assocFile = path.join(assocDir, 'Double Clicked.excalidraw');
copyFileSync(path.join(repo, 'tests/fixtures/basic.excalidraw'), assocFile);
const recentJson = path.join(ROAMING, 'excalidraw-workspace', 'recent.json');
const before = existsSync(recentJson) ? statSync(recentJson).mtimeMs : 0;
spawnSync('cmd.exe', ['/d', '/s', '/c', `start "" "${assocFile}"`], {
  windowsHide: true,
  windowsVerbatimArguments: true,
});
let opened = false;
for (let i = 0; i < 45 && !opened; i++) {
  await sleep(1000);
  if (existsSync(recentJson) && statSync(recentJson).mtimeMs !== before) {
    const recent = JSON.parse(readFileSync(recentJson, 'utf8')).paths ?? [];
    opened = recent.some((p) => p.toLowerCase() === assocFile.toLowerCase());
  }
}
check(opened, 'the installed app opened the double-clicked file (it appears in recent files)');
killApp();

step('Smoke test of the installed app (CDP, all traffic through a refusing proxy)');
const realExe = appDir ? path.join(installRoot, appDir, 'excalidraw-workspace.exe') : stubExe;
const smokeDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'exw-smoke-')));
copyFileSync(
  path.join(repo, 'tests/fixtures/basic.excalidraw'),
  path.join(smokeDir, 'basic.excalidraw'),
);
const smoke = spawnSync(
  process.execPath,
  [
    path.join(repo, 'scripts/smoke-installed.mjs'),
    path.join(smokeDir, 'basic.excalidraw'),
    path.join(repo, 'docs/screenshots/windows-smoke.png'),
  ],
  { encoding: 'utf8', env: { ...process.env, SMOKE_EXE: realExe }, timeout: 180_000 },
);
console.log((smoke.stdout ?? '') + (smoke.stderr ?? ''));
check(
  smoke.status === 0 && /"ok":true/.test(smoke.stdout) && /"networkAttempts":0/.test(smoke.stdout),
  'smoke test passed with zero network attempts',
);
killApp();

step('Uninstall');
const un = spawn(updateExe, ['--uninstall', '-s'], { windowsHide: true, stdio: 'ignore' });
await new Promise((r) => un.once('exit', r));
for (let i = 0; i < 30 && regDefault(`HKCU\\Software\\Classes\\${PROG_ID}`) !== null; i++)
  await sleep(1000);
check(regDefault(`HKCU\\Software\\Classes\\${PROG_ID}`) === null, 'ProgID removed');
check(
  regDefault('HKCU\\Software\\Classes\\.excalidraw') !== PROG_ID,
  '.excalidraw no longer points at us',
);
check(
  regDefault('HKCU\\Software\\Classes\\.excalidraw', 'Content Type') === null,
  'Content Type removed',
);
check(findLnk(startMenu).length === 0, 'Start Menu shortcut removed');

console.log(failed ? `\n${failed} CHECK(S) FAILED` : '\nALL WINDOWS CHECKS PASSED');
process.exit(failed ? 1 : 0);
