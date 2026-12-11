import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function readJson(p: string): any {
  return JSON.parse(readFileSync(p, 'utf8'));
}

export function liveCount(p: string): number {
  return readJson(p).elements.filter((e: { isDeleted?: boolean }) => !e.isDeleted).length;
}

export function mtime(p: string): number {
  return statSync(p).mtimeMs;
}

/** Simulates another program changing the file (in place or via atomic rename). */
export function externalWrite(p: string, data: string, atomic = false): void {
  if (atomic) {
    const tmp = path.join(path.dirname(p), `.ext-${Date.now()}.tmp`);
    writeFileSync(tmp, data);
    renameSync(tmp, p);
  } else {
    writeFileSync(p, data);
  }
}

/** A modified copy of a drawing with one extra rectangle. */
export function withExtraRect(p: string, id = 'external-rect'): string {
  const doc = readJson(p);
  const tmpl =
    doc.elements.find((e: { type: string }) => e.type === 'rectangle') ?? doc.elements[0];
  doc.elements.push({
    ...tmpl,
    id,
    x: 900,
    y: 600,
    version: 1,
    versionNonce: 42,
    seed: 7,
    index: 'a99',
    boundElements: null,
  });
  return JSON.stringify(doc, null, 2);
}
