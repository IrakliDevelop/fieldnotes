import { AutoSave, CANVAS_STATE_VERSION, IndexedDBAdapter } from '@fieldnotes/core';
import type { Viewport } from '@fieldnotes/core';
import type { SceneId } from './scene';

/** Restores the scene's saved board (or calls `onFirstVisit`) and optionally autosaves it; resolves to a disposer. */
export async function attachPersistence(
  viewport: Viewport,
  sceneId: SceneId,
  opts: {
    onFirstVisit: () => void;
    toast: (message: string) => void;
    autosave: boolean;
    /** Aborted when the mount is disposed; a load resolving afterwards is ignored. */
    signal?: AbortSignal;
  },
): Promise<() => void> {
  const key = `scene:${sceneId}`;
  const adapter = new IndexedDBAdapter({ dbName: 'fieldnotes-playground' });
  let warned = false;
  const warn = (): void => {
    if (warned) return;
    warned = true;
    opts.toast('Saving is unavailable in this browser');
  };
  const autoSave = new AutoSave(viewport.store, viewport.camera, {
    key,
    adapter,
    layerManager: viewport.layerManager,
    elementRegistry: viewport.elementRegistry,
    pluginStateManager: viewport.plugins,
    changeEmitters: [{ onChange: (listener) => viewport.onStateChange(listener) }],
    onError: warn,
  });
  // Read through the adapter so a storage failure and an unreadable board get different toasts.
  let writable = true;
  const json = await adapter.load(key).catch(() => {
    // Nobody knows what is stored, so nothing may overwrite it.
    writable = false;
    return null;
  });
  if (opts.signal?.aborted) return () => autoSave.stop();
  if (!writable) warn();
  if (json === null) {
    opts.onFirstVisit();
  } else {
    try {
      viewport.loadJSON(json);
    } catch {
      if (isNewer(json)) {
        // A newer build reads it again; overwriting would downgrade it.
        writable = false;
        opts.toast("This board was saved by a newer version. Changes won't be saved.");
      } else if (!opts.autosave) {
        opts.toast("Couldn't restore your board");
      } else {
        writable = await keepCopy(adapter, `${key}:unreadable`, json);
        if (opts.signal?.aborted) return () => autoSave.stop();
        opts.toast(
          writable
            ? "Couldn't restore your board. A copy was kept."
            : "Couldn't restore your board. Changes won't be saved.",
        );
      }
      opts.onFirstVisit();
    }
  }
  viewport.history.clear();
  if (!opts.autosave || !writable) return () => autoSave.stop();
  autoSave.start();
  return () => {
    autoSave.stop();
    // stop() drops the debounced save, so write the board once before the viewport goes away.
    void adapter.save(key, viewport.exportJSON()).catch(warn);
  };
}

function isNewer(json: string): boolean {
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || !('version' in parsed)) return false;
    return typeof parsed.version === 'number' && parsed.version > CANVAS_STATE_VERSION;
  } catch {
    return false;
  }
}

/** Saves `json` under `slot` unless the slot already holds another text; false when it is not kept. */
async function keepCopy(adapter: IndexedDBAdapter, slot: string, json: string): Promise<boolean> {
  try {
    const held = await adapter.load(slot);
    if (held === json) return true;
    if (held !== null) return false;
    await adapter.save(slot, json);
    return true;
  } catch {
    return false;
  }
}
