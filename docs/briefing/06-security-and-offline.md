# 06 — Security model and offline guarantee

Goal: the app must never touch the network at runtime, and a compromised renderer (for example, a malicious `.excalidraw` file exploiting the editor) must not be able to read or write arbitrary files. Labels are explained in [00-ground-rules.md](00-ground-rules.md).

## 1. Process boundaries

| Layer | Setting | Evidence |
|---|---|---|
| BrowserWindow | `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` (also in workers), `webSecurity: true`, `spellcheck: false` | [CODE] `src/main/app/window.ts` |
| App-wide sandbox | `app.enableSandbox()`, skipped **only** when `--no-sandbox` is on the command line (the e2e harness runs as root) | [CODE] `src/main/main.ts` |
| Electron fuses | `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `EnableEmbeddedAsarIntegrityValidation` on, `OnlyLoadAppFromAsar` on, `GrantFileProtocolExtraPrivileges` off, `EnableCookieEncryption` on | [CODE] `forge.config.mts` (`FuseV1Options`) |
| Preload | exposes only `window.exw = { invoke, on, getPathForFile }`, with an allowlist of channels and events | [CODE] `src/preload/preload.ts` |

## 2. IPC contract

- Every channel is declared twice: zod request schema plus response type in `src/shared/ipc.ts`, and the name in `src/shared/channels.ts`. A compile-time check keeps them in sync. [CODE]
- The router validates **every** request with a strict zod schema and checks that the sender frame's origin is the app's own origin. [CODE] `src/main/ipc/router.ts`
- **Main owns all paths.** The renderer refers to documents by opaque `docId` (`d_` + 32 hex). A path from the renderer is accepted only in a few places (open, drop, recent), and goes through `checkOpenPath` (`src/main/core/path-policy.ts`): absolute only; Windows device paths (`\\?\`, `\\.\`), NT paths and alternate-data-stream colons rejected; realpath'd before use. [CODE] [TEST] `path-policy.test.ts`
- `shell:openExternal` accepts `https:` URLs only. [CODE]

## 3. Offline enforcement (defence in depth)

1. **Page CSP** (HTTP header from the `app://` handler, not a meta tag): `script-src 'self'`, `frame-src 'none'`, `base-uri 'none'`, `form-action 'none'`, no remote origins. [CODE] `src/main/core/url-policy.ts` `cspForAsset`
2. **One exception:** files matching `subset-worker.chunk*.js` (either path separator) are served with `'unsafe-eval'`, because Excalidraw's font-subsetting worker uses Emscripten embind. They are served as JavaScript, so the relaxed CSP never applies to a document. [CODE] [TEST] `url-policy.test.ts`. A Windows-only bug here (backslash paths) was found by CI; see 09.
3. **`webRequest` filter:** only `app:`, `data:`, `blob:` and `devtools:` requests pass; everything else is cancelled. Other `app://` hosts get 403 from the protocol handler. [CODE] `src/main/app/security.ts`, `src/main/app/protocol.ts`
4. **Navigation:** `will-navigate` and `will-redirect` block non-app URLs; `setWindowOpenHandler` always denies and hands `https:` links to the OS browser; `will-attach-webview` is blocked. Installed via `web-contents-created`, so it covers every webContents. [CODE]
5. **Permissions:** only clipboard read/write are granted. [CODE]
6. **Build-time:** the Vite plugin `excalidrawOffline` strips Excalidraw's hard-coded `esm.sh` font fallback and **fails the build** if the code pattern changes. Fonts are served from `/excalidraw-assets/`. [CODE] `vite.renderer.config.mts`
7. **Spellcheck** is disabled and its dictionary URL points at 127.0.0.1, so Chromium's browser process never downloads dictionaries. [CODE]

**Testing it:** the e2e test `no connection attempts at all` starts Chromium with a refusing proxy for *all* traffic, so it also catches browser-process requests that `webRequest` cannot see. [TEST] [VM-LINUX] [CI-WIN]. The installed-package smoke tests (`scripts/smoke-installed.mjs`) also report `networkAttempts: 0`. [VM-LINUX] for the `.deb`, [CI-WIN] for the Squirrel install.

## 4. Test hooks

Test-only behaviour exists only when `EXW_TEST=1`: `window.__exw`, `EXW_TEST_REPORT`, and (since the review fixes) `EXW_TEST_NETLOG`. [CODE] `src/main/main.ts`

Note: `EXW_TEST=1` is honoured even in packaged builds (it enables a DevTools menu item and `window.__exw`). Anyone who can set the app's environment already runs with the user's rights, so this was judged low risk. [CODE]

## 5. Known limits (accepted, documented)

- UNC paths (`\\server\share\…`) are allowed on purpose, so network shares work. A tampered `session.json` could therefore make main touch an SMB or WebDAV host while resolving a path. That needs local write access to the profile, so it is a hardening note, not a bug. [CODE] `src/shared/schemas.ts` `ABSOLUTE_PATH`
- The Windows installer is **unsigned**: SmartScreen will warn. [MANUAL-PENDING]
- AppArmor behaviour on a real Ubuntu 24.04 desktop: [MANUAL-PENDING]. The `.deb` ships `chrome-sandbox` as 4755 root; `scripts/verify-deb.sh` checks that the app refuses to start when the helper is not setuid. [VM-LINUX]

## 6. Reuse notes for another Electron app

- Copy the pattern, not just the settings: CSP served as a header by a privileged custom protocol, plus a `webRequest` allowlist, plus a refusing-proxy e2e test. Each layer catches what the others miss.
- If you embed Excalidraw offline, you **must** handle the `esm.sh` fallback and the subset worker's `unsafe-eval` need; see 04.
