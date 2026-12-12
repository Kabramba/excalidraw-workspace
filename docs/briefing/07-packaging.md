# 07 — Packaging and distribution

Labels are explained in [00-ground-rules.md](00-ground-rules.md).

## 1. Toolchain

- **Electron Forge 8.0.1** with the Vite plugin, the fuses plugin, `maker-deb`, `maker-squirrel` and `maker-zip`. **Not** electron-builder. [CODE] `forge.config.mts`, `package.json`
- `npm run make` builds whatever makers apply to the host OS. Linux and Windows builds each need their own OS; there is no cross-building.

## 2. Linux: `.deb` (Ubuntu 24.04)

| Item | Value | Evidence |
|---|---|---|
| Output | `out/make/deb/x64/excalidraw-workspace_0.1.0-1_amd64.deb` | [CODE] [VM-LINUX] |
| Maker | `packaging/maker-deb-plus.ts`, a subclass of `maker-deb` | [CODE] |
| Why a custom maker | Electron's release zip has 0666/0777 file modes; `normalizePermissions` fixes them. `chrome-sandbox` must stay **4755** (root, via `dpkg-deb --root-owner-group`) | [CODE] [VM-LINUX] |
| Integration | `.desktop` file (`%F`), MIME type `application/vnd.excalidraw+json` (shared-mime-info XML), icons in hicolor, postinst/postrm scripts (idempotent) | [CODE] `packaging/` |
| Verification | `sudo bash scripts/verify-deb.sh`: inspects the package, runs lintian, installs, smoke-tests as a non-root user in both sandbox modes, checks the setuid negative control, removes and purges | [CODE] [VM-LINUX] |

The review found two checks in `verify-deb.sh` that could never fail (`cmd && echo ok` under `set -e`); they now use `|| fail`. See 09.

## 3. Windows 10/11: Squirrel installer + portable ZIP

| Item | Value | Evidence |
|---|---|---|
| Installer | `out/make/squirrel.windows/x64/ExcalidrawWorkspaceSetup.exe` (per-user, no admin) | [CODE] [CI-WIN] |
| Portable | `out/make/zip/win32/x64/*.zip` | [CODE] [CI-WIN] |
| Squirrel package id | `excalidraw_workspace` (no dashes: Squirrel's id rules) | [CODE] `forge.config.mts` |
| AppUserModelID | `com.squirrel.excalidraw_workspace.excalidraw-workspace` | [CODE] `src/main/core/win-integration.ts` |
| File association | Per-user, written to `HKCU\Software\Classes` with `reg.exe` from the Squirrel hooks. ProgID `ExcalidrawWorkspace.Drawing`. It is only the *default* handler if no other app has claimed `.excalidraw` | [CODE] `src/main/app/squirrel.ts` [CI-WIN] |
| nuspec | Own template `packaging/windows/squirrel.nuspectemplate`: **no `iconUrl`** (it would make the installer download an icon), adds `LICENSES.chromium.html` | [CODE] |
| Icon | `packaging/icons/excalidraw-workspace.ico`, built by `node scripts/gen-ico.mjs` | [CODE] |
| Signing | **None.** SmartScreen warns | [MANUAL-PENDING] |
| Auto-update | **None configured** | [CODE] |

**Squirrel hooks** (`--squirrel-install`, `-updated`, `-uninstall`, `-obsolete`, `-firstrun`) run before the single-instance lock, have about 15 s, and exit. Since the review fixes they run **only** when the exe sits in a Squirrel layout (`isSquirrelInstall`), so the portable ZIP can't be tricked into writing an association. Uninstall now also removes the `Content Type` and `PerceivedType` values it wrote. [CODE]

**Verification:** `npm run verify:windows` (`scripts/verify-windows.mjs`), run in CI on `windows-2022`: checks the artifacts, installs silently, checks shortcuts, registry and Explorer-style double-click (through `recent.json`), runs the installed-app smoke test with a refusing proxy, then uninstalls and checks the cleanup. [CI-WIN]

## 4. Licences

`npm run notices` regenerates `THIRD_PARTY_NOTICES` (also run by `package`/`make`). Font licences are bundled with Excalidraw's assets. [CODE]. The licence terms themselves are [EXTERNAL].

## 5. Reuse notes

- Forge's Vite plugin plus custom makers are enough for a `.deb` and Squirrel. You do not need electron-builder.
- Put platform rules in pure functions that take a `platform` / `path.win32` argument (`win-integration.ts`, `paths.ts`, `argv.ts`), so the Windows logic is unit-tested on Linux. This caught bugs before any Windows run.
