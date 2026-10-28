import { useEffect } from 'react';
import { Banner } from './components/Banner';
import { Dialogs, Toasts } from './components/Dialogs';
import { ErrorPane } from './components/ErrorPane';
import { TabStrip } from './components/TabStrip';
import { EditorHost } from './editor/EditorHost';
import { installDropInterceptor } from './lib/drop';
import { useUi } from './state/ui-store';

/** Tab ids in a stable order so editors never remount when tabs are reordered. */
function useEditorIds(): string {
  return useUi((s) =>
    s.tabs
      .map((t) => t.tabId)
      .sort()
      .join(','),
  );
}

export function App() {
  const ids = useEditorIds();
  const theme = useUi((s) => s.theme);
  const title = useUi((s) => {
    const t = s.tabs.find((x) => x.tabId === s.activeTabId);
    if (!t) return 'Excalidraw Workspace';
    const dirty = t.status !== 'clean' && t.status !== 'loading' && t.status !== 'untitled';
    return `${dirty ? '● ' : ''}${t.title} — Excalidraw Workspace`;
  });
  useEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(() => installDropInterceptor(), []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return (
    <div className="app">
      <TabStrip />
      <Banner />
      <div className="editors">
        {ids
          .split(',')
          .filter(Boolean)
          .map((id) => (
            <EditorHost key={id} tabId={id} />
          ))}
        <ErrorPane />
      </div>
      <Dialogs />
      <Toasts />
    </div>
  );
}
