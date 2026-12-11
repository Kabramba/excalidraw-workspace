import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const repoRoot = path.resolve(__dirname, '../../..');
export const fixturesDir = path.join(repoRoot, 'tests/fixtures');

export interface Profile {
  root: string;
  config: string;
  data: string;
  docs: string;
  netlog: string;
}

/** A throwaway XDG profile + documents folder so tests never touch real data. */
export function makeProfile(): Profile {
  // realpath: Windows temp dirs may be 8.3 short names (RUNNER~1) while the app
  // reports long real paths.
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'exw-e2e-')));
  const p = {
    root,
    config: path.join(root, 'config'),
    data: path.join(root, 'data'),
    docs: path.join(root, 'docs'),
    netlog: path.join(root, 'netlog.txt'),
  };
  for (const d of [p.config, p.data, p.docs]) mkdirSync(d, { recursive: true });
  return p;
}

export function removeProfile(p: Profile): void {
  rmSync(p.root, { recursive: true, force: true });
}

/** Copies a fixture into the profile's docs folder and returns its path. */
export function fixture(profile: Profile, name: string, as = name): string {
  const dest = path.join(profile.docs, as);
  copyFileSync(path.join(fixturesDir, name), dest);
  return dest;
}

export interface Launched {
  app: ElectronApplication;
  page: Page;
  profile: Profile;
}

export function electronArgs(extra: string[] = []): string[] {
  const args = [repoRoot, ...extra];
  // Electron refuses to start as root with the OS sandbox enabled. This flag
  // exists only in the test harness; see docs/PLAN.md D25.
  if (process.getuid?.() === 0) args.unshift('--no-sandbox');
  return args;
}

export function appEnv(
  profile: Profile,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    NODE_OPTIONS: '',
    XDG_CONFIG_HOME: profile.config,
    XDG_DATA_HOME: profile.data,
    EXW_TEST: '1',
    EXW_TEST_NETLOG: profile.netlog,
    ...extra,
  };
}

export async function launchApp(
  opts: { profile?: Profile; args?: string[]; env?: Record<string, string> } = {},
): Promise<Launched> {
  const profile = opts.profile ?? makeProfile();
  const app = await electron.launch({
    args: electronArgs(opts.args),
    cwd: profile.docs,
    env: appEnv(profile, opts.env),
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!(window as unknown as { __exw?: unknown }).__exw, null, {
    timeout: 30_000,
  });
  return { app, page, profile };
}
