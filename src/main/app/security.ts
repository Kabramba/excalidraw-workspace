import { app, shell, type Session, type WebContents } from 'electron';
import { appendFileSync } from 'node:fs';
import {
  devCsp,
  isAllowedRequest,
  isInternalUrl,
  isSafeExternalUrl,
  type NetPolicy,
} from '../core/url-policy';

export function hardenSession(ses: Session, policy: NetPolicy): void {
  // Chromium's spellchecker downloads Hunspell dictionaries from a Google CDN
  // in the browser process, bypassing webRequest. Turn it off and point any
  // remaining download at an address that cannot leave the machine.
  ses.setSpellCheckerEnabled(false);
  ses.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');

  ses.webRequest.onBeforeRequest((details, callback) => {
    if (isAllowedRequest(details.url, policy)) return callback({});
    console.warn(`[net] blocked ${details.method} ${details.url}`);
    if (policy.netLogPath) {
      try {
        appendFileSync(policy.netLogPath, `${details.url}\n`);
      } catch {
        /* best effort */
      }
    }
    callback({ cancel: true });
  });

  const devOrigin = policy.devOrigin;
  if (devOrigin) {
    const csp = devCsp(devOrigin);
    ses.webRequest.onHeadersReceived((details, callback) => {
      const headers = { ...details.responseHeaders };
      if (details.url.startsWith(devOrigin)) headers['Content-Security-Policy'] = [csp];
      callback({ responseHeaders: headers });
    });
  }

  // Excalidraw's "copy as PNG" needs clipboard write; nothing else is granted.
  const allowed = new Set(['clipboard-sanitized-write', 'clipboard-read']);
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

export function hardenWebContents(wc: WebContents, devOrigin?: string): void {
  wc.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const block = (event: Electron.Event, url: string) => {
    if (!isInternalUrl(url, devOrigin)) event.preventDefault();
  };
  wc.on('will-navigate', block);
  wc.on('will-redirect', block);
  wc.on('will-attach-webview', (event) => event.preventDefault());
}

export function installGlobalHardening(devOrigin?: string): void {
  app.on('web-contents-created', (_e, wc) => hardenWebContents(wc, devOrigin));
}
