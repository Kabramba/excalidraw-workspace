// Pure dirty-key logic (docs/PLAN.md D7); hash functions are injected so it
// can be unit-tested without loading Excalidraw.

export interface KeyElement {
  type: string;
  isDeleted: boolean;
  fileId?: string | null;
}

export interface KeyAppState {
  viewBackgroundColor: string;
  gridModeEnabled: boolean;
  gridSize: number;
  gridStep: number;
}

export interface KeyHashers<E> {
  hashElementsVersion(elements: readonly E[]): number;
  hashString(s: string): number;
}

/**
 * Element versions + the four appState fields a .excalidraw file stores +
 * which image files are referenced and loaded. Selection, scroll, zoom and
 * pointer moves do not change it.
 */
export function computeSceneKey<E extends KeyElement>(
  elements: readonly E[],
  appState: KeyAppState,
  files: Record<string, { dataURL?: string } | undefined>,
  h: KeyHashers<E>,
): string {
  let extra = `${appState.viewBackgroundColor}|${appState.gridModeEnabled}|${appState.gridSize}|${appState.gridStep}`;
  for (const el of elements) {
    if (el.type === 'image' && !el.isDeleted && el.fileId) {
      extra += `|${el.fileId}${files[el.fileId]?.dataURL ? '+' : '-'}`;
    }
  }
  return `${h.hashElementsVersion(elements)}:${h.hashString(extra)}`;
}
