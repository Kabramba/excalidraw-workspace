import { describe, expect, it } from 'vitest';
import { fileArgs } from './argv';

describe('fileArgs', () => {
  it('picks drawings on Linux, resolving relative paths', () => {
    const argv = [
      '/usr/lib/x/excalidraw-workspace',
      '--no-sandbox',
      'a.excalidraw',
      '/abs/b.JSON',
      'notes.txt',
    ];
    expect(fileArgs(argv, '/home/k', 'linux')).toEqual(['/home/k/a.excalidraw', '/abs/b.JSON']);
  });

  it('handles Explorer and shell arguments on Windows', () => {
    const argv = [
      'C:\\Users\\k\\AppData\\Local\\excalidraw_workspace\\app-0.1.0\\excalidraw-workspace.exe',
      '--squirrel-firstrun',
      '--allow-file-access-from-files',
      'C:\\Users\\k\\Documents\\Plan.excalidraw',
      'sub/b.excalidraw',
      'file:///C:/Users/k/My%20Drawings/c.excalidraw',
    ];
    expect(fileArgs(argv, 'C:\\Users\\k', 'win32')).toEqual([
      'C:\\Users\\k\\Documents\\Plan.excalidraw',
      'C:\\Users\\k\\sub\\b.excalidraw',
      'C:\\Users\\k\\My Drawings\\c.excalidraw',
    ]);
  });

  it('decodes file URLs on Linux and drops malformed ones', () => {
    expect(fileArgs(['x', 'file:///home/k/a%20b.excalidraw'], '/', 'linux')).toEqual([
      '/home/k/a b.excalidraw',
    ]);
    expect(fileArgs(['x', 'file://remote-host/a.excalidraw'], '/', 'linux')).toEqual([]);
  });
});
