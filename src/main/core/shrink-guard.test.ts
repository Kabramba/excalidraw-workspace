import { describe, expect, it } from 'vitest';
import { shouldGuardShrink } from './shrink-guard';

describe('shouldGuardShrink', () => {
  it.each([
    [0, 0, false],
    [1, 0, true],
    [9, 0, true],
    [9, 1, false],
    [10, 3, true],
    [10, 4, false],
    [100, 39, true],
    [100, 40, false],
    [5, 50, false],
  ])('onDisk=%i next=%i -> %s', (onDisk, next, expected) => {
    expect(shouldGuardShrink(onDisk, next)).toBe(expected);
  });
});
