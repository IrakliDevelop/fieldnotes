import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildElements, getElementsBoundingBox } from '@fieldnotes/core';
import type { LibraryItem, Viewport } from '@fieldnotes/core';
import { createLibraryPanel } from './library-panel';
import type { LibraryPanelOptions } from './library-panel';
import { createViewport, destroyViewports } from './test-utils/create-viewport';

let viewport: Viewport;
let wrapper: HTMLElement;
let under: Element | null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  viewport = createViewport();
  const parent = viewport.domLayer.parentElement;
  if (!parent) throw new Error('no wrapper');
  wrapper = parent;
  // The wrapper sits at (10, 20); a 400 × 300 canvas at zoom 2 shows world (50, 25) to (250, 175).
  vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: 10, y: 20, width: 400, height: 300 }),
  );
  const canvas = wrapper.querySelector('canvas');
  if (!canvas) throw new Error('no canvas');
  Object.defineProperty(canvas, 'clientWidth', { value: 400 });
  Object.defineProperty(canvas, 'clientHeight', { value: 300 });
  viewport.camera.setZoom(2);
  viewport.camera.moveTo(-100, -50);
  under = wrapper;
  Object.defineProperty(document, 'elementFromPoint', {
    value: vi.fn(() => under),
    configurable: true,
  });
});

afterEach(() => {
  destroyViewports();
  Reflect.deleteProperty(document, 'elementFromPoint');
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

// Two shapes 120 × 20 together, so the inserted box is easy to check by hand.
const pair = (): LibraryItem => ({
  id: 'pair',
  name: 'Pair',
  elements: buildElements([
    { type: 'shape', x: 0, y: 0, width: 40, height: 20 },
    { type: 'shape', x: 100, y: 0, width: 20, height: 20 },
  ]),
});

const mount = (options: Partial<LibraryPanelOptions> = {}) => {
  const panel = createLibraryPanel(viewport, {
    items: [pair()],
    onItemsChange: vi.fn(),
    ...options,
  });
  document.body.append(panel.element);
  return panel;
};
const item = (root: HTMLElement) => {
  const el = root.querySelector<HTMLButtonElement>('.fieldnotes-ui-library-item');
  if (!el) throw new Error('no item');
  el.setPointerCapture = vi.fn();
  return el;
};
const pointer = (target: Element, type: string, init: PointerEventInit = {}) =>
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      pointerType: 'mouse',
      ...init,
    }),
  );
