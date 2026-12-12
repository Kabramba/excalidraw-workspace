# Excalidraw Workspace — Implementation Plan

Status: **approved and implemented** (M0–M9). See §17 for deviations found during implementation.
Date: 2026-10-28. Target: Ubuntu 24.04 LTS (amd64), distributed as a `.deb`.

This plan covers what we are building and why each piece is shaped the way it is. Sections:

1. [Version research](#1-version-research)
2. [Decisions](#2-decisions)
3. [Architecture and process boundaries](#3-architecture-and-process-boundaries)
4. [Module / file layout](#4-module--file-layout)
5. [IPC contract](#5-ipc-contract-typed)
6. [Document and tab state model](#6-document-and-tab-state-model)
7. [Save pipeline state machine](#7-save-pipeline-state-machine)
8. [Backups and retention](#8-backups-and-retention)
9. [Recovery buffer, session restore, quit](#9-recovery-buffer-session-restore-quit)
10. [External changes (file watcher)](#10-external-changes-file-watcher)
11. [App shell: menus, shortcuts, single instance, theme, libraries](#11-app-shell)
12. [Offline assets and security](#12-offline-assets-and-security)
13. [Packaging plan (.deb)](#13-packaging-plan-deb)
14. [Test plan](#14-test-plan)
15. [Risks and unknowns](#15-risks-and-unknowns)
16. [Milestones](#16-milestones)
17. [Implementation notes and deviations](#17-implementation-notes-and-deviations)

---

## 1. Version research

Checked against the npm registry on 2026-10-28 from this VM:

| Package | Latest | Pin | Notes |
|---|---|---|---|
| `electron` | 45.1.0 (45.0.0 published 2026-10-21) | **45.1.0** (exact) | Needs Node ≥ 22.12. Fallback: 44.10.x, see Decisions D2. |
| `@electron-forge/cli`, `plugin-vite`, `maker-deb`, `plugin-fuses` | 8.0.1 (2026-09-29) | **8.0.1** (exact, all `@electron-forge/*` in lockstep) | Forge 8 needs Node ≥ 22.13. |
| `electron-installer-debian` (optional dep of `maker-deb`) | 4.0.0 | via maker-deb | Builds with `dpkg-deb --root-owner-group`. Needs no fpm, and since dpkg ≥ 1.19 it does not need fakeroot either. |
| `@excalidraw/excalidraw` | **0.18.1** (2026-04-20; 0.18.0 was 2025-03) | **0.18.1** (exact) | ESM-only. Peer deps: `react`/`react-dom` `^17.0.2 \|\| ^18.2.0 \|\| ^19.0.0`. |
| `react`, `react-dom` | 19.3.1 | **19.3.x** (`~`) | Within Excalidraw's `^19.0.0` peer range. |
| `vite` | 8.3.5 | `^8.3` | The Forge 8 Vite template requires `vite ^8`. |
| `@vitejs/plugin-react` | 6.1.2 | `^6.1` | Peer `vite ^8`. |
| `typescript` | 7.0.2 (native port) / 6.0.3 | **`~6.0`** | The Forge 8 template pins `typescript ^6`. TS 7 is a different compiler, so it stays a follow-up. |
| `vitest` | 5.0.5 | `^5.0` | Peer `vite ^6.4 \|\| ^7 \|\| ^8`. |
| `@playwright/test` | 1.64.1 | `^1.64` | Only `_electron` and `connectOverCDP` are used, so no browser download (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`). |
| `chokidar` | 6.0.0 | `^6.0` | Node ≥ 22.22 (the VM has 22.22.0). |
| `zod` | 4.6.7 | `^4.6` | IPC payload validation in main. |

What the Excalidraw 0.18.1 package contains (inspected from the tarball):

- **Exports used here:** `Excalidraw`, `MainMenu`, `WelcomeScreen`, `serializeAsJSON`, `serializeLibraryAsJSON`, `restore`, `restoreElements`, `restoreAppState`, `loadFromBlob`, `loadLibraryFromBlob`, `hashElementsVersion`, `getNonDeletedElements`, `CaptureUpdateAction`, `useHandleLibrary`, `MIME_TYPES`.
- **Scene version:** `getSceneVersion` is marked *"@deprecated unsafe, use hashElementsVersion instead"*. We use `hashElementsVersion`.
- **What a file stores from appState:** `cleanAppStateForExport` keeps only `gridModeEnabled`, `viewBackgroundColor`, `gridSize` and `gridStep`. Scroll and zoom are not part of the file format, so they go in the session file.
- **Fonts:** the `fonts/` directory in `dist/prod` is 14 MB (Excalifont, Virgil, Nunito, Lilita, Comic Shanns, Cascadia, Liberation, Assistant, Xiaolai). Font URLs come from `window.EXCALIDRAW_ASSET_PATH`, which may be a string or an array, and otherwise fall back to `esm.sh`. Font subsetting for export runs in a module worker created with `new Worker(new URL(..., import.meta.url), {type: "module"})`.
- **Network endpoints in the bundle** (all must stay unreachable): `oss-ai.excalidraw.com` (text-to-diagram), `oss-collab.excalidraw.com`, `json.excalidraw.com`, firebase room persistence, `libraries.excalidraw.com`, Excalidraw+ links, embed hosts (YouTube, Vimeo, Twitter, Reddit, Figma, Giphy, gists), and `esm.sh` (default asset CDN).
- **Clipboard with several instances:** `copy`, `cut` and `paste` listeners are attached to `document`, but each one first checks `excalidrawContainerRef.current.contains(document.activeElement)`. Several mounted instances therefore do not paste into each other. `keydown` stays on the container because `handleKeyboardGlobally` defaults to false. `resize`, `blur` and `keyup` on window/document reach every instance, which is cheap.
- **No license file:** the npm tarball has no LICENSE file (its `package.json` only says MIT). The MIT text (`Copyright (c) 2020 Excalidraw`) will come from the upstream repo. The bundled fonts have their own licenses (mostly SIL OFL 1.1), which also go into `THIRD_PARTY_NOTICES`.

What `electron-installer-debian` 4.0.0 does by default (inspected):

- It sets `chrome-sandbox` to mode `4755` in the staging directory, and `--root-owner-group` makes it `root:root` inside the package. We still add an explicit `postinst` fix as a second guard, and we verify it (see §13).
- Its default `.desktop` template uses `Exec=<name> %U`, but we need `%F`, so we ship our own `desktopTemplate`.
- Its default `Depends` is `libgtk-3-0, libnotify4, libnss3, libxtst6, xdg-utils, libatspi2.0-0, libdrm2, libgbm1, libxcb-dri3-0, libsecret-1-0, <trash alternatives>`. It has no `libasound2`, `libcups2`, etc., even though Electron links them. We override the list (see §13).

Facts about this VM that shape verification:

- Ubuntu 24.04.5, Node 22.22.0, npm 10.9.4, `dpkg-deb`, `xvfb-run` and `useradd`/`runuser` are present. `lintian`, `fakeroot` and `desktop-file-utils` can be installed with apt.
- **The kernel has no AppArmor** (`/sys/kernel/security/apparmor` is absent, and so is `kernel.apparmor_restrict_unprivileged_userns`), so the Ubuntu 24.04 user-namespace restriction cannot be reproduced exactly here (see §13.4).
- We run as root, and Electron refuses to run as root without `--no-sandbox`. Sandbox-on verification therefore runs as a throwaway non-root user.
- GitHub release downloads (Electron binaries) and `raw.githubusercontent.com` are reachable through the proxy.

---

## 2. Decisions

Each item below is a call I made without asking. Change any of them in review.

- **D1. Stack as specified:** Electron + Forge 8 (Vite + TypeScript template) + React 19 + Vite 8 + Vitest + Playwright. One deviation: **TypeScript 6.0**, not 7, because the Forge 8 template pins `^6`, and TS 7 (the Go port) changes the compiler API and some flags. We can revisit it once Forge moves.
- **D2. Electron 45.1.0, pinned exactly.** It is the newest major, which gives the longest support window. It came out a week ago, so if Forge 8.0.1, Playwright `_electron` or the sandbox misbehave on it, we drop to **44.10.x**. Whichever we end up on is recorded in `CLAUDE.md`.
- **D3. Production renderer is served from a custom privileged scheme `app://excalidraw-workspace/`** (via `protocol.handle`), not `file://`. Chromium will not `fetch()` `file://` URLs and gives `file://` pages an opaque origin, which breaks module workers. Excalidraw needs both, for font loading and for the font-subsetting worker. A real origin also lets the CSP say `'self'`. In development, Vite's dev server is used with a relaxed, dev-only CSP.
- **D4. Main owns paths. The renderer works with opaque `docId`s.** Paths only enter the system through main-owned channels: native dialogs, argv/second-instance, recent files, session restore. The one exception is drag-and-drop, where the preload resolves a dropped `File` with `webUtils.getPathForFile`. That single path-accepting endpoint (`docs.openPaths`) is validated strictly. This gives the renderer a capability-style API instead of a general filesystem API.
- **D5. Serialization is split by capability.** Excalidraw's helpers (`serializeAsJSON`, `restore`) only run in a browser context, so the **renderer** serializes with `serializeAsJSON(elements, appState, files, "local")` and loads with `restore()`. **Main** handles everything that needs the raw on-disk JSON and does not need Excalidraw:
  - JSON validation
  - counting non-deleted elements (for the shrink guard and the backup listing)
  - preserving unknown top-level fields: main merges the stored extras back on top before writing
  - the byte-equality check

  All of this lives in the pure module `excalidraw-file.ts`.
- **D6. Only unknown *top-level* fields are preserved, not unknown `appState` keys.** Excalidraw's `restoreAppState` drops unknown appState keys, and re-adding stale ones (`scrollX`, `zoom`) could fight Excalidraw. This matches what excalidraw.com does. JSON is written with 2-space indentation, as `serializeAsJSON` does.
- **D7. Dirty key = `hashElementsVersion(elementsIncludingDeleted)` + a hash of `cleanAppStateForExport(appState)` (4 small fields) + the sorted ids of the referenced `files`.** It is computed in a throttled `onChange` (at most once per 250 ms, trailing). We never diff JSON to decide dirtiness. Separately, *at write time* main skips the write when the merged bytes equal what is on disk. That check is cheap because it runs once per save, not per pointer move. It stops a "dirty" doc whose content is unchanged (for example after font-load re-measurement) from rewriting the file and creating a backup.
- **D8. The clean baseline is taken only after the scene has settled.** After loading, we wait for `document.fonts.ready` plus the first idle `onChange` before recording the "saved" scene key. Excalidraw re-measures text when fonts load, which bumps element versions. Taking the baseline early would mark a freshly opened file dirty.
- **D9. Tabs are lazy-mounted:** a tab's `<Excalidraw>` is mounted the first time the tab is activated, then kept mounted. Restoring a 15-tab session therefore does not start 15 editors at launch. Inactive tabs are hidden with `visibility: hidden; pointer-events: none; contain: strict` and the `inert` attribute, not `display: none`. With `display: none` the container would measure 0×0, and Excalidraw would re-center or clamp scroll when the tab is shown again. On activation we call `api.refresh()`.
- **D10. One tree per tab, no shared React state that re-renders editors.** Tab metadata (title, dirty, banner) lives in an external store read through `useSyncExternalStore` with per-tab selectors, and each `EditorHost` is `React.memo` with stable callbacks. A save-state change re-renders the tab strip, not the editors.
- **D11. Shrink-guard threshold:** the guard fires when the on-disk file has at least 1 non-deleted element and the new scene has **0**, **or** when on-disk has at least 10 and the new scene has **fewer than 40 %** of them. This lives in one pure function with unit tests, so it is easy to tune.
- **D12. The recovery buffer covers more than Untitled docs.** It holds *any* document whose latest content is not safely on disk: Untitled docs always, and file-backed docs whose save is blocked (conflict, pending shrink confirmation, write error, file missing). Quit and crash then never lose work, whatever the save state.
- **D13. Storage locations follow XDG:**
  - **Data** (`$XDG_DATA_HOME`, default `~/.local/share/excalidraw-workspace/`): `history/`, `recovery/`, `library/`.
  - **Config** (`$XDG_CONFIG_HOME`, default `~/.config/excalidraw-workspace/`, which is Electron's `userData` and also holds Chromium's profile): `preferences.json`, `session.json`, `recent.json`.
  - Tests point both at temp directories through the standard XDG env vars.
- **D14. Watcher: chokidar 6,** one watcher per open file with `atomic: true` and `awaitWriteFinish` (stabilityThreshold 200 ms). This handles editors and sync tools that replace files with a rename. Our own writes are recognized by content hash, not by timing.
- **D15. Atomic write details:**
  1. Resolve symlinks first (`realpath`), so saving through a symlink updates its target and does not replace the link.
  2. Create the temp file `.<basename>.exw-<random>.tmp` in the same directory with `O_EXCL` and the target's mode (`st_mode & 0o7777`; new files get `0o666 & ~umask`).
  3. `write`, `fsync(fd)`, `close`, `rename`, then `fsync` the directory.
  4. On any error, delete the temp file and leave the target untouched.

  Known limitations, accepted: hard links get split, and owner/ACLs/xattrs are not preserved (only mode). If the file's owner uid differs from ours, we log a warning.
- **D16. Backups are gzip-compressed** (`.excalidraw.gz`, Node's built-in `zlib`) and deduplicated by content hash. Snapshot metadata is encoded in the filename (timestamp, kind, element count, hash), so there is no index file to corrupt. Each per-file directory has a `meta.json` holding the original path, used for display only.
- **D17. Reloading after an external change on a clean tab is undoable.** It uses `updateScene({ captureUpdate: CaptureUpdateAction.IMMEDIATELY })`, so the user can undo it. Undoing marks the doc dirty, which is correct: the user chose their version.
- **D18. App shortcuts are caught in main with `webContents.on('before-input-event')`.** This covers Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1..9, Ctrl+W/N/T/O/S/Shift+S, so the keys never reach Excalidraw and work whatever has focus. The native menu shows the same accelerators with `registerAccelerator: false` for these items. For Edit → Undo/Redo/Select All, main injects the keystroke into the focused editor (`webContents.sendInputEvent`). Excalidraw has no public undo API, and the Electron `undo` role would trigger DOM undo instead. Cut/Copy/Paste use the standard roles, which fire DOM clipboard events that Excalidraw handles.
- **D19. Web-only chrome removed:**
  - `aiEnabled={false}` (no TTD/AI calls) and `isCollaborating={false}`; no `LiveCollaborationTrigger` or `renderTopRightUI`.
  - A custom `<MainMenu>` replaces the defaults, so no socials and no Excalidraw+ links. A custom `<WelcomeScreen>` has no sign-up promos.
  - `UIOptions.canvasActions = { loadScene: false, saveToActiveFile: false, export: { saveFileToDisk: false }, toggleTheme: null, saveAsImage: true }`. Image export stays and uses Electron's native File System Access picker.
  - Embeds: `renderEmbeddable` shows a local placeholder ("Embeds are disabled in offline mode"). The CSP blocks frames anyway, and embed elements still round-trip unchanged.
- **D20. "Browse libraries" opens in the system browser** (`shell.openExternal`, https only). The website's return-to-app flow cannot work for a desktop app, so library installs go through downloading a `.excalidrawlib` and dragging it in or importing it. A custom URL-scheme handler is a later milestone.
- **D21. Shape library: one shared library across all tabs,** stored at `~/.local/share/excalidraw-workspace/library/library.excalidrawlib` (standard format). It is wired through `useHandleLibrary({ adapter })` per instance. When one tab changes the library, main writes it and broadcasts, and the other mounted tabs call `api.updateLibrary({ libraryItems, merge: false })`.
- **D22. Only `.excalidraw` is registered as a MIME type in v1** (`application/vnd.excalidraw+json`, the type Excalidraw itself uses). `.excalidrawlib` handling is in-app only.
- **D23. Package maintainer** is `Kabir Raval <90386971+Kabramba@users.noreply.github.com>`, the GitHub noreply address from the initial commit, chosen so no personal email goes into a public package. Package version is `0.1.0` with Debian revision `1`.
- **D24. The e2e suite runs the production-built app unpackaged:** Vite production build, `app://` protocol, same CSP, run with the repo's `electron` binary. The packaged binary has the `EnableNodeCliInspectArguments` fuse off, which blocks Playwright's `_electron` attach. The *installed .deb* is smoke-tested separately by attaching over CDP (`--remote-debugging-port`, a Chromium switch the fuses do not affect) with Playwright's `chromium.connectOverCDP`.
- **D25. The e2e suite runs as root with `--no-sandbox`,** since this container runs as root. That flag exists only in the test harness. The OS sandbox is verified separately on the installed package, as a non-root user (§13.4).
- **D26. Fonts and assets are copied at build time.** A small build script copies `node_modules/@excalidraw/excalidraw/dist/prod/fonts` into the renderer's public directory at `excalidraw-assets/fonts/`, and that directory is gitignored. `window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/"` is set in a module that runs before Excalidraw is imported. This happens in Milestone 1 already, because the strict CSP is on from day one. Milestone 7 adds the network-blocking test and hardening.
- **D27. Icons:** a hand-made SVG, an abstract pen stroke on a tilted card (no Excalidraw logo), committed alongside PNGs pre-rendered once (16 to 512 px). The PNGs come from a dev-only script that uses the VM's preinstalled Chromium. Package builds need no rasterizer.

---

## 3. Architecture and process boundaries

```
┌──────────────────────────── Main process (Node, trusted) ─────────────────────────────┐
│ lifecycle · single-instance · BrowserWindow · native Menu · before-input-event keys   │
│ app:// protocol handler (+CSP headers) · network blocker (webRequest) · permissions   │
│                                                                                       │
│ IPC router ── zod-validates every payload ──► services:                               │
│   DocumentRegistry (docId ↔ realpath, disk revision, per-doc mutex)                   │
│   FileStore (read, atomicWrite)        ExcalidrawFile (parse/validate/merge/count)    │
│   BackupStore + Retention              RecoveryStore                                  │
│   SessionStore · PrefsStore · RecentStore · LibraryStore                              │
│   Watcher (chokidar)                   PathPolicy                                     │
└──────────────▲────────────────────────────────────────────────────────────┬───────────┘
               │ ipcRenderer.invoke (request/response)                       │ webContents.send (events)
┌──────────────┴──────────── Preload (sandboxed, contextBridge) ────────────▼───────────┐
│ window.exw: typed, minimal API. No Node and no ipcRenderer exposed. webUtils for drops│
└──────────────▲────────────────────────────────────────────────────────────┬───────────┘
┌──────────────┴──────────── Renderer (Chromium sandbox, untrusted) ─────────▼──────────┐
│ React app: TabStore (external store) · TabStrip · Banners · Dialogs                   │
│ EditorHost × N (one <Excalidraw> per tab, lazy-mounted, hidden via CSS + inert)       │
│ SaveController per doc (pure reducer + effects) · scene-key · serialize/restore       │
│ Drop interceptor (capture phase) · theme · library adapter                            │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

Rules:

- The renderer has **no** filesystem, Node or arbitrary-path access. All it can do is call the methods in §5.
- Main never trusts renderer input. Every payload is validated with zod, `docId`s are looked up in the registry, and the content to save must parse as JSON with `type: "excalidraw"`.
- Main is the single source of truth for disk state: the last known revision of each file (`mtimeMs`, `size`, `sha256`). The renderer is the source of truth for scene state.
- Each document has its own mutex in main, so saves, reloads, restores and watcher handling for one doc never interleave.
- `BrowserWindow` settings:
  ```js
  webPreferences: {
    contextIsolation: true, sandbox: true, nodeIntegration: false,
    webSecurity: true, spellcheck: false,
    preload, // …
  }
  ```
  `app.enableSandbox()` applies the sandbox to every renderer.

---

## 4. Module / file layout

```
excalidraw-workspace/
├─ package.json  forge.config.ts  tsconfig*.json  vite.{main,preload,renderer}.config.mts
├─ vitest.config.ts  playwright.config.ts  .oxlintrc.json
├─ CLAUDE.md  README.md  THIRD_PARTY_NOTICES  LICENSE
├─ src/
│  ├─ shared/
│  │  ├─ ipc.ts             # channel names, request/response/event types, zod schemas
│  │  ├─ model.ts           # DocId, TabId, DiskRevision, SnapshotInfo, SaveResult …
│  │  └─ constants.ts       # MIME, extensions, limits
│  ├─ main/
│  │  ├─ main.ts            # entry: wires everything, no logic
│  │  ├─ app/  window.ts menu.ts shortcuts.ts single-instance.ts protocol.ts
│  │  │        security.ts (CSP, permissions, navigation, net blocker) theme.ts quit.ts
│  │  ├─ ipc/  router.ts  handlers/{docs,backups,session,prefs,library,shell}.ts
│  │  └─ core/              # pure-ish Node modules, no `electron` import → Vitest
│  │     ├─ paths.ts             # XDG dirs, per-file history dir = sha256(realpath)[0:16]
│  │     ├─ path-policy.ts       # validation of externally supplied paths
│  │     ├─ atomic-write.ts
│  │     ├─ excalidraw-file.ts   # parse, validate, countElements, extractExtras, merge
│  │     ├─ document-registry.ts
│  │     ├─ save-service.ts      # the main-side save algorithm (§7.3)
│  │     ├─ shrink-guard.ts
│  │     ├─ backup-store.ts  retention.ts
│  │     ├─ recovery-store.ts session-store.ts prefs-store.ts recent-store.ts library-store.ts
│  │     ├─ watcher.ts           # chokidar wrapper with hash-based self-write suppression
│  │     └─ mutex.ts  json-file.ts (atomic JSON read/write + schema + corrupt-file quarantine)
│  ├─ preload/preload.ts
│  └─ renderer/
│     ├─ index.html  main.tsx  asset-path.ts (sets EXCALIDRAW_ASSET_PATH, imported first)
│     ├─ App.tsx
│     ├─ state/  tab-store.ts  save-machine.ts (pure reducer)  save-controller.ts
│     │          scene-key.ts  session-sync.ts
│     ├─ editor/ EditorHost.tsx  AppMainMenu.tsx  AppWelcome.tsx  library-adapter.ts
│     │          serialize.ts (serializeAsJSON / restore wrappers)
│     ├─ components/ TabStrip.tsx  Banner.tsx  ErrorPane.tsx  RestoreDialog.tsx
│     └─ lib/ drop-interceptor.ts  throttle.ts  debounce.ts
├─ packaging/
│  ├─ deb/ postinst  postrm  desktop.ejs  lintian-overrides
│  ├─ mime/excalidraw-workspace.xml
│  └─ icons/ excalidraw-workspace.svg  png/{16,24,32,48,64,128,256,512}.png
├─ scripts/ copy-excalidraw-assets.mjs  gen-icons.mjs  gen-third-party-notices.mjs
│           check-deb-depends.sh  verify-deb.sh  smoke-installed.mjs
├─ tests/
│  ├─ fixtures/  basic.excalidraw  with-image.excalidraw  unknown-fields.excalidraw
│  │             big.excalidraw  corrupt.excalidraw  not-excalidraw.json  …
│  └─ e2e/  *.spec.ts  helpers/launch.ts
└─ docs/ PLAN.md  screenshots/
```

Unit tests sit next to the code (`*.test.ts`). Everything under `src/main/core` and `src/renderer/state` is testable without Electron or a DOM.

---

## 5. IPC contract (typed)

All request/response calls use `ipcRenderer.invoke`. Main→renderer events use `webContents.send`. Channel names are namespaced `exw:<area>:<verb>`. Every request has a zod schema in `src/shared/ipc.ts`, and main rejects unknown keys (`.strict()`). The preload exposes exactly this interface:

```ts
// src/shared/ipc.ts (shape; zod schemas mirror these types)
type DocId = string & { __brand: 'DocId' };        // main-issued, random 128-bit
type SnapshotId = string & { __brand: 'SnapshotId' };

interface DiskRevision { mtimeMs: number; size: number; sha256: string }

type OpenResult =
  | { status: 'opened'; docId: DocId; path: string; displayName: string;
      content: string;             // raw file text; renderer runs restore()
      revision: DiskRevision; alreadyOpen: false }
  | { status: 'already-open'; docId: DocId; alreadyOpen: true }
  | { status: 'load-error'; docId: DocId; path: string; displayName: string;
      reason: 'invalid-json' | 'not-excalidraw' | 'too-large' | 'unreadable';
      message: string; backupCount: number }
  | { status: 'rejected'; path: string; reason: string };   // path-policy failure

type SaveReason = 'auto' | 'manual' | 'tab-blur' | 'window-blur' | 'quit';

interface SaveRequest {
  docId: DocId;
  content: string;              // serializeAsJSON(..., "local") output
  sceneKey: string;             // renderer's dirty key at serialization time
  baseRevision: DiskRevision | null;   // what the renderer believes is on disk
  reason: SaveReason;
  confirm?: { shrink?: SnapshotId; overwriteExternal?: boolean };
}

type SaveResult =
  | { status: 'saved'; revision: DiskRevision; sceneKey: string; wrote: boolean } // wrote=false → bytes identical
  | { status: 'conflict'; diskRevision: DiskRevision | null }                      // null → file missing
  | { status: 'needs-confirmation'; kind: 'shrink'; snapshotId: SnapshotId;
      onDiskCount: number; newCount: number }
  | { status: 'error'; code: 'EACCES' | 'EROFS' | 'ENOSPC' | 'EIO' | 'ENOENT_DIR' | 'UNKNOWN';
      message: string; retryable: boolean }
  | { status: 'refused'; reason: 'load-error-doc' | 'unknown-doc' | 'invalid-content' };

interface SnapshotInfo { id: SnapshotId; createdAt: string; kind: SnapshotKind;
                         elementCount: number; bytes: number }
type SnapshotKind = 'save' | 'pre-session' | 'pre-shrink' | 'pre-reload' | 'pre-restore' | 'recovered';

interface ExwApi {
  docs: {
    openDialog(): Promise<OpenResult[]>;                 // native multi-select dialog
    openPaths(paths: string[]): Promise<OpenResult[]>;   // drag-drop only; strict PathPolicy
    openRecent(index: number): Promise<OpenResult>;
    newUntitled(): Promise<{ docId: DocId; title: string }>;
    save(req: SaveRequest): Promise<SaveResult>;
    saveAs(req: { docId: DocId; content: string; sceneKey: string; asCopy: boolean })
      : Promise<{ status: 'saved'; docId: DocId; path: string; displayName: string; revision: DiskRevision }
              | { status: 'cancelled' } | SaveResult>;   // asCopy=false re-targets the tab
    reload(docId: DocId): Promise<OpenResult>;           // "Reload from disk"
    close(docId: DocId, opts: { discardRecovery: boolean }): Promise<void>;
    reportLoadFailure(docId: DocId, message: string): Promise<void>; // restore() threw → main marks doc non-writable
    revealInFolder(docId: DocId): Promise<void>;
    getPathForDroppedFile(file: File): string;           // preload-local, webUtils
  };
  recovery: {
    put(req: { docId: DocId; content: string; sceneKey: string; title: string }): Promise<void>;
    clear(docId: DocId): Promise<void>;
  };
  backups: {
    list(docId: DocId): Promise<SnapshotInfo[]>;
    read(docId: DocId, id: SnapshotId): Promise<{ content: string }>;
    undoShrink(docId: DocId, id: SnapshotId): Promise<SaveResult>;  // writes snapshot back
  };
  session: {
    load(): Promise<SessionV1 | null>;
    update(patch: SessionPatch): Promise<void>;   // debounced + atomic in main
  };
  prefs: { get(): Promise<Prefs>; set(patch: Partial<Prefs>): Promise<Prefs> };
  library: { load(): Promise<string | null>; save(content: string): Promise<void> };
  shell: { openExternal(url: string): Promise<void> }; // https: only, main-validated
  on<E extends keyof ExwEvents>(event: E, cb: (payload: ExwEvents[E]) => void): () => void;
}

interface ExwEvents {
  'menu:command': { command: MenuCommand; arg?: number };   // new, open, save, saveAs, close, nextTab, prevTab, gotoTab, restoreVersion, …
  'docs:open-results': OpenResult[];                         // argv / second-instance / recent from menu
  'docs:external-change': { docId: DocId; kind: 'modified'; content: string; revision: DiskRevision }
                        | { docId: DocId; kind: 'deleted' }
                        | { docId: DocId; kind: 'renamed'; newPath: string };
  'app:flush-request': { requestId: string; reason: 'quit' | 'window-blur' };
  'theme:changed': { effective: 'light' | 'dark'; source: 'system' | 'light' | 'dark' };
  'library:changed': { content: string; originWebContentsTabId?: string };
}
```

The flush handshake for quit: the renderer answers `app:flush-request` with `invoke('exw:app:flush-done', { requestId, results })`.

Validation rules applied in main:

- **`docs.openPaths`** (PathPolicy). Each path must:
  - be a `string` of at most 4096 bytes, with no NUL, absolute, and unchanged by `path.normalize`;
  - after `realpath`, be a regular file;
  - have the extension `.excalidraw` or `.json` (`.excalidrawlib` is routed to the library);
  - not sit under `/proc`, `/sys` or `/dev`;
  - be at most 256 MB.

  At most 64 paths per call.
- **`content` strings** may be at most 256 MB, and the JSON must have `type === "excalidraw"`. The same limit applies to recovery and library payloads.
- **`openExternal`** accepts only `https:` URLs, parsed with `new URL`.
- **`prefs.set` / `session.update`** must pass their schemas. Unknown keys are rejected.

---

## 6. Document and tab state model

**Main-side `DocumentRecord`** (in `document-registry.ts`):

```ts
interface DocumentRecord {
  docId: DocId;
  kind: 'file' | 'untitled';
  path: string | null;            // realpath for file docs
  displayName: string;
  disk: DiskRevision | null;      // last revision we read or wrote
  diskElementCount: number;       // non-deleted count of `disk`, for the shrink guard
  extras: Record<string, unknown>;// unknown top-level fields from the last parse
  writable: boolean;              // false after load-error until a successful reload
  snapshottedThisSession: boolean;
  pendingShrinkSnapshot: SnapshotId | null;
  watcher: WatchHandle | null;
}
```

Records are keyed by `docId`, with a secondary index `realpath → docId` for "already open → focus tab".

**Renderer-side tab model** (in `tab-store.ts`, an external store):

```ts
interface Tab {
  tabId: string; docId: DocId;
  title: string; path: string | null;      // path for tooltip only
  order: number;
  mounted: boolean;                        // lazy mount (D9)
  save: SaveState;                         // §7, drives indicator + banner
  banner: Banner | null;                   // conflict | shrink | missing | error | recovered
  view: { scrollX: number; scrollY: number; zoom: number } | null; // from session; applied at mount
  initial: { content: string } | { recovered: string } | null;     // consumed at mount, then dropped
}
interface TabStoreState { tabs: Tab[]; activeTabId: string | null; untitledCounter: number }
```

The Excalidraw scene itself is **not** kept in React state. It lives inside each mounted `<Excalidraw>`, which is what keeps undo history, scroll and zoom per tab. `EditorHost` holds the `ExcalidrawImperativeAPI` in a ref and serializes on demand.

Tab indicator states:

- **Clean** (no mark): saved.
- **Dirty** (●): unsaved changes, autosave pending.
- **Saving** (spinner-dot).
- **Blocked** (⚠): conflict, shrink, error or missing. Recovery-buffered.
- **Untitled** (*italic* title): recovery-buffered.

The tooltip (`title`) shows the full path, or "Unsaved (kept in recovery)" for untitled docs.

---

## 7. Save pipeline state machine

### 7.1 Renderer `save-machine.ts` (pure reducer: `(state, event, ctx) → { state, effects[] }`)

States:

| State | Meaning |
|---|---|
| `loading` | Waiting for `restore()` and the settled baseline (D8). |
| `load-error` | File unreadable or unparseable. Editor not mounted. Never saved. |
| `clean` | `sceneKey === savedKey`. |
| `dirty` | Has changes. A debounce timer is armed. |
| `saving` | Save in flight. `inflightKey` is the key that was serialized. |
| `conflict` | The disk changed under a dirty doc, or a save reported `conflict`. Autosave paused. |
| `confirm-shrink` | Main returned `needs-confirmation`. Autosave paused. |
| `error` | Write failed. Autosave retries with backoff (2 s → 4 → 8 → … 60 s cap). |
| `missing` | File deleted or moved away. Autosave paused. |
| `untitled` | No path. Changes go to the recovery buffer (debounced 1.5 s), never to a file. |

Events: `LOADED(baselineKey)`, `LOAD_FAILED`, `CHANGED(key)`, `DEBOUNCE_FIRED`, `FLUSH(reason)`, `SAVE_OK(key)`, `SAVE_CONFLICT`, `SAVE_NEEDS_CONFIRM(snapshotId)`, `SAVE_ERROR(retryable)`, `RETRY_TIMER`, `EXTERNAL_MODIFIED`, `EXTERNAL_DELETED`, `USER_RELOAD`, `USER_KEEP_MINE`, `USER_SAVE_COPY`, `USER_CONFIRM_SHRINK`, `USER_UNDO_SHRINK`, `SAVED_AS(path)`.

Main transitions (everything not listed is a no-op):

```
loading      ─LOADED───────────────► clean          (savedKey = baselineKey)
loading      ─LOAD_FAILED──────────► load-error
clean        ─CHANGED(k≠saved)─────► dirty          [arm debounce 1.5s]
dirty        ─CHANGED(k)───────────► dirty | clean  [re-arm debounce; clean if k===savedKey (undo back)]
dirty        ─DEBOUNCE|FLUSH───────► saving         [serialize → docs.save]
saving       ─CHANGED──────────────► saving         [mark pendingAfter]
saving       ─SAVE_OK(k)───────────► clean if current===k, else dirty [re-arm]; clear recovery
saving       ─SAVE_CONFLICT────────► conflict       [recovery.put; banner]
saving       ─SAVE_NEEDS_CONFIRM───► confirm-shrink [recovery.put; banner]
saving       ─SAVE_ERROR───────────► error          [recovery.put; banner; schedule retry]
error        ─RETRY_TIMER|FLUSH────► saving
conflict     ─USER_RELOAD──────────► loading        [docs.reload; disk version applied undoably]
conflict     ─USER_KEEP_MINE───────► saving         [confirm.overwriteExternal=true; main snapshots disk first]
conflict     ─USER_SAVE_COPY───────► (save-as dialog, asCopy=true) then stays conflict
confirm-shrink─USER_CONFIRM_SHRINK─► saving         [confirm.shrink=snapshotId]
confirm-shrink─USER_UNDO_SHRINK────► clean          [load snapshot into editor undoably; no write needed]
clean        ─EXTERNAL_MODIFIED────► clean          [apply disk content (D17), savedKey = new baseline]
dirty|error  ─EXTERNAL_MODIFIED────► conflict
*            ─EXTERNAL_DELETED─────► missing        [recovery.put if dirty]
missing      ─FLUSH(manual)────────► saving         [re-create at original path]
untitled     ─SAVED_AS(path)───────► clean
```

`CHANGED` is emitted by the throttled `onChange` handler (250 ms trailing), only when the computed key differs from the last emitted key. Pointer moves that change no elements produce no event at all.

**Flush triggers:**

- Ctrl+S: `FLUSH(manual)`. It skips the debounce, is allowed from `error` and `missing`, and on `confirm-shrink` re-shows the banner.
- Switching away from a tab: `FLUSH(tab-blur)` on the tab being left.
- Window `blur`: `FLUSH(window-blur)` on every dirty tab.
- Quit or window close: `FLUSH(quit)` on every dirty tab (§9.3).

### 7.2 What the user sees

The save state shows as the tab indicator plus a status text on the right of the tab strip ("Saved 12:04:31", "Saving…", "Couldn't save: permission denied — retrying"). Banners appear above the canvas, are never modal and do not block editing:

- **Conflict:** "*name* changed on disk." [Reload from disk] [Keep mine] [Save mine as copy…]
- **Shrink:** "This save would remove 37 of 41 elements from *name*. A backup was taken." [Save anyway] [Undo deletion] [Show versions…]
- **Missing:** "*name* was deleted or moved." [Save again here] [Save As…] [Close tab]. If a rename was detected: [Follow to *newname*].
- **Error:** "Couldn't save *name*: *reason*. Your changes are kept in recovery." [Retry now] [Save As…]
- **Load error:** an error pane replaces the canvas: reason, path, [Open backup…] (only if backups exist), [Retry], [Show in folder].

### 7.3 Main-side save algorithm (`save-service.ts`, under the doc's mutex)

1. **Look up the record.** If `!writable`, return `refused: load-error-doc`.
2. **Validate the content:** `JSON.parse` must succeed and the result must have `type === "excalidraw"` with an array of `elements`. Otherwise return `refused: invalid-content`.
3. **Check for a conflict:** `stat` the file and, if `mtime` or `size` changed, hash it.
   - If the file is missing, return `conflict(null)`, unless `reason === 'manual'` from the missing state. In that case go on and recreate it.
   - If the hash differs from `record.disk.sha256` and `!confirm.overwriteExternal`, return `conflict(rev)`.
   - With `overwriteExternal`, snapshot the disk version (`pre-reload` kind) first.
4. **Shrink guard:** `newCount = countNonDeleted(content)`. If `shrinkGuard(record.diskElementCount, newCount)` fires and `confirm.shrink !== record.pendingShrinkSnapshot`:
   1. snapshot the on-disk version as `pre-shrink`;
   2. set `pendingShrinkSnapshot`;
   3. return `needs-confirmation`.

   No write happens.
5. **First overwrite this session:** if `!snapshottedThisSession`, snapshot the current on-disk bytes as `pre-session`, then set the flag.
6. **Merge and compare:** `bytes = mergeExtras(content, record.extras)`. If `sha256(bytes) === record.disk.sha256`, return `saved{ wrote: false }`.
7. **Write:** `atomicWrite(path, bytes)`, then update `record.disk` and `diskElementCount`, and tell the watcher the expected hash.
8. **Snapshot the saved version** in the background (`save` kind, deduped by hash), then run retention for this file. Neither step blocks the response.
9. **Respond** `saved{ revision, wrote: true }`. Recent files are updated.

Save As (`asCopy = false`) writes to the new path, re-targets the record (new realpath index, a new watcher, `snapshottedThisSession = false`, so if the target file already existed it gets a `pre-session` snapshot), and broadcasts the new title and path. Save As on an Untitled doc also clears its recovery entry. If the Save As target is already open in another tab, the request is refused with a message.

---

## 8. Backups and retention

**Location:** `~/.local/share/excalidraw-workspace/history/<h>/`, where `h = sha256(realpath).slice(0, 16)`. Each directory contains:

```
meta.json                                   { "path": "/home/k/notes/arch.excalidraw", "createdAt": "…" }
20261028T150405123Z_save_e000041_3fa9c1d2e4b5a6f7.excalidraw.gz
20261028T150911004Z_pre-shrink_e000041_….excalidraw.gz
```

**Filename grammar:** `<UTC compact ISO>_<kind>_e<elementCount padded to 6>_<first 16 hex of sha256>.excalidraw.gz`. It sorts lexicographically by time. Listing is a `readdir` plus a parse, and malformed names are ignored. Writes go through `atomicWrite` (temp file, then rename), so a partially written snapshot can never show up in a listing.

**Dedup:** a new snapshot is skipped if its hash matches the newest existing snapshot of any kind.

**Retention** (`retention.ts`, a pure function `planRetention(snapshots, now, policy) → { keep, drop }`). Default policy: `{ keepLast: 20, hourlyForHours: 24, dailyForDays: 14, protectedKindsDays: 14, maxBytesPerFile: 200 MB }`.

1. Sort newest first.
2. Keep the newest `keepLast`.
3. For snapshots younger than 24 h, keep the newest in each hour bucket (`floor(t / 1 h)`).
4. For snapshots younger than 14 days, keep the newest in each local-calendar-day bucket.
5. Keep every snapshot of a *guard kind* (`pre-session`, `pre-shrink`, `pre-reload`, `pre-restore`, `recovered`) younger than 14 days. Without this rule, a bucket's newest snapshot could be the empty scene saved after a confirmed mass deletion, and the pre-deletion version would get pruned.
6. Drop everything else.
7. Byte cap: while the kept total exceeds `maxBytesPerFile`, drop the oldest kept snapshot that is not among the newest 5 and not a guard kind younger than 24 h.

Retention runs after each save for that file and once at startup (idle, all directories). History directories whose `meta.json` path no longer exists are kept, and are pruned only by the normal age rules.

**Restore dialog** ("File → Restore Previous Version…", and from the load-error pane):

- It lists the snapshots for the doc's path, newest first: local timestamp, relative age, kind label ("Before deletion", "Session start", "Autosave"), element count and size.
- **Actions:**
  - **[Restore into this tab]:** snapshots the current disk version as `pre-restore`, loads the snapshot into the editor undoably, marks the doc dirty, and the normal autosave writes it.
  - **[Open as new tab]:** an Untitled copy.
- For load-error docs, Restore writes the snapshot over the corrupt file only after first saving the corrupt bytes **raw** (not parsed) as `<name>.corrupt-<ts>` inside the history directory.

---

## 9. Recovery buffer, session restore, quit

### 9.1 Recovery buffer (`~/.local/share/excalidraw-workspace/recovery/`)

- One file per document, `<docId>.json`:
  ```js
  { schema: 1, docId, kind, originalPath, title, updatedAt, sceneKey, content }
  ```
  It is written with `atomicWrite`.
- **Untitled docs:** written 1.5 s after the last change (same debounce as autosave), and on blur and quit.
- **File docs:** written only while the doc is in `conflict`, `confirm-shrink`, `error` or `missing`, or when a quit flush fails or times out. It is cleared on the next successful save.
- **Cleared on:** a successful save of the same `sceneKey`, Save As, [Discard] when closing an Untitled tab, or an explicit [Discard] on the recovered banner.
- **Closing an Untitled tab with content:** an inline popover asks [Save As…] [Discard] [Cancel]. This is the one place we ask, and it happens only on an explicit Ctrl+W/close, never on quit. On quit, Untitled tabs simply stay in recovery and come back on the next launch.

### 9.2 Session file (`~/.config/excalidraw-workspace/session.json`)

```jsonc
{
  "schema": 1,
  "savedAt": "2026-10-28T15:04:05.123Z",
  "window": { "bounds": { "x": 0, "y": 0, "width": 1400, "height": 900 }, "maximized": false },
  "activeTabId": "t_3",
  "tabs": [
    { "tabId": "t_1", "kind": "file", "path": "/home/k/arch.excalidraw",
      "view": { "scrollX": -120.5, "scrollY": 40, "zoom": 1.25 } },
    { "tabId": "t_3", "kind": "untitled", "recoveryDocId": "d_9f…", "title": "Untitled 2",
      "view": { "scrollX": 0, "scrollY": 0, "zoom": 1 } }
  ]
}
```

- **When it is written:** debounced 1 s on tab open, close, reorder or activate, and on `onScrollChange` (throttled 1 s), plus once at quit. Writes are atomic. It is validated with zod on load; a corrupt file is moved aside to `session.json.corrupt-<ts>`, and the app starts with a fresh session.
- **Restore on launch:**
  1. Recreate the tabs in order.
  2. File tabs are re-opened through the normal open path, so a file that has vanished becomes a `missing` tab.
  3. Untitled tabs are reloaded from recovery.
  4. Then **orphan recovery entries** — ones not referenced by the session, for example after a crash before the session was written — are opened as extra tabs with a "Recovered" banner.
  5. A file-doc recovery entry whose `sceneKey` differs from the file on disk opens the file with the recovered content applied as dirty, plus the banner "Recovered unsaved changes from 15:02" [Keep recovered] [Discard, use disk version]. Nothing is written until the user acts or edits.
- argv files (first launch) are opened *after* the session restore, and the last of them becomes the active tab.
- The view (scroll/zoom) is applied at mount through `initialData.appState`.

### 9.3 Quit and close

1. `before-quit` (or the window `close` event) → `preventDefault()` on the first pass.
2. Main sends `app:flush-request(quit)`.
3. The renderer flushes every doc in parallel:
   - dirty file docs: `docs.save(reason: 'quit')`;
   - untitled docs: `recovery.put`;
   - blocked docs: `recovery.put`.

   It then replies `flush-done`.
4. Main waits for `flush-done` or a **5 s timeout**. On timeout, the renderer has already sent its recovery writes for anything unsaved; this is ordered first for blocked and untitled docs.
5. Main writes `session.json`, then calls `app.quit()` again with a flag set, which skips the flush.
6. **No dialogs on quit, ever.**
7. `SIGTERM`/`SIGINT` (GNOME logout, `kill`) go through the same path with a 2 s timeout.

Crash safety does not depend on any of this: untitled content is at most about 1.5 s stale in recovery, and file docs are at most about 1.5 s stale on disk.

---

## 10. External changes (file watcher)

- `watcher.ts` watches each open file's realpath with chokidar (`atomic: true`, `awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 }`, `ignoreInitial: true`).
- **`change` or `add`:** read the file and hash it.
  - Hash equals `record.disk.sha256` (our own write, or a touch with no content change): ignore it.
  - Otherwise, parse it. Valid JSON → emit `docs:external-change{ modified, content, revision }`. Invalid JSON (for example another program mid-write that slipped past `awaitWriteFinish`): retry once after 500 ms, and if it is still invalid, emit `modified` with a load-error flag. The tab then shows a banner and is **never** saved over until the user decides.
- **`unlink`:** wait 1 s, then look in the same directory for a newly created file whose hash matches `record.disk.sha256`.
  - Found → `renamed{ newPath }`.
  - The file re-appeared at the same path (an atomic replace by another tool) → treat it as `change`.
  - Otherwise → `deleted`.
- **Renderer handling:**
  - Clean tab + modified: apply the change silently (D17) and update the baseline.
  - Dirty tab + modified: `conflict` banner.
  - Deleted: `missing` banner.
  - Renamed: banner [Follow to new name] [Keep editing at old path].
- Known limits: inotify has a per-user watch limit (default 65 536 on 24.04, plenty here), and network filesystems (NFS/SMB) may not deliver events. On those, the `stat`-based conflict check in §7.3 is the backstop.

---

## 11. App shell

**Native menu** (built in main, items send `menu:command`):

| Menu | Items |
|---|---|
| **File** | New Tab (Ctrl+N; Ctrl+T also works), Open… (Ctrl+O), Open Recent ▸ (last 15, plus "Clear"), Save (Ctrl+S), Save As… (Ctrl+Shift+S), Restore Previous Version…, Reveal in File Manager, Close Tab (Ctrl+W), Quit (Ctrl+Q) |
| **Edit** | Undo (Ctrl+Z), Redo (Ctrl+Shift+Z / Ctrl+Y), Cut/Copy/Paste (roles), Select All (Ctrl+A) |
| **View** | Next Tab (Ctrl+Tab), Previous Tab (Ctrl+Shift+Tab), Tab 1–8 (Ctrl+1..8), Last Tab (Ctrl+9, browser convention), Theme ▸ (System / Light / Dark, radio), Zoom In/Out/Reset (sent to Excalidraw), Toggle Full Screen (F11), Developer Tools (only when not packaged) |
| **Help** | About (version, Electron, Excalidraw), Open Data Folder, Licenses (shows THIRD_PARTY_NOTICES), Report Issue (opens GitHub in the browser) |

Edit menu items work as described in D18. The main menu inside the canvas (hamburger) is our custom `AppMainMenu`: Open, Save, Save As, Export image (Excalidraw's own dialog), Restore Previous Version, Clear canvas, Canvas background, Help (Excalidraw's shortcuts dialog).

**Tabs:**

- The tab strip uses native HTML5 drag-and-drop for reordering (no extra dependency).
- `auxclick` with button 1 (middle-click) closes a tab.
- Double-clicking empty strip space creates a new tab.
- There is no tab close confirmation except for Untitled tabs that have content (§9.1).

**Drag-and-drop onto the window:**

- A capture-phase `dragover`/`drop` listener on `window` claims drops whose files end in `.excalidraw` or `.json`. It calls `stopPropagation()`, so Excalidraw does not replace the current scene, and opens each file as a tab.
- `.excalidrawlib` files are claimed as well and imported into the shared library.
- Images and anything else pass through to Excalidraw, which places them on the canvas.

**Single instance:**

- On launch, `app.requestSingleInstanceLock({ argv, cwd })`. If the lock fails, the process quits immediately.
- On `second-instance(event, argv, workingDirectory)`: resolve non-flag args against `workingDirectory`, open them as tabs, then `restore()` and `focus()` the window.
- File managers pass absolute paths (`%F`).

**Theme:**

- The preference is `system | light | dark`, persisted, and default `system`. It maps to `nativeTheme.themeSource`.
- The renderer receives `theme:changed` and passes `theme` to every `<Excalidraw>` as a prop, which hides Excalidraw's own toggle.
- The tab strip and banners use CSS variables keyed off the same value.
- The window background colour is set before first paint, so dark mode does not flash white.

**Preferences** (`preferences.json`):

```js
{ schema: 1, theme, autosaveDelayMs: 1500,
  backups: { keepLast, hourlyForHours, dailyForDays, maxBytesPerFile } }
```

v1 has no preferences UI apart from the theme menu. The file is documented in the README.

**Libraries:** see D21. They persist across restarts (covered by an e2e test).

---

## 12. Offline assets and security

**Assets:**

- `scripts/copy-excalidraw-assets.mjs` runs before `start`, `package`, `make` and `test:e2e`. It copies the fonts (and any `dist/prod` locale chunks the bundler does not already include) into `src/renderer/public/excalidraw-assets/`.
- `asset-path.ts` sets `window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/"` and is imported first in `main.tsx`.
- Vite bundles Excalidraw's lazy chunks (locales, subset worker, mermaid-to-excalidraw) as same-origin assets. If Vite 8/rolldown mishandles the worker's `new URL(..., import.meta.url)`, we add `worker.format = 'es'` and/or an explicit asset rule. Excalidraw falls back to subsetting on the main thread if the worker fails, so export still works.

**Network policy, enforced in main:**

1. `session.webRequest.onBeforeRequest` allows only `app:`, `devtools:`, `data:` and `blob:` (plus the Vite dev server origin in development) and **cancels** everything else.
2. Every cancelled request is logged. When `EXW_TEST_NETLOG` is set, it is also appended to that file, which the offline test reads.
3. `webContents.setWindowOpenHandler` → `deny`. Allowed `https:` links go to `shell.openExternal`, which runs in the user's browser, outside the app.
4. `will-navigate` and `will-redirect` → `preventDefault` unless the target is same-origin `app://`.
5. `will-attach-webview` → prevent.
6. `session.setPermissionRequestHandler` / `setPermissionCheckHandler` allow only `clipboard-sanitized-write` (and `clipboard-read` if Excalidraw requests it); everything else is denied.

**CSP (production)**, sent as a header from the `app://` handler and duplicated in a `<meta>` tag:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' data: blob:;
worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';
```

`'unsafe-inline'` for styles is required, because Excalidraw and its Radix popovers set inline styles. There is no `'unsafe-eval'` for scripts. `'wasm-unsafe-eval'` is included because the font-subsetting path compiles WebAssembly; it gets removed in Milestone 7 if the network-block test shows it is not needed.

**`app://` protocol handler:**

- It serves only files under the packaged renderer directory.
- The path is resolved and checked with `path.relative` (no `..` escapes, no absolute paths).
- MIME types come from a small allowlist map.
- Requests with a host other than `excalidraw-workspace` are refused.

**Fuses** (from the template, kept):

- `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off.
- `EnableEmbeddedAsarIntegrityValidation` on, `OnlyLoadAppFromAsar` on, `EnableCookieEncryption` on.
- Added: `GrantFileProtocolExtraPrivileges` off.

**Preload:**

- It exposes only `window.exw`. Every method is wrapped, and no `ipcRenderer` object, callback registry or `event` object ever crosses the bridge.
- Event listeners return an unsubscribe function, and the preload only forwards `payload`.

---

## 13. Packaging plan (.deb)

### 13.1 Forge `maker-deb` config (sketch)

```ts
new MakerDeb({ options: {
  name: 'excalidraw-workspace', productName: 'Excalidraw Workspace',
  genericName: 'Diagram Editor',
  description: 'Tabbed desktop editor for .excalidraw files with real autosave',
  productDescription: 'Opens .excalidraw files in tabs with the stock Excalidraw editor, autosaves to the original file atomically, keeps rolling backups, and restores the previous session. Fully offline.',
  section: 'graphics', priority: 'optional', version: '0.1.0', revision: '1',
  maintainer: 'Kabir Raval <90386971+Kabramba@users.noreply.github.com>',
  homepage: 'https://github.com/Kabramba/excalidraw-workspace',
  categories: ['Graphics', 'Office'],
  mimeType: ['application/vnd.excalidraw+json'],
  icon: { scalable: 'packaging/icons/excalidraw-workspace.svg', '16x16': '…', /* … */ '512x512': '…' },
  desktopTemplate: 'packaging/deb/desktop.ejs',        // Exec=excalidraw-workspace %F
  scripts: { postinst: 'packaging/deb/postinst', postrm: 'packaging/deb/postrm' },
  depends: [ /* see 13.2 */ ],
  recommends: ['libasound2t64 | libasound2 | pulseaudio'],
  lintianOverrides: [ /* only ones we can justify, see 13.5 */ ],
}})
```

Files that are not part of the Forge build are added with a Forge `packageAfterCopy` hook into the app's resources directory, and with `extraResource` for:

- `/usr/share/mime/packages/excalidraw-workspace.xml`
- `/usr/share/doc/excalidraw-workspace/THIRD_PARTY_NOTICES` (plus `copyright`)
- the mime-type icon `application-vnd.excalidraw+json`

`electron-installer-debian` has no generic "extra files" option. If the `options.src` staging approach cannot place files outside `/usr/lib/<name>`, we wrap the maker: a small custom Forge maker that extends `MakerDeb`, hooks the installer's staging step, and copies the extra files in before `dpkg-deb` runs. That stays within npm + dpkg. It is decided in Milestone 8, and both options are cheap.

### 13.2 Depends

The default list is not enough: Electron's binary also needs `libasound.so.2`, `libcups.so.2`, `libnspr4` and others, and on 24.04 several of these were renamed for the t64 transition. Plan:

- `scripts/check-deb-depends.sh` reads `readelf -d` NEEDED entries from `excalidraw-workspace`, `chrome-sandbox` and `*.so`, maps each one to a package with `dpkg -S`, and fails if a package is not covered by the `Depends` list.
- Expected list, confirmed by the script in Milestone 8:
  ```
  libgtk-3-0t64 | libgtk-3-0, libnss3, libnspr4, libasound2t64 | libasound2,
  libcups2t64 | libcups2, libatk-bridge2.0-0t64 | libatk-bridge2.0-0,
  libatspi2.0-0t64 | libatspi2.0-0, libdrm2, libgbm1, libxcomposite1, libxdamage1,
  libxfixes3, libxrandr2, libxkbcommon0, libxshmfence1? (if NEEDED), libpango-1.0-0,
  libcairo2, libexpat1, libdbus-1-3, libx11-6, libxcb1, libxext6, libglib2.0-0t64 | libglib2.0-0,
  libsecret-1-0, libnotify4, xdg-utils, libgl1? (only if NEEDED)
  ```
  The `t64 | old` alternatives keep the package installable on 24.04 and on Debian 12.

### 13.3 Desktop, MIME, maintainer scripts

- **`.desktop` file:**
  ```
  Name=Excalidraw Workspace
  Exec=excalidraw-workspace %F
  Icon=excalidraw-workspace
  MimeType=application/vnd.excalidraw+json;
  Categories=Graphics;Office;
  StartupWMClass=excalidraw-workspace
  Terminal=false
  ```
  `StartupWMClass` is set to match Electron's `app.setName`/WM_CLASS. It is checked with `desktop-file-validate`.
- **`/usr/share/mime/packages/excalidraw-workspace.xml`:**
  ```xml
  <mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
    <mime-type type="application/vnd.excalidraw+json">
      <comment>Excalidraw drawing</comment>
      <sub-class-of type="application/json"/>
      <generic-icon name="image-x-generic"/>
      <glob pattern="*.excalidraw" weight="60"/>
    </mime-type>
  </mime-info>
  ```
- **`postinst`** (`set -e`):
  ```sh
  chown root:root /usr/lib/excalidraw-workspace/chrome-sandbox
  chmod 4755 /usr/lib/excalidraw-workspace/chrome-sandbox
  command -v update-mime-database >/dev/null && update-mime-database /usr/share/mime || true
  command -v update-desktop-database >/dev/null && update-desktop-database -q /usr/share/applications || true
  ```
- **`postrm`**: the same two database updates. They are harmless on `remove` and `purge`.

On Ubuntu, `shared-mime-info` and `desktop-file-utils` also run these through dpkg triggers. The explicit calls are kept because you asked for them, and they are guarded so a missing tool cannot fail the install.

### 13.4 chrome-sandbox / AppArmor on 24.04, verified rather than assumed

What we can verify in this VM:

1. `dpkg -c` shows `-rwsr-xr-x root/root … ./usr/lib/excalidraw-workspace/chrome-sandbox`.
2. After `apt install ./…deb`, `stat -c '%a %U:%G'` shows `4755 root:root`.
3. **The setuid path really works.** As a non-root user, run the installed binary under `xvfb-run` with `--disable-namespace-sandbox`. This makes Chromium skip user namespaces and use the setuid helper, which is exactly the path that 24.04's AppArmor restriction pushes Electron onto. The app must start (CDP attach, window title, tab for the fixture). As a negative control, we `chmod 0755` the helper, check that the app aborts with "The SUID sandbox helper binary was found, but is not configured correctly", and then restore the mode.
4. A normal run without the flag, as a non-root user, also starts with the sandbox on (namespace sandbox).

What we cannot verify here: the AppArmor `restrict_unprivileged_userns` behaviour itself, because this kernel has no AppArmor. That needs a manual check on a real 24.04 desktop:

- Launch from the GNOME dash and from `excalidraw-workspace file.excalidraw` in a terminal.
- `cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns` should print `1`.
- Confirm there is no "SUID sandbox" crash.

If setuid turns out to be insufficient there, the fallback is to ship an AppArmor profile at `/etc/apparmor.d/excalidraw-workspace` (`abi <abi/4.0>, … userns,`) and load it in `postinst` with `apparmor_parser -r`. This is the approach Ubuntu documents for Chromium-based apps. It is planned as a fallback, not done by default.

### 13.5 Lintian and install verification (`scripts/verify-deb.sh`)

1. `npm run make` builds `out/make/deb/x64/excalidraw-workspace_0.1.0-1_amd64.deb`.
2. `dpkg-deb -I` checks the control fields. `dpkg -c` checks the file list (binary, `/usr/bin` symlink, desktop file, icons, mime XML, `doc/THIRD_PARTY_NOTICES`, `chrome-sandbox` mode).
3. `check-deb-depends.sh`.
4. `lintian --info` (installed via apt). Expected Electron-generic tags, overridden with a reason each:
   - `embedded-library`
   - `setuid-binary` for chrome-sandbox
   - `unstripped-binary-or-object` for the prebuilt Electron
   - `binary-without-manpage`

   Any other warning gets fixed. Lintian's "no `/usr/share/doc/<pkg>/copyright`" warning is fixed by shipping a DEP-5 `copyright` file.
5. `apt install -y ./out/make/deb/x64/*.deb`, then:
   - `desktop-file-validate`
   - `xdg-mime query filetype tests/fixtures/basic.excalidraw` must print `application/vnd.excalidraw+json`
   - `xdg-mime query default application/vnd.excalidraw+json` must print `excalidraw-workspace.desktop`
6. `smoke-installed.mjs`, run as a non-root user under `xvfb-run`: start `/usr/bin/excalidraw-workspace --remote-debugging-port=<p> tests/fixtures/basic.excalidraw`, attach with `connectOverCDP`, and assert:
   - one tab titled `basic.excalidraw`;
   - the canvas has drawn pixels;
   - no network requests were cancelled, via a temporary `EXW_TEST_NETLOG` written to the user's tmp.

   It then takes a screenshot into `docs/screenshots/installed-smoke.png` and quits cleanly. This runs twice, with and without `--disable-namespace-sandbox`.
7. `apt remove` then `apt purge`: the MIME database and desktop entries are cleaned up.

---

## 14. Test plan

### 14.1 Unit tests (Vitest, Node environment, real temp directories, no fs mocks)

| Module | Key cases |
|---|---|
| `atomic-write` | Content correct. Mode preserved for 0600, 0644, 0664 and 0640. New-file mode respects umask. Writing through a symlink updates the target and keeps the link. An error injected between write and rename leaves the target byte-identical and no temp file behind. Concurrent writes are serialized by the mutex. ENOSPC/EACCES map to the right `SaveResult` codes. A read-only directory gives EACCES. |
| `excalidraw-file` | Parses valid files. Rejects invalid JSON and `type !== "excalidraw"` without touching anything. `countNonDeleted` ignores `isDeleted`. `extractExtras` + `mergeExtras` keep unknown top-level fields in a stable order and never override standard keys. `files` are preserved byte-for-byte. |
| `shrink-guard` | Table of (onDisk, new) → fire / no fire, including 0→0, 1→0, 9→0, 10→3, 10→4, 100→39, 100→40. |
| `retention` | Fixed `now`: keepLast. Hourly bucket picks the newest. Day buckets use the local timezone (TZ pinned in the test). Guard kinds are protected for 14 days. Byte cap eviction order. Idempotent: running it twice gives the same result. Empty input. Same-millisecond names. |
| `backup-store` | Filename round-trip. Dedup by hash. gzip round-trip. Listing ignores junk files. `meta.json` written. Atomic snapshot writes. |
| `save-service` | Full §7.3 against temp files: conflict when the disk was modified, missing file, shrink returns needs-confirmation and **does not write**, pre-session snapshot exactly once per session, `wrote: false` for identical bytes, load-error docs are refused, `overwriteExternal` snapshots the disk version first. |
| `document-registry` | realpath dedup (a symlink and its target are the same doc), Save As re-targeting, refusal when the Save As target is already open. |
| `path-policy` | Relative paths, `..`, NUL, `/proc/self/environ`, directories, FIFOs, oversized files, wrong extension, symlinks into `/proc`. |
| `recovery-store`, `session-store`, `prefs-store` | Schema validation. Corrupt files are quarantined and the default is used. Atomic writes. Orphan detection. |
| `ipc` schemas | Unknown keys rejected, oversized payloads rejected, branded ids validated. |
| `save-machine` (renderer, pure) | Every transition in §7.1. Fake timers for debounce and backoff. Changes during `saving` lead to a re-save with the new key. Undo back to the saved key returns to `clean`. Every blocked state emits `recovery.put`. |
| `scene-key` | Runs against the real `@excalidraw/excalidraw` (Vitest `jsdom` environment): the key changes on element edits, background change and image add, and stays the same on selection, scroll, zoom and pointer move. |

### 14.2 E2E (Playwright `_electron`, `xvfb-run -a`, production build, isolated XDG dirs per test)

1. **Launch:** the window shows, Excalidraw is mounted, no console errors. Screenshot → `docs/screenshots/empty.png`.
2. **Open via argv:** fixture tab title, tooltip shows the full path.
3. **Fidelity:**
   - Open `with-image` and `unknown-fields` and make no edit: after 5 s the **file is byte-identical and its mtime is unchanged**.
   - Make an edit, then the autosave lands within about 2.5 s: the saved JSON has the same `type`, `version` and `source` keys, every original element id is present, the `files` entry is present, unknown fields are kept, and `restore()` of the output succeeds.
4. **Tabs:**
   - Open 3 files and switch between them with Ctrl+Tab, Ctrl+Shift+Tab and Ctrl+2.
   - Middle-click closes a tab.
   - Drag reorders tabs.
   - Opening an already-open file focuses its tab.
   - Draw in tab A, switch to B and back, then Ctrl+Z undoes A's stroke (history survives a switch).
   - Each tab keeps its own zoom.
5. **No re-render storms:** while drawing 200 pointer moves in tab A, the render counters for hidden tabs (a test-build-only `window.__exwRenders` hook) do not increase.
6. **Autosave and dirty:** the indicator goes dirty, then saving, then clean. Ctrl+S saves within 300 ms. Window blur flushes.
7. **Save As:** the tab is re-targeted, the title and path change, and further autosaves go to the new path while the old file stays unchanged.
8. **Shrink guard:** select all + delete, then the banner appears, the **file is unchanged** and a pre-shrink snapshot exists. [Undo deletion] brings the elements back. [Save anyway] writes the empty scene.
9. **Watcher:**
   - An external write while clean reloads silently.
   - An external write while dirty shows the conflict banner, and each of its three actions behaves as specified.
   - Deleting the file shows the missing banner.
   - An external rename shows [Follow].
10. **Corrupt file:** shows the error pane, the bytes on disk are unchanged after edits and waits, and [Open backup] lists snapshots after we create one.
11. **Restore dialog:** lists snapshots with element counts; restoring one makes the tab dirty and then autosaves.
12. **Recovery:**
    - Draw in Untitled, then `SIGKILL` the app; on relaunch the Untitled tab is restored with its content.
    - Quit normally shows no dialog, and the relaunch restores.
    - Save As on the recovered doc clears its recovery entry.
13. **Session restore:** tab order, the active tab and per-tab zoom/scroll (within tolerance) come back after a restart.
14. **Single instance:** a second `electron` process started with a file argument exits, and the first process gets a new tab.
15. **Menus and shortcuts:** File/Edit/View items fire the right command (through `app.applicationMenu` in the test). Recent files are populated.
16. **Theme:** switching to Dark persists across restarts, and Excalidraw's `appState.theme` is `dark`.
17. **Library persistence:** add a library item through the API, restart, and the item is still there. Drag-importing a `.excalidrawlib` is covered by a test-only IPC path that exercises the same code.
18. **Offline:**
    - Run with `EXW_TEST_NETLOG`, open a fixture that uses every font family, export an SVG with embedded fonts (which exercises subsetting), and assert **zero** blocked requests. `document.fonts` reports Excalifont, Nunito, Lilita One, Comic Shanns, Liberation Sans and Cascadia as `loaded`, served from `app://` URLs.
    - Screenshot → `docs/screenshots/fonts-offline.png`.
    - A second run under `unshare -rn` (no network namespace at all) gives the same result.
19. **Security:**
    - `typeof window.require`, `process` and `window.exw.ipcRenderer` are all `undefined`.
    - `fetch('https://example.com')` is rejected.
    - `window.open` is denied.
    - `docs.openPaths(['/etc/passwd'])` is rejected.
    - A crafted IPC payload with extra keys is rejected.
    - A CSP violation report fires for inline scripts.

### 14.3 Packaging tests

See §13.5 (`verify-deb.sh` + `smoke-installed.mjs`).

### 14.4 Needs your manual check on a real desktop

- Real Ubuntu 24.04 with AppArmor: sandbox start from the dash.
- Wayland: Electron 45 picks Wayland by default. Window, menus, drag-and-drop from Nautilus, HiDPI.
- Nautilus double-click opening files, "Open With".
- Real drag-and-drop from a file manager (synthetic drops can't carry real paths, see risk R9).
- How the fonts look.
- GNOME logout while editing, which exercises the SIGTERM path.
- How the app feels with large (5k+ element, image-heavy) files.

---

## 15. Risks and unknowns

| # | Risk | Likelihood / impact | Mitigation / spike |
|---|---|---|---|
| R1 | **Several `<Excalidraw>` instances in one page.** Clipboard is guarded (confirmed in the source), but window `resize`/`blur`/`keyup` reach every instance, there may be global jotai atoms (library state), and each instance has a memory cost. | M / H | Spike in M1 with 2 instances: paste isolation, undo isolation, library behaviour, heap per instance. **Fallback:** one `WebContentsView` per tab (separate processes; bulletproof isolation; about 80 MB more per tab), with the tab strip in its own view. The fallback changes only the renderer and window layers; the IPC contract is per docId already. |
| R2 | Text re-measurement after fonts load, or migrations in `restore()`, bump element versions, so a freshly opened file looks dirty. | H / L | D8 settled baseline, plus the main-side byte-equality skip (D7). The e2e "byte-identical after open" test catches it. |
| R3 | Vite 8 (rolldown) and Excalidraw 0.18's ESM chunks: the worker via `import.meta.url`, `process.env` references, CSS imports. | M / M | Found in M1. Workarounds: `worker.format: 'es'`, `define`, or excluding Excalidraw from `optimizeDeps`. |
| R4 | Electron 45 is one week old; Forge 8.0.1 or Playwright 1.64 could have gaps. | L-M / M | D2 fallback to 44.10.x. |
| R5 | The Ubuntu 24.04 AppArmor userns restriction cannot be reproduced here (no AppArmor in this kernel). | — / H | §13.4: force the setuid path with `--disable-namespace-sandbox` plus a negative control; manual desktop check; AppArmor profile as fallback. |
| R6 | `Depends` cannot be proven on this "fat" VM (Chromium libraries are already installed). | M / M | `check-deb-depends.sh` maps NEEDED entries to packages. An install test in a clean container would be ideal, but there is no docker here, so that is a manual check. |
| R7 | Ctrl+Tab and Ctrl+number can be swallowed by GTK, Chromium or Excalidraw. | M / L | D18 `before-input-event`, plus e2e coverage. |
| R8 | Edit → Undo through `sendInputEvent` depends on the active editor having focus. | M / L | Focus the active `EditorHost` container before injecting the keystroke. Keyboard Ctrl+Z works natively in any case. |
| R9 | Real drag-and-drop from a file manager cannot be automated (a synthetic `File` has no path). | — / L | The same code is covered through a test hook; the real drop is a manual check. |
| R10 | Atomic rename changes the inode and breaks hard links, and the owner/ACL/xattrs are lost. Tools that watch by inode may see it as delete + create. | L / L | Documented (D15). An "in-place write" preference could be added later. |
| R11 | Large embedded images: IPC payloads in the tens of MB, slow `hashElementsVersion` (it does not cover files; file ids are hashed separately), history disk usage. | M / M | Size limits; gzip; byte cap per file; measured in the e2e "big" fixture. |
| R12 | inotify does not work on NFS/SMB/FUSE (for example Google Drive mounts). | M / M | The `stat` + hash conflict check runs before every write (§7.3), so conflicts are still caught at save time. |
| R13 | Mermaid-to-Excalidraw may need `'unsafe-eval'` under the CSP. | L / L | Tested in M7; if it does, the mermaid dialog is disabled rather than loosening the CSP. |
| R14 | `electron-installer-debian` has no hook for extra files outside `/usr/lib/<name>`. | M / L | §13.1 wrapper maker. |
| R15 | The `--remote-debugging-port` switch stays usable on the installed app (needed for the CDP smoke test). | — / L | Local-only port and a personal-use app. If you prefer, we can refuse the switch in packaged builds unless `EXW_ALLOW_CDP=1` is set. |

### 15.1 Spike results (M1)

- **R1 (multiple instances), resolved, keep the single-renderer design.** Measured with two `<Excalidraw>` instances, one hidden with `visibility:hidden` + `inert`:
  - Copy, cut and paste only affect the focused instance.
  - Undo/redo history is fully per instance.
  - The JS heap was about 12 MB with two empty editors.

  Two findings shape §6/D9:
  1. After switching tabs, **keyboard focus must be moved explicitly**: `.excalidraw` container `.focus()`. Otherwise keys go nowhere.
  2. An instance that was **mounted while hidden** drops its very first pointer-down, because Excalidraw's shared module-level gesture state never sees it. Instances that are mounted visible (lazy mount on activation, D9) do not show this, and neither do instances that were hidden and then shown again. Lazy mount is therefore required, not just an optimisation, and session restore mounts only the active tab.
- **R3 (Vite 8 + Excalidraw 0.18.1):** the production build worked unchanged with `optimizeDeps.exclude` and `worker.format: 'es'`. No `process.env` define is needed, since the 0.18.1 prod bundle has no `process.env` references. Vite also emits Excalidraw's CSS-referenced fonts into `assets/`. The font-subsetting worker is checked under the CSP in M7.
- **Root vs. sandbox:** `app.enableSandbox()` overrides `--no-sandbox` and makes every child process FATAL when the user is root. The app therefore calls `enableSandbox()` only when `--no-sandbox` is absent. Production users are never root, and the `.deb` smoke test runs as non-root with the full sandbox.

---

## 16. Milestones

One commit per milestone (with fix-up commits where a milestone needs them), all on `claude/cool-bell-dtvg4j`. Each milestone passes `npm run lint && npm run typecheck && npm test` and its e2e subset under `xvfb-run` before it is committed.

| # | Milestone | Done when |
|---|---|---|
| **M0** | This plan. | **You approve it.** |
| **M1** | **Scaffold + embedded Excalidraw.** Forge 8 Vite TS template (Squirrel/RPM/ZIP makers removed); React 19; one `<Excalidraw>`; `app://` protocol; CSP; security baseline (sandbox, nav/permission handlers, network blocker); asset copy script + `EXCALIDRAW_ASSET_PATH`; oxlint/oxfmt; Vitest + Playwright wiring; `CLAUDE.md` v1; **R1 spike** (2 instances) and **R3** findings written into this plan. | The app launches under Xvfb and shows the canvas (e2e + screenshot); `npm run package` works. |
| **M2** | **Core file I/O + backups, unit-tested, no UI:** `paths`, `path-policy`, `atomic-write`, `excalidraw-file`, `shrink-guard`, `backup-store`, `retention`, `document-registry`, `save-service`, `recovery-store`, `session-store`, `prefs-store`, `json-file`, `mutex`; zod IPC schemas. | All of §14.1 passes for the main-side modules. |
| **M3** | **IPC + tabs:** preload API; open (dialog/argv), new, close, switch, reorder, middle-click, already-open focus, lazy mount + hidden-tab CSS, render-count hook, load-error pane. | E2E 1, 2, 4, 5, 10 (pane part). |
| **M4** | **Save pipeline:** save-machine + controller, throttled scene key, settled baseline, debounce autosave, Ctrl+S, Save As, blur flushes, shrink-guard banner, watcher + conflict/missing/rename banners, error retry/backoff, Restore Previous Version dialog. | E2E 3, 6–11; unit tests for save-machine and scene-key. |
| **M5** | **Session restore + recovery buffer + quit flush + SIGTERM.** | E2E 12, 13. |
| **M6** | **App shell:** native menus, `before-input-event` shortcuts, recent files, single instance + second-instance argv, drag-drop interceptor, theme + prefs, shared library persistence + broadcast. | E2E 14–17. |
| **M7** | **Offline hardening:** finalize the asset copy, worker/subsetting under the CSP, network-block log, `unshare -rn` run, drop `'wasm-unsafe-eval'` if possible, custom MainMenu/WelcomeScreen polish, embed placeholder. | E2E 18, 19; fonts screenshot. |
| **M8** | **Packaging:** icon (SVG + PNGs), mime XML, desktop template, postinst/postrm, Depends + checker, THIRD_PARTY_NOTICES generator (Excalidraw MIT + font licenses + all production npm dependency licenses), `copyright`, lintian overrides, `verify-deb.sh`, `smoke-installed.mjs`. | §13.5 passes end-to-end in the VM, including the setuid negative control. |
| **M9** | **Docs:** README (install/build/usage/data locations/preferences), final `CLAUDE.md`, screenshots, final report (done / how to build / untested / risks / next). | PR ready for review. |

Suggested later milestones (out of scope now):

- Snapshot thumbnails in the Restore dialog.
- An `excalidraw-workspace://` handler so libraries.excalidraw.com's "Add to library" works.
- A preferences UI.
- Multiple windows (the session schema already allows it in v2).
- An in-place write mode for hard-linked files.
- An optional AppArmor profile.
- An apt repository and signing.

---

## 17. Implementation notes and deviations

These came up during M1–M9. The design above is otherwise implemented as written.

**Architecture and API**

- **IPC shape.** The preload exposes a single typed `invoke(channel, payload)` and `on(event, cb)` instead of nested `docs.*` / `backups.*` objects. Channels are still an allowlist (`src/shared/channels.ts`), every payload has a strict zod schema (`src/shared/ipc.ts`), and a compile-time check keeps the two in sync. Main also checks the sender origin. The `docs:openRecent` and `app:setDirtyCount` channels were dropped: recent files are handled entirely in the native menu.
- **Module layout.** `save-service.ts` became `document-service.ts`, which covers open, reload, save, Save As, external changes and restore. The recovery, session, prefs, recent and library stores share `stores.ts`.
- **Session restore is built in main.** `app:bootstrap` returns an ordered tab list:
  1. the previous session (files and untitled tabs);
  2. orphaned recovery entries;
  3. argv files.

  File-doc recovery entries are re-keyed to the new docId. If the file is gone, they become "(recovered)" untitled tabs.
- **Banner focus.** After any banner action, keyboard focus returns to the canvas. Without this, a tool shortcut pressed right after clicking a banner was lost.
- **Silent reloads.** The machine re-syncs the scene key before handling external events, so an edit made inside the 250 ms throttle window is never discarded by a silent reload. A bug found by e2e.

**Offline and CSP (§12)**

- **CDN font fallback.** Excalidraw always appends an `esm.sh` URL to every `@font-face` src. CSP refused them, so nothing actually left the machine, but every launch logged about 230 violations. A Vite plugin (`excalidrawOffline`) removes the fallback and fails the build if the pattern changes. It applies to the dev pre-bundle too.
- **Font-subsetting worker.**
  - Rolldown merged two small Excalidraw chunks into the app entry, so the worker imported the whole app and crashed, and exports silently embedded whole fonts. The worker's dependency closure, computed from Excalidraw's dist at build time, now gets its own chunk (an example SVG went from 352 KB to 46 KB).
  - The worker's Emscripten glue uses `new Function`, so only the `subset-worker` script is served with `'unsafe-eval'`. Dedicated workers take their CSP from their own response, have no DOM, and cannot reach the bridge.
  - The page CSP dropped `'wasm-unsafe-eval'` and is `script-src 'self'`.
- **Spellchecker downloads.** Chromium's spellchecker downloaded Hunspell dictionaries from `redirector.gvt1.com` in the browser process. That traffic is invisible to `webRequest`, so the netlog test missed it. A recording proxy (`--proxy-server`) caught it. The session spellchecker is now off and its download URL is local. The e2e test and the installed-package smoke test both assert zero connection attempts through that proxy.
- **Mermaid (R13).** Mermaid-to-Excalidraw works offline under the strict CSP (e2e), so R13 is closed.

**Packaging (§13)**

- **Custom maker.** `MakerDebPlus` subclasses electron-installer-debian's `Installer` to:
  - add files outside `/usr/lib` (MIME XML, notices, mimetype icon, `changelog.Debian.gz`);
  - install our DEP-5 copyright file instead of Electron's LICENSE;
  - use exactly our Depends list, not a union with its defaults;
  - **normalise permissions.** Electron 45's release zip stores 0666/0777 modes, and extraction ignores the umask, so the package would otherwise have shipped world-writable binaries. Shared libraries become 0644 and `chrome-sandbox` stays 4755 root:root.
- **Depends** = exactly the packages providing the binaries' NEEDED libraries, with `t64 | old` alternatives. `scripts/check-deb-depends.sh` proves coverage.
- **Window matching.** The real WM_CLASS is `excalidraw-workspace` / `Excalidraw-workspace`, so `StartupWMClass=Excalidraw-workspace`, and `desktopName` is set for Wayland's app_id.
- **Font licenses** come from each font's own OpenType name table (`packaging/licenses/fonts.txt`). Excalifont, Liberation Sans 1.05 and Xiaolai do not state a clear license in their metadata; the notices point to upstream.
- **lintian** is clean, with documented overrides for the prebuilt Electron binaries, the setuid sandbox helper, the missing man page and the missing ITP bug.

**New risks found**

- **R16.** `@excalidraw/excalidraw` 0.18.1 pins `@radix-ui/react-tabs@1.0.2`, whose peer range is React ≤ 18, while Excalidraw itself declares React 19. npm reports the mismatch. The only UI using it is the Mermaid / text-to-diagram dialog, which works under React 19.3 (covered by e2e).
- **R17.** Font license metadata is incomplete for three bundled fonts (see above). Before redistributing the package beyond personal use, check those fonts' upstream licenses.

**Verification summary**

- 132 unit tests (Vitest).
- 30 e2e tests (Playwright `_electron` under Xvfb, including `unshare -n` and the recording proxy).
- `scripts/verify-deb.sh`: dpkg-deb -I / -c checks, depends check, lintian, apt install, desktop-file-validate, xdg-mime type and default handler, and a smoke test of the installed binary as a non-root user with both the namespace sandbox and the forced setuid sandbox (zero network attempts), a negative control (non-setuid helper refused), then remove and purge.

All of these pass in the cloud VM. The real AppArmor and Wayland behaviour still needs a check on a real desktop (§14.4).

---

## 18. Windows version

Added after M9 on request. Same app and features; the differences are below.

**Packaging decisions**

- **Installer: Squirrel.Windows** (Forge `maker-squirrel`), plus a **portable ZIP** (`maker-zip`).
  - Squirrel installs per user into `%LOCALAPPDATA%\excalidraw_workspace` with no admin prompt, which matches personal use. It needs no external toolchain on Windows (WiX/MSI would).
  - Squirrel itself does not register file types, so the app does it in its Squirrel lifecycle hooks (`src/main/app/squirrel.ts`, commands built by the pure `src/main/core/win-integration.ts`): Start Menu and Desktop shortcuts, a per-user (HKCU) ProgID `ExcalidrawWorkspace.Drawing` for `.excalidraw` that opens through the version-independent stub `excalidraw-workspace.exe` (so it survives updates), "Open with" registration, and the Programs-and-Features icon. Uninstall removes only our keys.
  - Windows does not let an app force itself as the default handler; with no other handler registered (the common case) ours is used, otherwise the user picks it once under "Open with".
  - Package id `excalidraw_workspace` (Squirrel mis-parses dashes in `<id>-<version>-full.nupkg`).
  - Own nuspec template (`packaging/windows/squirrel.nuspectemplate`): no `<iconUrl>`, which Squirrel would otherwise download from GitHub during installation, and it ships `LICENSES.chromium.html`, which the default template omits.
- **Not code-signed**, so SmartScreen warns on first run. Signing needs a certificate (future milestone).
- **Building:** each platform builds its own packages. The Windows build, the e2e suite and an install/uninstall check run in GitHub Actions on `windows-2022` (`.github/workflows/windows.yml`).

**Code changes for Windows**

| Area | Linux | Windows |
|---|---|---|
| Settings / session / recent | `~/.config/excalidraw-workspace` | `%APPDATA%\excalidraw-workspace` (roams) |
| Backups / recovery / library | `~/.local/share/excalidraw-workspace` | `%LOCALAPPDATA%\excalidraw-workspace` (stays on the machine) |
| Accepted paths | absolute, already normalized; `/proc`, `/sys`, `/dev` refused | drive (`C:\`) and UNC (`\\server\share`) paths, normalized; `\\.\` and `\\?\` device paths and NTFS alternate data streams (`file:stream`) refused |
| Atomic save | temp + fsync + rename + directory fsync; mode preserved | temp + fsync + rename, retried for ~3 s on `EPERM`/`EACCES`/`EBUSY` from transient locks (antivirus, OneDrive, indexer); read-only files refused up front; no directory fsync (not possible) |
| Shutdown / log-off | `SIGTERM`/`SIGINT`/`SIGHUP` flush | `query-session-end` / `session-end` flush (no SIGTERM on Windows) |
| Menu | Quit (Ctrl+Q), Show in File Manager | Exit (Alt+F4), Show in Explorer |
| Taskbar | WM_CLASS / desktopName | AppUserModelID `com.squirrel.excalidraw_workspace.excalidraw-workspace` |

Everything else (sandbox, CSP, offline enforcement, IPC validation, save pipeline, backups, recovery, session restore) is shared code.

**Testing on Windows**

- The Windows rules are written as pure functions taking a `platform` or `path.win32` parameter, so they are unit-tested on Linux as well (169 unit tests on either OS).
- CI runs on Windows: lint, typecheck and unit tests; the full Playwright e2e suite (the SIGTERM test is POSIX-only; shortcuts use real input via SendKeys); then `scripts/verify-windows.mjs`:
  - artifact checks: package contents, no `iconUrl`, exe version info;
  - silent install;
  - shortcuts and registry checks;
  - a real double-click via the shell association (`start "" file.excalidraw`);
  - a CDP smoke test of the installed app with all traffic through a refusing proxy (zero network attempts);
  - uninstall and cleanup checks.
- Results are reported as check-run annotations (`scripts/ci-step.mjs`), and the installer is uploaded as a workflow artifact.

**Windows-specific risks**

- **W1.** The unsigned installer triggers SmartScreen warnings, and some corporate policies block unsigned apps.
- **W2.** Files on network shares and in OneDrive "Files On-Demand" folders: renames can be slower or refused for longer than the retry budget. The save then reports "in use by another program", keeps the changes in recovery, and retries with backoff.
- **W3.** Windows Defender may scan each saved file. The retry loop covers transient locks, but very large drawings may save more slowly.

**Found and fixed by the Windows runs**

- The subset-worker CSP regex matched only `/`, so on Windows the worker was refused `eval` and exported SVGs embedded whole fonts. It now matches `\` too.
- After Save As, a tab could stay "dirty": `markSavedAs` compared a fresh scene key against a stale throttled key. The machine is now synced first, and the exact saved key is marked.
- Temp folders can be 8.3 short paths (`RUNNER~1`) while the app works with real long paths. Test helpers realpath them.
- Killing only the main process leaves Chromium children briefly holding the single-instance lock, so an immediate relaunch hands over to the dying instance. The crash test kills the whole process tree. In real use the children exit within moments.

## 19. Errata (found by the documentation fact check)

§1–§16 were written before the code. Where they disagree with the code, the code wins. These
are the known differences; `docs/briefing/` describes the code as built.

- **§7 / §12, CSP.** The CSP is sent **only** as a header from the `app://` handler; there is
  no `<meta>` tag. The page CSP is `script-src 'self'` (no `'wasm-unsafe-eval'`). Only files
  matching `subset-worker.chunk*.js` get `'wasm-unsafe-eval' 'unsafe-eval'`
  (`src/main/core/url-policy.ts`).
- **§8, corrupt files.** Before a restore overwrites a corrupt file, its raw bytes are saved as
  a gzip snapshot of kind `corrupt` in the history directory, not as `<name>.corrupt-<ts>`.
  `corrupt` is also a guard kind for retention.
- **§9.3, session at quit.** The renderer writes the session during the quit flush
  (`workspace.writeSessionNow`); main does not write it separately.
- **§9.3 step 5, recovered file changes.** Until the review fixes, these were written on window
  blur or tab switch. Now nothing is written until a manual save (Keep), Discard, or an edit.
- **§11, single instance.** `app.requestSingleInstanceLock()` is called without arguments;
  the second instance's argv and cwd arrive through the `second-instance` event.
- **§11, menu.** The menu as built: File (New Tab, Open…, Open Recent with Clear Recent,
  Save, Save As…, Save a Copy…, Restore Previous Version…, Export Image…, Close Tab, Exit on
  Windows / Quit on Linux), Edit (Undo, Redo, Select All), View (Next/Previous/Last Tab,
  zoom, Theme: Follow System / Light / Dark), Help (About, Open Backups Folder, Open Data
  Folder, Third-Party Licenses, Report an Issue…). Ctrl+Shift+Z is redo (no Ctrl+Y menu
  accelerator); Ctrl+F4 also closes a tab. Tab 1–8 shortcuts exist without menu items.
  `src/main/app/menu.ts` and `src/main/core/shortcuts.ts` are authoritative.
- **§13, `.deb`.** Desktop categories are `Graphics;2DGraphics;VectorGraphics`. For Depends,
  Recommends (`shared-mime-info`, `desktop-file-utils`), desktop-file keys and lintian
  overrides, `forge.config.mts` and `packaging/` are authoritative.
- **§14.2, render counters.** The test hook is `window.__exw.stats`, not `__exwRenders`.
- **§17, test count.** "132 unit tests" was true at M9. See
  `docs/briefing/11-verification-report.md` for the current count.
- **README wording (fixed there).** The `.deb` makes the app a handler, and the default only
  if nothing else claims the type. 200 MB is a soft cap. Save retries apply to every error
  except a read-only filesystem.
