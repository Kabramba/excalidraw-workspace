# Excalidraw Workspace

A desktop app for `.excalidraw` files on Linux (Ubuntu 24.04, `.deb`) and Windows 10/11
(installer or portable ZIP). It uses the stock
Excalidraw editor (the MIT-licensed `@excalidraw/excalidraw` React component) and adds a
document model around it:

- **Tabs.** Several drawings open at once, each with its own undo history, scroll and zoom.
- **Real autosave.** Every change is written to the file you opened, atomically, about 1.5 s
  after you stop editing, and also on tab switch, window blur and quit. Ctrl+S saves
  immediately and Ctrl+Shift+S is Save As. There is no "Save As only" workflow.
- **Backups and guards.**
  - Before the first overwrite in each session, the original file is backed up.
  - Every save keeps a rolling backup.
  - Saves that would delete most of a drawing need confirmation.
  - Files changed by other programs are detected.
  - Corrupt files are never overwritten.
- **Crash-proof.**
  - Unsaved and untitled drawings live in a recovery buffer.
  - Quitting never shows a dialog.
  - The previous session (tabs, active tab, zoom) comes back on launch.
- **Offline.** Fonts and assets are bundled. The app makes no network requests, which is
  enforced and tested.

![Tabs with a drawing](docs/screenshots/basic.png)

## Install

### Linux

```bash
sudo apt install ./excalidraw-workspace_0.1.0-1_amd64.deb
```

Then open a `.excalidraw` file from your file manager, or run
`excalidraw-workspace file.excalidraw`. The package registers the
`application/vnd.excalidraw+json` MIME type for `*.excalidraw` and offers this app as a
handler. It becomes the default only if no other app already claims the type; otherwise pick
it once under "Open With".


To uninstall: `sudo apt remove excalidraw-workspace` (or `purge`). Your drawings, settings
and backups in your home directory are kept.

### Windows

1. Get `ExcalidrawWorkspaceSetup.exe`: on GitHub, open **Actions → Windows**, pick the latest
   green run, and download the **excalidraw-workspace-windows-x64** artifact (a zip containing
   the installer and the portable build). Or build it yourself (below).
2. Run `ExcalidrawWorkspaceSetup.exe`. The build is not code-signed, so Windows SmartScreen
   shows "Windows protected your PC": click **More info → Run anyway**.
3. It installs for your user only (no admin prompt) into
   `%LOCALAPPDATA%\excalidraw_workspace`, adds Start Menu and Desktop shortcuts, starts the app,
   and registers `.excalidraw` files so double-clicking one opens it. If another program
   already claims `.excalidraw`, pick **Excalidraw Workspace** under *Open with → Choose
   another app → Always*.

To uninstall: **Settings → Apps → Installed apps → Excalidraw Workspace → Uninstall**. Your
drawings, settings and backups are kept.

The **portable ZIP** (`excalidraw-workspace-win32-x64-0.1.0.zip`) needs no installation: unzip
it anywhere and run `excalidraw-workspace.exe`. It does not register the file type.

## Build from source

You need Node.js ≥ 22.22 (not enforced by `package.json`, but chokidar 6 and Forge 8 need it), npm and `git`; on Linux also `dpkg` (for `dpkg-deb`). Build each
platform on that platform: Linux builds the `.deb`, Windows builds the installer and ZIP.

```bash
git clone https://github.com/Kabramba/excalidraw-workspace.git
```

```bash
cd excalidraw-workspace
```

```bash
npm ci
```

```bash
npm run make
```

The output lands in:

- Linux: `out/make/deb/x64/excalidraw-workspace_0.1.0-1_amd64.deb`
- Windows: `out/make/squirrel.windows/x64/ExcalidrawWorkspaceSetup.exe` and
  `out/make/zip/win32/x64/excalidraw-workspace-win32-x64-0.1.0.zip`

For development, `npm start` runs the app with the Vite dev server and hot reload.

## Using it

| Action | Shortcut |
|---|---|
| New tab | Ctrl+N or Ctrl+T |
| Open | Ctrl+O, or drag files onto the window |
| Save now / Save As | Ctrl+S / Ctrl+Shift+S |
| Close tab | Ctrl+W, or middle-click the tab |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab (also Ctrl+PageDown/PageUp) |
| Go to tab 1–8 / last tab | Ctrl+1…8 / Ctrl+9 |
| Reorder tabs | drag a tab |

