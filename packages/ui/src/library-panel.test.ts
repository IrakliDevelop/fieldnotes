import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildElements, getElementsBoundingBox } from '@fieldnotes/core';
import type { LibraryItem, SelectTool, Viewport } from '@fieldnotes/core';
import { createLibraryPanel } from './library-panel';
import { createThumbnails } from './library-thumbnails';
import type { LibraryPanelOptions } from './library-panel';
import { createViewport, destroyViewports } from './test-utils/create-viewport';
import { trackSubscriptions } from './test-utils/track-subscriptions';

let viewport: Viewport;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  viewport = createViewport();
});

afterEach(() => {
  destroyViewports();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

// Two shapes 120 × 20 wide together, so the inserted box is easy to check by hand.
const pair = (name?: string): LibraryItem => ({
  id: 'pair',
  name,
  elements: buildElements([
    { type: 'shape', x: 0, y: 0, width: 40, height: 20 },
    { type: 'shape', x: 100, y: 0, width: 20, height: 20 },
  ]),
});
const box = (name?: string): LibraryItem => ({
  id: 'box',
  name,
  elements: buildElements([{ type: 'shape', x: 0, y: 0, width: 30, height: 30 }]),
});

const mount = (options: Partial<LibraryPanelOptions> = {}) => {
  const panel = createLibraryPanel(viewport, { items: [], onItemsChange: vi.fn(), ...options });
  document.body.append(panel.element);
  return panel;
};
const itemButtons = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>(
    '.fieldnotes-ui-library-grid li > button:first-child',
  ),
];
const names = (root: HTMLElement) => itemButtons(root).map((b) => b.getAttribute('aria-label'));
const button = (root: HTMLElement, label: string) => {
  const el = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!el) throw new Error(`no ${label} button`);
  return el;
};
const image = (root: HTMLElement) => {
  const img = root.querySelector('img');
  if (!img) throw new Error('no thumbnail');
  return img;
};
const keydown = (target: Element, key: string) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const focusedIndex = (root: HTMLElement) =>
  itemButtons(root).findIndex((b) => b === document.activeElement);
const click = (target: Element, detail = 1) =>
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
// A 400 × 300 canvas at zoom 2, panned so the visible world rect is (50, 25) to (250, 175).
const sizeBoard = () => {
  const canvas = viewport.domLayer.parentElement?.querySelector('canvas');
  if (!canvas) throw new Error('no canvas');
  Object.defineProperty(canvas, 'clientWidth', { value: 400 });
  Object.defineProperty(canvas, 'clientHeight', { value: 300 });
  viewport.camera.setZoom(2);
  viewport.camera.moveTo(-100, -50);
};

