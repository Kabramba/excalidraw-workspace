import { getLibraryItemsHash, serializeLibraryAsJSON } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, LibraryItems } from '@excalidraw/excalidraw/types';
import { useEffect, useMemo } from 'react';
import { invoke } from '../ipc';
import { toast } from '../state/ui-store';
import type { DocController } from './doc-controller';

// One shape library shared by every tab (docs/PLAN.md D21). Main persists it
// as library.excalidrawlib; this hub keeps mounted editors in sync.

interface Peer {
  ctrl: DocController;
  api: ExcalidrawImperativeAPI | null;
  /** Hash of the items we last pushed into / received from this editor. */
  knownHash: number | null;
  ready: boolean;
}

function parseItems(content: string | null): LibraryItems | unknown[] {
  if (!content) return [];
  try {
    const data = JSON.parse(content) as { libraryItems?: unknown[]; library?: unknown[] };
    return data.libraryItems ?? data.library ?? [];
  } catch {
    return [];
  }
}

class LibraryHub {
  private peers = new Set<Peer>();
  private current: Promise<string | null> | null = null;
  private saving: Promise<void> = Promise.resolve();

  private load(): Promise<string | null> {
    this.current ??= invoke('library:load', {}).catch(() => null);
    return this.current;
  }

  createPeer(ctrl: DocController): Peer {
    return { ctrl, api: null, knownHash: null, ready: false };
  }

  register(peer: Peer): void {
    this.peers.add(peer);
  }

  unregister(peer: Peer): void {
    this.peers.delete(peer);
  }

  async attach(peer: Peer, api: ExcalidrawImperativeAPI): Promise<void> {
    if (peer.api === api) return;
    peer.api = api;
    const items = parseItems(await this.load());
    await api.updateLibrary({ libraryItems: items as LibraryItems, merge: false });
    peer.ready = true;
  }

  /** Called from Excalidraw's onLibraryChange of one editor. */
  changed(peer: Peer, items: LibraryItems): void {
    if (!peer.ready) return; // ignore the initial (empty) library
    const hash = getLibraryItemsHash(items);
    if (hash === peer.knownHash) return;
    peer.knownHash = hash;
    const content = serializeLibraryAsJSON(items);
    this.current = Promise.resolve(content);
    this.saving = this.saving
      .then(() => invoke('library:save', { content }))
      .catch((err) => toast(`Could not save library: ${String(err)}`, 'error'));
    for (const other of this.peers) {
      if (other === peer || !other.api || !other.ready) continue;
      other.knownHash = hash;
      void other.api.updateLibrary({ libraryItems: items, merge: false });
    }
  }

  async importInto(ctrl: DocController, content: string): Promise<void> {
    const peer = [...this.peers].find((p) => p.ctrl === ctrl);
    if (!peer?.api) return;
    const items = parseItems(content);
    await peer.api.updateLibrary({
      libraryItems: items as LibraryItems,
      merge: true,
      openLibraryMenu: true,
    });
  }
}

export const libraryHub = new LibraryHub();

export function useSharedLibrary(ctrl: DocController) {
  const binding = useMemo(() => {
    const peer = libraryHub.createPeer(ctrl);
    return {
      peer,
      attach: (api: ExcalidrawImperativeAPI) => void libraryHub.attach(peer, api),
      onLibraryChange: (items: LibraryItems) => libraryHub.changed(peer, items),
    };
  }, [ctrl]);
  useEffect(() => {
    libraryHub.register(binding.peer);
    return () => libraryHub.unregister(binding.peer);
  }, [binding]);
  return binding;
}
