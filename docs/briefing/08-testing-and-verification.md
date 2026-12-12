# 08 — Testing and verification

Labels are explained in [00-ground-rules.md](00-ground-rules.md). Current counts and results are in [11-verification-report.md](11-verification-report.md); this file explains the machinery.

## 1. Suites

| Suite | Command | What it covers | Where it runs |
|---|---|---|---|
| Lint + format | `npm run lint` (oxlint, `oxfmt --check`) | Style, common bugs | VM, CI |
| Types | `npm run typecheck` (`tsc --noEmit`) | The whole repo, including the IPC channel ↔ schema sync check | VM, CI |
| Unit | `npm test` (Vitest, `src/**/*.test.ts`) | Pure logic in `src/main/core/`, `src/renderer/state/`, `src/shared/`. Filesystem tests use **real temp directories**, not mocks | VM, CI-WIN |
| All of the above | `npm run check` | | |
| e2e | `npm run build` then `npm run e2e` (Playwright `_electron`, under `xvfb-run` on Linux) | The real app: tabs, autosave, conflicts, recovery after SIGKILL, quit flush, offline proxy test, shortcuts, fonts, export | VM, CI-WIN |
| `.deb` | `sudo bash scripts/verify-deb.sh` | Install, lintian, smoke test as non-root, setuid negative control, purge | VM only |
| Windows installer | `npm run verify:windows` | Silent install, shortcuts, registry, double-click, smoke test, uninstall | CI-WIN only |

## 2. e2e conventions (things that bit us)

- **Keyboard shortcuts** are handled in main's `before-input-event`. Playwright's CDP key events bypass it, so tests use `xkey()` (`tests/e2e/helpers/ui.ts`): `xdotool` on Linux, `webContents.sendInputEvent` on Windows. (An earlier SendKeys approach failed on Windows because of focus.) [CODE]
- **Root in the VM:** the harness adds `--no-sandbox`, and main skips `app.enableSandbox()` only then. Never add `--no-sandbox` anywhere else. [CODE]
- **Crash simulation** kills the whole process tree on Windows (`taskkill /T`) and waits: Chromium child processes otherwise keep the single-instance lock and the relaunch exits at once. [CODE] `tests/e2e/session.spec.ts` `crash()`
- **Test profiles are realpath'd:** Windows temp dirs can be 8.3 short names (`RUNNER~1`), which broke path-keyed lookups. [CODE] `tests/e2e/helpers/launch.ts`, `src/test/tmp.ts`
- **Hooks:** `window.__exw` (ui store, workspace, stats) exists only with `EXW_TEST=1`.

## 3. Reading Windows CI results from a Linux VM

The cloud VM cannot reach the GitHub Actions log API. Instead:

1. `.github/workflows/windows.yml` wraps each step in `node scripts/ci-step.mjs <title> <cmd…>`, which turns failures into **check-run annotations** (one per failure block, each kept under about 4 KB, because longer ones are truncated).
2. Read them back with:
   ```bash
   gh api repos/Kabramba/excalidraw-workspace/commits/<sha>/check-runs
   gh api repos/Kabramba/excalidraw-workspace/check-runs/<id>/annotations
   ```
3. The e2e and installer steps run with `if: always() && steps.build.outcome == 'success'`, so one failing suite doesn't hide the others.

## 4. Review process used for this briefing

Several read-only reviewer agents were run **in competition**, each with a different focus, and their findings were cross-checked against each other and the code:

- **Reviewer A** and **Reviewer B**: data safety (save machine, close/quit, recovery). Overlapping findings were treated as high confidence.
- **Reviewer C**: security, offline guarantee, packaging.
- **Fact-checker**: compared README, CLAUDE.md and PLAN.md claims with the code.

Every finding was either fixed (with a test where practical) or written down as accepted, with a reason. Results: [11-verification-report.md](11-verification-report.md). Lessons: [09-lessons-learned.md](09-lessons-learned.md).

## 5. Rule for agents

Never write "tested" or "verified" without naming the command, the platform and the commit. When something can only be checked by a human, label it **[MANUAL-PENDING]**.
