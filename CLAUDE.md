# Excalidraw Workspace — notes for Claude sessions

Electron desktop app: tabbed editor for `.excalidraw` files with atomic autosave,
rolling backups and session restore. Linux (Ubuntu 24.04) only; ships as a `.deb`.
The design is in `docs/PLAN.md`; read the Decisions (§2) before changing behaviour.

## Commands

```bash
npm ci                         # install (Electron binary downloads on first run)
npm run assets                 # copy Excalidraw fonts into src/renderer/public (also run by start/package/make)
npm start                      # dev (Vite dev server + Electron); as root add: -- -- --no-sandbox
npm run check                  # lint (oxlint + oxfmt) + typecheck + unit tests
npm test                       # Vitest unit tests (src/**/*.test.ts)
npm run build                  # = electron-forge package; writes .vite/ (used by e2e) and out/
npm run e2e                    # Playwright e2e against the built .vite/ output, under xvfb-run
npm run test:e2e               # build + e2e
npm run make                   # build the .deb into out/make/deb/x64/
```

## Layout

- `src/main/` — main process. `core/` is Electron-free (unit tested with real temp dirs);
  `app/` wires Electron APIs (window, protocol, security, menus…); `ipc/` validates and routes.
- `src/preload/preload.ts` — the only bridge; exposes `window.exw`.
- `src/renderer/` — React app; each tab hosts its own `<Excalidraw>`.
- `src/shared/` — IPC types and zod schemas shared by all processes.
- `tests/e2e/` — Playwright `_electron` tests; `tests/fixtures/` — sample files.
- `packaging/` — deb scripts, desktop template, MIME XML, icons.

## Conventions

- Production renderer is served from `app://excalidraw-workspace/` (custom protocol, strict CSP).
  Never load remote content; the session blocks every non-local request.
- The renderer never sees arbitrary paths/fs. Main owns paths and issues opaque `docId`s.
  Every IPC payload is validated with zod (`.strict()`) in main.
- Pure logic goes in `src/main/core` or `src/renderer/state` with unit tests next to it.
- Formatting: oxfmt (single quotes, width 100). Lint: oxlint.
- e2e runs as root in the cloud VM, so the harness adds `--no-sandbox`; main then skips
  `app.enableSandbox()`. Do not add `--no-sandbox` anywhere else.
- One commit per milestone; never push to `main`.
