import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAllowedRequest, isInternalUrl, isSafeExternalUrl, resolveAppUrl } from './url-policy';

const root = path.resolve('/opt/app/renderer/main_window');
const under = (...p: string[]) => path.join(root, ...p);

describe('resolveAppUrl', () => {
  it('maps paths under the root', () => {
    expect(resolveAppUrl('app://excalidraw-workspace/index.html', root)).toBe(under('index.html'));
    expect(resolveAppUrl('app://excalidraw-workspace/', root)).toBe(under('index.html'));
    expect(resolveAppUrl('app://excalidraw-workspace/assets/a%20b.js?x=1', root)).toBe(
      under('assets', 'a b.js'),
    );
  });

  it('refuses traversal, other hosts and other schemes', () => {
    expect(resolveAppUrl('app://excalidraw-workspace/../../etc/passwd', root)).toBe(
      under('etc', 'passwd'),
    );
    expect(resolveAppUrl('app://excalidraw-workspace/%2e%2e/%2e%2e/etc/passwd', root)).toBe(
      under('etc', 'passwd'),
    );
    expect(resolveAppUrl('app://excalidraw-workspace/..%2f..%2fetc%2fpasswd', root)).toBe(
      under('etc', 'passwd'),
    );
    expect(resolveAppUrl('app://evil/index.html', root)).toBeNull();
    expect(resolveAppUrl('file:///etc/passwd', root)).toBeNull();
    expect(resolveAppUrl('app://excalidraw-workspace/a%00b', root)).toBeNull();
    expect(resolveAppUrl('app://excalidraw-workspace/%E0%A4%A', root)).toBeNull();
  });

  it('refuses encoded backslash traversal on every platform', () => {
    // On Windows "..\\..\\windows" would escape the root; on POSIX the guard
    // is conservative and refuses any relative path starting with "..".
    expect(
      resolveAppUrl('app://excalidraw-workspace/..%5C..%5Cwindows%5Cwin.ini', root),
    ).toBeNull();
  });
});

describe('network policy', () => {
  it('allows only local schemes in production', () => {
    expect(isAllowedRequest('app://excalidraw-workspace/x.js', {})).toBe(true);
    expect(isAllowedRequest('data:font/woff2;base64,AA', {})).toBe(true);
    expect(isAllowedRequest('blob:app://excalidraw-workspace/uuid', {})).toBe(true);
    expect(isAllowedRequest('https://esm.sh/@excalidraw/x', {})).toBe(false);
    expect(isAllowedRequest('http://localhost:5173/', {})).toBe(false);
    expect(isAllowedRequest('file:///etc/passwd', {})).toBe(false);
    expect(isAllowedRequest('wss://oss-collab.excalidraw.com', {})).toBe(false);
    expect(isAllowedRequest('not a url', {})).toBe(false);
  });

  it('allows the dev server only when configured', () => {
    const p = { devOrigin: 'http://localhost:5173' };
    expect(isAllowedRequest('http://localhost:5173/src/main.tsx', p)).toBe(true);
    expect(isAllowedRequest('ws://localhost:5173/', p)).toBe(true);
    expect(isAllowedRequest('http://localhost:5174/', p)).toBe(false);
  });

  it('external links must be https', () => {
    expect(isSafeExternalUrl('https://github.com/excalidraw')).toBe(true);
    expect(isSafeExternalUrl('http://example.com')).toBe(false);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
  });

  it('internal navigation is same-origin only', () => {
    expect(isInternalUrl('app://excalidraw-workspace/index.html')).toBe(true);
    expect(isInternalUrl('https://excalidraw.com')).toBe(false);
  });
});

describe('cspForAsset', () => {
  it('relaxes eval only for the font subsetting worker', async () => {
    const { cspForAsset, PROD_CSP, SUBSET_WORKER_CSP } = await import('./url-policy');
    expect(cspForAsset('/r/assets/subset-worker.chunk-AbC123.js')).toBe(SUBSET_WORKER_CSP);
    expect(cspForAsset('D:\\a\\r\\assets\\subset-worker.chunk-AbC123.js')).toBe(SUBSET_WORKER_CSP);
    expect(cspForAsset('/r/index.html')).toBe(PROD_CSP);
    expect(cspForAsset('/r/assets/index-x.js')).toBe(PROD_CSP);
    expect(cspForAsset('/r/assets/subset-worker.chunk-x.js.map')).toBe(PROD_CSP);
    expect(PROD_CSP).not.toContain("'unsafe-eval'");
  });
});
