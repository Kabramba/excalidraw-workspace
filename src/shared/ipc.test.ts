import { describe, expect, it } from 'vitest';
import { requestSchemas } from './ipc';

const docId = `d_${'a'.repeat(32)}`;

describe('IPC request schemas', () => {
  it('accepts well-formed payloads', () => {
    expect(
      requestSchemas['docs:save'].safeParse({
        docId,
        content: '{}',
        sceneKey: 'k',
        reason: 'auto',
        confirm: { overwriteExternal: true },
      }).success,
    ).toBe(true);
    expect(requestSchemas['docs:openPaths'].safeParse({ paths: ['/a/b.excalidraw'] }).success).toBe(
      true,
    );
    for (const p of [
      'C:\\Users\\k\\a.excalidraw',
      'D:/x.excalidraw',
      '\\\\server\\share\\a.excalidraw',
    ]) {
      expect(requestSchemas['docs:openPaths'].safeParse({ paths: [p] }).success, p).toBe(true);
    }
    for (const p of ['C:a.excalidraw', '\\\\?\\C:\\x.excalidraw', 'a\\b.excalidraw']) {
      expect(requestSchemas['docs:openPaths'].safeParse({ paths: [p] }).success, p).toBe(false);
    }
  });

  it('rejects unknown keys, bad ids, relative paths and oversized lists', () => {
    expect(requestSchemas['docs:reload'].safeParse({ docId, extra: 1 }).success).toBe(false);
    expect(requestSchemas['docs:reload'].safeParse({ docId: '../x' }).success).toBe(false);
    expect(requestSchemas['docs:openPaths'].safeParse({ paths: ['rel.excalidraw'] }).success).toBe(
      false,
    );
    expect(requestSchemas['docs:openPaths'].safeParse({ paths: [] }).success).toBe(false);
    expect(
      requestSchemas['docs:openPaths'].safeParse({ paths: Array(65).fill('/a.excalidraw') })
        .success,
    ).toBe(false);
    expect(
      requestSchemas['backups:read'].safeParse({ docId, snapshotId: '../../etc/passwd' }).success,
    ).toBe(false);
    expect(
      requestSchemas['docs:save'].safeParse({ docId, content: '{}', sceneKey: 'k', reason: 'evil' })
        .success,
    ).toBe(false);
    expect(requestSchemas['prefs:set'].safeParse({ patch: { theme: 'dark', x: 1 } }).success).toBe(
      false,
    );
  });
});
