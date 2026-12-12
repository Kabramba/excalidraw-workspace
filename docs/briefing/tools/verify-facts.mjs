#!/usr/bin/env node
// Checks every fact in docs/briefing/facts.json against the code: each `pattern`
// must match in `file` (or must not, for `absent: true`). Exits 1 on any drift,
// so a stale briefing fails loudly instead of misleading the next agent.
// Usage: node docs/briefing/tools/verify-facts.mjs [--json]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { facts } = JSON.parse(readFileSync(path.join(root, 'docs/briefing/facts.json'), 'utf8'));
const CODE = /\.(ts|tsx|mts|mjs)$/;

function filesOf(p) {
  if (statSync(p).isFile()) return [p];
  const out = [];
  for (const name of readdirSync(p)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(p, name);
    if (statSync(full).isDirectory()) out.push(...filesOf(full));
    else if (CODE.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const results = facts.map((f) => {
  const target = path.join(root, f.file);
  if (!existsSync(target)) return { ...f, ok: false, why: `missing file ${f.file}` };
  let re;
  try {
    re = new RegExp(f.pattern, 'm');
  } catch (err) {
    return { ...f, ok: false, why: `bad pattern: ${err.message}` };
  }
  const hits = filesOf(target).filter((p) => re.test(readFileSync(p, 'utf8')));
  const ok = f.absent ? hits.length === 0 : hits.length > 0;
  const why = ok
    ? ''
    : f.absent
      ? `must be absent but found in ${hits.map((h) => path.relative(root, h)).join(', ')}`
      : `pattern not found in ${f.file}`;
  return { ...f, ok, why };
});

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results.map(({ id, ok, why }) => ({ id, ok, why })), null, 2));
} else {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.id}: ${r.claim}${r.ok ? '' : `\n     -> ${r.why}`}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} facts verified${failed ? `, ${failed} DRIFTED` : ''}.`);
process.exit(failed ? 1 : 0);
