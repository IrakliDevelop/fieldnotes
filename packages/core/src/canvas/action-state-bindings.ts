import type { ActionRegistry } from '../actions/action-registry';
import type { ElementStore } from '../elements/element-store';
import type { HistoryStack } from '../history/history-stack';
import type { LayerManager } from '../layers/layer-manager';
import type { ToolManager } from '../tools/tool-manager';

/** The viewport collaborators whose changes can flip an action's enabled or checked state. */
export interface ActionStateDeps {
  actions: ActionRegistry;
  store: ElementStore;
  history: HistoryStack;
  toolManager: ToolManager;
  layerManager: LayerManager;
  onSelectionChange(listener: () => void): () => void;
  onThemeChange(listener: () => void): () => void;
}

/** Subscribes every cause to `actions.notifyStateChange`; the disposer unsubscribes and disposes the registry. */
export function bindActionState(deps: ActionStateDeps): () => void {
  const notify = () => deps.actions.notifyStateChange();
  const unsubscribes = [
    deps.store.onChange(notify),
    deps.history.onChange(notify),
    deps.toolManager.onChange(notify),
    deps.layerManager.on('change', notify),
    deps.onSelectionChange(notify),
    deps.onThemeChange(notify),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
    deps.actions.dispose();
  };
}
