# 01 — Project overview

## What it is

**Excalidraw Workspace** is a desktop app for `.excalidraw` drawings. It embeds the stock, MIT-licensed `@excalidraw/excalidraw` React component (pinned to **0.18.1**) inside Electron (**45.1.0**) and adds a document model around it: tabs, real autosave to the original file, backups, crash recovery and session restore. [CODE] `package.json`

## Why it exists (the agenda)

The owner kept losing work in the Excalidraw web app/PWA. It is single-document and has no "save to the existing file" model, and an accidental "Save As" over a file destroyed work. The goal: treat `.excalidraw` files like documents in a word processor, and **never lose work**, while keeping the stock Excalidraw look and feel. [DESIGN] `docs/PLAN.md` intro and §2

Ranked priorities, as they show up in the code:

1. **Data safety.** Atomic writes, a snapshot before the first overwrite in each session, rolling backups, a guard against mass deletion, conflict detection, a recovery buffer, and a quit that flushes. (03)
2. **Stock Excalidraw UX.** The editor is the unmodified component; only web-only chrome (collaboration, Excalidraw+, AI, socials) is removed via props and custom menus. (04)
3. **Fully offline, locked-down app.** No runtime network, strict CSP, sandboxed renderer, validated IPC. (06)
4. **Installable personal tool:** a `.deb` for Ubuntu 24.04 and a per-user Windows installer. (07)

## Features (with evidence)

| Feature | Evidence |
|---|---|
| Tabs; one lazily mounted `<Excalidraw>` per tab with its own undo history, scroll and zoom | [CODE] `src/renderer/editor/EditorHost.tsx`, `src/renderer/workspace.ts`; [TEST] `tab switching, lazy mount, per-tab undo and zoom…` |
| Autosave ~1.5 s after the last change, plus on Ctrl+S, tab switch, window blur and quit | [CODE] `src/main/core/stores.ts` (`autosaveDelayMs: 1500`), `src/renderer/state/save-machine.ts`; [TEST] `debounce timing and Ctrl+S immediate save` |
| Atomic write (temp + fsync + rename), file mode preserved on POSIX | [CODE] `src/main/core/atomic-write.ts`; [TEST] unit tests in `atomic-write.test.ts` |
| Backups: pre-session, per-save, plus "guard" snapshots; retention 20 / hourly 24 h / daily 14 d / 200 MB | [CODE] `src/main/core/backup-store.ts`, `retention.ts` (`DEFAULT_RETENTION`) |
| Shrink guard: a save that deletes everything, or leaves under 40 % of ≥ 10 elements, needs confirmation | [CODE] `src/main/core/shrink-guard.ts`; [TEST] `shrink guard: mass deletion is not written without confirmation` |
| External-change handling: silent reload when clean, conflict banner when dirty, delete/rename detection | [CODE] `src/main/app/watcher.ts`, `document-service.ts` (`checkExternal`, `checkUnlinked`) |
| Recovery buffer and session restore; quit never shows a dialog | [CODE] `src/main/core/stores.ts` (`RecoveryStore`, `SessionStore`), `src/main/app/quit.ts`; [TEST] `session.spec.ts` |
| Restore Previous Version dialog | [CODE] `src/renderer/components/Dialogs.tsx` |
| Native menu, app shortcuts, single instance, theme, shared shape library | [CODE] `src/main/app/menu.ts`, `src/main/core/shortcuts.ts`, `src/main/main.ts`, `src/renderer/editor/library.ts` |
| Offline: bundled fonts, CDN fallback stripped, zero connection attempts | [CODE] `vite.renderer.config.mts`; [TEST] `no connection attempts at all, including from the browser process` |

## Scope

**In:**
- Linux (Ubuntu 24.04, amd64) and Windows 10/11 (x64).
- Personal use.
- `.excalidraw` JSON files.

**Out** (see 00 §3 for the full "does not exist" list):
- Collaboration, cloud, accounts.
- AI.
- macOS.
- Auto-update.
- Code signing.
- An apt repository.
- Obsidian `.excalidraw.md` files.

## Status

- Feature-complete for the scope above.
- On branch `claude/cool-bell-dtvg4j`, PR #1 (open at the time of writing).
- Verification status: see 11-verification-report.md.
- Real-desktop checks are still **[MANUAL-PENDING]** (00 §4).

## How it was made

An AI agent (Claude Code) built it in a cloud Linux VM, milestone by milestone, one commit per milestone (`git log`). The steps:

1. **M0:** a written plan.
2. **M1:** scaffold.
3. **M2:** core file I/O, unit-tested before any UI.
4. **M3:** tabs.
5. **M4:** save pipeline.
6. **M5:** session and recovery.
7. **M6:** app shell.
8. **M7:** offline.
9. **M8:** packaging.
10. **M9:** docs.
11. A Windows port, built and tested through GitHub Actions because the VM is Linux.

Each milestone ran lint, typecheck, unit tests and e2e tests before committing. Bugs found along the way are in 09.