describe('createLibraryPanel', () => {
  it('shows one button per item, named by its name or its position', () => {
    const panel = mount({ items: [pair('Pair'), box(), box('Box')] });
    expect(names(panel.element)).toEqual(['Pair', 'Item 2', 'Box']);
    expect(itemButtons(panel.element).map((b) => b.tabIndex)).toEqual([0, -1, -1]);
    expect(panel.element.querySelector('ul')?.getAttribute('aria-label')).toBe('Library items');
    expect(panel.element.querySelector('.fieldnotes-ui-library-empty')).toBeNull();
  });

  it('shows the empty message instead of a grid for no items', () => {
    const panel = mount();
    expect(panel.element.querySelector('ul')).toBeNull();
    expect(panel.element.querySelector('p')?.textContent).toBe(
      'Select something and add it here, or import a library file.',
    );
  });

  it('inserts a clicked item at the visible centre, selected, as one undo step', async () => {
    sizeBoard();
    const announce = vi.spyOn(viewport, 'announce');
    const panel = mount({ items: [pair('Pair')] });
    click(button(panel.element, 'Pair'));
    await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('Inserted Pair'));
    const inserted = viewport.store.getAll();
    expect(inserted).toHaveLength(2);
    expect(getElementsBoundingBox(inserted)).toEqual({ x: 90, y: 90, w: 120, h: 20 });
    expect(viewport.getSelectedIds().sort()).toEqual(inserted.map((el) => el.id).sort());
    viewport.undo();
    expect(viewport.store.count).toBe(0);
    expect(viewport.history.canUndo).toBe(false);
  });

  it.each(['Enter', ' '])('inserts on %j through the button click', async (key) => {
    const announce = vi.spyOn(viewport, 'announce');
    const panel = mount({ items: [box()] });
    const item = button(panel.element, 'Item 1');
    item.focus();
    // jsdom does not turn Enter or Space into a click; the browser does, with detail 0.
    item.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    click(item, 0);
    await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('Inserted Item 1'));
    expect(viewport.store.count).toBe(1);
  });

  it('removes an item through onItemsChange and announces it', () => {
    const announce = vi.spyOn(viewport, 'announce');
    const onItemsChange = vi.fn();
    const items = [pair('Pair'), box('Box'), box()];
    const panel = mount({ items, onItemsChange });
    click(button(panel.element, 'Remove Box'));
    expect(onItemsChange).toHaveBeenCalledWith([items[0], items[2]]);
    expect(announce).toHaveBeenCalledWith('Removed Box');
    expect(button(panel.element, 'Remove Box').tabIndex).toBe(-1);
    expect(viewport.store.count).toBe(0);
  });

  it('re-renders new items and strings on update, and keeps items on update()', () => {
    const onItemsChange = vi.fn();
    const panel = mount({ items: [box()], onItemsChange });
    panel.update({
      items: [box(), pair()],
      onItemsChange,
      strings: { libraryItem: 'Objet {n}', libraryPanel: 'Bibliothèque' },
    });
    expect(names(panel.element)).toEqual(['Objet 1', 'Objet 2']);
    expect(panel.element.getAttribute('aria-label')).toBe('Bibliothèque');
    panel.update();
    expect(names(panel.element)).toEqual(['Item 1', 'Item 2']);
    expect(panel.element.getAttribute('aria-label')).toBe('Library');
    click(button(panel.element, 'Remove Item 1'));
    expect(onItemsChange).toHaveBeenCalledTimes(1);
  });

  it('redraws thumbnails on a theme change', async () => {
    const panel = mount({ items: [box()] });
    const img = image(panel.element);
    expect(img.alt).toBe('');
    await vi.waitFor(() => expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/));
    const light = img.getAttribute('src');
    viewport.setTheme('dark');
    await vi.waitFor(() => expect(img.getAttribute('src')).not.toBe(light));
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
  });

  it('draws a thumbnail only once its row scrolls into view', async () => {
    let reveal: ((target: Element) => void) | undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
          reveal = (target) => callback([{ target, isIntersecting: true }]);
        }
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    const item = box();
    const panel = mount({ items: [item] });
    const img = image(panel.element);
    // A draw started at mount would have finished before this later one.
    await createThumbnails(viewport).get(item);
    await Promise.resolve();
    expect(img.hasAttribute('src')).toBe(false);
    reveal?.(img);
    await vi.waitFor(() => expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/));
  });

  it('does not announce an insert that resolves after destroy', async () => {
    const announce = vi.spyOn(viewport, 'announce');
    const insert = vi.spyOn(viewport, 'insertElements');
    const panel = mount({ items: [box()] });
    click(button(panel.element, 'Item 1'));
    panel.destroy();
    await insert.mock.results[0]?.value;
    await Promise.resolve();
    expect(viewport.store.count).toBe(1);
    expect(announce).not.toHaveBeenCalled();
  });

  it('removes every subscription and listener on destroy', () => {
    const tracker = trackSubscriptions(viewport);
    const panel = mount({ items: [box()] });
    expect(tracker.open()).toBeGreaterThan(0);
    panel.destroy();
    panel.destroy();
    expect(panel.element.isConnected).toBe(false);
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
    panel.update({ items: [box(), box()], onItemsChange: vi.fn() });
  });

  it('cleans up when the viewport is destroyed first', () => {
    const tracker = trackSubscriptions(viewport);
    const panel = mount();
    viewport.destroy();
    expect(panel.element.isConnected).toBe(false);
    expect(tracker.open()).toBe(0);
    panel.destroy();
  });

  describe('keyboard', () => {
    const four = () => [box('A'), box('B'), box('C'), box('D')];

    it('makes the grid one tab stop that remembers the last focused item across renders', () => {
      const items = four();
      const panel = mount({ items });
      const tabIndexes = () => itemButtons(panel.element).map((b) => b.tabIndex);
      expect(tabIndexes()).toEqual([0, -1, -1, -1]);
      button(panel.element, 'C').focus();
      expect(tabIndexes()).toEqual([-1, -1, 0, -1]);
      panel.update({ items, onItemsChange: vi.fn() });
      expect(tabIndexes()).toEqual([-1, -1, 0, -1]);
      expect(document.activeElement).toBe(button(panel.element, 'C'));
    });

    it.each([
      ['ltr', 'ArrowRight', 2],
      ['ltr', 'ArrowLeft', 0],
      ['rtl', 'ArrowRight', 0],
      ['rtl', 'ArrowLeft', 2],
      ['ltr', 'ArrowDown', 2],
      ['ltr', 'ArrowUp', 0],
      ['ltr', 'Home', 0],
      ['ltr', 'End', 3],
    ])('in %s moves %s from the second item to item %i', (dir, key, to) => {
      document.body.dir = dir;
      const panel = mount({ items: four() });
      const from = button(panel.element, 'B');
      from.focus();
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      from.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(focusedIndex(panel.element)).toBe(to);
      document.body.removeAttribute('dir');
    });

    it('moves up and down by the measured column count', () => {
      const panel = mount({ items: [...four(), box('E')] });
      // Two columns: rows at 0, 0, 80, 80, 160.
      itemButtons(panel.element).forEach((b, i) =>
        Object.defineProperty(b, 'offsetTop', { value: Math.floor(i / 2) * 80 }),
      );
      button(panel.element, 'B').focus();
      keydown(button(panel.element, 'B'), 'ArrowDown');
      expect(focusedIndex(panel.element)).toBe(3);
      keydown(button(panel.element, 'D'), 'ArrowUp');
      expect(focusedIndex(panel.element)).toBe(1);
    });

    it.each(['Delete', 'Backspace'])(
      'removes the focused item on %s and focuses the item now at its index',
      (key) => {
        const announce = vi.spyOn(viewport, 'announce');
        const onItemsChange = vi.fn((items: LibraryItem[]) =>
          panel.update({ items, onItemsChange }),
        );
        const items = four();
        const panel = mount({ items, onItemsChange });
        button(panel.element, 'B').focus();
        keydown(button(panel.element, 'B'), key);
        expect(onItemsChange).toHaveBeenCalledWith([items[0], items[2], items[3]]);
        expect(announce).toHaveBeenCalledWith('Removed B');
        expect(document.activeElement).toBe(button(panel.element, 'C'));
      },
    );

    it('focuses the previous item after deleting the last one', () => {
      const onItemsChange = vi.fn((items: LibraryItem[]) => panel.update({ items, onItemsChange }));
      const panel = mount({ items: four(), onItemsChange });
      button(panel.element, 'D').focus();
      keydown(button(panel.element, 'D'), 'Delete');
      expect(names(panel.element)).toEqual(['A', 'B', 'C']);
      expect(document.activeElement).toBe(button(panel.element, 'C'));
    });

    it('leaves the board selection alone and keeps handled keys from the window', () => {
      const id = viewport.addShape({ position: { x: 0, y: 0 } });
      viewport.toolManager.getTool<SelectTool>('select')?.setSelection([id]);
      const reached: string[] = [];
      const listen = (event: KeyboardEvent) => reached.push(event.key);
      window.addEventListener('keydown', listen);
      onTestFinished(() => window.removeEventListener('keydown', listen));
      const panel = mount({ items: four() });
      const item = button(panel.element, 'B');
      item.focus();
      for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'Delete', 'Backspace']) {
        keydown(item, key);
      }
      expect(viewport.store.count).toBe(1);
      expect(viewport.getSelectedIds()).toEqual([id]);
      expect(reached).toEqual([]);
    });
  });
});
