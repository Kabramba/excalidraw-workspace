# 00 — Ground rules (anti-hallucination guardrails)

AI agents wrote this project and this briefing, and AI agents will read it. Errors compound across that chain. These rules keep the chain honest.

## 1. Evidence labels used in this briefing

| Label | Meaning | How much to trust it |
|---|---|---|
| **[CODE]** `path` / `symbol` | Stated by the code at that path; you can open it and check | High, if the path and symbol still exist |
| **[TEST]** `test name` | Covered by an automated test that passed at the commit in 11-verification-report.md | High for the tested behaviour only |
| **[CI-WIN]** | Passed on a real Windows runner (GitHub Actions `windows-2022`) | High for that runner; a real desktop may differ |
| **[VM-LINUX]** | Passed in the Linux cloud VM (Ubuntu 24.04, Xvfb, no AppArmor, no GPU) | High for the VM; a real desktop may differ |
| **[MANUAL-PENDING]** | Needs a human on real hardware; **never verified** | Unknown. Do not claim it works |
| **[EXTERNAL]** | A statement about third-party software (Excalidraw, Electron, Windows, Ubuntu), not verified here | Low; check the upstream docs or source yourself |
| **[DESIGN]** | Intent from docs/PLAN.md; it may not match the code | Medium; confirm against [CODE] |

No line numbers are given anywhere: they go stale. Cite the file and the symbol, then `grep` for it.

## 2. Before you state a fact about this project

1. **Find it in the code.** `grep -rn "<symbol>" src/` or open the path cited here. If you can't find it, it doesn't exist; say so.
2. **Check the version.** Library behaviour is pinned to the versions in `package.json` (e.g. `@excalidraw/excalidraw` **0.18.1**, `electron` **45.1.0**). Don't import knowledge from other versions without checking.
3. **Separate "the library supports X" from "this project uses X".** The frames feature is the classic trap: Excalidraw ships frames; this project has **no frame-specific code** (see 05).
4. **Run the fact check:** `node docs/briefing/tools/verify-facts.mjs`. It greps the code for the evidence behind each key fact and fails loudly if any has drifted.
5. **Quote, don't paraphrase,** numbers and thresholds (timeouts, limits, percentages). Copy them from the code.

## 3. Things that do NOT exist here (common hallucinations)

If you find yourself writing any of these about this project, stop: they are false.

- **No frame-specific feature code.** No frame list, frame navigator, presentation mode or per-frame export UI written by this project. Frames work only because the stock Excalidraw component provides them.
- **No collaboration, cloud sync, accounts or Excalidraw+ integration.** `isCollaborating={false}`, no `LiveCollaborationTrigger`.
- **No AI features.** `aiEnabled={false}`, so "Wireframe to code" / magic frames and text-to-diagram are off. The Mermaid-to-Excalidraw converter *is* available, and it is local, not AI.
- **No auto-update.** Squirrel's updater exists in the installed folder, but no update feed is configured.
- **No macOS build.** No MSI/WiX, no NSIS, no electron-builder.
- **No code signing** (the Windows installer is unsigned).
- **No network access at runtime,** by design and enforced; see 06.
- **No `.excalidraw.md` (Obsidian) support.** No `.excalidrawlib` file association (libraries import by drag-and-drop only).
- **No `getSceneVersion`.** Dirty detection uses `hashElementsVersion`; see 03.
- **No preferences UI.** Only the theme menu; other settings live in `preferences.json`.

## 4. Known-unverified areas

Mark these **[MANUAL-PENDING]** whenever you mention them:

- Ubuntu 24.04 with AppArmor's user-namespace restriction on a real desktop (the VM kernel has no AppArmor).
- Wayland sessions, HiDPI, Nautilus double-click and drag-and-drop from a real file manager.
- A real Windows 10/11 desktop: SmartScreen flow, OneDrive / network-share saves, physical-keyboard shortcuts, log-off and shutdown flush, Explorer double-click on a user's own machine.
- Performance on very large drawings (5k+ elements with images).

## 5. If you extend this briefing

- Add evidence labels to every new claim.
- Add key facts to `facts.json` with a `file` and a `pattern` that `verify-facts.mjs` can grep.
- Update 11-verification-report.md with the commit SHA and what you actually ran. Never write "verified" for something you did not run.
