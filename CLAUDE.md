# Excalidraw Workspace — notes for Claude sessions

This is an Electron desktop app: a tabbed editor for `.excalidraw` files with atomic
autosave, rolling backups, crash recovery and session restore. It targets Linux
(Ubuntu 24.04, ships as a `.deb`) and Windows 10/11 (Squirrel installer + portable ZIP).
Pinned stack: Electron 45.1.0, `@excalidraw/excalidraw` 0.18.1, React 19.3.1, Forge 8.0.1.

- The design is in `docs/PLAN.md`. Read §2 (Decisions), §17 (Implementation notes) and the
  errata at the end before changing behaviour; §1–§16 predate the code.
- `docs/briefing/` is the indexed briefing for other agents. Keep `docs/briefing/facts.json`
  true: `node docs/briefing/tools/verify-facts.mjs` must pass.
- Users read `README.md`.

## Commands

```bash
npm ci                    # install (the Electron binary downloads on first run)
npm start                 # dev: Vite dev server + Electron; as root: npm start -- -- --no-sandbox
npm run check             # oxlint + oxfmt --check + tsc + Vitest unit tests
npm run lint:fix          # oxlint --fix + oxfmt --write
npm test                  # unit tests only (src/**/*.test.ts)
npm run build             # = npm run package; writes .vite/ (used by e2e) and out/
npm run e2e               # Playwright e2e against .vite/ under xvfb-run (needs a build)
npm run test:e2e          # build + e2e
npm run make              # .deb -> out/make/deb/x64/excalidraw-workspace_0.1.0-1_amd64.deb
sudo bash scripts/verify-deb.sh   # inspect, lintian, install, smoke test (non-root, both sandbox modes), purge
npm run make              # on Windows: out/make/squirrel.windows/x64/ExcalidrawWorkspaceSetup.exe + out/make/zip/win32/x64/*.zip
npm run verify:windows    # Windows only: silent install, registry/shortcut/association checks, smoke test, uninstall
node scripts/gen-ico.mjs  # rebuild packaging/icons/excalidraw-workspace.ico from the PNGs
npm run notices           # regenerate THIRD_PARTY_NOTICES (also run by package/make)
node scripts/gen-fixtures.mjs     # regenerate tests/fixtures
CHROMIUM=/opt/pw-browsers/chromium node scripts/gen-icons.mjs  # re-render icon PNGs
```

## Layout

- **`src/main/core/`** — Electron-free logic, unit tested against real temp directories:
  - `document-service.ts`: open, save (PLAN §7.3), Save As, external-change classification, restore.
  - `atomic-write.ts`, `excalidraw-file.ts`, `backup-store.ts`, `retention.ts`, `shrink-guard.ts`.
  - `stores.ts`: recovery, session, prefs, recent files, library.
  - `path-policy.ts`, `url-policy.ts` (CSP and network policy), `shortcuts.ts`.
- **`src/main/app/`** — the Electron wiring:
  - `controller.ts` (IPC handlers, bootstrap tab list), `window.ts`, `protocol.ts` (`app://`).
  - `security.ts`, `menu.ts`, `quit.ts` (flush on quit), `watcher.ts` (chokidar), `test-report.ts`.
- **`src/main/ipc/router.ts`** — strict zod validation plus a sender-origin check for every channel.
- **`src/shared/`** — `model.ts` (types), `schemas.ts` (zod), `ipc.ts` (channel ↔ request/response map), `channels.ts`.
- **`src/preload/preload.ts`** — exposes only `window.exw = { invoke, on, getPathForFile }`.
- **`src/renderer/`** — the React UI:
  - `workspace.ts`: tabs, commands, session sync.
  - `editor/doc-controller.ts`: one per tab; runs the save machine's effects.
  - `state/save-machine.ts`: the pure save state machine, with tests.
  - `editor/EditorHost.tsx`: one `<Excalidraw>` per tab.
  - `editor/library.ts`: the shared library.
  - `components/*`.
