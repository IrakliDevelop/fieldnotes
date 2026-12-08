import type { Viewport } from '@fieldnotes/core';

/** Moves a layer to `toIndex` of the bottom-first list by reassigning the existing order values, in one transaction. */
export function moveLayer(viewport: Viewport, id: string, toIndex: number): void {
  const { layerManager } = viewport;
  const layers = layerManager.getLayers();
  const from = layers.findIndex((layer) => layer.id === id);
  const moving = layers[from];
  if (!moving || from === toIndex) return;
  const orders = layers.map((layer) => layer.order);
  layers.splice(from, 1);
  layers.splice(toIndex, 0, moving);
  viewport.transaction(() => {
    layers.forEach((layer, index) => {
      const order = orders[index];
      if (order !== undefined && order !== layer.order) layerManager.reorderLayer(layer.id, order);
    });
  });
}
