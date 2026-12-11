import path from 'node:path';

export const APP_SCHEME = 'app';
export const APP_HOST = 'excalidraw-workspace';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

export const PROD_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * CSP for Excalidraw's font-subsetting worker only. Its Emscripten (embind)
 * glue builds functions with `new Function`, so it needs 'unsafe-eval'. A
 * dedicated worker has no DOM and no access to the preload bridge; the page
 * itself keeps PROD_CSP.
 */
export const SUBSET_WORKER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'",
  "connect-src 'self' data: blob:",
].join('; ');

export function cspForAsset(file: string): string {
  return /(^|[\\/])subset-worker\.chunk[^\\/]*\.js$/.test(file) ? SUBSET_WORKER_CSP : PROD_CSP;
}

/** Dev-only: Vite HMR needs inline/eval scripts and a websocket. */
export function devCsp(devOrigin: string): string {
  const ws = devOrigin.replace(/^http/, 'ws');
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' ${devOrigin}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    `connect-src 'self' data: blob: ${devOrigin} ${ws}`,
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "object-src 'none'",
  ].join('; ');
}

/**
 * Maps an app:// URL to a file under `rootDir`, or null if it is outside
 * the root or names a different host.
 */
export function resolveAppUrl(url: string, rootDir: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${APP_SCHEME}:` || parsed.host !== APP_HOST) {
    return null;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;
  const rel = path.posix.normalize(pathname).replace(/^\/+/, '') || 'index.html';
  const full = path.resolve(rootDir, rel);
  const back = path.relative(rootDir, full);
  if (back.startsWith('..') || path.isAbsolute(back)) return null;
  return full;
}

const ALLOWED_SCHEMES = new Set([`${APP_SCHEME}:`, 'devtools:', 'data:', 'blob:']);

export interface NetPolicy {
  /** Extra allowed origin, e.g. the Vite dev server. */
  devOrigin?: string;
  /** If set, every cancelled request URL is appended to this file (tests). */
  netLogPath?: string;
}

export function isAllowedRequest(url: string, policy: NetPolicy): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (ALLOWED_SCHEMES.has(u.protocol)) return true;
  if (!policy.devOrigin) return false;
  const dev = new URL(policy.devOrigin);
  if (u.origin === dev.origin) return true;
  return u.protocol === 'ws:' && u.host === dev.host;
}

export function isSafeExternalUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isInternalUrl(url: string, devOrigin?: string): boolean {
  try {
    const u = new URL(url);
    // Node's URL reports origin "null" for non-special schemes like app:,
    // so compare scheme + host explicitly.
    const origin = `${u.protocol}//${u.host}`;
    return origin === APP_ORIGIN || (!!devOrigin && origin === devOrigin);
  } catch {
    return false;
  }
}
