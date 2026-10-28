import fs from 'node:fs/promises';
import type { z } from 'zod';
import { atomicWrite } from './atomic-write';

export type JsonRead<T> =
  | { status: 'ok'; value: T }
  | { status: 'missing' }
  | { status: 'corrupt'; movedTo: string | null; error: string };

/**
 * Reads and validates a JSON file. A corrupt file is moved aside to
 * `<file>.corrupt-<ts>` so the caller can start fresh without losing it.
 */
export async function readJsonFile<T>(
  file: string,
  schema: z.ZodType<T>,
  now: () => number = Date.now,
): Promise<JsonRead<T>> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
    return { status: 'corrupt', movedTo: null, error: String(err) };
  }
  let error: string;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (parsed.success) return { status: 'ok', value: parsed.data };
    error = parsed.error.message;
  } catch (err) {
    error = (err as Error).message;
  }
  const movedTo = `${file}.corrupt-${now()}`;
  try {
    await fs.rename(file, movedTo);
    return { status: 'corrupt', movedTo, error };
  } catch {
    return { status: 'corrupt', movedTo: null, error };
  }
}

export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`, { newFileMode: 0o600 });
}
