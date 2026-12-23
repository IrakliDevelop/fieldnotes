import { createServiceKey } from '@fieldnotes/core';
import type { CanvasElement, PluginStartContext, ViewportPlugin } from '@fieldnotes/core';
import { GridController } from './grid-controller';

/** Service key for the GridController that createGridPlugin registers on each viewport. */
export const GridControllerKey = createServiceKey<GridController>('vtt:grid-controller');

const isGrid = (el: CanvasElement): boolean =>
  el.type === 'extension' && el.extensionType === 'vtt:grid';

/** Viewport plugin that builds a GridController per viewport and keeps its listeners in step with the store. */
export function createGridPlugin(): ViewportPlugin {
  return {
    name: 'grid',
    start(context: PluginStartContext) {
      const { viewport, store } = context;
      const controller = new GridController({
        store,
        recorder: viewport.historyRecorder,
        requestRender: () => context.requestRender(),
        getActiveLayerId: () => viewport.layerManager.activeLayerId,
        elementRegistry: viewport.elementRegistry,
        constraintService: viewport.constraintProxy,
      });
      context.registerService(GridControllerKey, controller);
      const sync = (): void => controller.syncIfChanged();
      // Only grid events can change GridInfo; skipping the rest keeps drags off the board scan.
      const syncIfGrid = (el: CanvasElement): void => {
        if (isGrid(el)) sync();
      };
      for (const off of [
        store.on('add', syncIfGrid),
        store.on('remove', syncIfGrid),
        store.on('update', ({ previous, current }) => {
          if (isGrid(previous) || isGrid(current)) sync();
        }),
        store.on('clear', sync),
        store.on('batch', sync),
      ]) {
        context.addDisposer(off);
      }
      return undefined;
    },
  };
}
