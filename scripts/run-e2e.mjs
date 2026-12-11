// Runs the Playwright e2e suite: under a virtual X server on Linux (fixed
// 1600x1000 screen), directly on Windows. Extra args go to `playwright test`.
import { spawnSync } from 'node:child_process';

const args = ['playwright', 'test', ...process.argv.slice(2)];
const win = process.platform === 'win32';
const [cmd, cmdArgs] = win
  ? ['npx.cmd', args]
  : ['xvfb-run', ['-a', '--server-args=-screen 0 1600x1000x24', 'npx', ...args]];
const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', shell: win });
process.exit(r.status ?? 1);
