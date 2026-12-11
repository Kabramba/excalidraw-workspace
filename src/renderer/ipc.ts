import type { Channel, EventMap, EventName, ExwApi, RequestOf, ResponseMap } from '../shared/ipc';

declare global {
  interface Window {
    exw: ExwApi;
  }
}

export function invoke<C extends Channel>(
  channel: C,
  payload: RequestOf<C>,
): Promise<ResponseMap[C]> {
  return window.exw.invoke(channel, payload);
}

export function onEvent<E extends EventName>(
  event: E,
  cb: (payload: EventMap[E]) => void,
): () => void {
  return window.exw.on(event, cb);
}
