import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import type { AppController } from './controller';

/**
 * Quit without ever asking (docs/PLAN.md §9.3): ask the renderer to flush
 * every document (saves for files, recovery for everything else), wait for
 * it or a timeout, persist the session, then really quit.
 */
export function installQuitHandling(controller: AppController): {
  attachWindow(win: Electron.BrowserWindow): void;
} {
  let flushed = false;
  let flushing: Promise<void> | null = null;

  const flushAndQuit = (timeoutMs: number): Promise<void> => {
    flushing ??= (async () => {
      const win = controller.win;
      if (win && !win.isDestroyed() && !win.webContents.isCrashed()) {
        const requestId = randomBytes(8).toString('hex');
        const done = new Promise<void>((resolve) =>
          controller.flushWaiters.set(requestId, resolve),
        );
        controller.send('app:flushRequest', { requestId, reason: 'quit' });
        const timedOut = await Promise.race([
          done.then(() => false),
          new Promise<boolean>((r) => setTimeout(() => r(true), timeoutMs)),
        ]);
        if (timedOut) console.warn('[quit] renderer did not finish flushing in time');
      }
      await Promise.race([controller.docs.idle(), new Promise((r) => setTimeout(r, 2000))]);
      await controller.watcher.closeAll().catch(() => undefined);
      flushed = true;
      app.quit();
    })();
    return flushing;
  };

  app.on('before-quit', (event) => {
    if (flushed) return;
    event.preventDefault();
    void flushAndQuit(5000);
  });

  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(sig, () => void flushAndQuit(2000));
  }

  return {
    attachWindow(win) {
      win.on('close', (event) => {
        if (flushed) return;
        event.preventDefault();
        app.quit();
      });
      // Windows log-off / shutdown / restart: no signals arrive, only these.
      // Start flushing at the query (without vetoing it) so the saves are done
      // before Windows tears the session down a few seconds later.
      win.on('query-session-end', () => void flushAndQuit(2000));
      win.on('session-end', () => void flushAndQuit(1000));
    },
  };
}
