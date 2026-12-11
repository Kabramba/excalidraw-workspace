// Must be imported before @excalidraw/excalidraw so fonts load from the
// bundled copy (scripts/copy-excalidraw-assets.mjs) instead of a CDN.
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

window.EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';

export {};
