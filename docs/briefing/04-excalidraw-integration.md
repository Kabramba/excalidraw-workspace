# 04 — Embedding `@excalidraw/excalidraw` (0.18.1)

Everything here was verified against **0.18.1**. [EXTERNAL] Other versions may differ; re-check exports in `node_modules/@excalidraw/excalidraw/dist/types/excalidraw/index.d.ts`.

## How it is mounted

[CODE] `src/renderer/editor/EditorHost.tsx`

- One `<Excalidraw>` per tab, wrapped in `ExcalidrawView` (memoized, with stable callbacks), so changes in the tab strip don't re-render editors.
- Props in use:
  - `initialData`, `excalidrawAPI`, `onChange`, `onScrollChange`, `onLibraryChange`, `theme`, `name`;
  - `UIOptions={UI_OPTIONS}`, with `canvasActions`: `loadScene: false`, `saveToActiveFile: false`, `export.saveFileToDisk: false`, `toggleTheme: null`;
  - `aiEnabled={false}`, `isCollaborating={false}`, `validateEmbeddable={false}`, `renderEmbeddable` (an offline placeholder), `handleKeyboardGlobally={false}`, `autoFocus`.
- A custom `<MainMenu>` (Open / Save / Save As / Restore + selected `MainMenu.DefaultItems`) and a custom `<WelcomeScreen>` replace the defaults, which carry socials and Excalidraw+ links.
- **Theme** is controlled by the `theme` prop, which hides Excalidraw's own toggle.

## Load and save helpers

[CODE] `src/renderer/editor/scene.ts`

- **Load:** `restoreContent(text)` = `JSON.parse` + type check + Excalidraw `restore(data, null, null, { repairBindings: true })`.
- **Save:** `serializeScene(api)` = `serializeAsJSON(api.getSceneElementsIncludingDeleted(), api.getAppState(), api.getFiles(), 'local')`.
- **Programmatic replace** (reload, restore version): `applyContent` → `api.addFiles(...)` then `api.updateScene({ elements, appState: {4 file fields}, captureUpdate })`. `CaptureUpdateAction.IMMEDIATELY` makes the replace undoable.
- **Unknown top-level JSON keys** are preserved by main (`mergeExtras` in `excalidraw-file.ts`), not by Excalidraw.

## Quirks found the hard way

Each is handled in code; keep these handlers if you reuse the component.

| # | Quirk | Handling | Evidence |
|---|---|---|---|
| Q1 | Excalidraw always appends an `https://esm.sh/...` font URL after `EXCALIDRAW_ASSET_PATH` in every `@font-face`. Under a strict CSP this logs about 230 violations; without a CSP it reaches the internet. | The Vite plugin `excalidrawOffline` removes the fallback push and the `esm.sh` string at build time, and **fails the build** if the pattern is missing. Fonts are copied by `scripts/copy-excalidraw-assets.mjs`; `window.EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/'` is set in `src/renderer/asset-path.ts`. | [CODE] `vite.renderer.config.mts`; [TEST] offline.spec.ts |
| Q2 | The font-subsetting **worker** (`subset-worker.chunk.js`) got bundled to import the app's entry chunk and crashed, so exports silently embedded **whole fonts**. | The worker's dependency closure, computed from Excalidraw's dist at build time, goes into its own chunk (`codeSplitting.groups`). | [CODE] `vite.renderer.config.mts` `subsetWorkerDeps` |
| Q3 | That worker's Emscripten glue calls `new Function`, which a strict CSP blocks. | Only the `subset-worker` script is served with `'unsafe-eval'`. The match must accept `\` **and** `/` separators; a Windows bug came from matching only `/`. | [CODE] `src/main/core/url-policy.ts` `cspForAsset`; [TEST] url-policy.test.ts |
| Q4 | `onChange` fires on every pointer move. | Throttled scene key (250 ms), re-synced before decisions. | [CODE] `doc-controller.ts` |
| Q5 | Text is re-measured when fonts load, bumping element versions, so a freshly opened file looks dirty. | Baseline taken after `document.fonts.ready` + 2 frames; main also skips identical bytes. | [CODE] `scene.ts`, `document-service.ts` |
| Q6 | Several instances on one page: clipboard handlers are guarded (`container.contains(document.activeElement)`), but an instance **mounted while hidden drops its first pointer-down**, and keyboard focus doesn't move automatically between instances. | Lazy mount on first activation; explicit `.excalidraw` container `.focus()` + `api.refresh()` on every tab switch; inactive tabs use `visibility:hidden` + `inert`, not `display:none`. | [CODE] `workspace.ts` `activate`, `focusActiveEditor`; [TEST] `hidden tabs do no work…`, `tab switching…` |
| Q7 | Under Vite's dev server, Excalidraw's CommonJS dependencies (e.g. `es6-promise-pool`) break if Excalidraw is excluded from dependency pre-bundling. | Pre-bundling is left on; the offline plugin is also applied to the pre-bundle. | [CODE] `vite.renderer.config.mts` `optimizeDeps` |
| Q8 | `0.18.1` pins `@radix-ui/react-tabs@1.0.2`, whose React peer range is ≤ 18; npm warns under React 19. | Works in practice (the Mermaid dialog uses it; covered by e2e). Treat as a known upstream risk. | [TEST] `Mermaid to Excalidraw works offline under the CSP` |

## Shared shape library across instances

[CODE] `src/renderer/editor/library.ts`

- `LibraryHub` loads the library once from main.
- It ignores each instance's initial empty `onLibraryChange`.
- It dedupes changes by `getLibraryItemsHash`, persists via `library:save`, and pushes changes to other mounted instances with `api.updateLibrary({ merge: false })`.

## Public API pieces used

From `@excalidraw/excalidraw`:
- `Excalidraw`, `MainMenu`, `WelcomeScreen`;
- `serializeAsJSON`, `restore`;
- `hashElementsVersion`, `hashString`;
- `CaptureUpdateAction`;
- `getLibraryItemsHash`, `serializeLibraryAsJSON`;
- `exportToSvg` (test hook only).

[CODE] `grep -rn "from '@excalidraw/excalidraw'" src/`
