# 09 — Lessons learned (an AI-built project's bug log)

These are real defects from this project, each found by a test, a CI run or a competing review, plus the habit that would have prevented it. They matter for any AI-generated Electron or Excalidraw app, CorkBoard included. Labels are explained in [00-ground-rules.md](00-ground-rules.md).

## 1. Found by the Windows CI runs

| # | Symptom | Root cause | Fix | Lesson |
|---|---|---|---|---|
| W1 | Unit tests failed: the same file had two keys | Windows temp dirs are 8.3 short names (`RUNNER~1`); realpath gives the long name | Realpath temp dirs and e2e profiles | Canonicalize every path before you use it as a key |
| W2 | Exports embedded whole fonts on Windows (a CSP eval violation in the subset worker) | `cspForAsset` matched `subset-worker.chunk*.js` with `/` only | Regex accepts `[\\/]` | Every path regex needs a Windows test with `path.win32` |
| W3 | Shortcut e2e failed on Windows | SendKeys depended on window focus | `webContents.sendInputEvent`, verified to pass through `before-input-event` | Prove that a test's input path is the same path real users take |
| W4 | Untitled → Save As left the tab "dirty" | A throttled scene key was stale when `SAVED_AS` ran | `markSavedAs` re-syncs the key first | Any decision based on throttled state must re-sync first |
| W5 | Crash-recovery relaunch exited immediately | Chromium children still held the single-instance lock | Kill the whole tree and wait | Process-tree semantics differ by OS |
| W6 | Annotations cut off | GitHub truncates annotations at about 4 KB | One annotation per failure | Design the feedback channel before you need it |

## 2. Found by the competing reviews (fixed in the review commit)

| # | Severity | Bug | Fix |
|---|---|---|---|
| R1 | **High** (data loss) | Closing a restored tab that had **never been shown** (× button or middle-click) skipped the Save As / Discard prompt and deleted its recovery entry: the only copy of unsaved work | `closeTab` mounts never-shown recovered untitled tabs and asks; file tabs keep recovery if blocked, unsaved, or recovered and unmounted. e2e test `closing a restored tab that was never shown…` |
| R2 | High | Edits made **while a save was in flight** were lost on Ctrl+W or quit (`FLUSH` during `saving` did nothing; the follow-up save waited for a debounce that dispose cancelled) | Machine field `flushPending`: a flush during a save chains a second save immediately |
| R3 | Medium | Recovered changes over a file were written on any window blur or tab switch, before the user chose Keep or Discard (contradicts PLAN §9.3 step 5) | Machine field `awaitingUser`: only a manual save or an edit ends the wait |
| R4 | Medium | On a quit timeout, dirty file docs got no recovery entry | On quit, write recovery **first**, then save; a successful save clears it |
| R5 | Medium | An unmounted tab ignored disk changes, then showed stale content as clean | External events are queued while loading and replayed after `LOADED` |
| R6 | Medium | A failed **[Reload]** (file gone or unreadable) left the tab stuck in `loading` | New events `RELOAD_MISSING` and `RELOAD_INVALID` keep the user's content and buffer it |
| R7 | Low | A file deleted, then restored with identical bytes, left the tab stuck in "missing" | `DocumentService` remembers docs it reported gone and reports `restored` |
| R8 | Low | On Linux, read-only files were silently replaced (rename only needs a writable folder) | Read-only targets refused on every platform (`fs.access(W_OK)` on POSIX) |
| R9 | Low | Temp files from a crashed write were never cleaned up | `cleanupStaleTemps` on open (only temps older than 10 min) |
| R10 | Low | A recovery entry for a file that opened as already-open or load-error was orphaned | It becomes an untitled "(recovered)" tab, or attaches to the open tab |
| R11 | Low | A recovery write landing after a save of the same content left a stale entry | `RECOVERY_WRITTEN` while clean at the same key clears it |
| R12 | Low | `EXW_TEST_NETLOG` worked without `EXW_TEST=1` | Gated on `isTest` |
| R13 | Low | Portable ZIP + `--squirrel-*` flags could write an association or run a foreign `Update.exe` | Squirrel hooks run only in a Squirrel layout |
| R14 | Low | Windows uninstall left `Content Type` / `PerceivedType` behind | Removed when the extension still points at us; `verify-windows.mjs` checks it |
| R15 | Low | Two `verify-deb.sh` checks could never fail (`cmd && echo ok` under `set -e`) | `cmd \|\| fail …` |
| R16 | Cosmetic | CI annotation titles not escaped (`:` and `,`) | `escProp` in `ci-step.mjs` |
| R17 | Cosmetic | The "renamed to" banner split paths on `/` only | Splits on `[\\/]` |

Pattern behind R1–R6: **the never-mounted tab**. Lazy mounting (needed for an Excalidraw quirk; see 04) creates a second lifecycle where `api === null`, and most code paths silently assumed a mounted editor. If you reuse lazy mounting, test every command against an unmounted tab.

## 3. Found by the fact-checker (documentation drift)

The plan was written before the code. By the end, about 20 statements in `docs/PLAN.md`, `README.md` and `CLAUDE.md` no longer matched it: a meta-tag CSP that doesn't exist, a stale menu table, wrong test counts, `xkey` described as SendKeys, overstated "default handler" wording. Fixes: README and CLAUDE.md corrected; PLAN.md gained an errata section. This briefing adds `facts.json` + `tools/verify-facts.mjs`, so drift in key facts fails a command instead of misleading the next agent.

## 4. Habits that worked

1. **Pure core, thin shell.** State machine and filesystem logic have no Electron imports, so 180+ unit tests run in seconds on any OS.
2. **Real temp directories** in filesystem tests: mocks would have hidden W1 and R8.
3. **Platform as a parameter** (`platform`, `path.win32`): Windows logic tested on Linux.
4. **Competing reviewers with different focus areas**, cross-checked against each other. Two independent reviewers finding R1 and R2 made them certain.
5. **Negative controls:** the setuid sandbox check expects a failure; the offline test uses a proxy that refuses everything; the R1 e2e test was run against the old code to confirm it fails there.
6. **Never trust a green check you haven't seen fail** (see R15).
