# 10 — Reuse playbook (for CorkBoard or any Excalidraw-based app)

How to take what this project learned into another app **indirectly**: copy designs and small pure modules, not the whole app. Labels are explained in [00-ground-rules.md](00-ground-rules.md).

> Before you copy anything: check the target project's Excalidraw, Electron and React versions. Everything here is verified only against `@excalidraw/excalidraw` **0.18.1**, `electron` **45.1.0** and `react` **19.3.1**.

## 1. What to reuse, by effort

| Piece | Path | Electron-free? | Depends on | Reuse as |
|---|---|---|---|---|
| Atomic write (temp + fsync + rename + dir fsync, Windows lock retry, read-only refusal, stale temp cleanup) | `src/main/core/atomic-write.ts` | Yes (Node only) | `node:fs` | Copy the file and its test |
| Save state machine (pure, effects as data) | `src/renderer/state/save-machine.ts` | Yes (pure TS) | types in `src/shared/model.ts` | Copy and adapt the statuses; keep the tests |
| Shrink guard ("you just deleted most of the drawing") | `src/main/core/shrink-guard.ts` | Yes | — | Copy (it is tiny) |
| Backup retention (last 20 / hourly 24 h / daily 14 d / guard kinds 14 d / 200 MB soft cap) | `src/main/core/retention.ts`, `backup-store.ts` | Yes | `node:zlib` | Copy if CorkBoard keeps history |
| `.excalidraw` parse/validate | `src/main/core/excalidraw-file.ts` | Yes | — | Copy |
| Path policy (Windows device paths, ADS, realpath) | `src/main/core/path-policy.ts` | Yes | — | Copy if the renderer can name paths |
| Dirty detection key (`hashElementsVersion` + files, throttled) | `src/renderer/editor/scene-key.ts` | Renderer only | Excalidraw 0.18.1 exports | Copy the idea; re-check the export exists in your version |
| Offline Vite plugin (`excalidrawOffline`) and the subset-worker chunking | `vite.renderer.config.mts` | Build only | Vite 8 (rolldown) | Copy the idea; the code pattern it strips is version-specific and the build fails loudly if it changes |
| Security wiring (CSP header via `app://`, `webRequest` allowlist, navigation guards) | `src/main/app/security.ts`, `protocol.ts`, `src/main/core/url-policy.ts` | Electron | — | Copy the pattern; see 06 |
| Refusing-proxy offline e2e test | `tests/e2e/offline.spec.ts`, `tests/e2e/helpers/proxy.ts` | Test | Playwright `_electron` | Copy; it is the only test that sees browser-process traffic |

Do **not** copy `workspace.ts` / `doc-controller.ts` wholesale: they are tied to tabs and to this UI. Read them for the effect-runner pattern instead.

## 2. A CorkBoard on frames: suggested architecture

Facts about frames are in [05-frames-for-corkboard.md](05-frames-for-corkboard.md). The plan below is a **suggestion** [DESIGN], not something built or tested here.

1. **One board = one `.excalidraw` scene.** Each "card" or "pin area" is a frame (`type: "frame"`, `name` set), and its children carry `frameId`. Keep using the stock `<Excalidraw>` component, so the frame tool, clipping and naming come for free. [EXTERNAL: Excalidraw 0.18.1 behaviour]
2. **Board index (sidebar) = derived data.** Read frames from `api.getSceneElements()` filtered by `type === 'frame'` and `!isDeleted`. Never store a second copy of the frame list: derive it on change (throttled, like `scene-key.ts`).
3. **Navigate to a card:** `api.scrollToContent(frameElement, { fitToContent: true })`. [EXTERNAL] The signature is in 0.18.1's `dist/types/excalidraw/components/App.d.ts`; re-check it in your version.
4. **Export one card:** `exportToSvg` / `exportToCanvas` with `exportingFrame`. [EXTERNAL]
5. **Saving:** reuse this project's pipeline unchanged: state machine → atomic write → backups → shrink guard. Frames are ordinary elements, so nothing frame-specific is needed in the save path. Deleting a frame together with its children trips the shrink guard as intended.
6. **Per-frame metadata** (colour, tags, due date): store it in `customData` on the frame element (`customData?: Record<string, any>` in 0.18.1's `dist/types/excalidraw/element/types.d.ts`). [EXTERNAL] Confirm that `customData` is preserved by `restore`/`serializeAsJSON` in your version before you rely on it.
7. **Lazy mounting caveat:** if CorkBoard has several boards in tabs and mounts them lazily, read the R1–R6 lessons in 09 first.

## 3. Checklist for the CorkBoard agent

- [ ] Pin the Excalidraw version, and re-verify every [EXTERNAL] claim from 05 against that version's `types/` folder in `node_modules`.
- [ ] Decide what "magic frames" means for you: `aiEnabled={false}` hides them. They need a backend; this project ships none.
- [ ] Write the save machine's tests **before** changing it.
- [ ] Add an offline test (refusing proxy) if CorkBoard promises to work offline.
- [ ] Label every claim in your own docs with the evidence labels from 00.
- [ ] Never describe this project as having frame features: it has none of its own (see 00 §3).
