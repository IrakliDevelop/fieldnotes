import { afterEach, describe, expect, it, vi } from 'vitest';
import { ElementRegistry, Viewport, createShape } from '@fieldnotes/core';
import type { ViewportPlugin } from '@fieldnotes/core';
import { registerVttElementTypes } from '../register';
import { createGrid } from '../elements/element-factory';
import { GridController } from './grid-controller';
import type { GridInfo } from './grid-controller';
import { gridElementTypeDefinition } from './grid-definition';
import { createGridPlugin, GridControllerKey } from './grid-plugin';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup(plugin: ViewportPlugin = createGridPlugin()) {
  const registry = new ElementRegistry();
  registerVttElementTypes(registry);
  const vp = new Viewport(document.createElement('div'), {
    elementRegistry: registry,
    plugins: [plugin],
  });
  cleanups.push(() => vp.destroy());
  const controller = vp.getService(GridControllerKey);
  if (!controller) throw new Error('grid controller service missing');
  const listener = vi.fn<(info: GridInfo | null) => void>();
  controller.onChange(listener);
  return { vp, controller, listener };
}

const gridEnvelope = (cellSize: number) => gridElementTypeDefinition.wrap(createGrid({ cellSize }));

const info = (cellSize: number): GridInfo => ({
  gridType: 'square',
  hexOrientation: 'pointy',
  cellSize,
  cellRadius: cellSize / 2,
});

describe('createGridPlugin', () => {
  it('registers a GridController under GridControllerKey', () => {
    const { controller } = setup();
    expect(controller).toBeInstanceOf(GridController);
  });

  it('snapping follows the grid', () => {
    const { vp, controller } = setup();
    vp.setSnapToGrid(true);
    controller.add({ cellSize: 40 });
    expect(vp.constraintProxy.constrainPoint({ x: 53, y: 27 })).toEqual({ x: 40, y: 40 });
    controller.remove();
    expect(vp.constraintProxy.constrainPoint({ x: 53, y: 27 })).toEqual({ x: 53, y: 27 });
  });

  it('notifies once for an add that replaces a grid', () => {
    const { controller, listener } = setup();
    controller.add({ cellSize: 30 });
    listener.mockClear();
    controller.add({ cellSize: 40 });
    expect(listener.mock.calls).toEqual([[info(40)]]);
  });

  it('notifies once for an update', () => {
    const { controller, listener } = setup();
    controller.add({ cellSize: 30 });
    listener.mockClear();
    controller.update({ cellSize: 40 });
    expect(listener.mock.calls).toEqual([[info(40)]]);
  });

  it('notifies once for undo and once for redo of an add', () => {
    const { vp, controller, listener } = setup();
    controller.add({ cellSize: 40 });
    listener.mockClear();
    vp.undo();
    expect(listener.mock.calls).toEqual([[null]]);
    vp.redo();
    expect(listener.mock.calls).toEqual([[null], [info(40)]]);
  });

  it('undo of a replacement gives null, then the old info', () => {
    const { vp, controller, listener } = setup();
    controller.add({ cellSize: 30 });
    controller.add({ cellSize: 40 });
    listener.mockClear();
    vp.undo();
    expect(listener.mock.calls).toEqual([[null], [info(30)]]);
  });

  it('notifies once for loadState without writing to the store', () => {
    const source = setup();
    source.controller.add({ cellSize: 40 });
    const { vp, listener } = setup();
    vp.loadState(source.vp.exportState());
    expect(listener.mock.calls).toEqual([[info(40)]]);
    expect(vp.store.getAll()).toHaveLength(1);
    expect(vp.history.canUndo).toBe(false);
  });

  it('notifies once for a remote add without writing to the store', () => {
    const { vp, listener } = setup();
    vp.store.add(gridEnvelope(40), { origin: 'remote' });
    expect(listener.mock.calls).toEqual([[info(40)]]);
    expect(vp.store.getAll()).toHaveLength(1);
    expect(vp.history.canUndo).toBe(false);
  });

  it('notifies once for a batch', () => {
    const { vp, listener } = setup();
    const batch = vp.store.suspendNotifications();
    vp.store.add(gridEnvelope(30));
    vp.store.add(createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }));
    batch.resume();
    expect(listener.mock.calls).toEqual([[info(30)]]);
  });

  it('neither notifies nor scans the board when other elements are added, dragged or removed', () => {
    const { vp, controller, listener } = setup();
    controller.add({ cellSize: 40 });
    listener.mockClear();
    const scan = vi.spyOn(vp.store, 'getElementsByType');
    const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } });
    vp.store.add(shape);
    vp.store.update(shape.id, { position: { x: 80, y: 80 } });
    vp.store.remove(shape.id);
    expect(scan).not.toHaveBeenCalledWith('extension');
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not notify for a pan or an outside colour-only change', () => {
    const { vp, controller, listener } = setup();
    controller.add({ cellSize: 40 });
    listener.mockClear();
    vp.camera.pan(100, 50);
    const grid = vp.store.getElementsByType('extension')[0];
    if (!grid) throw new Error('grid missing');
    vp.store.update(grid.id, { data: { ...grid.data, strokeColor: '#ff0000' } });
    expect(listener).not.toHaveBeenCalled();
  });

  it('stops notifying after destroy', () => {
    const { vp, listener } = setup();
    vp.destroy();
    vp.store.add(gridEnvelope(40), { origin: 'remote' });
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps two viewports that share one plugin object apart', () => {
    const plugin = createGridPlugin();
    const first = setup(plugin);
    const second = setup(plugin);
    expect(second.controller).not.toBe(first.controller);
    first.controller.add({ cellSize: 40 });
    expect(second.listener).not.toHaveBeenCalled();
    expect(second.controller.getInfo()).toBeNull();
    second.vp.store.add(gridEnvelope(30), { origin: 'remote' });
    expect(first.listener.mock.calls).toEqual([[info(40)]]);
    expect(second.listener.mock.calls).toEqual([[info(30)]]);
  });
});
