import { useEffect, useState } from 'react';
import type { SnapshotInfo } from '../../shared/model';
import { invoke } from '../ipc';
import { getTab, toast, ui, useUi } from '../state/ui-store';
import { workspace } from '../workspace';

const KIND_LABEL: Record<string, string> = {
  save: 'Autosave',
  'pre-session': 'Before first save this session',
  'pre-shrink': 'Before large deletion',
  'pre-reload': 'Before overwriting external change',
  'pre-restore': 'Before restoring a version',
  recovered: 'Recovered',
  corrupt: 'Broken file (as found)',
};

function relative(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

const close = () => {
  ui.set((s) => ({ ...s, dialog: null }));
  workspace.focusActiveEditor();
};

function RestoreDialog({ tabId }: { tabId: string }) {
  const tab = getTab(tabId);
  const docId = tab?.docId;
  const [items, setItems] = useState<SnapshotInfo[] | null>(null);
  useEffect(() => {
    if (docId) void invoke('backups:list', { docId }).then(setItems);
  }, [docId]);
  if (!tab) return null;
  const broken = tab.status === 'load-error';

  const restoreInto = async (s: SnapshotInfo) => {
    close();
    if (broken) {
      await workspace.restoreBroken(tabId, s.id);
      return;
    }
    await invoke('docs:snapshotBeforeRestore', { docId: tab.docId });
    const { content } = await invoke('backups:read', { docId: tab.docId, snapshotId: s.id });
    await workspace.controller(tabId)?.loadAsEdit(content);
    toast(`Restored version from ${new Date(s.createdMs).toLocaleString()}`);
  };
  const openAsTab = async (s: SnapshotInfo) => {
    close();
    const { content } = await invoke('backups:read', { docId: tab.docId, snapshotId: s.id });
    await workspace.newTabWithContent(
      content,
      `${tab.title.replace(/\.excalidraw$/, '')} (${new Date(s.createdMs).toLocaleString()})`,
    );
  };

  return (
    <div className="dialog-backdrop" onMouseDown={close}>
      <div
        className="dialog"
        role="dialog"
        aria-label="Restore previous version"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2>Restore previous version</h2>
        <p className="muted">{tab.path}</p>
        {items === null ? (
          <p>Loading…</p>
        ) : items.length === 0 ? (
          <p>
            No backups yet. A backup is taken before the first save of each session and on every
            save.
          </p>
        ) : (
          <table className="versions">
            <thead>
              <tr>
                <th>When</th>
                <th>Kind</th>
                <th>Elements</th>
                <th>Size</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id} data-snapshot-id={s.id}>
                  <td title={s.createdAt}>
                    {new Date(s.createdMs).toLocaleString()}{' '}
                    <span className="muted">({relative(s.createdMs)})</span>
                  </td>
                  <td>{KIND_LABEL[s.kind] ?? s.kind}</td>
                  <td>{s.elementCount}</td>
                  <td>{(s.bytes / 1024).toFixed(1)} KB</td>
                  <td className="row-actions">
                    <button onClick={() => void restoreInto(s)}>
                      {broken ? 'Restore file' : 'Restore'}
                    </button>
                    <button onClick={() => void openAsTab(s)}>Open as new tab</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="dialog-actions">
          <button onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}

function CloseUntitledDialog({ tabId }: { tabId: string }) {
  const tab = getTab(tabId);
  if (!tab) return null;
  return (
    <div className="dialog-backdrop" onMouseDown={close}>
      <div
        className="dialog small"
        role="dialog"
        aria-label="Close untitled drawing"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2>Close “{tab.title}”?</h2>
        <p>This drawing has not been saved to a file.</p>
        <div className="dialog-actions">
          <button
            className="primary"
            onClick={async () => {
              close();
              await workspace.saveAs(tabId, false);
            }}
          >
            Save as…
          </button>
          <button onClick={() => void workspace.closeTab(tabId, { discard: true })}>Discard</button>
          <button onClick={close}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

export function Dialogs() {
  const dialog = useUi((s) => s.dialog);
  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog]);
  if (!dialog) return null;
  if (dialog.kind === 'restore') return <RestoreDialog tabId={dialog.tabId} />;
  return <CloseUntitledDialog tabId={dialog.tabId} />;
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          {t.message}
        </div>
      ))}
    </div>
  );
}
