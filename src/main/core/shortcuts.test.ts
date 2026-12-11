import { describe, expect, it } from 'vitest';
import { matchShortcut, type KeyInput } from './shortcuts';

const k = (key: string, code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  type: 'keyDown',
  key,
  code,
  control: true,
  shift: false,
  alt: false,
  meta: false,
  isAutoRepeat: false,
  ...mods,
});

describe('matchShortcut', () => {
  it.each([
    [k('n', 'KeyN'), { command: 'new' }],
    [k('t', 'KeyT'), { command: 'new' }],
    [k('o', 'KeyO'), { command: 'open' }],
    [k('s', 'KeyS'), { command: 'save' }],
    [k('S', 'KeyS', { shift: true }), { command: 'saveAs' }],
    [k('w', 'KeyW'), { command: 'close' }],
    [k('Tab', 'Tab'), { command: 'nextTab' }],
    [k('Tab', 'Tab', { shift: true }), { command: 'prevTab' }],
    [k('PageDown', 'PageDown'), { command: 'nextTab' }],
    [k('PageUp', 'PageUp'), { command: 'prevTab' }],
    [k('1', 'Digit1'), { command: 'gotoTab', arg: 0 }],
    [k('8', 'Digit8'), { command: 'gotoTab', arg: 7 }],
    [k('9', 'Digit9'), { command: 'lastTab' }],
  ])('%o', (input, expected) => {
    expect(matchShortcut(input)).toEqual(expected);
  });

  it('ignores keys Excalidraw owns and non-control combos', () => {
    expect(matchShortcut(k('z', 'KeyZ'))).toBeNull();
    expect(matchShortcut(k('a', 'KeyA'))).toBeNull();
    expect(matchShortcut(k('c', 'KeyC'))).toBeNull();
    expect(matchShortcut(k('!', 'Digit1', { shift: true }))).toBeNull();
    expect(matchShortcut(k('s', 'KeyS', { control: false }))).toBeNull();
    expect(matchShortcut(k('s', 'KeyS', { alt: true }))).toBeNull();
    expect(matchShortcut(k('s', 'KeyS', { type: 'keyUp' }))).toBeNull();
  });

  it('repeats tab cycling but not other commands', () => {
    expect(matchShortcut(k('Tab', 'Tab', { isAutoRepeat: true }))).toEqual({ command: 'nextTab' });
    expect(matchShortcut(k('w', 'KeyW', { isAutoRepeat: true }))).toBeNull();
  });
});
