# 05 — Excalidraw frames: knowledge for a CorkBoard-style app

## Read this first: what this project does and does not do with frames

- **This project contains no frame-specific code.** `grep -rnw -i "frame\|frames" src/` finds only unrelated hits: the CSP directive `frame-src 'none'` in `src/main/core/url-policy.ts` and a comment about animation frames in `src/renderer/editor/scene.ts`. A broader `grep -rni frame src/` additionally finds `senderFrame` (IPC sender check) and `requestAnimationFrame`. Frames work in the app only because the stock Excalidraw component ships them. [CODE] verify with the grep above.
- The frame tool is reachable in the app through the toolbar's "more tools" menu as **Frame tool (F)**. [VM-LINUX] This was seen in the running app during e2e debugging, but **no automated test covers frames.**
- The AI "magic frame" (**Wireframe to code**) is disabled here by `aiEnabled={false}`. [CODE] `EditorHost.tsx`
- Frames round-trip through this app's save pipeline like any element, because the pipeline is element-agnostic: `serializeAsJSON` / `restore` plus version hashing. That follows from the code, but **no test opens a file containing frames.** Treat it as [DESIGN]-level confidence until you add a fixture test.

Everything below about the frame data model and APIs comes from Excalidraw **0.18.1**'s own type definitions in `node_modules/@excalidraw/excalidraw/dist/types/`. Those are evidence about the library, not about this app. Re-check them for the version you use.

## Frame data model (0.18.1)

From `dist/types/excalidraw/element/types.d.ts`:

```ts
type ExcalidrawFrameElement      = _ExcalidrawElementBase & { type: "frame";      name: string | null };
type ExcalidrawMagicFrameElement = _ExcalidrawElementBase & { type: "magicframe"; name: string | null };
type ExcalidrawFrameLikeElement  = ExcalidrawFrameElement | ExcalidrawMagicFrameElement;
// every element (_ExcalidrawElementBase) has:
frameId: string | null;   // id of the frame that contains it
```

What this means:
- **A frame is an ordinary element** in `elements[]`, with `type: "frame"` and an optional `name` (the label shown on the canvas).
- **Membership is stored on the child,** in `frameId`. The frame holds no child list in the saved file.
- To list a frame's contents: `elements.filter(e => !e.isDeleted && e.frameId === frame.id)`.
- A file is valid with zero frames, and older files may have no `frameId` at all. Always treat it as optional.

## Rendering and editor state (0.18.1)

From `dist/types/excalidraw/types.d.ts`:
- `appState.frameRendering = { enabled, name, outline, clip }` controls whether frames clip their children and show names and outlines.
- `ExcalidrawImperativeAPI.updateFrameRendering(...)` changes it at runtime. The type comment notes that disabling frame rendering doesn't make frames non-interactive; pair it with view mode if you need that.
- `appState.editingFrame` and `appState.frameToHighlight` exist for the editor's own UI.

## Creating frames programmatically (0.18.1)

From `dist/types/excalidraw/data/transform.d.ts`, `convertToExcalidrawElements` accepts skeletons, including:

```ts
{ type: "frame", children: readonly string[] /* element ids */, name?: string, ...Partial<ExcalidrawFrameElement> }
```

The skeleton lists `children`, and the converter is expected to set `frameId` on those children. [EXTERNAL] Confirm the exact behaviour (bounds fitting, id regeneration via `opts.regenerateIds`) by testing against the version you pin.

## Exporting one frame (0.18.1)

From `dist/types/utils/export.d.ts`, `exportToSvg` and `exportToCanvas` accept `exportingFrame?: ExcalidrawFrameLikeElement | null`. Passing a frame exports just that frame's region and contents. This is the natural building block for "pin card thumbnails" in a CorkBoard UI.

## Ideas for CorkBoard

All of these are **[DESIGN] suggestions, not implemented anywhere:**

| CorkBoard concept | Mapping onto frames |
|---|---|
| Card / pinned note | One `frame` element; its children are the card's contents; `name` is the card title |
| Board | One `.excalidraw` file (or one scene) holding many frames |
| Card list / outline panel | `elements.filter(e => e.type === 'frame' && !e.isDeleted)`, sorted by position, then `api.scrollToContent(frame, { fitToContent: true })` to jump [EXTERNAL: check the `scrollToContent` options in your version] |
| Card thumbnail | `exportToSvg({ elements, appState, files, exportingFrame: frame })` |
| Move a card with its contents | Excalidraw does this natively when the user drags a frame |
| Card metadata (tags, due dates…) | Element `customData` is the conventional place [EXTERNAL: verify the field in your version]; or a parallel map keyed by frame id |

## Reusable lessons from this project that apply directly

1. **Dirty detection must cover frames too.** `hashElementsVersion` covers every element, frames included. [CODE] `scene-key.ts` passes all elements. That renaming or resizing a frame bumps its `version` is standard Excalidraw element behaviour. [EXTERNAL] Verify it with a test.
2. **The shrink guard counts elements, frames included.** A board that loses most of its cards in one save triggers the confirmation. [CODE] `shrink-guard.ts`, `countNonDeleted`
3. **If CorkBoard renders a frame list outside the canvas,** drive it from a throttled `onChange` (see quirk Q4 in 04), not from every pointer move.
4. **Exporting thumbnails needs the Q1–Q3 fixes** (local fonts, worker chunk, worker CSP), or thumbnails silently embed whole fonts or reach a CDN.

## Before you claim anything about frames in your project

- Add a fixture `.excalidraw` file with frames, and an e2e test that opens it, edits a child, saves, and checks that `frameId` and `name` survive.
- Re-read the frame types in **your** pinned Excalidraw version.
- Keep the "this project has no frame code" fact straight when you describe your lineage.
