// CI helper: runs a command, streams its output, and reports the result as a
// GitHub Actions annotation (a notice with the summary line on success, an
// error with the output tail on failure), so results are readable from the
// check-run API without access to the full logs.
// Usage: node scripts/ci-step.mjs <title> <command> [args...]
import { spawn } from 'node:child_process';

const [title, cmd, ...args] = process.argv.slice(2);
const lines = [];
const child = spawn(cmd, args, {
  shell: process.platform === 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});
const collect = (stream, out) =>
  stream.on('data', (d) => {
    out.write(d);
    lines.push(...d.toString().split(/\r?\n/));
    if (lines.length > 4000) lines.splice(0, lines.length - 4000);
  });
collect(child.stdout, process.stdout);
collect(child.stderr, process.stderr);

const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
// Property values (title=...) must also escape ':' and ','.
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
// eslint-disable-next-line no-control-regex
const clean = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

child.on('close', (code) => {
  const text = lines.map(clean);
  if (code === 0) {
    const summary =
      [...text]
        .reverse()
        .find((l) => /\b\d+ passed\b|ALL .*PASSED|Artifacts available|Tests\s+\d+/.test(l)) ??
      'passed';
    console.log(`::notice title=${escProp(title)}::${esc(summary.trim())}`);
  } else {
    // GitHub truncates each annotation at about 4 KB, so report every failing
    // test (Playwright "  1) …" / Vitest "FAIL …" blocks) separately, then the tail.
    const LIMIT = 3800;
    const blocks = [];
    let cur = null;
    for (const l of text) {
      if (/^\s{0,4}\d+\) |^\s*FAIL\s/.test(l)) {
        if (cur) blocks.push(cur);
        cur = [l];
      } else if (cur) cur.push(l);
    }
    if (cur) blocks.push(cur);
    for (const b of blocks.slice(0, 8)) {
      const body = b
        .filter((l) => l.trim())
        .join('\n')
        .slice(0, LIMIT);
      console.log(
        `::error title=${escProp(`${title}: ${b[0].trim().slice(0, 120)}`)}::${esc(body)}`,
      );
    }
    const tail = text
      .filter((l) => l.trim())
      .slice(-60)
      .join('\n')
      .slice(-LIMIT);
    console.log(`::error title=${escProp(`${title} (exit ${code})`)}::${esc(tail)}`);
  }
  process.exit(code ?? 1);
});
