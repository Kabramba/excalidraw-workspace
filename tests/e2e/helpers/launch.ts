import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const repoRoot = path.resolve(__dirname, '../../..');

export interface Profile {
  root: string;
  config: string;
  data: string;
  netlog: string;
}

/** A throwaway XDG profile so tests never touch real user data. */
export function makeProfile(): Profile {
  const root = mkdtempSync(path.join(os.tmpdir(), 'exw-e2e-'));
  const config = path.join(root, 'config');
  const data = path.join(root, 'data');
  mkdirSync(config, { recursive: true });
  mkdirSync(data, { recursive: true });
  return { root, config, data, netlog: path.join(root, 'netlog.txt') };
}

export interface Launched {
  app: ElectronApplication;
  page: Page;
  profile: Profile;
}

export async function launchApp(
  opts: { profile?: Profile; args?: string[]; env?: Record<string, string> } = {},
): Promise<Launched> {
  const profile = opts.profile ?? makeProfile();
  const args = [repoRoot, ...(opts.args ?? [])];
  // Electron refuses to start as root with the OS sandbox enabled. This flag
  // exists only in the test harness; see docs/PLAN.md D25.
  if (process.getuid?.() === 0) args.unshift('--no-sandbox');
  const app = await electron.launch({
    args,
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      XDG_CONFIG_HOME: profile.config,
      XDG_DATA_HOME: profile.data,
      EXW_TEST: '1',
      EXW_TEST_NETLOG: profile.netlog,
      ...opts.env,
    },
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.excalidraw', { timeout: 30_000 });
  return { app, page, profile };
}