// detail 0 is a keyboard click (Enter or Space).
const click = (target: Element, detail = 1) =>
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
const ghost = () => document.body.querySelector<HTMLImageElement>(':scope > img');
// A press at (300, 300) moved to (x, y), the pointer still down.
const drag = (target: Element, x: number, y: number, pointerType = 'mouse') => {
  pointer(target, 'pointerdown', { clientX: 300, clientY: 300, pointerType });
  pointer(target, 'pointermove', { clientX: x, clientY: y, pointerType });
};
const keydown = (target: Element, key: string) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('library drag', () => {
  it('shows a ghost past 4 px of mouse movement that follows the pointer', () => {
    const onDragStart = vi.fn();
    const panel = mount({ onDragStart });
    const button = item(panel.element);
    drag(button, 303, 300);
    expect(ghost()).toBeNull();
    pointer(button, 'pointermove', { clientX: 304, clientY: 300 });
    const img = ghost();
    expect(img?.style.position).toBe('fixed');
    expect(img?.style.pointerEvents).toBe('none');
    expect([img?.style.left, img?.style.top]).toEqual(['268px', '264px']);
    expect(panel.element.hasAttribute('data-dragging')).toBe(true);
    expect(button.setPointerCapture).toHaveBeenCalledWith(1);
    pointer(button, 'pointermove', { clientX: 100, clientY: 50 });
    expect([img?.style.left, img?.style.top]).toEqual(['64px', '14px']);
    expect(onDragStart).toHaveBeenCalledTimes(1);
  });

  it('drops onto the board centred on the world point, as one announced undo step, with no click', async () => {
    const announce = vi.spyOn(viewport, 'announce');
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    const panel = mount({ onDragStart, onDragEnd });
    const button = item(panel.element);
    // Client (110, 120) is screen (100, 100), world (100, 75).
    drag(button, 110, 120);
    pointer(button, 'pointerup', { clientX: 110, clientY: 120 });
    click(button);
    await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('Inserted Pair'));
    expect(document.elementFromPoint).toHaveBeenCalledWith(110, 120);
    const inserted = viewport.store.getAll();
    expect(getElementsBoundingBox(inserted)).toEqual({ x: 40, y: 65, w: 120, h: 20 });
    expect(ghost()).toBeNull();
    expect(panel.element.hasAttribute('data-dragging')).toBe(false);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(wrapper);
    await settle();
    expect(viewport.store.count).toBe(2);
    expect(announce).toHaveBeenCalledTimes(1);
    viewport.undo();
    expect(viewport.store.count).toBe(0);
    expect(viewport.history.canUndo).toBe(false);
  });

  it('swallows a late pointer click after a drag until the next pointerdown', async () => {
    const panel = mount();
    const button = item(panel.element);
    drag(button, 110, 120);
    pointer(button, 'pointerup', { clientX: 110, clientY: 120 });
    await vi.waitFor(() => expect(viewport.store.count).toBe(2));
    await settle();
    click(button);
    await settle();
    expect(viewport.store.count).toBe(2);
    pointer(button, 'pointerdown', { clientX: 300, clientY: 300 });
    pointer(button, 'pointerup', { clientX: 300, clientY: 300 });
    click(button);
    await vi.waitFor(() => expect(viewport.store.count).toBe(4));
    const second = viewport.store.getAll().slice(2);
    expect(getElementsBoundingBox(second)).toEqual({ x: 90, y: 90, w: 120, h: 20 });
  });

  it('lets an Enter click right after a drag insert at the visible centre', async () => {
    const panel = mount();
    const button = item(panel.element);
    drag(button, 110, 120);
    pointer(button, 'pointerup', { clientX: 110, clientY: 120 });
    click(button, 0);
    await vi.waitFor(() => expect(viewport.store.count).toBe(4));
  });

  it('treats a 3 px mouse move and release as a click at the visible centre', async () => {
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    const panel = mount({ onDragStart, onDragEnd });
    const button = item(panel.element);
    drag(button, 303, 300);
    pointer(button, 'pointerup', { clientX: 303, clientY: 300 });
    click(button);
    await vi.waitFor(() => expect(viewport.store.count).toBe(2));
    expect(getElementsBoundingBox(viewport.store.getAll())).toEqual({
      x: 90,
      y: 90,
      w: 120,
      h: 20,
    });
    expect(onDragStart).not.toHaveBeenCalled();
    expect(onDragEnd).not.toHaveBeenCalled();
  });

  it.each([
    [3, false],
    [4, true],
  ])('starts a pen drag after %i px: %s', (distance, started) => {
    const panel = mount();
    drag(item(panel.element), 300, 300 + distance, 'pen');
    expect(ghost() !== null).toBe(started);
  });

  it.each([
    ['over the ui chrome', () => wrapper.appendChild(document.createElement('div'))],
    ['outside the board', () => document.body],
  ])('inserts nothing for a drop %s and ends the drag', async (_, target) => {
    const chrome = target();
    if (chrome !== document.body) chrome.className = 'fieldnotes-ui';
    under = chrome;
    const insert = vi.spyOn(viewport, 'insertElements');
    const onDragEnd = vi.fn();
    const panel = mount({ onDragEnd });
    const button = item(panel.element);
    drag(button, 110, 120);
    expect(ghost()).not.toBeNull();
    pointer(button, 'pointerup', { clientX: 110, clientY: 120 });
    click(button);
    await settle();
    expect(insert).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
    expect(panel.element.hasAttribute('data-dragging')).toBe(false);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('keeps the dragged button through update() and renders after the drag ends', () => {
    const onItemsChange = vi.fn();
    const panel = mount({ onItemsChange });
    const button = item(panel.element);
    drag(button, 110, 120);
    panel.update({ items: [pair(), { ...pair(), name: 'Other' }], onItemsChange });
    expect(item(panel.element)).toBe(button);
    expect(button.isConnected).toBe(true);
    pointer(button, 'pointerup', { clientX: 110, clientY: 120 });
    const labels = [...panel.element.querySelectorAll('.fieldnotes-ui-library-item')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Pair', 'Other']);
  });

  it('keeps the thumbnail from starting a native image drag', () => {
    const panel = mount();
    expect(item(panel.element).querySelector('img')?.draggable).toBe(false);
  });

  describe('touch', () => {
    beforeEach(() => vi.useFakeTimers());

    it('starts only 300 ms after a still touch press', () => {
      const onDragStart = vi.fn();
      const panel = mount({ onDragStart });
      drag(item(panel.element), 304, 304, 'touch');
      vi.advanceTimersByTime(299);
      expect(ghost()).toBeNull();
      vi.advanceTimersByTime(1);
      expect(ghost()).not.toBeNull();
      expect(onDragStart).toHaveBeenCalledTimes(1);
    });

    it('never starts a touch that moved 10 px first, and inserts nothing', async () => {
      const insert = vi.spyOn(viewport, 'insertElements');
      const onDragStart = vi.fn();
      const panel = mount({ onDragStart });
      const button = item(panel.element);
      drag(button, 310, 300, 'touch');
      vi.advanceTimersByTime(300);
      pointer(button, 'pointerup', { clientX: 110, clientY: 120, pointerType: 'touch' });
      click(button);
      await vi.advanceTimersByTimeAsync(0);
      expect(ghost()).toBeNull();
      expect(onDragStart).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['mouse press', 'mouse', false, false],
    ['pen press', 'pen', false, true],
    ['touch press', 'touch', false, false],
    ['touch drag', 'touch', true, true],
  ])('prevents the grid touchmove during a %s: %s', (_, pointerType, started, prevented) => {
    vi.useFakeTimers();
    const panel = mount();
    const button = item(panel.element);
    pointer(button, 'pointerdown', { clientX: 300, clientY: 300, pointerType });
    if (started) vi.advanceTimersByTime(300);
    const move = new Event('touchmove', { bubbles: true, cancelable: true });
    button.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(prevented);
    pointer(button, 'pointerup', { clientX: 300, clientY: 300, pointerType });
    const after = new Event('touchmove', { bubbles: true, cancelable: true });
    button.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('prevents the context menu during a press only', () => {
    const panel = mount();
    const button = item(panel.element);
    const menu = () => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(menu()).toBe(false);
    pointer(button, 'pointerdown', { clientX: 300, clientY: 300, pointerType: 'touch' });
    expect(menu()).toBe(true);
    pointer(button, 'pointerup', { clientX: 300, clientY: 300, pointerType: 'touch' });
    expect(menu()).toBe(false);
  });

  it.each([
    ['Escape', (button: Element) => keydown(button, 'Escape')],
    ['pointercancel', (button: Element) => pointer(button, 'pointercancel')],
    ['lostpointercapture', (button: Element) => pointer(button, 'lostpointercapture')],
    [
      'a second pointer',
      () => pointer(document.body, 'pointerdown', { pointerId: 2, isPrimary: false }),
    ],
  ])('cancels a drag on %s, inserting nothing', async (_, cancel) => {
    const insert = vi.spyOn(viewport, 'insertElements');
    const onDragEnd = vi.fn();
    const panel = mount({ onDragEnd });
    const button = item(panel.element);
    drag(button, 110, 120);
    cancel(button);
    pointer(button, 'pointerup', { clientX: 110, clientY: 120 });
    click(button);
    await settle();
    expect(insert).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
    expect(panel.element.hasAttribute('data-dragging')).toBe(false);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('keeps the Escape that cancels a drag from reaching the board', () => {
    const panel = mount();
    drag(item(panel.element), 110, 120);
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.dispatchEvent(escape);
    window.removeEventListener('keydown', heard);
    expect(heard).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(true);
  });

  it('removes the ghost and every document listener when destroyed mid-drag', () => {
    const onDragEnd = vi.fn();
    const panel = mount({ onDragEnd });
    const button = item(panel.element);
    drag(button, 110, 120);
    panel.destroy();
    expect(ghost()).toBeNull();
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(escape);
    document.body.dispatchEvent(menu);
    pointer(document.body, 'pointerdown', { pointerId: 2, isPrimary: false });
    expect([escape.defaultPrevented, menu.defaultPrevented]).toEqual([false, false]);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('renders a stale grid after a cancelled press', () => {
    vi.useFakeTimers();
    const onItemsChange = vi.fn();
    const panel = mount({ onItemsChange });
    const button = item(panel.element);
    pointer(button, 'pointerdown', { clientX: 300, clientY: 300 });
    panel.update({ items: [pair(), { ...pair(), name: 'Other' }], onItemsChange });
    pointer(button, 'pointercancel');
    vi.advanceTimersByTime(0);
    expect(panel.element.querySelectorAll('.fieldnotes-ui-library-item')).toHaveLength(2);
  });

  it('keeps a stale grid while a new press starts before the deferred render', () => {
    vi.useFakeTimers();
    const onItemsChange = vi.fn();
    const panel = mount({ onItemsChange });
    const button = item(panel.element);
    pointer(button, 'pointerdown', { clientX: 300, clientY: 300 });
    panel.update({ items: [pair(), { ...pair(), name: 'Other' }], onItemsChange });
    pointer(button, 'pointercancel');
    pointer(button, 'pointerdown', { clientX: 300, clientY: 300 });
    vi.advanceTimersByTime(0);
    expect(button.isConnected).toBe(true);
    pointer(button, 'pointerup', { clientX: 300, clientY: 300 });
    vi.advanceTimersByTime(0);
    expect(panel.element.querySelectorAll('.fieldnotes-ui-library-item')).toHaveLength(2);
  });

  it.each(['Delete', 'click'])(
    'ignores a %s removal while a press holds back the new list',
    (how) => {
      const onItemsChange = vi.fn();
      const panel = mount({ onItemsChange });
      const button = item(panel.element);
      button.focus();
      pointer(button, 'pointerdown', { clientX: 300, clientY: 300 });
      // The held grid still shows Pair at index 0; the new list has Other there.
      panel.update({ items: [{ ...pair(), name: 'Other' }, pair()], onItemsChange });
      const reached: string[] = [];
      const listen = (event: KeyboardEvent) => reached.push(event.key);
      window.addEventListener('keydown', listen);
      onTestFinished(() => window.removeEventListener('keydown', listen));
      if (how === 'Delete') keydown(button, 'Delete');
      else {
        const remove = panel.element.querySelector('.fieldnotes-ui-library-remove');
        if (!remove) throw new Error('no remove button');
        click(remove);
      }
      expect(onItemsChange).not.toHaveBeenCalled();
      expect(reached).toEqual([]);
    },
  );

  it('lets a tap during a host update still insert, then renders', async () => {
    vi.useFakeTimers();
    const onItemsChange = vi.fn();
    const panel = mount({ onItemsChange });
    const button = item(panel.element);
    pointer(button, 'pointerdown', { clientX: 300, clientY: 300 });
    panel.update({ items: [pair(), { ...pair(), name: 'Other' }], onItemsChange });
    pointer(button, 'pointerup', { clientX: 300, clientY: 300 });
    expect(button.isConnected).toBe(true);
    click(button);
    await vi.advanceTimersByTimeAsync(0);
    expect(viewport.store.count).toBe(2);
    expect(panel.element.querySelectorAll('.fieldnotes-ui-library-item')).toHaveLength(2);
  });
});
