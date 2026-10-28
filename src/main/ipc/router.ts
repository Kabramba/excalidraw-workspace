import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_PREFIX } from '../../shared/channels';
import { requestSchemas, type Channel, type RequestOf, type ResponseMap } from '../../shared/ipc';
import { isInternalUrl } from '../core/url-policy';

export type Handlers = {
  [C in Channel]: (payload: RequestOf<C>, event: IpcMainInvokeEvent) => Promise<ResponseMap[C]>;
};

/**
 * Registers every channel with strict payload validation and a sender check.
 * Invalid payloads are rejected before any handler runs.
 */
export function registerIpc(handlers: Handlers, devOrigin?: string): void {
  for (const channel of Object.keys(requestSchemas) as Channel[]) {
    const schema = requestSchemas[channel];
    const handler = handlers[channel] as (p: unknown, e: IpcMainInvokeEvent) => Promise<unknown>;
    ipcMain.handle(IPC_PREFIX + channel, async (event, payload) => {
      const url = event.senderFrame?.url ?? '';
      if (!isInternalUrl(url, devOrigin)) {
        throw new Error(`IPC from untrusted origin rejected: ${channel}`);
      }
      const parsed = schema.safeParse(payload ?? {});
      if (!parsed.success) {
        console.warn(`[ipc] invalid payload for ${channel}: ${parsed.error.message}`);
        throw new Error(`invalid payload for ${channel}`);
      }
      return handler(parsed.data, event);
    });
  }
}
