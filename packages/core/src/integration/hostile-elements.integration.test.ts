// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import type { ViewportHarness } from '../test-helpers/viewport-harness';
import { createViewportHarness } from '../test-helpers/viewport-harness';
import { drag } from '../test-helpers/pointer-helpers';
import { createTestBoxRegistry } from '../test-helpers/test-box-type';
import { createArrow, createNote, createStroke } from '../elements/element-factory';
import type { ArrowElement, CanvasElement } from '../elements/types';

const MAX_KEY = 'z'.repeat(128);

let harnesses: ViewportHarness[] = [];

function harness(): ViewportHarness {
  const h = createViewportHarness({ elementRegistry: createTestBoxRegistry() });
  harnesses.push(h);
  return h;
}

afterEach(() => {
  for (const h of harnesses) h.cleanup();
  harnesses = [];
});

describe('Integration: a maximum order key', () => {
  it('adds above it, round-trips the state, and bringing to front changes nothing', () => {
    const h = harness();
    const layerId = h.viewport.layerManager.activeLayerId;
    const { store } = h.viewport;
    store.add({ ...createNote({ index: MAX_KEY, layerId, position: { x: 0, y: 0 } }), id: 'top' });
    store.add({ ...createNote({ layerId, position: { x: 0, y: 0 } }), id: 'b' });
    store.add({ ...createNote({ layerId, position: { x: 0, y: 0 } }), id: 'a' });

    expect(store.getAll().map((e) => [e.id, e.index])).toEqual([
      ['a', MAX_KEY],
      ['b', MAX_KEY],
      ['top', MAX_KEY],
    ]);
    const before = store.getById('a');
    store.bringToFront('a');
    expect(store.getById('a')).toBe(before);
    expect(store.getAll().map((e) => e.id)).toEqual(['a', 'b', 'top']);

    const json = h.viewport.exportJSON();
    const loaded = harness();
    loaded.viewport.loadJSON(json);
    expect(loaded.viewport.store.getAll().map((e) => e.id)).toEqual(['a', 'b', 'top']);
  });
});

describe('Integration: arrows bound to unbindable elements', () => {
  function load(target: 'stroke' | 'box' | 'arrow'): {
    h: ViewportHarness;
    arrow: ArrowElement;
  } {
    const h = harness();
    const layerId = h.viewport.layerManager.activeLayerId;
    const stroke = {
      ...createStroke({
        layerId,
        index: 'a0',
        points: [
          { x: 100, y: 100, pressure: 0.5 },
          { x: 200, y: 100, pressure: 0.5 },
        ],
      }),
      id: 'stroke',
    };
    const box: CanvasElement = {
      id: 'box',
      type: 'extension',
      extensionType: 'test:box',
      position: { x: 400, y: 400 },
      index: 'a1',
      version: 1,
      locked: false,
      layerId,
      data: {},
    };
    const other = {
      ...createArrow({
        layerId,
        index: 'a2',
        from: { x: 500, y: 0 },
        to: { x: 600, y: 0 },
      }),
      id: 'arrow',
    };
    const arrow = {
      ...createArrow({
        layerId,
        index: 'a3',
        from: { x: 300, y: 300 },
        to: { x: 350, y: 250 },
        fromBinding: { elementId: target },
        toBinding: { elementId: 'stroke' },
      }),
      id: 'bound',
    };
    const state = { ...h.viewport.exportState(), elements: [stroke, box, other, arrow] };
    h.viewport.loadJSON(JSON.stringify(state));
    return { h, arrow };
  }

  function moveStroke(h: ViewportHarness): void {
    h.viewport.toolManager.setTool('select', h.viewport.toolContext);
    drag(h.wrapper, [150, 100], [180, 140], 5);
  }

  it.each(['stroke', 'box', 'arrow'] as const)(
    'moving the stroke drops a binding from a %s and keeps the arrow ends; one undo restores it',
    (target) => {
      const { h, arrow } = load(target);
      const { store } = h.viewport;

      moveStroke(h);

      const stroke = store.getById('stroke');
      expect(stroke?.position).toEqual({ x: 30, y: 40 });
      const moved = store.getById('bound');
      expect(moved).toMatchObject({ from: arrow.from, to: arrow.to });
      expect(moved?.type === 'arrow' && moved.fromBinding).toBeUndefined();
      expect(moved?.type === 'arrow' && moved.toBinding).toBeUndefined();

      h.viewport.undo();
      expect(store.getById('stroke')?.position).toEqual({ x: 0, y: 0 });
      expect(store.getById('bound')).toMatchObject({ toBinding: { elementId: 'stroke' } });
    },
  );

  it('remote changes leave the arrow as it is; the next local move drops the binding', () => {
    const { h } = load('box');
    const { store } = h.viewport;
    const remote = {
      ...createArrow({
        layerId: h.viewport.layerManager.activeLayerId,
        index: 'a4',
        from: { x: 10, y: 10 },
        to: { x: 20, y: 20 },
        fromBinding: { elementId: 'stroke' },
        toBinding: { elementId: 'arrow' },
      }),
      id: 'remote-bound',
    };

    store.add(remote, { origin: 'remote' });
    store.update('stroke', { position: { x: 5, y: 5 } }, { origin: 'remote' });

    expect(store.getById('remote-bound')).toMatchObject({
      from: { x: 10, y: 10 },
      to: { x: 20, y: 20 },
      fromBinding: { elementId: 'stroke' },
      toBinding: { elementId: 'arrow' },
    });

    drag(h.wrapper, [155, 105], [185, 145], 5);

    const after = store.getById('remote-bound');
    expect(after).toMatchObject({ from: { x: 10, y: 10 }, to: { x: 20, y: 20 } });
    expect(after?.type === 'arrow' && after.fromBinding).toBeUndefined();
  });
});
