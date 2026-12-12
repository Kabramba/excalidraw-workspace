# 02 — Architecture

## Processes and trust boundaries

```
Main process (Node, trusted)            src/main/
  app/       Electron wiring: window, app:// protocol, security, menu, quit, watcher, squirrel
  core/      Electron-free logic (unit-tested): files, backups, stores, policies
  ipc/       router.ts: zod validation + sender-origin check for every channel
        ▲ ipcRenderer.invoke                  │ webContents.send (events)
Preload (sandboxed)                      src/preload/preload.ts
  exposes ONLY window.exw = { invoke, on, getPathForFile }  (channel allowlist)
        ▲                                     │
Renderer (Chromium sandbox, untrusted)   src/renderer/
  workspace.ts (tabs, commands, session sync)
  editor/doc-controller.ts (one per tab; executes the save machine's effects)
  state/save-machine.ts (pure reducer)   editor/EditorHost.tsx (one <Excalidraw> per tab)
```

[CODE] the paths shown. The renderer has no Node, no filesystem and no arbitrary paths. Main owns all paths and issues opaque `docId`s (format `d_` + 32 hex characters, `DOC_ID_RE` in `src/shared/model.ts`). The one path-accepting entry point is drag-and-drop (`docs:openPaths`), which `checkOpenPath` validates in `src/main/core/path-policy.ts`.

## Module map

**`src/main/core/`** (no `electron` import; unit-tested against real temp directories):

| Module | Responsibility |
|---|---|
| `document-service.ts` | Open, reload, save (the main-side algorithm), Save As, external-change classification, backups list/read, restore-over-broken. Per-document mutex. |
| `atomic-write.ts` | Temp file + fsync + rename (+ directory fsync on POSIX); Windows lock-retry and read-only rules |
| `excalidraw-file.ts` | Parse/validate `.excalidraw` JSON without Excalidraw; count live elements; preserve unknown top-level keys |
| `backup-store.ts`, `retention.ts` | Gzip snapshots with metadata in the filename; retention planner |
| `shrink-guard.ts` | Decides when a save deletes "too much" |
| `stores.ts` | `RecoveryStore`, `SessionStore`, `PrefsStore`, `RecentStore`, `LibraryStore` |
| `path-policy.ts` | Validates externally supplied paths (POSIX and Windows rules) |
| `paths.ts` | App directories per platform (XDG on Linux; `%APPDATA%` / `%LOCALAPPDATA%` on Windows) |
| `url-policy.ts` | `app://` URL → file mapping, CSP strings, network allowlist |
| `argv.ts`, `shortcuts.ts`, `win-integration.ts`, `mutex.ts`, `json-file.ts`, `document-registry.ts` | Command-line files; app shortcuts; Windows registry/shortcut commands; helpers |

**`src/main/app/`**:
- `controller.ts`: IPC handlers, bootstrap tab list.
- `main.ts` (in `src/main/`): startup order: Squirrel hook → single-instance lock → window.
- `quit.ts`, `watcher.ts` (chokidar), `menu.ts`, `protocol.ts`, `security.ts`, `window.ts`, `squirrel.ts`, `test-report.ts`.

**`src/shared/`** (shared by every process):
- `model.ts`: types.
- `schemas.ts`: zod.
- `ipc.ts`: channel → request schema / response type map, plus events.
- `channels.ts`: plain allowlists for the preload. A compile-time check keeps `channels.ts` and `ipc.ts` in sync.

## IPC contract

[CODE] `src/shared/ipc.ts`, `src/shared/channels.ts`

- **Request channels** (prefixed `exw:` on the wire):
  - documents: `docs:openDialog`, `docs:openPaths`, `docs:newUntitled`, `docs:save`, `docs:saveAs`, `docs:reload`, `docs:close`, `docs:reportLoadFailure`, `docs:reveal`, `docs:followRename`, `docs:checkExternal`, `docs:snapshotBeforeRestore`, `docs:restoreOverBroken`;
  - backups and recovery: `backups:list`, `backups:read`, `recovery:put`, `recovery:clear`;
  - session and preferences: `session:update`, `prefs:get`, `prefs:set`;
  - library: `library:load`, `library:save`, `library:importPath`;
  - app: `shell:openExternal`, `app:bootstrap`, `app:flushDone`.
- **Events, main → renderer:** `menu:command`, `docs:opened`, `docs:externalChange`, `app:flushRequest`, `theme:changed`, `library:changed`, `recent:changed`.
- **Validation:** every request payload has a `.strict()` zod schema (unknown keys rejected), and main checks that the sender frame is `app://excalidraw-workspace` (or the Vite dev origin in development).

## Data flow of one edit

1. Excalidraw `onChange` fires; it fires on pointer moves too.
2. `DocController.onChange` runs a 250 ms throttled scene key, which dispatches `CHANGED`.
3. The state machine moves to `dirty` and arms the debounce (`autosaveDelayMs`, default 1500).
4. When the debounce fires (`DEBOUNCE`), the controller serializes with Excalidraw's `serializeAsJSON(..., 'local')` and sends `docs:save`.
5. In main, `DocumentService.save`: conflict check (content hash) → shrink guard → pre-session snapshot → identical-bytes skip → `atomicWrite` → background `save` snapshot + prune.
6. The result goes back as `SAVE_RESULT`, and the state becomes `clean` / `conflict` / `confirm-shrink` / `error` / `missing`.

Details in 03.

## Storage locations

[CODE] `src/main/core/paths.ts`

| | Linux | Windows |
|---|---|---|
| Settings, session, recent (Electron `userData`) | `~/.config/excalidraw-workspace` | `%APPDATA%\excalidraw-workspace` |
| Backups, recovery, library | `~/.local/share/excalidraw-workspace` | `%LOCALAPPDATA%\excalidraw-workspace` |

Absolute `XDG_CONFIG_HOME` / `XDG_DATA_HOME` override these on every platform; the tests rely on that.
