import type { MenuCommand } from '../../shared/ipc';

export interface KeyInput {
  type: string;
  key: string;
  code: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  isAutoRepeat: boolean;
}

export interface ShortcutMatch {
  command: MenuCommand;
  arg?: number;
}

/**
 * App-level shortcuts handled in main before the page sees them (D18), so they
 * work whatever has focus and never reach Excalidraw.
 */
export function matchShortcut(i: KeyInput): ShortcutMatch | null {
  if (i.type !== 'keyDown' || !i.control || i.alt || i.meta) return null;
  const key = i.key.toLowerCase();
  if (key === 'tab' || i.code === 'PageDown' || i.code === 'PageUp') {
    const back = key === 'tab' ? i.shift : i.code === 'PageUp';
    return { command: back ? 'prevTab' : 'nextTab' };
  }
  if (i.isAutoRepeat) return null;
  const digit = /^Digit([1-9])$/.exec(i.code);
  if (digit && !i.shift) {
    const n = Number(digit[1]);
    return n === 9 ? { command: 'lastTab' } : { command: 'gotoTab', arg: n - 1 };
  }
  switch (key) {
    case 'n':
    case 't':
      return i.shift ? null : { command: 'new' };
    case 'o':
      return i.shift ? null : { command: 'open' };
    case 's':
      return { command: i.shift ? 'saveAs' : 'save' };
    case 'w':
      return i.shift ? null : { command: 'close' };
    case 'f4':
      return { command: 'close' };
    default:
      return null;
  }
}
