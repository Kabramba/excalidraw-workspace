# 11 — Verification report

**Applies to:** the commit that last changed this file (`git log -1 --format=%H -- docs/briefing/11-verification-report.md`) on branch `claude/cool-bell-dtvg4j`. The review started from base commit `f81e119`.
**Date:** 2026-12-12. **Who:** an AI agent (Claude Code) plus four competing reviewer sub-agents. A human has **not** reviewed this report.

Labels are explained in [00-ground-rules.md](00-ground-rules.md). Only what is listed here was run; anything else is unverified.

## 1. Checks run, and results

| Check | Command | Platform | Result |
|---|---|---|---|
| Baseline before changes | `npm run check`, then `npm run build && npm run e2e` | VM-LINUX | lint/format/types clean; 169 unit tests passed; 30 e2e passed |
| Lint + format + types + unit, after fixes | `npm run check` | VM-LINUX | clean; **181 passed, 1 skipped** (POSIX read-only test skips as root) |
| e2e, after fixes | `npm run build && npm run e2e` | VM-LINUX (Xvfb) | **31 passed** |
| Negative control for the R1 data-loss fix | the new e2e test against a build of the **old** `workspace.ts` | VM-LINUX | **failed as expected** (`Expected: "close-untitled"`, `Received: null`) |
| Fact check | `node docs/briefing/tools/verify-facts.mjs` | any | **42/42 facts verified** |
| Windows unit + e2e + installer | `.github/workflows/windows.yml` | CI-WIN | **passed** (see §4) |
| `.deb` build and install | `npm run make`, `sudo bash scripts/verify-deb.sh` | — | **Not re-run in this pass.** Packaging code was not changed; only `verify-deb.sh`'s check logic was. Last full pass was at M9 [VM-LINUX] |

## 2. Competing reviews

| Reviewer | Focus | Findings | Outcome |
|---|---|---|---|
| A | Data safety (save machine, close, quit, recovery) | 6 | All fixed (R1–R4, R10, R11 in 09) |
| B | Data safety, independently | 9 | All fixed (R1–R9); four overlapped A |
| C | Security, offline, packaging | 6 plus a side note | 5 fixed (R12–R16); UNC/WebDAV paths accepted on purpose (see 06 §5) |
| Fact-checker | Docs vs code | about 20 doc errors | README and CLAUDE.md fixed; PLAN.md §19 errata added |

Findings reported by both A and B (R1 never-mounted close, R2 flush during save, R3 recovered writes before Keep/Discard, R4 quit-timeout recovery) were treated as confirmed, and each was traced in the code before fixing.

**Reviewer C side note, not fixed:** the e2e assertion for `window.open('https://example.com')` really calls `shell.openExternal` in test mode, which opens the runner's browser. It is harmless on CI and was left alone.

**Reviewer C: checked and found sound** (summarized): BrowserWindow flags, spellcheck, navigation guards, permissions, CSP scoping of `unsafe-eval`, `webRequest` allowlist, `app://` traversal (including `path.win32` cases), IPC origin check and zod validation, Windows path policy, argv switch filtering, built-bundle scan (no CDN URLs), Squirrel nuspec and AUMID, fuses, `.deb` permissions, workflow permissions.

## 3. What is still unverified

- Everything labelled **[MANUAL-PENDING]** in 00 §4: real Ubuntu desktop with AppArmor, Wayland, HiDPI, file-manager integration; a real Windows desktop with SmartScreen, OneDrive, physical keyboard, log-off and shutdown.
- R4 (recovery written before the quit save) is unit-level reasoning plus the existing quit e2e test; no e2e test simulates a save that outlives the 5 s quit timeout.
- R5–R7 are covered by state-machine and `document-service` unit tests, not by e2e tests.
- Every **[EXTERNAL]** claim about Excalidraw frames in 05 was checked only against the 0.18.1 type declarations in `node_modules`, not at runtime.

## 4. Windows CI for this commit

Run on commit `ee46157` (the code in this commit is identical; only this report changed), GitHub Actions `windows-2022`, check run `150503384750`, conclusion **success**. Annotations read with `gh api …/check-runs/150503384750/annotations`:

- Unit tests: **171 passed, 11 skipped** (182). The skips are POSIX-only cases.
- e2e: **29 passed** (Linux-only tests such as SIGTERM are skipped on Windows), including the new never-shown-tab test.
- Installer verification: **ALL WINDOWS CHECKS PASSED**, including the new "Content Type removed" uninstall check.
- The only warning is GitHub's Node.js 20 deprecation notice for the `actions/*@v4` steps.