- **`tests/e2e/`** — Playwright `_electron` tests. Helpers live in `tests/e2e/helpers/`.
- **`packaging/`** — `maker-deb-plus.ts` (the custom deb maker), deb scripts, desktop template, MIME XML, icons, licenses.

## Conventions and gotchas

- **Paths and IPC.**
  - Main owns all filesystem paths. The renderer refers to documents only by `docId`.
  - Every new IPC channel needs entries in `src/shared/ipc.ts` (zod schema plus response
    type) and `src/shared/channels.ts`; a compile-time check keeps the two in sync.
- **Offline.**
  - Production loads from `app://excalidraw-workspace/`, with the page CSP `script-src 'self'`.
  - Only the font-subsetting worker script is served with `'unsafe-eval'` (Emscripten embind).
  - Never add a remote origin.
  - The e2e test `no connection attempts at all` routes all Chromium traffic through a
    refusing proxy, so it catches browser-process requests that `webRequest` cannot see
    (e.g. spellcheck dictionary downloads).
- **Excalidraw quirks.** These are handled in code; keep them working:
  - It always appends an `esm.sh` font fallback. The Vite plugin `excalidrawOffline` strips
    it and fails the build if the pattern changes.
  - The subset worker must not import the entry chunk. `vite.renderer.config.mts` gives its
    dependency closure its own chunk.
  - An instance mounted while hidden drops its first pointer-down. Tabs are lazily mounted
    on first activation, and focus is moved explicitly on every switch.
  - `onChange` fires on pointer moves. The dirty key (`editor/scene-key.ts`) is throttled to
    250 ms and must be re-synced before any decision (see `DocController.dispatch`).
- **Testing.**
  - e2e runs as root in the cloud VM, so the harness adds `--no-sandbox` and main skips
    `app.enableSandbox()`. Do not add `--no-sandbox` anywhere else.
  - App shortcuts are handled in `before-input-event`. Playwright's CDP keys bypass it, so
    use `xkey()` (xdotool on Linux, `sendInputEvent` on Windows) in tests.
  - Test hooks exist only when `EXW_TEST=1`: `window.__exw`, `EXW_TEST_NETLOG` and
    `EXW_TEST_REPORT`.
- **Packaging.**
  - Electron's release zip has 0666/0777 file modes; `MakerDebPlus.normalizePermissions`
    fixes them. Keep `chrome-sandbox` at 4755.
- **Windows.**
  - This cloud VM is Linux: Windows is built and tested only by
    `.github/workflows/windows.yml` (unit, e2e, installer verification). Results come back as
    check-run annotations written by `scripts/ci-step.mjs`; read them with
    `gh api repos/Kabramba/excalidraw-workspace/check-runs/<id>/annotations` (the Actions log
    API is not reachable from here).
  - Platform rules live in pure modules with a `platform` / `path.win32` parameter
    (`paths.ts`, `argv.ts`, `path-policy.ts`, `atomic-write.ts`, `win-integration.ts`), so the
    Windows branches are unit-tested on Linux too. Keep new platform logic testable that way.
  - Squirrel package id is `excalidraw_workspace` (no dashes). Install/update/uninstall hooks
    in `src/main/app/squirrel.ts` create shortcuts and the per-user `.excalidraw`
    association; the nuspec template in `packaging/windows/` has no `iconUrl` (it would make
    the installer download an icon).
  - Test profiles must be realpath'd (Windows temp dirs can be 8.3 short names), and the e2e
    `xkey()` helper uses `webContents.sendInputEvent` on Windows (it still goes through
    `before-input-event`; SendKeys was flaky because of focus).
- **Style.**
  - Formatting is oxfmt (single quotes, width 100); linting is oxlint.
  - Pure logic goes in `core/` or `state/`, with tests next to it.
- **Git.** One commit per milestone or fix, on a feature branch. Never push to `main`.
