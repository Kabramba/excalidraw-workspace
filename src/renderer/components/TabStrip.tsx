import { memo, useState } from 'react';
import { useUi, type TabMeta } from '../state/ui-store';
import { workspace } from '../workspace';

function indicator(t: TabMeta): { mark: string; label: string } {
  switch (t.status) {
    case 'dirty':
      return { mark: '●', label: 'Unsaved changes' };
    case 'saving':
      return { mark: '◌', label: 'Saving…' };
    case 'conflict':
    case 'confirm-shrink':
    case 'error':
    case 'missing':
      return { mark: '⚠', label: 'Not saved — see banner' };
    case 'load-error':
      return { mark: '⚠', label: 'Could not open' };
    case 'untitled':
      return { mark: '', label: 'Unsaved (kept in recovery)' };
    default:
      return { mark: '', label: 'Saved' };
  }
}

const Tab = memo(function Tab({ tab, active }: { tab: TabMeta; active: boolean }) {
  const [over, setOver] = useState(false);
  const ind = indicator(tab);
  return (
    <div
      role="tab"
      aria-selected={active}
      className={`tab${active ? ' active' : ''}${over ? ' drop-target' : ''}${tab.kind === 'untitled' ? ' untitled' : ''}`}
      data-tab-id={tab.tabId}
      data-status={tab.status}
      title={tab.path ? `${tab.path}\n${ind.label}` : ind.label}
      draggable
      onMouseDown={(e) => {
        if (e.button === 0) workspace.activate(tab.tabId);
      }}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          void workspace.closeTab(tab.tabId);
        }
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-exw-tab', tab.tabId);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-exw-tab')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const from = e.dataTransfer.getData('application/x-exw-tab');
        setOver(false);
        if (from) {
          e.preventDefault();
          e.stopPropagation();
          workspace.reorder(from, tab.tabId);
        }
      }}
    >
      <span className="tab-title">{tab.title}</span>
      <span className={`tab-mark status-${tab.status}`} aria-label={ind.label}>
        {ind.mark}
      </span>
      <button
        className="tab-close"
        aria-label={`Close ${tab.title}`}
        title="Close (Ctrl+W)"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => void workspace.closeTab(tab.tabId)}
      >
        ×
      </button>
    </div>
  );
});

function StatusText() {
  const tab = useUi((s) => s.tabs.find((t) => t.tabId === s.activeTabId));
  if (!tab) return null;
  let text = '';
  switch (tab.status) {
    case 'clean':
      text = tab.savedAt ? `Saved ${new Date(tab.savedAt).toLocaleTimeString()}` : 'Saved';
      break;
    case 'dirty':
      text = 'Edited';
      break;
    case 'saving':
      text = 'Saving…';
      break;
    case 'untitled':
      text = 'Not saved to a file yet';
      break;
    case 'error':
      text = 'Couldn’t save — retrying';
      break;
    case 'conflict':
    case 'confirm-shrink':
    case 'missing':
      text = 'Waiting for you';
      break;
  }
  return <div className="tab-status">{text}</div>;
}

export function TabStrip() {
  const tabs = useUi((s) => s.tabs);
  const activeTabId = useUi((s) => s.activeTabId);
  return (
    <div
      className="tabstrip"
      role="tablist"
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) void workspace.newTab();
      }}
    >
      {tabs.map((t) => (
        <Tab key={t.tabId} tab={t} active={t.tabId === activeTabId} />
      ))}
      <button
        className="tab-new"
        title="New tab (Ctrl+N)"
        aria-label="New tab"
        onClick={() => void workspace.newTab()}
      >
        +
      </button>
      <div className="tabstrip-spacer" onDoubleClick={() => void workspace.newTab()} />
      <StatusText />
    </div>
  );
}
