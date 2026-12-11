import { afterEach, describe, expect, it, vi } from 'vitest';
import { ElementRegistry, createShape, getDefaultElementRegistry } from '@fieldnotes/core';
import type { ExtensionElementEnvelope, LibraryItem } from '@fieldnotes/core';
import { createLocalLibrary } from './local-library';

const KEY = 'test-library';

const box: LibraryItem = {
  id: 'box',
  name: 'Box',
  elements: [
    {
      ...createShape({ shape: 'rectangle', position: { x: 0, y: 0 }, size: { w: 40, h: 20 } }),
      index: 'a0',
    },
  ],
};

const token: ExtensionElementEnvelope = {
  id: 'token-1',
  type: 'extension',
  extensionType: 'test:token',
  position: { x: 0, y: 0 },
  index: 'a0',
  version: 1,
  locked: false,
  layerId: 'default',
  data: {},
};

function tokenRegistry(): ElementRegistry {
  const registry = new ElementRegistry(getDefaultElementRegistry());
  registry.register({
    type: 'test:token',
    legacyTypes: [],
    decodeLegacy: () => token,
    validateData: () => true,
    unwrap: (el) => el,
    wrap: (el) => el,
    bounds: () => null,
  });
  return registry;
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('createLocalLibrary', () => {
  it('a fresh library on the same key reads back what set wrote', () => {
    createLocalLibrary(KEY).set([box]);
    const items = createLocalLibrary(KEY).items;
    expect(items.map((item) => [item.id, item.name, item.elements.length])).toEqual([
      ['box', 'Box', 1],
    ]);
    expect(items[0]?.elements[0]?.type).toBe('shape');
  });

  it('reads back a list at the 1,000-item limit', () => {
    createLocalLibrary(KEY).set(Array.from({ length: 1000 }, (_, i) => ({ ...box, id: `b${i}` })));
    expect(createLocalLibrary(KEY).items).toHaveLength(1000);
  });

  it('starts from the seed while the key was never written', () => {
    expect(createLocalLibrary(KEY, { seed: [box] }).items).toEqual([box]);
  });

  it('ignores the seed once an empty list was saved', () => {
    createLocalLibrary(KEY).set([]);
    expect(createLocalLibrary(KEY, { seed: [box] }).items).toEqual([]);
  });

  it('gives an empty list for junk in the key', () => {
    localStorage.setItem(KEY, '{not a library');
    expect(createLocalLibrary(KEY, { seed: [box] }).items).toEqual([]);
  });

  it('keeps registered extension elements on reload only with the registry', () => {
    createLocalLibrary(KEY).set([{ id: 'tok', elements: [token] }]);
    expect(createLocalLibrary(KEY, { registry: tokenRegistry() }).items).toHaveLength(1);
    expect(createLocalLibrary(KEY).items).toEqual([]);
  });

  it('uses fieldnotes-library as the default key', () => {
    createLocalLibrary().set([box]);
    expect(localStorage.getItem('fieldnotes-library')).toContain('"box"');
  });

  it('items is a fresh copy of the list set was given', () => {
    const library = createLocalLibrary(KEY);
    const list = [box];
    library.set(list);
    list.push(box);
    expect(library.items).toEqual([box]);
  });

  it('notifies subscribers with the new list until they unsubscribe', () => {
    const library = createLocalLibrary(KEY);
    const seen: (readonly LibraryItem[])[] = [];
    const unsubscribe = library.subscribe((items) => seen.push(items));
    library.set([box]);
    unsubscribe();
    library.set([]);
    expect(seen).toEqual([[box]]);
  });

  it('keeps the list in memory and notifies when setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const library = createLocalLibrary(KEY);
    const listener = vi.fn();
    library.subscribe(listener);
    library.set([box]);
    expect(library.items).toEqual([box]);
    expect(listener).toHaveBeenCalledWith([box]);
  });

  it('keeps the list in memory and notifies when localStorage access throws', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const library = createLocalLibrary(KEY, { seed: [box] });
    expect(library.items).toEqual([box]);
    const listener = vi.fn();
    library.subscribe(listener);
    library.set([]);
    expect(library.items).toEqual([]);
    expect(listener).toHaveBeenCalledWith([]);
  });
});
