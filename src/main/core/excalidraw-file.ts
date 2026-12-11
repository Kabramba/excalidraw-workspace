import { createHash } from 'node:crypto';
import type { LoadErrorReason } from '../../shared/model';

/** Top-level keys Excalidraw itself writes; everything else is preserved as-is. */
export const STANDARD_KEYS = new Set([
  'type',
  'version',
  'source',
  'elements',
  'appState',
  'files',
]);

export type ParseResult =
  | {
      ok: true;
      data: Record<string, unknown>;
      elementCount: number;
      extras: Record<string, unknown>;
    }
  | {
      ok: false;
      reason: Extract<LoadErrorReason, 'invalid-json' | 'not-excalidraw'>;
      message: string;
    };

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Number of elements that are not soft-deleted. */
export function countNonDeleted(elements: unknown): number {
  if (!Array.isArray(elements)) return 0;
  let n = 0;
  for (const el of elements) {
    if (el && typeof el === 'object' && (el as { isDeleted?: unknown }).isDeleted !== true) n++;
  }
  return n;
}

/** Parses and validates a .excalidraw document without needing Excalidraw itself. */
export function parseExcalidraw(text: string): ParseResult {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let data: unknown;
  try {
    data = JSON.parse(src);
  } catch (err) {
    return { ok: false, reason: 'invalid-json', message: (err as Error).message };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: 'not-excalidraw', message: 'Top level is not a JSON object' };
  }
  const obj = data as Record<string, unknown>;
  if (obj.type !== 'excalidraw') {
    const hint = obj.type === 'excalidrawlib' ? ' (this is a shape library)' : '';
    return {
      ok: false,
      reason: 'not-excalidraw',
      message: `Expected "type": "excalidraw", found ${JSON.stringify(obj.type)}${hint}`,
    };
  }
  if (obj.elements !== undefined && !Array.isArray(obj.elements)) {
    return { ok: false, reason: 'not-excalidraw', message: '"elements" is not an array' };
  }
  if (
    obj.appState !== undefined &&
    (obj.appState === null || typeof obj.appState !== 'object' || Array.isArray(obj.appState))
  ) {
    return { ok: false, reason: 'not-excalidraw', message: '"appState" is not an object' };
  }
  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!STANDARD_KEYS.has(k)) extras[k] = v;
  }
  return { ok: true, data: obj, elementCount: countNonDeleted(obj.elements), extras };
}

/**
 * Re-attaches unknown top-level fields from the original file to freshly
 * serialized output. Standard keys from `serialized` always win. When there is
 * nothing to add, the serialized text is returned byte-for-byte.
 */
export function mergeExtras(serialized: string, extras: Record<string, unknown>): string {
  const extraKeys = Object.keys(extras).filter((k) => !STANDARD_KEYS.has(k));
  if (extraKeys.length === 0) return serialized;
  const obj = JSON.parse(serialized) as Record<string, unknown>;
  for (const k of extraKeys) {
    if (!(k in obj)) obj[k] = extras[k];
  }
  return JSON.stringify(obj, null, 2);
}
