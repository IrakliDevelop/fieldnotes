import { vi } from 'vitest';
import type { Viewport } from '@fieldnotes/core';

/** Counts open subscriptions on the viewport, its store, layers and tools, and window or document listeners added after the call. */
export function trackSubscriptions(viewport: Viewport): { open(): number; listeners(): number } {
  let open = 0;
  const counted =
    <A extends unknown[]>(subscribe: (...args: A) => () => void) =>
    (...args: A) => {
      const dispose = subscribe(...args);
      open++;
      let disposed = false;
      return () => {
        if (!disposed) open--;
        disposed = true;
        dispose();
      };
    };
  const { actions, toolManager, history, camera, shortcuts, store, layerManager } = viewport;
  // Wrap each original before its spy replaces it.
  const themeChange = counted(viewport.onThemeChange.bind(viewport));
  const themeSpecChange = counted(viewport.onThemeSpecChange.bind(viewport));
  const destroy = counted(viewport.onDestroy.bind(viewport));
  const stringsChange = counted(viewport.onStringsChange.bind(viewport));
  const keyboardScope = counted(viewport.addKeyboardScope.bind(viewport));
  const actionsChange = counted(actions.onChange.bind(actions));
  const actionsState = counted(actions.onStateChange.bind(actions));
  const toolChange = counted(toolManager.onChange.bind(toolManager));
  const toolRegister = counted(toolManager.onRegister.bind(toolManager));
  const historyChange = counted(history.onChange.bind(history));
  const cameraChange = counted(camera.onChange.bind(camera));
  const shortcutsChange = counted(shortcuts.onChange.bind(shortcuts));
  const selectionChange = counted(viewport.onSelectionChange.bind(viewport));
  const storeOn = counted(store.on.bind(store));
  const layerOn = counted(layerManager.on.bind(layerManager));
  vi.spyOn(viewport, 'onThemeChange').mockImplementation(themeChange);
  vi.spyOn(viewport, 'onThemeSpecChange').mockImplementation(themeSpecChange);
  vi.spyOn(viewport, 'onDestroy').mockImplementation(destroy);
  vi.spyOn(viewport, 'onStringsChange').mockImplementation(stringsChange);
  vi.spyOn(viewport, 'addKeyboardScope').mockImplementation(keyboardScope);
  vi.spyOn(actions, 'onChange').mockImplementation(actionsChange);
  vi.spyOn(actions, 'onStateChange').mockImplementation(actionsState);
  vi.spyOn(toolManager, 'onChange').mockImplementation(toolChange);
  vi.spyOn(toolManager, 'onRegister').mockImplementation(toolRegister);
  vi.spyOn(history, 'onChange').mockImplementation(historyChange);
  vi.spyOn(camera, 'onChange').mockImplementation(cameraChange);
  vi.spyOn(shortcuts, 'onChange').mockImplementation(shortcutsChange);
  vi.spyOn(viewport, 'onSelectionChange').mockImplementation(selectionChange);
  vi.spyOn(store, 'on').mockImplementation(storeOn);
  vi.spyOn(layerManager, 'on').mockImplementation(layerOn);
  for (const name of toolManager.toolNames) {
    const tool = toolManager.getTool(name);
    if (tool?.onOptionsChange) {
      tool.onOptionsChange = counted(tool.onOptionsChange.bind(tool));
    }
  }
  const adds = [vi.spyOn(window, 'addEventListener'), vi.spyOn(document, 'addEventListener')];
  const removes = [
    vi.spyOn(window, 'removeEventListener'),
    vi.spyOn(document, 'removeEventListener'),
  ];
  const calls = (spies: typeof adds | typeof removes) =>
    spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
  return { open: () => open, listeners: () => calls(adds) - calls(removes) };
}
