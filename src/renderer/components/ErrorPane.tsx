import { invoke } from '../ipc';
import { ui, useUi } from '../state/ui-store';
import { workspace } from '../workspace';

const REASONS: Record<string, string> = {
  'invalid-json': 'The file is not valid JSON (it may be truncated or corrupted).',
  'not-excalidraw': 'The file is JSON but not an Excalidraw drawing.',
  'too-large': 'The file is too large.',
  unreadable: 'The file could not be read.',
  'restore-failed': 'Excalidraw could not load the drawing.',
};

export function ErrorPane() {
  const tab = useUi((s) => s.tabs.find((t) => t.tabId === s.activeTabId));
  if (!tab || tab.status !== 'load-error' || !tab.loadError) return null;
  const e = tab.loadError;
  return (
    <div className="error-pane" data-testid="error-pane">
      <h2>Couldn’t open {tab.title}</h2>
      <p>{REASONS[e.reason] ?? e.reason}</p>
      <pre>{e.message}</pre>
      {tab.path && <p className="path">{tab.path}</p>}
      <p>The file on disk has not been changed and will not be overwritten.</p>
      <div className="error-actions">
        <button
          onClick={() => ui.set((s) => ({ ...s, dialog: { kind: 'restore', tabId: tab.tabId } }))}
          disabled={e.backupCount === 0}
        >
          Open backup… {e.backupCount ? `(${e.backupCount})` : '(none)'}
        </button>
        <button onClick={() => void workspace.retryLoad(tab.tabId)}>Retry</button>
        {tab.path && (
          <button onClick={() => void invoke('docs:reveal', { docId: tab.docId })}>
            Show in folder
          </button>
        )}
        <button onClick={() => void workspace.closeTab(tab.tabId)}>Close tab</button>
      </div>
    </div>
  );
}
