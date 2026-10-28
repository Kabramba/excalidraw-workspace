import { Excalidraw } from '@excalidraw/excalidraw';

export function App() {
  return (
    <div className="editor-host">
      <Excalidraw aiEnabled={false} />
    </div>
  );
}
