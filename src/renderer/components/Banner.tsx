import { useUi } from '../state/ui-store';
import { ui } from '../state/ui-store';
import { workspace } from '../workspace';

export function Banner() {
  const tab = useUi((s) => s.tabs.find((t) => t.tabId === s.activeTabId));
  if (!tab?.banner) return null;
  const ctrl = workspace.controller(tab.tabId);
  if (!ctrl) return null;
  const b = tab.banner;
  const name = <strong>{tab.title}</strong>;
  const showVersions = () =>
    ui.set((s) => ({ ...s, dialog: { kind: 'restore', tabId: tab.tabId } }));

  let body: React.ReactNode;
  let actions: React.ReactNode;
  let tone = 'warn';
  switch (b.kind) {
    case 'conflict':
      body = b.parseError ? (
        <>
          {name} changed on disk and is no longer a valid drawing. Your version is kept in recovery.
        </>
      ) : (
        <>{name} changed on disk while you had unsaved edits.</>
      );
      actions = (
        <>
          <button onClick={() => ctrl.userAction('USER_RELOAD')} disabled={!!b.parseError}>
            Reload from disk
          </button>
          <button onClick={() => ctrl.userAction('USER_KEEP_MINE')}>Keep mine</button>
          <button onClick={() => void workspace.saveAs(tab.tabId, true)}>Save mine as copy…</button>
        </>
      );
      break;
    case 'shrink':
      body = (
        <>
          This save would leave {b.newCount} of {b.onDiskCount} elements in {name}. Nothing was
          written; a backup was taken.
        </>
      );
      actions = (
        <>
          <button onClick={() => ctrl.userAction('USER_CONFIRM_SHRINK')}>Save anyway</button>
          <button
            onClick={async () => {
              const { content } = await workspace.readBackup(tab.tabId, b.snapshotId);
              await ctrl.loadAsEdit(content);
            }}
          >
            Undo deletion
          </button>
          <button onClick={showVersions}>Show versions…</button>
        </>
      );
      break;
    case 'shrink-saved':
      tone = 'info';
      body = <>Saved. The previous version of {name} is in the backups.</>;
      actions = (
        <>
          <button
            onClick={async () => {
              const { content } = await workspace.readBackup(tab.tabId, b.snapshotId);
              await ctrl.loadAsEdit(content);
            }}
          >
            Undo
          </button>
          <button onClick={() => ctrl.dismissBanner()}>Dismiss</button>
        </>
      );
      break;
    case 'missing':
      body = b.renamedTo ? (
        <>
          {name} was renamed to <strong>{b.renamedTo.split(/[\\/]/).pop()}</strong>.
        </>
      ) : (
        <>{name} was deleted or moved. Your drawing is kept in recovery.</>
      );
      actions = (
        <>
          {b.renamedTo && (
            <button onClick={() => void ctrl.followRename()}>Follow to new name</button>
          )}
          <button onClick={() => ctrl.userAction('USER_RECREATE')}>Save again here</button>
          <button onClick={() => void workspace.saveAs(tab.tabId, false)}>Save as…</button>
          <button onClick={() => void workspace.closeTab(tab.tabId)}>Close tab</button>
        </>
      );
      break;
    case 'error':
      tone = 'error';
      body = (
        <>
          Couldn’t save {name}: {b.message}. Your changes are kept in recovery
          {b.retryable ? ' and saving will be retried' : ''}.
        </>
      );
      actions = (
        <>
          <button onClick={() => void ctrl.flush('manual')}>Retry now</button>
          <button onClick={() => void workspace.saveAs(tab.tabId, false)}>Save as…</button>
        </>
      );
      break;
    case 'recovered':
      tone = 'info';
      body = <>Recovered unsaved changes from {new Date(b.updatedAt).toLocaleString()}.</>;
      actions = b.hasDisk ? (
        <>
          <button onClick={() => void ctrl.flush('manual')}>Keep recovered (save)</button>
          <button onClick={() => ctrl.userAction('USER_RELOAD')}>Discard, use disk version</button>
        </>
      ) : (
        <>
          <button onClick={() => void workspace.saveAs(tab.tabId, false)}>Save as…</button>
          <button onClick={() => ctrl.dismissBanner()}>Dismiss</button>
        </>
      );
      break;
  }
  return (
    <div className={`banner banner-${tone}`} role="status" data-banner={b.kind}>
      <div className="banner-body">{body}</div>
      <div
        className="banner-actions"
        // Hand keyboard focus back to the canvas after any banner action.
        onClick={() => setTimeout(() => workspace.focusActiveEditor(), 0)}
      >
        {actions}
      </div>
    </div>
  );
}
