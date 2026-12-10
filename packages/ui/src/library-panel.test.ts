import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildElements, getElementsBoundingBox } from '@fieldnotes/core';
import type { LibraryItem, Viewport } from '@fieldnotes/core';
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
    expect(itemButtons(panel.element).map((b) => b.tabIndex)).toEqual([0, 0, 0]);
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
});
