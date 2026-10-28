import {
  CaptureUpdateAction,
  hashElementsVersion,
  hashString,
  restore,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, BinaryFiles, AppState } from '@excalidraw/excalidraw/types';

type Elements = Parameters<typeof hashElementsVersion>[0];

/**
 * Dirty key (docs/PLAN.md D7): element versions + the four appState fields a
 * .excalidraw file stores + which image files are referenced and loaded.
 * Selection, scroll, zoom and pointer moves do not change it.
 */
export function sceneKey(
  elements: Elements,
  appState: Pick<AppState, 'viewBackgroundColor' | 'gridModeEnabled' | 'gridSize' | 'gridStep'>,
  files: BinaryFiles,
): string {
  let extra = `${appState.viewBackgroundColor}|${appState.gridModeEnabled}|${appState.gridSize}|${appState.gridStep}`;
  for (const el of elements) {
    if (el.type === 'image' && !el.isDeleted && el.fileId) {
      extra += `|${el.fileId}${files[el.fileId]?.dataURL ? '+' : '-'}`;
    }
  }
  return `${hashElementsVersion(elements)}:${hashString(extra)}`;
}

export function apiSceneKey(api: ExcalidrawImperativeAPI): string {
  return sceneKey(api.getSceneElementsIncludingDeleted(), api.getAppState(), api.getFiles());
}

export function serializeScene(api: ExcalidrawImperativeAPI): string {
  return serializeAsJSON(
    api.getSceneElementsIncludingDeleted(),
    api.getAppState(),
    api.getFiles(),
    'local',
  );
}

export type RestoredScene = ReturnType<typeof restore>;

/** Parses file text and runs Excalidraw's own restore/migration. Throws on bad input. */
export function restoreContent(text: string): RestoredScene {
  const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  if (!data || data.type !== 'excalidraw') throw new Error('Not an Excalidraw drawing');
  return restore(data, null, null, { repairBindings: true });
}

/** Replaces the editor's scene with `text` (undoable unless told otherwise). */
export function applyContent(api: ExcalidrawImperativeAPI, text: string, undoable: boolean): void {
  const r = restoreContent(text);
  const files = Object.values(r.files ?? {});
  if (files.length) api.addFiles(files);
  api.updateScene({
    elements: r.elements,
    appState: {
      viewBackgroundColor: r.appState.viewBackgroundColor,
      gridModeEnabled: r.appState.gridModeEnabled,
      gridSize: r.appState.gridSize,
      gridStep: r.appState.gridStep,
    },
    captureUpdate: undoable ? CaptureUpdateAction.IMMEDIATELY : CaptureUpdateAction.NEVER,
  });
}

/** Waits for fonts and two frames so text re-measurement has settled (D8). */
export async function settled(): Promise<void> {
  try {
    await document.fonts.ready;
  } catch {
    /* ignore */
  }
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}
