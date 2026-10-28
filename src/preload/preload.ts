import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('exw', {
  platform: process.platform,
});
