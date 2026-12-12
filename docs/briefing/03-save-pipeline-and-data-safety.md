# 03 — Save pipeline and data safety

This is the core of the project and the most reusable knowledge.

## Renderer: pure state machine

[CODE] `src/renderer/state/save-machine.ts` (`transition`, `initialState`, `retryDelay`, `BLOCKED`); [TEST] `save-machine.test.ts`.

**States:** `loading`, `load-error`, `clean`, `dirty`, `saving`, `conflict`, `confirm-shrink`, `error`, `missing`, `untitled`.

**Design:**
- `transition(state, event)` returns `{ state, effects[] }`.
- The reducer does no I/O and has no timers, so every transition is unit-testable.
- `DocController` (`src/renderer/editor/doc-controller.ts`) executes the effects: `armDebounce`, `save`, `putRecovery`, `clearRecovery`, `scheduleRetry`, `reload`, `recheckExternal`.

**Key rules:**
- **Dirty detection:** a key built from `hashElementsVersion` over all elements (including deleted ones), plus the four appState fields the file stores (`viewBackgroundColor`, `gridModeEnabled`, `gridSize`, `gridStep`), plus which image files are referenced and loaded. It never diffs JSON. Selection, scroll and zoom don't change the key. [CODE] `src/renderer/editor/scene-key.ts` (`computeSceneKey`); [TEST] `scene-key.test.ts` and e2e `selection, scrolling and zooming do not mark the document dirty`.
- **Throttling:** `onChange` fires on pointer moves, so the key is throttled to 250 ms. The current key is re-synced before every decision (`DEBOUNCE`, `FLUSH`, `USER_*`, `EXTERNAL_*`, and before Save As). Otherwise an edit inside the throttle window could be discarded by a silent reload, or a just-saved tab could look dirty. [CODE] `DocController.dispatch`, `markSavedAs`.
- **Settled baseline:** after loading, the "saved" key is taken only after `document.fonts.ready` plus two animation frames. Excalidraw re-measures text when fonts load, which bumps element versions. [CODE] `scene.ts` `settled()`, `DocController.finishLoad`.
- **Blocked states** (`conflict`, `confirm-shrink`, `error`, `missing`) pause autosave and write the content to the recovery buffer instead.
- **Retry backoff for `error`:** `min(2000 * 2^n, 60000)` ms. [CODE] `retryDelay`.
- **Flush during a save** (`flushPending`): a Ctrl+S, close or quit that arrives while a save is in flight is remembered, and the newer edits are saved right after it instead of waiting for the debounce. [CODE] [TEST] `save-machine.test.ts` → "review fixes".
- **Recovered changes over a file** (`awaitingUser`): nothing is written by autosave, blur or quit until the user clicks Keep (a manual save), Discard (reload), or edits the drawing. [CODE] [TEST]
- **Failed [Reload]:** `RELOAD_MISSING` / `RELOAD_INVALID` move a mounted tab to `missing` / `conflict` and buffer the content, instead of leaving it stuck in `loading`. [CODE] [TEST]
- **Unmounted tabs** (restored but never shown, `api === null`): disk changes are queued and replayed after `LOADED`; closing one keeps its recovery entry (file tabs) or mounts it and asks Save As / Discard (untitled tabs). [CODE] `DocController.handleExternal`, `Workspace.closeTab`; [TEST] e2e `closing a restored tab that was never shown asks before dropping its content`.

## Main: the save algorithm

[CODE] `src/main/core/document-service.ts` → `saveLocked`, under a per-document mutex.

1. Refuse unknown docs, untitled docs (they go through Save As), docs that failed to load, and content that isn't valid Excalidraw JSON.
2. **Conflict check.** Compare the on-disk content hash with the last revision we read or wrote. A difference returns `conflict` unless the user chose "Keep mine" (`overwriteExternal`); in that case the disk version is snapshotted (`pre-reload`) first. A missing file returns a conflict with `diskRevision: null` unless `recreateMissing` is set.
3. **Shrink guard** (`shouldGuardShrink`): `onDisk >= 1 && next === 0`, or `onDisk >= 10 && next < onDisk * 0.4`. It snapshots `pre-shrink`, writes nothing, and returns `needs-confirmation`. The confirmation must quote that snapshot's id.
4. **First overwrite this session:** snapshot the on-disk bytes (`pre-session`).
5. **Identical bytes:** skip the write and return `wrote: false`. This keeps "open and idle" from ever rewriting a file. [TEST] `opening and idling never rewrites files (round-trip fidelity)`.
6. **Write:** `mergeExtras` re-attaches unknown top-level JSON keys, then `atomicWrite`, then a background `save` snapshot and prune.

