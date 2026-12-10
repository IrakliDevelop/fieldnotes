/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Bounds } from '../core/types';
import { Viewport } from './viewport';
import type { ViewportOptions } from './viewport';
import { createDefaultTools } from '../tools/default-tools';
import { createNote, createShape, createText } from '../elements/element-factory';
import { createBoundText } from '../elements/bound-text';
import { createFrame } from '../elements/frame-element';
import { getElementVisualBounds } from '../elements/element-bounds';
import { defaultFeatures } from './features/default-feature';
import { featureHostOf } from './feature-host';
import { minimalRevealView, readingOrder } from './keyboard-navigation';
import { revealView } from './palette-model';
import { ShortcutMap } from './shortcut-map';

describe('readingOrder', () => {
  const a = { x: 0, y: 0, w: 50, h: 50 };
  const b = { x: 100, y: 10, w: 50, h: 50 };
  const c = { x: 0, y: 100, w: 50, h: 50 };
  const order = (items: Bounds[]) => readingOrder(items, (item) => item);

  it('runs rows top to bottom, each left to right', () => {
    expect(order([c, b, a])).toEqual([a, b, c]);
  });

  it('keeps input order for equal bounds', () => {
    const first = { x: 10, y: 10, w: 20, h: 20 };
    const second = { x: 10, y: 10, w: 20, h: 20 };
    expect(order([first, second])[0]).toBe(first);
    expect(order([second, first])[0]).toBe(second);
  });

  it('starts a new row when the centres are more than half the smaller height apart', () => {
    const d = { x: 200, y: 40, w: 50, h: 50 };
    const e = { x: 0, y: 60, w: 50, h: 50 };
    expect(order([e, d, a])).toEqual([a, e, d]);
  });

  it('orders by rotated visual bounds', () => {
    const shapeA = createShape({ position: { x: 0, y: 40 }, size: { w: 100, h: 10 } });
    const shapeB = createShape({ position: { x: 200, y: 0 }, size: { w: 20, h: 60 } });
    const visual = (el: typeof shapeA): Bounds => {
      const bounds = getElementVisualBounds(el);
      if (!bounds) throw new Error('no bounds');
      return bounds;
    };
    expect(readingOrder([shapeA, shapeB], visual)).toEqual([shapeB, shapeA]);
    const rotated = { ...shapeA, rotation: Math.PI / 2 };
    expect(readingOrder([rotated, shapeB], visual)).toEqual([rotated, shapeB]);
  });
});

describe('minimalRevealView', () => {
  const visible = { x: 0, y: 0, w: 800, h: 600 };

  it.each([
    [{ x: 100, y: 100, w: 50, h: 50 }, null],
    [{ x: 780, y: 100, w: 10, h: 10 }, null],
    [
      { x: 790, y: 100, w: 20, h: 20 },
      { x: 34, y: 0, w: 800, h: 600 },
    ],
    [
      { x: 900, y: 100, w: 50, h: 50 },
      { x: 174, y: 0, w: 800, h: 600 },
    ],
    [
      { x: -100, y: 100, w: 50, h: 50 },
      { x: -124, y: 0, w: 800, h: 600 },
    ],
    [
      { x: 100, y: 700, w: 50, h: 50 },
      { x: 0, y: 174, w: 800, h: 600 },
    ],
  ])('reveals %j with the least shift', (bounds, expected) => {
    expect(minimalRevealView(bounds, visible, 24)).toEqual(expected);
  });

  it('frames bounds that cannot fit with their margin', () => {
    const bounds = { x: 0, y: 0, w: 2000, h: 100 };
    expect(minimalRevealView(bounds, visible, 24)).toEqual(revealView(bounds, visible));
  });
});

let container: HTMLDivElement;
const viewports: Viewport[] = [];

function createViewport(options?: ViewportOptions): Viewport {
  const viewport = new Viewport(container, { tools: createDefaultTools(), ...options });
  viewports.push(viewport);
  Object.defineProperties(wrapperOf(), {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  return viewport;
}

function wrapperOf(): HTMLElement {
  const wrapper = container.firstElementChild;
  if (!(wrapper instanceof HTMLElement)) throw new Error('viewport wrapper not found');
  return wrapper;
}

function addShape(
  viewport: Viewport,
  x: number,
  y: number,
  extra: { layerId?: string; locked?: boolean; groupId?: string } = {},
): string {
  const shape = {
    ...createShape({
      position: { x, y },
      size: { w: 50, h: 50 },
      layerId: viewport.layerManager.activeLayerId,
    }),
    ...extra,
  };
  viewport.store.add(shape);
  return shape.id;
}

function press(
  key: string,
  init: KeyboardEventInit = {},
  target: EventTarget = document.activeElement ?? document.body,
): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function pointer(type: string, clientX: number, clientY: number): void {
  wrapperOf().dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX,
      clientY,
    }),
  );
}

