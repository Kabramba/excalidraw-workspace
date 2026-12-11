import { Excalidraw, MainMenu, WelcomeScreen } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, ExcalidrawProps } from '@excalidraw/excalidraw/types';
import { memo, useCallback, useMemo } from 'react';
import { useUi } from '../state/ui-store';
import { stats } from '../test-hooks';
import { workspace } from '../workspace';
import type { DocController } from './doc-controller';
import { useSharedLibrary } from './library';

const UI_OPTIONS: ExcalidrawProps['UIOptions'] = {
  canvasActions: {
    loadScene: false,
    saveToActiveFile: false,
    export: { saveFileToDisk: false },
    toggleTheme: null,
    saveAsImage: true,
    clearCanvas: true,
    changeViewBackgroundColor: true,
  },
};

const renderEmbeddable: ExcalidrawProps['renderEmbeddable'] = () => (
  <div className="embed-placeholder">Embeds are disabled in offline mode</div>
);

function AppMainMenu() {
  return (
    <MainMenu>
      <MainMenu.Item onSelect={() => void workspace.command('open')} shortcut="Ctrl+O">
        Open…
      </MainMenu.Item>
      <MainMenu.Item onSelect={() => void workspace.command('save')} shortcut="Ctrl+S">
        Save
      </MainMenu.Item>
      <MainMenu.Item onSelect={() => void workspace.command('saveAs')} shortcut="Ctrl+Shift+S">
        Save as…
      </MainMenu.Item>
      <MainMenu.Item onSelect={() => void workspace.command('restoreVersion')}>
        Restore previous version…
      </MainMenu.Item>
      <MainMenu.DefaultItems.SaveAsImage />
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.Separator />
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
}

function AppWelcome() {
  return (
    <WelcomeScreen>
      <WelcomeScreen.Hints.MenuHint />
      <WelcomeScreen.Hints.ToolbarHint />
      <WelcomeScreen.Hints.HelpHint />
      <WelcomeScreen.Center>
        <WelcomeScreen.Center.Heading>Excalidraw Workspace</WelcomeScreen.Center.Heading>
        <WelcomeScreen.Center.Menu>
          <WelcomeScreen.Center.MenuItem
            onSelect={() => void workspace.command('open')}
            shortcut="Ctrl+O"
          >
            Open a drawing…
          </WelcomeScreen.Center.MenuItem>
          <WelcomeScreen.Center.MenuItemHelp />
        </WelcomeScreen.Center.Menu>
      </WelcomeScreen.Center>
    </WelcomeScreen>
  );
}

interface ViewProps {
  ctrl: DocController;
  theme: 'light' | 'dark';
  name: string;
}

/** The <Excalidraw> instance itself; props are stable so it only re-renders on theme/name. */
const ExcalidrawView = memo(function ExcalidrawView({ ctrl, theme, name }: ViewProps) {
  const initialData = useMemo(() => ctrl.initialData(), [ctrl]);
  const library = useSharedLibrary(ctrl);
  const onApi = useCallback(
    (api: ExcalidrawImperativeAPI) => {
      ctrl.attach(api);
      library.attach(api);
    },
    [ctrl, library],
  );
  return (
    <Excalidraw
      initialData={initialData}
      excalidrawAPI={onApi}
      onChange={ctrl.onChange}
      onScrollChange={ctrl.onScrollChange}
      onLibraryChange={library.onLibraryChange}
      theme={theme}
      name={name}
      UIOptions={UI_OPTIONS}
      aiEnabled={false}
      isCollaborating={false}
      validateEmbeddable={false}
      renderEmbeddable={renderEmbeddable}
      handleKeyboardGlobally={false}
      autoFocus
    >
      <AppMainMenu />
      <AppWelcome />
    </Excalidraw>
  );
});

export const EditorHost = memo(function EditorHost({ tabId }: { tabId: string }) {
  const mounted = useUi((s) => s.tabs.find((t) => t.tabId === tabId)?.mounted ?? false);
  const loadFailed = useUi((s) => s.tabs.find((t) => t.tabId === tabId)?.status === 'load-error');
  const title = useUi((s) => s.tabs.find((t) => t.tabId === tabId)?.title ?? '');
  const active = useUi((s) => s.activeTabId === tabId);
  const theme = useUi((s) => s.theme);
  stats.render(tabId);
  const ctrl = workspace.controller(tabId);
  // A broken file never gets an editor; App shows the error pane instead.
  if (!mounted || !ctrl || (loadFailed && !ctrl.api)) return null;
  const name = title.replace(/\.(excalidraw|json)$/i, '');
  return (
    <div
      className={active ? 'editor-host active' : 'editor-host hidden'}
      data-tab-id={tabId}
      aria-hidden={!active}
      inert={!active}
    >
      <ExcalidrawView ctrl={ctrl} theme={theme} name={name} />
    </div>
  );
});
