/**
 * Decides whether replacing a file holding `onDisk` live elements with a scene
 * holding `next` live elements is drastic enough to need confirmation (D11).
 */
export function shouldGuardShrink(onDisk: number, next: number): boolean {
  if (onDisk >= 1 && next === 0) return true;
  if (onDisk >= 10 && next < onDisk * 0.4) return true;
  return false;
}
