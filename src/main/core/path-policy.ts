import fs from 'node:fs/promises';
import path from 'node:path';
import { MAX_CONTENT_BYTES } from '../../shared/model';

export const DOC_EXTENSIONS = ['.excalidraw', '.json'] as const;
export const LIBRARY_EXTENSIONS = ['.excalidrawlib'] as const;
const FORBIDDEN_ROOTS = ['/proc', '/sys', '/dev'];

export type PathCheck =
  | { ok: true; realPath: string; size: number }
  | { ok: false; reason: string };

function underForbiddenRoot(p: string): boolean {
  return FORBIDDEN_ROOTS.some((r) => p === r || p.startsWith(`${r}/`));
}

/** Cheap syntactic checks that need no filesystem access. */
export function checkPathSyntax(
  raw: unknown,
): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, reason: 'not a path' };
  if (Buffer.byteLength(raw) > 4096) return { ok: false, reason: 'path too long' };
  if (raw.includes('\0')) return { ok: false, reason: 'path contains NUL' };
  if (!path.isAbsolute(raw)) return { ok: false, reason: 'path is not absolute' };
  if (path.normalize(raw) !== raw) return { ok: false, reason: 'path is not normalized' };
  return { ok: true, path: raw };
}

/**
 * Validates a path supplied from outside main's own dialogs (drag-and-drop,
 * argv, session restore, recent list) before it is opened.
 */
export async function checkOpenPath(
  raw: unknown,
  extensions: readonly string[] = DOC_EXTENSIONS,
  maxBytes: number = MAX_CONTENT_BYTES,
): Promise<PathCheck> {
  const syn = checkPathSyntax(raw);
  if (!syn.ok) return syn;
  if (underForbiddenRoot(syn.path)) return { ok: false, reason: 'system path' };
  let real: string;
  try {
    real = await fs.realpath(syn.path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === 'ENOENT' ? 'file not found' : `cannot resolve (${code})` };
  }
  if (underForbiddenRoot(real)) return { ok: false, reason: 'system path' };
  const ext = path.extname(real).toLowerCase();
  if (!extensions.includes(ext)) return { ok: false, reason: `unsupported file type "${ext}"` };
  let st;
  try {
    st = await fs.stat(real);
  } catch (err) {
    return { ok: false, reason: `cannot stat (${(err as NodeJS.ErrnoException).code})` };
  }
  if (!st.isFile()) return { ok: false, reason: 'not a regular file' };
  if (st.size > maxBytes) return { ok: false, reason: 'file too large' };
  return { ok: true, realPath: real, size: st.size };
}

/** Ensures a save target chosen in a dialog has the .excalidraw extension. */
export function withExcalidrawExtension(p: string): string {
  const ext = path.extname(p).toLowerCase();
  return ext === '.excalidraw' || ext === '.json' ? p : `${p}.excalidraw`;
}