/** Store order c, b, a; reading order a, b (first row), c (second row). */
function threeShapes(viewport: Viewport): { a: string; b: string; c: string } {
  const c = addShape(viewport, 0, 200);
  const b = addShape(viewport, 100, 0);
  const a = addShape(viewport, 0, 0);
  return { a, b, c };
}

function startPresentation(viewport: Viewport): void {
  viewport.store.add(
    createFrame({
      position: { x: 0, y: 400 },
      size: { w: 400, h: 300 },
      layerId: viewport.layerManager.activeLayerId,
    }),
  );
  expect(viewport.presentation.start({ fullscreen: false, animate: false })).toBe(true);
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  Object.defineProperties(container, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  document.body.appendChild(container);
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  container.remove();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('Tab', () => {
  it('does nothing with nothing selected', () => {
    const viewport = createViewport();
    threeShapes(viewport);
    wrapperOf().focus();
    expect(press('Tab')).toBe(false);
    expect(press('Tab', { shiftKey: true })).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([]);
  });

  it('moves the selection in reading order and wraps', () => {
    const viewport = createViewport();
    const { a, b, c } = threeShapes(viewport);
    wrapperOf().focus();
    viewport.setSelection([a]);

    expect(press('Tab')).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([b]);
    expect(press('Tab')).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([c]);
    expect(press('Tab')).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([a]);
    expect(press('Tab', { shiftKey: true })).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([c]);
    expect(press('Tab', { shiftKey: true })).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([b]);
  });

  it('skips locked and hidden layers but stops on a locked element', () => {
    const viewport = createViewport();
    const { layerManager } = viewport;
    const hiddenLayer = layerManager.createLayer('hidden');
    const lockedLayer = layerManager.createLayer('locked');
    layerManager.setLayerVisible(hiddenLayer.id, false);
    layerManager.setLayerLocked(lockedLayer.id, true);
    const a = addShape(viewport, 0, 0);
    addShape(viewport, 100, 0, { layerId: hiddenLayer.id });
    addShape(viewport, 200, 0, { layerId: lockedLayer.id });
    const locked = addShape(viewport, 300, 0, { locked: true });
    const b = addShape(viewport, 400, 0);
    wrapperOf().focus();
    viewport.setSelection([a]);

    const visited: string[][] = [];
    for (let i = 0; i < 3; i++) {
      press('Tab');
      visited.push(viewport.getSelectedIds());
    }
    expect(visited).toEqual([[locked], [b], [a]]);
  });

  it('never stops on bound text', () => {
    const viewport = createViewport();
    const layerId = viewport.layerManager.activeLayerId;
    const box = createShape({
      shape: 'rectangle',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 80 },
      layerId,
    });
    const bound = { ...createBoundText(box), layerId };
    const ordinary = createText({ position: { x: 120, y: 0 }, layerId });
    const mismatched = createText({
      position: { x: 240, y: 0 },
      parentId: box.id,
      containerId: 'different-container',
      layerId,
    });
    for (const el of [box, bound, ordinary, mismatched]) viewport.store.add(el);
    wrapperOf().focus();
    viewport.setSelection([box.id]);

    const visited: string[] = [];
    for (let i = 0; i < 4; i++) {
      press('Tab');
      visited.push(...viewport.getSelectedIds());
    }
    expect(visited).not.toContain(bound.id);
    expect(new Set(visited)).toEqual(new Set([box.id, ordinary.id, mismatched.id]));
  });

  it('selects a group together and leaves it on the next Tab', () => {
    const viewport = createViewport();
    const a = addShape(viewport, 0, 0);
    const g1 = addShape(viewport, 100, 0, { groupId: 'g' });
    const g2 = addShape(viewport, 200, 0, { groupId: 'g' });
    const b = addShape(viewport, 300, 0);
    wrapperOf().focus();
    viewport.setSelection([a]);

    press('Tab');
    expect([...viewport.getSelectedIds()].sort()).toEqual([g1, g2].sort());
    press('Tab');
    expect(viewport.getSelectedIds()).toEqual([b]);
  });

  it('leaves Tab to a control inside an html element', () => {
    const viewport = createViewport();
    const { a } = threeShapes(viewport);
    const dom = document.createElement('div');
    const button = document.createElement('button');
    dom.appendChild(button);
    viewport.addHtmlElement(dom, { x: 400, y: 0 }, { w: 100, h: 50 }, { interactive: true });
    vi.advanceTimersByTime(50);
    expect(wrapperOf().contains(button)).toBe(true);
    viewport.setSelection([a]);
    button.focus();

    expect(press('Tab')).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('leaves Tab to a focusable node inside an html element', () => {
    const viewport = createViewport();
    const { a } = threeShapes(viewport);
    const dom = document.createElement('div');
    const focusable = document.createElement('div');
    focusable.tabIndex = 0;
    dom.appendChild(focusable);
    viewport.addHtmlElement(dom, { x: 400, y: 0 }, { w: 100, h: 50 });
    vi.advanceTimersByTime(50);
    expect(wrapperOf().contains(focusable)).toBe(true);
    viewport.setSelection([a]);
    focusable.focus();

    expect(press('Tab')).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('moves the selection when the board is focused inside a shadow root', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadowContainer = document.createElement('div');
    host.attachShadow({ mode: 'open' }).appendChild(shadowContainer);
    const viewport = new Viewport(shadowContainer, {
      tools: createDefaultTools(),
      shortcuts: { scope: 'window' },
    });
    viewports.push(viewport);
    const wrapper = shadowContainer.firstElementChild;
    if (!(wrapper instanceof HTMLElement)) throw new Error('viewport wrapper not found');
    const a = addShape(viewport, 0, 0);
    const b = addShape(viewport, 100, 0);
    viewport.setSelection([a]);
    wrapper.focus();
    expect(document.activeElement).toBe(host);

    expect(press('Tab', { composed: true }, wrapper)).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([b]);
  });

  it('leaves Tab alone outside the board in window scope', () => {
    const viewport = createViewport({ shortcuts: { scope: 'window' } });
    const { a } = threeShapes(viewport);
    const input = document.createElement('input');
    document.body.appendChild(input);
    viewport.setSelection([a]);

    input.focus();
    expect(press('Tab')).toBe(false);
    input.blur();
    expect(document.activeElement).toBe(document.body);
    expect(press('Tab')).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('leaves Tab alone during a select drag', () => {
    const viewport = createViewport();
    const { a } = threeShapes(viewport);
    wrapperOf().focus();
    viewport.setSelection([a]);
    pointer('pointerdown', 25, 25);
    pointer('pointermove', 35, 35);

    expect(press('Tab')).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('leaves Tab alone during a presentation', () => {
    const viewport = createViewport({ plugins: defaultFeatures() });
    const { a } = threeShapes(viewport);
    startPresentation(viewport);
    viewport.setSelection([a]);
    expect(viewport.getSelectedIds()).toEqual([a]);
    wrapperOf().focus();

    expect(press('Tab')).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('leaves Tab alone while the command palette is open', () => {
    const viewport = createViewport({ plugins: defaultFeatures() });
    const { a } = threeShapes(viewport);
    viewport.setSelection([a]);
    viewport.palette.open();
    wrapperOf().focus();
    expect(viewport.palette.isOpen()).toBe(true);

    expect(press('Tab')).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('cycles from runAction without board focus but not from a keyboard source', () => {
    const viewport = createViewport();
    const { a, b, c } = threeShapes(viewport);
    viewport.setSelection([a]);
    expect(document.activeElement).toBe(document.body);

    expect(viewport.runAction('select.cycle')).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([b]);
    expect(viewport.actions.run('select.cycle', { source: 'keyboard' })).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([b]);
    expect(viewport.runAction('select.cycle')).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([c]);
  });

  it('jumps the camera by the least distance under reduced motion', () => {
    const viewport = createViewport({ motion: 'reduced' });
    const a = addShape(viewport, 0, 100);
    addShape(viewport, 900, 100);
    wrapperOf().focus();
    viewport.setSelection([a]);
    const x = viewport.camera.position.x;

    press('Tab');
    expect(viewport.camera.position.x).toBeCloseTo(x - 174);
  });

  it('animates the camera under full motion', () => {
    const viewport = createViewport({ motion: 'full' });
    const a = addShape(viewport, 0, 100);
    addShape(viewport, 900, 100);
    wrapperOf().focus();
    viewport.setSelection([a]);
    const x = viewport.camera.position.x;

    press('Tab');
    expect(viewport.camera.position.x).toBe(x);
    vi.advanceTimersByTime(1000);
    expect(viewport.camera.position.x).toBeCloseTo(x - 174);
  });
});

describe('Enter', () => {
  // A disabled selection.edit-text already prevents Enter, so only the board state is checked.
  function expectEnterIgnored(viewport: Viewport): void {
    const tool = viewport.toolManager.activeTool?.name;
    const { x, y } = viewport.camera.position;
    press('Enter');
    expect(viewport.getSelectedIds()).toEqual([]);
    expect(viewport.toolManager.activeTool?.name).toBe(tool);
    expect(viewport.camera.position).toEqual({ x, y });
  }

  function offAndOnScreen(viewport: Viewport): { off: string; p: string; q: string } {
    const q = addShape(viewport, 300, 100);
    const p = addShape(viewport, 100, 100);
    const off = addShape(viewport, -500, -500);
    return { off, p, q };
  }

  it('selects the first in-view element in reading order', () => {
    const viewport = createViewport();
    const { p } = offAndOnScreen(viewport);
    wrapperOf().focus();

    expect(press('Enter')).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([p]);
  });

  it('selects the first element on the board when none is in view', () => {
    const viewport = createViewport();
    addShape(viewport, -300, -500);
    const first = addShape(viewport, -500, -500);
    wrapperOf().focus();

    expect(press('Enter')).toBe(true);
    expect(viewport.getSelectedIds()).toEqual([first]);
  });

  it('does nothing on an empty board', () => {
    const viewport = createViewport();
    wrapperOf().focus();

    expectEnterIgnored(viewport);
  });

  it('switches to select from another tool', () => {
    const viewport = createViewport();
    const { p } = offAndOnScreen(viewport);
    viewport.setTool('pencil');
    wrapperOf().focus();

    expect(press('Enter')).toBe(true);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    expect(viewport.getSelectedIds()).toEqual([p]);
  });

  it('still runs selection.edit-text on a selected note', () => {
    const viewport = createViewport();
    const note = createNote({
      position: { x: 100, y: 100 },
      layerId: viewport.layerManager.activeLayerId,
    });
    viewport.store.add(note);
    const runs: string[] = [];
    featureHostOf(viewport).actions.onRun((run) => runs.push(run.id));
    wrapperOf().focus();
    viewport.setSelection([note.id]);

    expect(press('Enter')).toBe(true);
    expect(runs).toEqual(['selection.edit-text']);
    expect(viewport.getSelectedIds()).toEqual([note.id]);
  });

  it('ignores Enter with a modifier', () => {
    const viewport = createViewport();
    offAndOnScreen(viewport);
    wrapperOf().focus();

    expect(press('Enter', { ctrlKey: true })).toBe(false);
    expect(viewport.getSelectedIds()).toEqual([]);
  });

  it('stands aside during a presentation', () => {
    const viewport = createViewport({ plugins: defaultFeatures() });
    offAndOnScreen(viewport);
    startPresentation(viewport);
    wrapperOf().focus();

    expectEnterIgnored(viewport);
  });

  it('stands aside while the command palette is open', () => {
    const viewport = createViewport({ plugins: defaultFeatures() });
    offAndOnScreen(viewport);
    viewport.palette.open();
    wrapperOf().focus();
    expect(viewport.palette.isOpen()).toBe(true);

    expectEnterIgnored(viewport);
  });

  it('stays out of the way on a board that disabled select.cycle', () => {
    const viewport = createViewport();
    offAndOnScreen(viewport);
    viewport.shortcuts.disable('select.cycle');
    viewport.shortcuts.disable('select.cycle-reverse');
    viewport.setTool('pencil');
    wrapperOf().focus();

    expectEnterIgnored(viewport);
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
  });

  it('stays out of the way when select.cycle has no bindings entry', () => {
    const viewport = createViewport();
    offAndOnScreen(viewport);
    const shortcuts = viewport.shortcuts;
    if (!(shortcuts instanceof ShortcutMap)) throw new Error('expected a ShortcutMap');
    shortcuts.clearDefault('select.cycle');
    expect(shortcuts.getBindings()['select.cycle']).toBeUndefined();
    wrapperOf().focus();

    expectEnterIgnored(viewport);
  });
});

describe('context menu key', () => {
  const menu = () => document.querySelector<HTMLElement>('.fieldnotes-context-menu');

  function selectedShape(viewport: Viewport): string {
    const shape = createShape({
      position: { x: 100, y: 100 },
      size: { w: 100, h: 50 },
      layerId: viewport.layerManager.activeLayerId,
    });
    viewport.store.add(shape);
    viewport.setSelection([shape.id]);
    return shape.id;
  }

  function focusedBoard(options?: ViewportOptions): Viewport {
    const viewport = createViewport(options);
    vi.spyOn(viewport, 'getCanvasSize').mockReturnValue({ w: 800, h: 600 });
    wrapperOf().getBoundingClientRect = () => new DOMRect(10, 20, 800, 600);
    wrapperOf().focus();
    return viewport;
  }

  it.each([
    ['Shift+F10', 'F10', { shiftKey: true }],
    ['the ContextMenu key', 'ContextMenu', {}],
  ])('%s opens a focused menu at the selection centre', (_name, key, init) => {
    const viewport = focusedBoard();
    const id = selectedShape(viewport);

    expect(press(key, init)).toBe(true);
    expect(menu()?.style.left).toBe('160px');
    expect(menu()?.style.top).toBe('145px');
    expect(viewport.getSelectedIds()).toEqual([id]);
    expect(document.activeElement).toBe(menu()?.querySelector('button:not(:disabled)'));
  });

  it('opens at the view centre with nothing selected', () => {
    const viewport = focusedBoard();
    selectedShape(viewport);
    expect(viewport.runAction('edit.copy')).toBe(true);
    viewport.setSelection([]);

    expect(press('F10', { shiftKey: true })).toBe(true);
    expect(menu()?.style.left).toBe('410px');
    expect(menu()?.style.top).toBe('320px');
    expect(viewport.getSelectedIds()).toEqual([]);
  });

  it('is not prevented when the board has no context menu', () => {
    const viewport = focusedBoard({ contextMenu: false });
    selectedShape(viewport);

    expect(press('F10', { shiftKey: true })).toBe(false);
    expect(viewport.openContextMenu({ x: 0, y: 0 })).toBe(false);
  });

  it('is not prevented when the menu would be empty', () => {
    focusedBoard();

    expect(press('F10', { shiftKey: true })).toBe(false);
    expect(menu()).toBeNull();
  });

  it('is not handled with the pencil active', () => {
    const viewport = focusedBoard();
    selectedShape(viewport);
    // Paste keeps the menu non-empty whatever the tool or selection.
    expect(viewport.runAction('edit.copy')).toBe(true);
    viewport.setTool('pencil');

    expect(press('F10', { shiftKey: true })).toBe(false);
    expect(menu()).toBeNull();
  });

  it('is not handled during a presentation', () => {
    const viewport = focusedBoard({ plugins: defaultFeatures() });
    selectedShape(viewport);
    // Paste keeps the menu non-empty whatever the tool or selection.
    expect(viewport.runAction('edit.copy')).toBe(true);
    startPresentation(viewport);
    wrapperOf().focus();

    expect(press('F10', { shiftKey: true })).toBe(false);
    expect(menu()).toBeNull();
  });

  it('is not handled while the command palette is open', () => {
    const viewport = focusedBoard({ plugins: defaultFeatures() });
    selectedShape(viewport);
    viewport.palette.open();
    wrapperOf().focus();

    expect(press('F10', { shiftKey: true })).toBe(false);
    expect(menu()).toBeNull();
  });

  describe('keys inside the menu never reach window shortcuts', () => {
    function openFromKeyboard(): { viewport: Viewport; id: string } {
      const viewport = focusedBoard({ shortcuts: { scope: 'window' } });
      const id = selectedShape(viewport);
      expect(press('F10', { shiftKey: true })).toBe(true);
      return { viewport, id };
    }

    it('Escape closes the menu, keeps the selection and refocuses the board', () => {
      const { viewport, id } = openFromKeyboard();
      press('Escape');
      expect(menu()).toBeNull();
      expect(viewport.getSelectedIds()).toEqual([id]);
      expect(document.activeElement).toBe(wrapperOf());
    });

    it('Tab keeps the selection', () => {
      const { viewport, id } = openFromKeyboard();
      addShape(viewport, 300, 300);
      press('Tab');
      expect(menu()).toBeNull();
      expect(viewport.getSelectedIds()).toEqual([id]);
    });

    it('ArrowDown does not nudge the shape', () => {
      const { viewport, id } = openFromKeyboard();
      press('ArrowDown');
      expect(viewport.store.getById(id)?.position).toEqual({ x: 100, y: 100 });
    });
  });
});
