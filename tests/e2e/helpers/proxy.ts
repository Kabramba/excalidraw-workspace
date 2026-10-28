import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local HTTP proxy that refuses everything and records what was attempted.
 * Passing --proxy-server to Electron routes *all* Chromium networking through
 * it (including browser-process fetches that webRequest never sees).
 */
export async function recordingProxy(): Promise<{
  url: string;
  attempts: string[];
  close(): Promise<void>;
}> {
  const attempts: string[] = [];
  const server = http.createServer((req, res) => {
    attempts.push(`${req.method} ${req.url}`);
    res.writeHead(403).end();
  });
  server.on('connect', (req, socket) => {
    attempts.push(`CONNECT ${req.url}`);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    attempts,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
