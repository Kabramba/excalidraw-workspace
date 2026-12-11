import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { CHANNELS, EVENTS, IPC_PREFIX } from '../shared/channels';

// The only bridge between the sandboxed renderer and main. Nothing from
// Electron (ipcRenderer, events, senders) is ever handed to page code.

const channels = new Set<string>(CHANNELS);
const events = new Set<string>(EVENTS);

contextBridge.exposeInMainWorld('exw', {
  invoke(channel: string, payload: unknown): Promise<unknown> {
    if (!channels.has(channel)) return Promise.reject(new Error(`unknown channel ${channel}`));
    return ipcRenderer.invoke(IPC_PREFIX + channel, payload);
  },
  on(event: string, cb: (payload: unknown) => void): () => void {
    if (!events.has(event)) throw new Error(`unknown event ${event}`);
    const listener = (_e: Electron.IpcRendererEvent, payload: unknown) => cb(payload);
    ipcRenderer.on(IPC_PREFIX + event, listener);
    return () => {
      ipcRenderer.removeListener(IPC_PREFIX + event, listener);
    };
  },
  getPathForFile(file: File): string {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
