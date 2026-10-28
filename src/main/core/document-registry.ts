import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { DiskRevision, DocId, SnapshotId } from '../../shared/model';

export interface DocumentRecord {
  docId: DocId;
  kind: 'file' | 'untitled';
  /** realpath for file docs. */
  path: string | null;
  displayName: string;
  /** Last revision we read from or wrote to disk. */
  disk: DiskRevision | null;
  /** Live element count of `disk`, for the shrink guard. */
  diskElementCount: number;
  /** Unknown top-level fields from the last successful parse. */
  extras: Record<string, unknown>;
  /** False after a load error until a successful reload: never write. */
  writable: boolean;
  snapshottedThisSession: boolean;
  pendingShrinkSnapshot: SnapshotId | null;
}

export function newDocId(): DocId {
  return `d_${randomBytes(16).toString('hex')}`;
}

/** In-memory index of open documents, keyed by docId and by realpath. */
export class DocumentRegistry {
  private byId = new Map<DocId, DocumentRecord>();
  private byPath = new Map<string, DocId>();

  get(docId: DocId): DocumentRecord | undefined {
    return this.byId.get(docId);
  }

  findByPath(realPath: string): DocumentRecord | undefined {
    const id = this.byPath.get(realPath);
    return id ? this.byId.get(id) : undefined;
  }

  all(): DocumentRecord[] {
    return [...this.byId.values()];
  }

  addFile(
    realPath: string,
    init: Pick<DocumentRecord, 'disk' | 'diskElementCount' | 'extras' | 'writable'>,
    docId: DocId = newDocId(),
  ): DocumentRecord {
    if (this.byPath.has(realPath)) throw new Error(`already open: ${realPath}`);
    const rec: DocumentRecord = {
      docId,
      kind: 'file',
      path: realPath,
      displayName: path.basename(realPath),
      snapshottedThisSession: false,
      pendingShrinkSnapshot: null,
      ...init,
    };
    this.byId.set(docId, rec);
    this.byPath.set(realPath, docId);
    return rec;
  }

  addUntitled(title: string, docId: DocId = newDocId()): DocumentRecord {
    const rec: DocumentRecord = {
      docId,
      kind: 'untitled',
      path: null,
      displayName: title,
      disk: null,
      diskElementCount: 0,
      extras: {},
      writable: true,
      snapshottedThisSession: false,
      pendingShrinkSnapshot: null,
    };
    this.byId.set(docId, rec);
    return rec;
  }

  /** Points a document at a new file (Save As, follow rename). */
  retarget(docId: DocId, realPath: string): DocumentRecord {
    const rec = this.byId.get(docId);
    if (!rec) throw new Error(`unknown doc ${docId}`);
    const other = this.byPath.get(realPath);
    if (other && other !== docId) throw new Error(`already open: ${realPath}`);
    if (rec.path) this.byPath.delete(rec.path);
    rec.kind = 'file';
    rec.path = realPath;
    rec.displayName = path.basename(realPath);
    this.byPath.set(realPath, docId);
    return rec;
  }

  remove(docId: DocId): DocumentRecord | undefined {
    const rec = this.byId.get(docId);
    if (!rec) return undefined;
    this.byId.delete(docId);
    if (rec.path && this.byPath.get(rec.path) === docId) this.byPath.delete(rec.path);
    return rec;
  }
}
