import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  buildElements,
  getElementsBoundingBox,
  LIBRARY_MIME_TYPE,
  parseLibrary,
  serializeLibrary,
} from '@fieldnotes/core';
import type { LibraryItem, SelectTool, Viewport } from '@fieldnotes/core';
import { createLibraryPanel } from './library-panel';
import { createThumbnails } from './library-thumbnails';
import type { LibraryPanelOptions } from './library-panel';
import { createViewport, destroyViewports } from './test-utils/create-viewport';
import { trackSubscriptions } from './test-utils/track-subscriptions';
import shapesLibrary from './test-fixtures/shapes.excalidrawlib?raw';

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

// The limits of core's parseLibrary; 'core parseLibrary limits' checks core still enforces them.
const MAX_ITEMS = 1000;
const MAX_ITEM_ELEMENTS = 2000;
const MAX_LIBRARY_CHARS = 16 * 1024 * 1024;
const dot = buildElements([{ type: 'shape', x: 0, y: 0, width: 1, height: 1 }]);
const dots = (count: number) =>
  buildElements(
    Array.from({ length: count }, (_, i) => ({ type: 'shape', x: i, y: 0, width: 1, height: 1 })),
  );
const many = (count: number, prefix: string): LibraryItem[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, elements: dot }));
const parses = (items: LibraryItem[]) => parseLibrary(serializeLibrary(items))?.length ?? null;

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
    // The grid must leave the key alone; jsdom never turns it into the browser's detail-0 click.
    const keydown = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    item.dispatchEvent(keydown);
    expect(keydown.defaultPrevented).toBe(false);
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
      onTestFinished(() => document.body.removeAttribute('dir'));
      const panel = mount({ items: four() });
      const from = button(panel.element, 'B');
      from.focus();
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      from.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(focusedIndex(panel.element)).toBe(to);
    });

    it('moves up and down by the measured column count', () => {
      const panel = mount({ items: [...four(), box('E')] });
      // Two columns: rows at 0, 0, 80, 80, 160. Each cell is the button's offsetParent, so rows
      // are measured on the cells.
      itemButtons(panel.element).forEach((b, i) =>
        Object.defineProperty(b.parentElement, 'offsetTop', { value: Math.floor(i / 2) * 80 }),
      );
      button(panel.element, 'B').focus();
      keydown(button(panel.element, 'B'), 'ArrowDown');
      expect(focusedIndex(panel.element)).toBe(3);
      keydown(button(panel.element, 'D'), 'ArrowUp');
      expect(focusedIndex(panel.element)).toBe(1);
    });

    it('keeps ArrowUp and ArrowDown in place when every item sits in one laid-out row', () => {
      const panel = mount({ items: four() });
      itemButtons(panel.element).forEach((b) => {
        Object.defineProperty(b.parentElement, 'offsetTop', { value: 0 });
        Object.defineProperty(b.parentElement, 'offsetHeight', { value: 72 });
      });
      button(panel.element, 'B').focus();
      keydown(button(panel.element, 'B'), 'ArrowDown');
      expect(focusedIndex(panel.element)).toBe(1);
      keydown(button(panel.element, 'B'), 'ArrowUp');
      expect(focusedIndex(panel.element)).toBe(1);
    });

    it.each([
      ['Alt', 'ArrowLeft', { altKey: true }],
      ['Ctrl', 'Backspace', { ctrlKey: true }],
      ['Meta', 'Delete', { metaKey: true }],
    ])('leaves %s+%s to the browser', (_, key, modifier) => {
      const onItemsChange = vi.fn();
      const panel = mount({ items: four(), onItemsChange });
      const item = button(panel.element, 'B');
      item.focus();
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...modifier,
      });
      item.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(onItemsChange).not.toHaveBeenCalled();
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

  describe('add, import and export', () => {
    const fileInput = (root: HTMLElement) => {
      const input = root.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error('no file input');
      return input;
    };
    const pick = (root: HTMLElement, file: File) => {
      const input = fileInput(root);
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change'));
    };
    const libraryFile = (items: LibraryItem[]) =>
      new File([serializeLibrary(items)], 'mine.fieldnoteslib', { type: LIBRARY_MIME_TYPE });
    const selectShape = () => {
      const id = viewport.addShape({ position: { x: 50, y: 70 }, size: { w: 30, h: 20 } });
      viewport.toolManager.getTool<SelectTool>('select')?.setSelection([id]);
      return id;
    };

    it('enables Add selection only with a selection and adds it at the origin', () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const existing = box('Box');
      const panel = mount({ items: [existing], onItemsChange });
      const add = button(panel.element, 'Add selection');
      expect(add.disabled).toBe(true);
      selectShape();
      expect(add.disabled).toBe(false);
      click(add);
      const [items] = onItemsChange.mock.calls[0] ?? [];
      expect(items).toHaveLength(2);
      expect(items[0]).toBe(existing);
      expect(getElementsBoundingBox(items[1].elements)).toEqual({ x: 0, y: 0, w: 30, h: 20 });
      expect(announce).toHaveBeenCalledWith('Added Item 2 to the library');
    });

    it('imports a Field Notes library file after the current items', async () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const existing = box('Box');
      const panel = mount({ items: [existing], onItemsChange });
      expect(fileInput(panel.element).accept).toBe(
        '.fieldnoteslib,.excalidrawlib,.json,application/json,application/vnd.fieldnotes.library+json',
      );
      pick(panel.element, libraryFile([pair('Pair')]));
      await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('Imported 1 item'));
      const [items] = onItemsChange.mock.calls[0] ?? [];
      expect(items.map((item: LibraryItem) => item.name)).toEqual(['Box', 'Pair']);
      expect(items[1].elements).toHaveLength(2);
    });

    it('imports an Excalidraw library and counts the skipped image', async () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const panel = mount({ onItemsChange });
      pick(panel.element, new File([shapesLibrary], 'shapes.excalidrawlib'));
      await vi.waitFor(() =>
        expect(announce).toHaveBeenCalledWith('Imported 1 item; 1 element skipped'),
      );
      const [items] = onItemsChange.mock.calls[0] ?? [];
      expect(items).toHaveLength(1);
      expect(items[0].name).toBe('Shapes');
      // Rectangle, diamond, its label and the arrow.
      expect(items[0].elements).toHaveLength(4);
    });

    it.each([
      ['junk JSON', () => new File(['{"type":"something"}'], 'junk.json')],
      ['text that is not JSON', () => new File(['not json'], 'notes.fieldnoteslib')],
      [
        'a file over 16 MiB',
        () => {
          const file = libraryFile([box()]);
          Object.defineProperty(file, 'size', { value: 16 * 1024 * 1024 + 1 });
          return file;
        },
      ],
    ])('refuses %s and changes nothing', async (_, make) => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const panel = mount({ items: [box()], onItemsChange });
      pick(panel.element, make());
      await vi.waitFor(() =>
        expect(announce).toHaveBeenCalledWith('This file is not a library Field Notes can read.'),
      );
      expect(onItemsChange).not.toHaveBeenCalled();
      expect(names(panel.element)).toEqual(['Item 1']);
    });

    it('refuses a file whose text cannot be read', async () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const panel = mount({ items: [box()], onItemsChange });
      const file = libraryFile([box()]);
      file.text = () => Promise.reject(new DOMException('gone', 'NotFoundError'));
      pick(panel.element, file);
      await vi.waitFor(() =>
        expect(announce).toHaveBeenCalledWith('This file is not a library Field Notes can read.'),
      );
      expect(onItemsChange).not.toHaveBeenCalled();
    });

    it('merges an import with the items the panel has when the text arrives', async () => {
      const onItemsChange = vi.fn();
      const panel = mount({ items: [box('Old')], onItemsChange });
      const file = libraryFile([pair('Pair')]);
      const text = await file.text();
      let arrive: ((value: string) => void) | undefined;
      file.text = () => new Promise((resolve) => (arrive = resolve));
      pick(panel.element, file);
      panel.update({ items: [box('A'), box('B')], onItemsChange });
      arrive?.(text);
      await vi.waitFor(() => expect(onItemsChange).toHaveBeenCalledTimes(1));
      const [items] = onItemsChange.mock.calls[0] ?? [];
      expect(items.map((item: LibraryItem) => item.name)).toEqual(['A', 'B', 'Pair']);
    });

    it('imports the same file twice, each time after the items it then has', async () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn((items: LibraryItem[]) => panel.update({ items, onItemsChange }));
      const panel = mount({ onItemsChange });
      const input = fileInput(panel.element);
      const cleared = vi.fn();
      Object.defineProperty(input, 'value', { get: () => '', set: cleared });
      const file = libraryFile([box('Box')]);
      pick(panel.element, file);
      await vi.waitFor(() => expect(names(panel.element)).toEqual(['Box']));
      expect(cleared).toHaveBeenCalledWith('');
      pick(panel.element, file);
      await vi.waitFor(() => expect(names(panel.element)).toEqual(['Box', 'Box']));
      expect(announce).toHaveBeenCalledTimes(2);
    });

    it('disables Export with no items and otherwise downloads a library file', async () => {
      let blob: Blob | undefined;
      const create = vi.fn((value: Blob) => {
        blob = value;
        return 'blob:library';
      });
      const revoke = vi.fn();
      Object.defineProperty(URL, 'createObjectURL', { value: create, configurable: true });
      Object.defineProperty(URL, 'revokeObjectURL', { value: revoke, configurable: true });
      onTestFinished(() => {
        Reflect.deleteProperty(URL, 'createObjectURL');
        Reflect.deleteProperty(URL, 'revokeObjectURL');
      });
      const downloads: { name: string; href: string }[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        downloads.push({ name: this.download, href: this.href });
      });
      const panel = mount();
      expect(button(panel.element, 'Export').disabled).toBe(true);
      panel.update({ items: [pair('Pair'), box()], onItemsChange: vi.fn() });
      const exportButton = button(panel.element, 'Export');
      expect(exportButton.disabled).toBe(false);
      click(exportButton);
      expect(downloads).toEqual([{ name: 'library.fieldnoteslib', href: 'blob:library' }]);
      expect(blob?.type).toBe('application/vnd.fieldnotes.library+json');
      expect(parseLibrary(await blob?.text())).toHaveLength(2);
      await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:library'));
    });

    it('imports only what fits under the item limit, so the saved list still parses', async () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const panel = mount({ items: many(600, 'old'), onItemsChange });
      pick(panel.element, libraryFile(many(600, 'new')));
      await vi.waitFor(() =>
        expect(announce).toHaveBeenCalledWith(
          'Imported 400 items; 200 items left out because the library is full',
        ),
      );
      const [items] = onItemsChange.mock.calls[0] ?? [];
      expect(parses(items)).toBe(1000);
      expect(items[599].id).toBe('old599');
      expect(items[600].id).toBe('new0');
      expect(items[999].id).toBe('new399');
    });

    it('refuses an import into a full library', async () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const panel = mount({ items: many(MAX_ITEMS, 'old'), onItemsChange });
      pick(panel.element, libraryFile([box('Box')]));
      await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('The library is full.'));
      expect(onItemsChange).not.toHaveBeenCalled();
    });

    it('refuses to add to a full library', () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const panel = mount({ items: many(MAX_ITEMS, 'old'), onItemsChange });
      selectShape();
      click(button(panel.element, 'Add selection'));
      expect(onItemsChange).not.toHaveBeenCalled();
      expect(announce).toHaveBeenCalledWith('The library is full.');
    });

    it('refuses to add a selection over the element limit', () => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      const panel = mount({ onItemsChange });
      const ids = Array.from({ length: MAX_ITEM_ELEMENTS + 1 }, (_, i) =>
        viewport.addShape({ position: { x: i, y: 0 }, size: { w: 1, h: 1 } }),
      );
      viewport.toolManager.getTool<SelectTool>('select')?.setSelection(ids);
      click(button(panel.element, 'Add selection'));
      expect(onItemsChange).not.toHaveBeenCalled();
      expect(announce).toHaveBeenCalledWith('The selection is too large to add to the library.');
    });

    it.each(['add', 'import'])('refuses to %s past the file size limit', async (action) => {
      const announce = vi.spyOn(viewport, 'announce');
      const onItemsChange = vi.fn();
      // Its name alone makes the saved text just under the limit.
      const big = { id: 'big', name: '', elements: dot };
      big.name = 'x'.repeat(MAX_LIBRARY_CHARS - serializeLibrary([big]).length - 10);
      expect(parses([big])).toBe(1);
      const panel = mount({ items: [big], onItemsChange });
      if (action === 'add') {
        selectShape();
        click(button(panel.element, 'Add selection'));
      } else {
        pick(panel.element, libraryFile([box('Box')]));
      }
      await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('The library is full.'));
      expect(onItemsChange).not.toHaveBeenCalled();
    });

    it('focuses Import after deleting the last item', () => {
      selectShape();
      const onItemsChange = vi.fn((items: LibraryItem[]) => panel.update({ items, onItemsChange }));
      const panel = mount({ items: [box('A')], onItemsChange });
      expect(button(panel.element, 'Add selection').disabled).toBe(false);
      button(panel.element, 'A').focus();
      keydown(button(panel.element, 'A'), 'Delete');
      expect(document.activeElement).toBe(button(panel.element, 'Import'));
    });
  });
});

describe('core parseLibrary limits', () => {
  it.each([
    ['MAX_ITEMS items', () => many(MAX_ITEMS, 'i'), MAX_ITEMS],
    ['MAX_ITEMS + 1 items', () => many(MAX_ITEMS + 1, 'i'), null],
    [
      'an item of MAX_ITEM_ELEMENTS elements',
      () => [{ id: 'a', elements: dots(MAX_ITEM_ELEMENTS) }],
      1,
    ],
    [
      'an item of MAX_ITEM_ELEMENTS + 1 elements',
      () => [{ id: 'a', elements: dots(MAX_ITEM_ELEMENTS + 1) }],
      null,
    ],
  ])('reads a file of %s as %s items', (_, make, expected) => {
    expect(parses(make())).toBe(expected);
  });

  it.each([
    [MAX_LIBRARY_CHARS, 1],
    [MAX_LIBRARY_CHARS + 1, null],
  ])('reads a file of %i characters as %s items', (length, expected) => {
    const text = serializeLibrary(many(1, 'i'));
    expect(parseLibrary(text.padEnd(length, ' '))?.length ?? null).toBe(expected);
  });
});