## Atomic write

[CODE] `src/main/core/atomic-write.ts`

- Resolve symlinks (`resolveWriteTarget`).
- Create a temp file `.<name>.exw-<random>.tmp` in the same directory with `O_EXCL`.
- write → `chmod` to the original mode (POSIX only) → fsync → close → rename → fsync the directory (POSIX only).
- On any error, delete the temp file; the target is untouched.
- A read-only target is refused up front on every platform (POSIX: `fs.access(W_OK)`, because a rename only needs a writable folder and would silently replace a read-only file; Windows: the read-only attribute). [TEST] POSIX case skipped when running as root.
- Temp files left by a crash are removed when the file is next opened, if older than 10 minutes (`cleanupStaleTemps`). [CODE] [TEST]
- **Windows:**
  - A rename that fails with `EPERM` / `EACCES` / `EBUSY` is retried 8 times with backoff `25·2^n` ms capped at 800 ms, about 3 s in total. These are transient locks from antivirus, OneDrive or the indexer.

  [TEST] `atomic-write.test.ts` → "Windows rules (exercised on every platform)".
- **Known limitation:** the rename breaks hard links and doesn't preserve owner, ACLs or xattrs.

## Backups and retention

[CODE] `backup-store.ts`, `retention.ts`

- **Snapshot format:** gzip files named `<UTC timestamp>_<kind>_e<6-digit count>_<16-hex hash>.excalidraw.gz`, in `history/<sha256(realpath)[0:16]>/`, alongside a `meta.json` holding the original path.
- **Kinds:** `save`, `pre-session`, `pre-shrink`, `pre-reload`, `pre-restore`, `recovered`, `corrupt`.
- **Dedupe:** a snapshot is skipped when the newest snapshot of the same kind has the same hash.
- **`DEFAULT_RETENTION`:**
  - keep the last 20;
  - the newest per hour for 24 h;
  - the newest per local day for 14 days;
  - guard kinds (all except `save`) for 14 days;
  - at most 200 MB per file, evicting oldest first but never the newest 5 or a guard snapshot younger than 24 h.

## Recovery, session, quit

- **`RecoveryStore`** (`recovery/<docId>.json`) holds untitled drawings always, and file-backed docs while their latest content is not on disk (blocked, recovered-and-unanswered, or at quit). On restart, `controller.ts` → `bootstrapTabs` re-keys file-doc entries to the new docId. If the file is gone, unreadable, or already has a recovered tab, they become "(recovered)" untitled tabs, so no entry is orphaned.
- **Quit** ([CODE] `src/main/app/quit.ts`):
  1. `before-quit` → `app:flushRequest` to the renderer.
  2. The renderer first writes recovery for every unsaved file doc, then saves dirty files and writes recovery for everything else, then replies `app:flushDone`. A successful save clears the recovery entry again; if a save outlives the timeout, the content is still in recovery.
  3. Main waits for that reply or **5 s**, then quits.

  There is no dialog on quit. `SIGTERM` / `SIGINT` / `SIGHUP` use a 2 s timeout. On Windows, `query-session-end` (2 s) and `session-end` (1 s) do the same.
- **External changes** ([CODE] `watcher.ts`, `checkExternal`, `checkUnlinked`): chokidar runs with `atomic: true`, and events are classified by content hash, so our own writes are ignored. An unlink is resolved into delete, rename within the same folder (matched by hash) or atomic replace. A file reported gone that comes back with the same bytes is reported as `restored`, which ends the "missing" state.

## What makes this safe in practice

These are verified behaviours, not intentions:
- [TEST] untitled drawings survive SIGKILL;
- [TEST] quit with dirty and untitled tabs restores everything;
- [TEST] conflict "Keep mine" / "Reload";
- [TEST] corrupt file never modified;
- [TEST] shrink guard;
- [CI-WIN] the same suites pass on Windows (11-verification-report.md lists the exceptions).
