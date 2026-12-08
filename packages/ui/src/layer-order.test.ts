import { afterEach, expect, it } from 'vitest';
import { moveLayer } from './layer-order';
import { createViewport, destroyViewports } from './test-utils/create-viewport';

afterEach(destroyViewports);

it('moves a layer in one undo step', () => {
  const viewport = createViewport();
  const { layerManager } = viewport;
  const [first] = layerManager.getLayers();
  layerManager.createLayer('B');
  layerManager.createLayer('C');
  const names = () => layerManager.getLayers().map((layer) => layer.name);
  if (!first) throw new Error('no layer');
  moveLayer(viewport, first.id, 2);
  expect(names()).toEqual(['B', 'C', 'Layer 1']);
  viewport.undo();
  expect(names()).toEqual(['Layer 1', 'B', 'C']);
});

it('moves a top layer down to the middle', () => {
  const viewport = createViewport();
  const { layerManager } = viewport;
  layerManager.createLayer('B');
  const top = layerManager.createLayer('C');
  moveLayer(viewport, top.id, 1);
  expect(layerManager.getLayers().map((layer) => layer.name)).toEqual(['Layer 1', 'C', 'B']);
});
