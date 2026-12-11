import fs from 'node:fs/promises';
import path from 'node:path';
import type { DocId, Prefs, RecoveryEntry, SessionV1 } from '../../shared/model';
import { DOC_ID_RE } from '../../shared/model';
import {
  prefsPatchSchema,
  prefsSchema,
  recentSchema,
  recoveryEntrySchema,
  sessionSchema,
} from '../../shared/schemas';
import { atomicWrite } from './atomic-write';
import { readJsonFile, writeJsonFile } from './json-file';
import { DEFAULT_RETENTION } from './retention';

// ---------------------------------------------------------------- recovery

/** Unsaved content that must survive quit/crash (docs/PLAN.md §9.1). */
export class RecoveryStore {
  constructor(readonly dir: string) {}

  private file(docId: DocId): string {
    if (!DOC_ID_RE.test(docId)) throw new Error('invalid doc id');
    return path.join(this.dir, `${docId}.json`);
  }

  async put(entry: RecoveryEntry): Promise<void> {
    recoveryEntrySchema.parse(entry);
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await atomicWrite(this.file(entry.docId), JSON.stringify(entry), { newFileMode: 0o600 });
  }

  async get(docId: DocId): Promise<RecoveryEntry | null> {
    const r = await readJsonFile(this.file(docId), recoveryEntrySchema);
    return r.status === 'ok' ? r.value : null;
  }

  async delete(docId: DocId): Promise<void> {
    await fs.rm(this.file(docId), { force: true });
  }

  async list(): Promise<RecoveryEntry[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const out: RecoveryEntry[] = [];
    for (const name of names) {
      const m = /^(d_[0-9a-f]{32})\.json$/.exec(name);
      if (!m) continue;
      const r = await readJsonFile(path.join(this.dir, name), recoveryEntrySchema);
      if (r.status === 'ok' && r.value.docId === m[1]) out.push(r.value);
    }
    return out.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  }
}

// ---------------------------------------------------------------- session

export class SessionStore {
  readonly file: string;

  constructor(configDir: string) {
    this.file = path.join(configDir, 'session.json');
  }

  async load(): Promise<SessionV1 | null> {
    const r = await readJsonFile(this.file, sessionSchema);
    return r.status === 'ok' ? (r.value as SessionV1) : null;
  }

  async save(session: SessionV1): Promise<void> {
    const valid = sessionSchema.parse(session);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await writeJsonFile(this.file, valid);
  }
}

// ---------------------------------------------------------------- prefs

export const DEFAULT_PREFS: Prefs = {
  schema: 1,
  theme: 'system',
  autosaveDelayMs: 1500,
  backups: { ...DEFAULT_RETENTION },
};

export class PrefsStore {
  readonly file: string;
  private current: Prefs = structuredClone(DEFAULT_PREFS);

  constructor(configDir: string) {
    this.file = path.join(configDir, 'preferences.json');
  }

  get(): Prefs {
    return structuredClone(this.current);
  }

  async load(): Promise<Prefs> {
    const r = await readJsonFile(this.file, prefsSchema);
    this.current = r.status === 'ok' ? (r.value as Prefs) : structuredClone(DEFAULT_PREFS);
    return this.get();
  }

  async set(patch: unknown): Promise<Prefs> {
    const p = prefsPatchSchema.parse(patch);
    const next: Prefs = {
      ...this.current,
      ...(p.theme ? { theme: p.theme } : {}),
      ...(p.autosaveDelayMs ? { autosaveDelayMs: p.autosaveDelayMs } : {}),
      backups: { ...this.current.backups, ...p.backups },
    };
    prefsSchema.parse(next);
    this.current = next;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await writeJsonFile(this.file, next);
    return this.get();
  }
}

// ---------------------------------------------------------------- recent files

export class RecentStore {
  readonly file: string;
  private paths: string[] = [];

  constructor(
    configDir: string,
    readonly max = 15,
  ) {
    this.file = path.join(configDir, 'recent.json');
  }

  list(): string[] {
    return [...this.paths];
  }

  async load(): Promise<string[]> {
    const r = await readJsonFile(this.file, recentSchema);
    this.paths = r.status === 'ok' ? r.value.paths.slice(0, this.max) : [];
    return this.list();
  }

  async add(p: string): Promise<void> {
    this.paths = [p, ...this.paths.filter((x) => x !== p)].slice(0, this.max);
    await this.persist();
  }

  async remove(p: string): Promise<void> {
    this.paths = this.paths.filter((x) => x !== p);
    await this.persist();
  }

  async clear(): Promise<void> {
    this.paths = [];
    await this.persist();
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await writeJsonFile(this.file, { schema: 1, paths: this.paths });
  }
}

// ---------------------------------------------------------------- library

/** The shared shape library, stored in the standard .excalidrawlib format. */
export class LibraryStore {
  readonly file: string;

  constructor(libraryDir: string) {
    this.file = path.join(libraryDir, 'library.excalidrawlib');
  }

  async load(): Promise<string | null> {
    try {
      return await fs.readFile(this.file, 'utf8');
    } catch {
      return null;
    }
  }

  async save(content: string): Promise<void> {
    const data = JSON.parse(content) as { type?: unknown; libraryItems?: unknown };
    if (data.type !== 'excalidrawlib' || !Array.isArray(data.libraryItems)) {
      throw new Error('not an excalidrawlib document');
    }
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    // Keep the previous version as a one-step backup.
    await fs.copyFile(this.file, `${this.file}.bak`).catch(() => undefined);
    await atomicWrite(this.file, content, { newFileMode: 0o600 });
  }
}
