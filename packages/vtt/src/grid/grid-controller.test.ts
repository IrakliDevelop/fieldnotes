import { afterEach, describe, expect, it, vi } from 'vitest';
import { ElementRegistry, Viewport } from '@fieldnotes/core';
import type { ExtensionElementEnvelope } from '@fieldnotes/core';
import { registerVttElementTypes } from '../register';
import { createGrid } from '../elements/element-factory';
import { GridController } from './grid-controller';
import type { GridInfo } from './grid-controller';
import { gridElementTypeDefinition } from './grid-definition';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup(withGridType = true) {
  const registry = new ElementRegistry();
  if (withGridType) registerVttElementTypes(registry);
  const vp = new Viewport(document.createElement('div'), { elementRegistry: registry });
  cleanups.push(() => vp.destroy());
  const controller = new GridController({
    store: vp.store,
    recorder: vp.historyRecorder,
    requestRender: () => vp.requestRender(),
    getActiveLayerId: () => vp.layerManager.activeLayerId,
    elementRegistry: registry,
    constraintService: vp.constraintProxy,
  });
  const gridEnvelopes = (): ExtensionElementEnvelope[] =>
    vp.store.getElementsByType('extension').filter((el) => el.extensionType === 'vtt:grid');
  return { vp, controller, gridEnvelopes };
}

const square40: GridInfo = {
  gridType: 'square',
  hexOrientation: 'pointy',
  cellSize: 40,
  cellRadius: 20,
};

describe('GridController', () => {
  it('add replaces an existing grid in one undo step', () => {
    const { vp, controller, gridEnvelopes } = setup();
    controller.add({ gridType: 'square', cellSize: 40 });
    controller.add({ gridType: 'hex', hexOrientation: 'flat', cellSize: 30 });
    expect(gridEnvelopes()).toHaveLength(1);
    expect(controller.getInfo()).toEqual({
      gridType: 'hex',
      hexOrientation: 'flat',
      cellSize: 30,
      cellRadius: 30,
    });

    vp.undo();
    expect(gridEnvelopes()).toHaveLength(1);
    expect(controller.getInfo()).toEqual(square40);
    vp.undo();
    expect(controller.getInfo()).toBeNull();
  });

  it('update keeps unknown data fields and is one undo step', () => {
    const { vp, controller, gridEnvelopes } = setup();
    const grid = gridElementTypeDefinition.wrap(createGrid({ cellSize: 40 }));
    vp.store.add({ ...grid, data: { ...grid.data, futureField: 'kept' } });
    vp.history.clear();

    controller.update({ cellSize: 50 });
    expect(gridEnvelopes()[0]?.data).toMatchObject({ cellSize: 50, futureField: 'kept' });

    vp.undo();
    expect(controller.getInfo()).toEqual(square40);
    expect(vp.history.canUndo).toBe(false);
  });

  it('remove deletes the grid in one undo step', () => {
    const { vp, controller, gridEnvelopes } = setup();
    controller.add({ cellSize: 40 });
    controller.remove();
    expect(gridEnvelopes()).toHaveLength(0);
    vp.undo();
    expect(controller.getInfo()).toEqual(square40);
  });

  it('update and remove without a grid do nothing', () => {
    const { vp, controller } = setup();
    const listener = vi.fn();
    controller.onChange(listener);
    controller.update({ cellSize: 50 });
    controller.remove();
    expect(listener).not.toHaveBeenCalled();
    expect(vp.history.canUndo).toBe(false);
    expect(vp.store.getAll()).toHaveLength(0);
  });

  it.each([
    [
      'square',
      { gridType: 'square', cellSize: 40 },
      { gridType: 'square', hexOrientation: 'pointy', cellSize: 40, cellRadius: 20 },
    ],
    [
      'hex',
      { gridType: 'hex', hexOrientation: 'flat', cellSize: 30 },
      { gridType: 'hex', hexOrientation: 'flat', cellSize: 30, cellRadius: 30 },
    ],
  ] as const)('getInfo reports a %s grid', (_name, input, expected) => {
    const { controller } = setup();
    controller.add(input);
    expect(controller.getInfo()).toEqual(expected);
  });

  it('getInfo returns null for grid data that does not validate', () => {
    // Without the definition the store does not validate, so a malformed grid can be stored.
    const { vp, controller } = setup(false);
    const grid = gridElementTypeDefinition.wrap(createGrid({ cellSize: 40 }));
    vp.store.add({ ...grid, data: { ...grid.data, cellSize: 'large' } });
    expect(controller.getInfo()).toBeNull();
  });

  it('onChange returns an unsubscribe', () => {
    const { controller } = setup();
    const listener = vi.fn();
    const off = controller.onChange(listener);
    controller.add({ cellSize: 40 });
    off();
    controller.update({ cellSize: 50 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('a colour update notifies once', () => {
    const { controller } = setup();
    controller.add({ cellSize: 40 });
    const listener = vi.fn();
    controller.onChange(listener);
    controller.update({ strokeColor: '#ff0000' });
    expect(listener.mock.calls).toEqual([[square40]]);
  });

  it('a replace notifies once without a null, after the undo step exists', () => {
    const { vp, controller } = setup();
    controller.add({ cellSize: 30 });
    const seen: [GridInfo | null, boolean][] = [];
    controller.onChange((info) => seen.push([info, vp.history.canUndo]));
    vp.history.clear();
    controller.add({ cellSize: 40 });
    expect(seen).toEqual([[square40, true]]);
  });

  it('add without the grid definition throws before removing anything or opening history', () => {
    const { vp, controller, gridEnvelopes } = setup(false);
    vp.store.add(gridElementTypeDefinition.wrap(createGrid({ cellSize: 40 })));
    expect(() => controller.add({ cellSize: 50 })).toThrow('vtt:grid element definition');
    expect(gridEnvelopes()).toHaveLength(1);
    expect(vp.historyRecorder.currentTransactionId).toBeNull();
  });

  it('a store change that throws closes the history step, reports the removed grid, and undoes in one step', () => {
    const { vp, controller } = setup();
    controller.add({ cellSize: 40 });
    const seen: (GridInfo | null)[] = [];
    controller.onChange((info) => seen.push(info));
    expect(() => controller.add({ cellSize: Number.NaN })).toThrow('Invalid extension envelope');
    expect(vp.historyRecorder.currentTransactionId).toBeNull();
    expect(seen).toEqual([null]);

    vp.undo();
    expect(controller.getInfo()).toEqual(square40);
  });

  it('still accepts the old deps with toolContext and defaultGridSize', () => {
    const { vp } = setup();
    const controller = new GridController({
      store: vp.store,
      recorder: vp.historyRecorder,
      requestRender: () => vp.requestRender(),
      getActiveLayerId: () => vp.layerManager.activeLayerId,
      toolContext: vp.toolContext,
      defaultGridSize: 24,
      elementRegistry: vp.elementRegistry,
      constraintService: vp.constraintProxy,
    });
    controller.add({ cellSize: 40 });
    expect(controller.getInfo()).toEqual(square40);
  });
});
