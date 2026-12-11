import { watch, type FSWatcher } from 'chokidar';
import type { DocId, ExternalChange } from '../../shared/model';
import type { DocumentService } from '../core/document-service';

/**
 * One chokidar watcher per open file (docs/PLAN.md §10). Events are
 * classified by DocumentService (content hash), so our own writes and
 * touch-only changes are ignored there.
 */
export class FileWatcher {
  private watchers = new Map<DocId, { path: string; w: FSWatcher }>();
  private unlinkTimers = new Map<DocId, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly docs: DocumentService,
    private readonly emit: (ev: ExternalChange) => void,
    private readonly unlinkDelayMs = 1000,
  ) {}

  watch(docId: DocId, filePath: string): void {
    const existing = this.watchers.get(docId);
    if (existing?.path === filePath) return;
    if (existing) void existing.w.close();
    const w = watch(filePath, {
      ignoreInitial: true,
      atomic: true,
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
    });
    const onChange = () => {
      this.clearUnlink(docId);
      void this.docs.checkExternal(docId).then((ev) => ev && this.emit(ev));
    };
    w.on('change', onChange);
    w.on('add', onChange);
    w.on('unlink', () => {
      this.clearUnlink(docId);
      this.unlinkTimers.set(
        docId,
        setTimeout(() => {
          this.unlinkTimers.delete(docId);
          void this.docs.checkUnlinked(docId).then((ev) => ev && this.emit(ev));
        }, this.unlinkDelayMs),
      );
    });
    w.on('error', (err) => console.warn(`[watch] ${filePath}: ${String(err)}`));
    this.watchers.set(docId, { path: filePath, w });
  }

  unwatch(docId: DocId): void {
    this.clearUnlink(docId);
    const entry = this.watchers.get(docId);
    if (entry) void entry.w.close();
    this.watchers.delete(docId);
  }

  async closeAll(): Promise<void> {
    for (const id of this.unlinkTimers.keys()) this.clearUnlink(id);
    await Promise.all([...this.watchers.values()].map((e) => e.w.close()));
    this.watchers.clear();
  }

  private clearUnlink(docId: DocId): void {
    const t = this.unlinkTimers.get(docId);
    if (t) clearTimeout(t);
    this.unlinkTimers.delete(docId);
  }
}
