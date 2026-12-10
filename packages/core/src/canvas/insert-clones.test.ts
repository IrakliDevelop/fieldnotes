import { describe, it, expect } from 'vitest';
import { insertClones } from './insert-clones';
import type { CloneTarget } from './insert-clones';
import { ElementStore } from '../elements/element-store';
import { HistoryRecorder } from '../history/history-recorder';
import { HistoryStack } from '../history/history-stack';
import { createArrow, createShape, createText } from '../elements/element-factory';
import { createTestBoxRegistry } from '../test-helpers/test-box-type';
import type { ArrowElement, ExtensionElementEnvelope } from '../elements/types';
import type { ElementRegistry } from '../elements/element-registry';

function setup(registry?: ElementRegistry) {
  const store = new ElementStore(registry);
  const stack = new HistoryStack();
  const recorder = new HistoryRecorder(store, stack);
  let runs = 0;
  const target: CloneTarget = {
    store,
    registry,
    run: (mutate) => {
      runs += 1;
      recorder.run(mutate);
    },
  };
  return { store, stack, target, runs: () => runs };
}

describe('insertClones', () => {
  it('returns the roots and gives new ids', () => {
    const { store, stack, target } = setup();
    const shape = { ...createShape({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 } }), id: 's' };
    const text = {
      ...createText({ position: { x: 0, y: 0 }, parentId: 's' }),
      id: 't',
      containerId: 's',
    };

    const roots = insertClones([shape, text], { x: 0, y: 0 }, target);

    const all = store.getAll();
    expect(all).toHaveLength(2);
    const newShape = all.find((el) => el.type === 'shape');
    const newText = all.find((el) => el.type === 'text');
    expect(roots).toEqual([newShape?.id]);
    expect(newShape?.id).not.toBe('s');
    expect(newText?.id).not.toBe('t');
    expect(newText).toMatchObject({ parentId: newShape?.id, containerId: newShape?.id });
    expect(stack.undoCount).toBe(1);
  });

  it('moves arrows by the offset', () => {
    const { store, target } = setup();
    const arrow: ArrowElement = {
      ...createArrow({ from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }),
      fixedSegments: [{ axis: 'x', value: 5 }],
      cachedControlPoint: { x: 1, y: 1 },
    };

    insertClones([arrow], { x: 3, y: 4 }, target);

    const clone = store.getAll()[0];
    if (clone?.type !== 'arrow') throw new Error('no arrow clone');
    expect(clone.from).toEqual({ x: 3, y: 4 });
    expect(clone.to).toEqual({ x: 13, y: 4 });
    expect(clone.fixedSegments).toEqual([{ axis: 'x', value: 8 }]);
    expect('cachedControlPoint' in clone).toBe(false);
  });

  it('throws before mutating on an invalid extension copy', () => {
    const registry = createTestBoxRegistry();
    const adapter = registry.getAdapter('test:box');
    if (!adapter) throw new Error('missing adapter');
    adapter.validateEnvelope = () => false;
    const { store, target, runs } = setup(registry);
    const box: ExtensionElementEnvelope = {
      id: 'box',
      type: 'extension',
      extensionType: 'test:box',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'layer-1',
      data: {},
    };

    expect(() => insertClones([box], { x: 0, y: 0 }, target)).toThrow(
      'Invalid cloned extension data for "test:box"',
    );
    expect(store.count).toBe(0);
    expect(runs()).toBe(0);
  });
});
