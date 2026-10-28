import { workspace } from '../workspace';

const OURS = /\.(excalidraw|json|excalidrawlib)$/i;

function claimed(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  return [...dt.files].filter((f) => OURS.test(f.name));
}

/**
 * Capture-phase drop handling: drawings and libraries dropped anywhere open as
 * tabs / import into the library instead of replacing the current scene.
 * Everything else (images etc.) falls through to Excalidraw.
 */
export function installDropInterceptor(): () => void {
  const onDragOver = (e: DragEvent) => {
    const items = e.dataTransfer?.items;
    if (!items) return;
    const hasFile = [...items].some((i) => i.kind === 'file');
    if (hasFile && e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const onDrop = (e: DragEvent) => {
    const files = claimed(e.dataTransfer);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void workspace.openDroppedFiles(files);
  };
  window.addEventListener('dragover', onDragOver, true);
  window.addEventListener('drop', onDrop, true);
  return () => {
    window.removeEventListener('dragover', onDragOver, true);
    window.removeEventListener('drop', onDrop, true);
  };
}