The tab's mark shows its state:

- **No mark:** saved.
- **●:** has unsaved changes and is waiting for autosave.
- **◌:** saving.
- **⚠:** needs your attention. A banner above the canvas explains why and what you can do.

The banners:

- **"Changed on disk"** appears when another program modified the file while you had
  unsaved edits. Your options are Reload from disk, Keep mine, or Save mine as a copy. If
  you had no unsaved edits, the file simply reloads, and the reload can be undone.
- **"This save would leave N of M elements"** means nothing was written yet and a backup
  was taken. Your options are Save anyway, Undo deletion, or Show versions.
- **"Deleted or moved"** offers Follow to the new name (if the file was renamed in the same
  folder), Save again here, or Save As.
- **"Couldn't save"** appears for errors such as permission denied, a read-only file or a
  full disk. The app retries automatically where retrying can help (not for a read-only
  disk), and your changes are kept in recovery.

Other things to know:

- **File → Restore Previous Version…** lists backups with their time, kind and element
  count. Restoring one is an ordinary edit, so you can undo it.
- **Closing an Untitled tab that has content** asks whether to Save As or Discard. This is
  the only dialog the app shows on close, and it never appears on quit.
- **Shape libraries** are shared by all tabs and persist across restarts. To import one,
  drag a `.excalidrawlib` file onto the window.

## Where things are stored

| What | Linux | Windows |
|---|---|---|
| Backups (gzip, one folder per file; `meta.json` names the file) | `~/.local/share/excalidraw-workspace/history/<hash>/` | `%LOCALAPPDATA%\excalidraw-workspace\history\<hash>\` |
| Unsaved / untitled drawings | `~/.local/share/excalidraw-workspace/recovery/` | `%LOCALAPPDATA%\excalidraw-workspace\recovery\` |
| Shape library | `~/.local/share/excalidraw-workspace/library/library.excalidrawlib` | `%LOCALAPPDATA%\excalidraw-workspace\library\library.excalidrawlib` |
| Session, preferences, recent files | `~/.config/excalidraw-workspace/{session,preferences,recent}.json` | `%APPDATA%\excalidraw-workspace\{session,preferences,recent}.json` |

How long backups are kept:

- The last 20 saves.
- The newest backup per hour, for the last 24 h.
- The newest backup per day, for the last 14 days.
- Every safety backup (taken before a session's first overwrite, before a mass deletion,
  before overwriting an external change, or before a restore), for 14 days.
- Total size is kept under about 200 MB per file (a soft cap: the newest backups and recent
  safety backups are never evicted to meet it).

You can change these limits in `preferences.json`:

```json
{
  "schema": 1,
  "theme": "system",
  "autosaveDelayMs": 1500,
  "backups": { "keepLast": 20, "hourlyForHours": 24, "dailyForDays": 14, "protectedKindsDays": 14, "maxBytesPerFile": 209715200 }
}
```

The theme can also be set from **View → Theme** (System / Light / Dark).

## Security model

- The renderer runs with `contextIsolation`, `sandbox: true` and no Node integration. It is
  served from a custom `app://` origin with the CSP `script-src 'self'`.
- It reaches the system only through a small preload bridge.
- Every IPC payload is validated with zod in the main process.
- The renderer refers to documents by opaque IDs and never handles arbitrary paths.
- All non-local requests are cancelled, and the spellchecker's dictionary download is
  disabled.
- Navigation, `window.open`, webviews and permissions are locked down.

Details are in [`docs/PLAN.md`](docs/PLAN.md) §12.

## Tests

```bash
npm run check   # lint + typecheck + unit tests (Vitest)
```

```bash
npm run test:e2e   # builds, then runs Playwright e2e tests under xvfb-run
```

```bash
sudo bash scripts/verify-deb.sh   # in a throwaway VM: inspects, lintians, installs, smoke-tests and purges the .deb
```

## License

MIT for this project. Excalidraw is MIT ([© 2020 Excalidraw](https://github.com/excalidraw/excalidraw)).
Bundled fonts and npm packages are listed with their licenses in `THIRD_PARTY_NOTICES`,
which is installed to `/usr/share/doc/excalidraw-workspace/`. The icon is an original
design, not the Excalidraw logo.
