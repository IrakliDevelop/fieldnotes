import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CANVAS_STATE_VERSION,
  ElementRegistry,
  FIELDNOTES_LIBRARY_TYPE,
  createImage,
  createShape,
  getDefaultElementRegistry,
} from '@fieldnotes/core';
import type { ExtensionElementEnvelope, LibraryItem } from '@fieldnotes/core';
import { createLocalLibrary } from './local-library';
import type { LocalLibrary } from './local-library';

const KEY = 'test-library';
const SLOT = 'test-library:unreadable';

function item(id: string, name?: string): LibraryItem {
  const shape = createShape({ shape: 'rectangle', position: { x: 0, y: 0 }, size: { w: 4, h: 2 } });
  return { id, ...(name !== undefined && { name }), elements: [{ ...shape, index: 'a0' }] };
}

const ids = (list: readonly { id: string }[]): string[] => list.map((entry) => entry.id);

function storedIds(): string[] {
  const text = localStorage.getItem(KEY);
  if (text === null) return [];
  const { items } = JSON.parse(text) as { items: { id: string }[] };
  return ids(items);
}

const quotaFull = (): never => {
  throw new DOMException('full', 'QuotaExceededError');
};

const denied = (): never => {
  throw new DOMException('denied', 'SecurityError');
};

function fireStorage(key: string | null = KEY): void {
  window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
}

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
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(quotaFull);
    const library = createLocalLibrary(KEY);
    const listener = vi.fn();
    library.subscribe(listener);
    library.set([box]);
    expect(library.items).toEqual([box]);
    expect(listener).toHaveBeenCalledWith([box]);
  });

  it('keeps the list in memory and notifies when localStorage access throws', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(denied);
    const library = createLocalLibrary(KEY, { seed: [box] });
    expect(library.items).toEqual([box]);
    const listener = vi.fn();
    library.subscribe(listener);
    library.set([]);
    expect(library.items).toEqual([]);
    expect(listener).toHaveBeenCalledWith([]);
  });

  describe.each([
    ['version', { version: 2, stateVersion: 1 }],
    ['stateVersion', { version: 1, stateVersion: CANVAS_STATE_VERSION + 1 }],
  ])('a library with a newer %s', (_, versions) => {
    it('is never overwritten, keeps the new list in memory and reports newer-version', () => {
      const text = JSON.stringify({ type: FIELDNOTES_LIBRARY_TYPE, ...versions, items: [] });
      localStorage.setItem(KEY, text);
      const onError = vi.fn();
      const library = createLocalLibrary(KEY, { onError });
      library.set([box]);
      expect(localStorage.getItem(KEY)).toBe(text);
      expect(library.items).toEqual([box]);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(expect.any(Error), 'newer-version');
    });
  });

  it('reports corrupt text at once, backs it up before the first write and not again', () => {
    localStorage.setItem(KEY, '{not a library');
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { onError });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'unreadable');
    library.set([box]);
    expect(localStorage.getItem(SLOT)).toBe('{not a library');
    expect(storedIds()).toEqual(['box']);
    library.set([box, item('two')]);
    expect(localStorage.getItem(SLOT)).toBe('{not a library');
    expect(storedIds()).toEqual(['box', 'two']);
  });

  it('does not write over corrupt text when the backup slot holds another text', () => {
    localStorage.setItem(KEY, '{not a library');
    localStorage.setItem(SLOT, 'older junk');
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { onError });
    library.set([box]);
    expect(localStorage.getItem(KEY)).toBe('{not a library');
    expect(localStorage.getItem(SLOT)).toBe('older junk');
    expect(library.items).toEqual([box]);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'write-failed');
  });

  it('backs up a library whose extension items were dropped for want of a registry', () => {
    createLocalLibrary(KEY).set([box, { id: 'tok', elements: [token] }]);
    const full = localStorage.getItem(KEY);
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { onError });
    expect(ids(library.items)).toEqual(['box']);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'unreadable');
    library.set([]);
    expect(localStorage.getItem(SLOT)).toBe(full);
  });

  it('merges the stored list into a set after a failed first read, without the seed', () => {
    createLocalLibrary(KEY).set([item('stored')]);
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(denied);
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { seed: [item('seed')], onError });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'read-failed');
    library.set([...library.items, item('mine')]);
    getItem.mockRestore();
    expect(storedIds()).toEqual(['mine', 'stored']);
  });

  it('writes nothing while getItem keeps throwing', () => {
    createLocalLibrary(KEY).set([item('stored')]);
    const text = localStorage.getItem(KEY);
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
    const library = createLocalLibrary(KEY);
    library.set([item('mine')]);
    getItem.mockRestore();
    expect(localStorage.getItem(KEY)).toBe(text);
    expect(ids(library.items)).toEqual(['mine']);
  });

  it('keeps both tabs additions without a storage event', () => {
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    a.set([item('a')]);
    b.set([item('b')]);
    expect(storedIds()).toEqual(['b', 'a']);
    expect(ids(b.items)).toEqual(['b', 'a']);
  });

  it('keeps an item another tab removed gone when this tab adds one', () => {
    createLocalLibrary(KEY).set([item('x')]);
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    a.set([]);
    b.set([...b.items, item('y')]);
    expect(storedIds()).toEqual(['y']);
  });

  it('gives subscribers the merged list on a storage event', () => {
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    const seen: string[][] = [];
    b.subscribe((items) => seen.push(ids(items)));
    a.set([item('a')]);
    fireStorage();
    expect(seen).toEqual([['a']]);
    expect(ids(b.items)).toEqual(['a']);
  });

  it('stops listening for storage events after the last unsubscribe', () => {
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    b.subscribe(() => undefined)();
    a.set([item('a')]);
    fireStorage();
    expect(b.items).toEqual([]);
  });

  it('keeps a list that does not fit in memory, reports it and stores it on a later set', () => {
    createLocalLibrary(KEY).set([item('old')]);
    const text = localStorage.getItem(KEY);
    const library = createLocalLibrary(KEY);
    const onError = vi.fn();
    const full = createLocalLibrary(KEY, { onError });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(quotaFull);
    full.set([...full.items, item('new')]);
    expect(localStorage.getItem(KEY)).toBe(text);
    expect(ids(full.items)).toEqual(['old', 'new']);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'write-failed');
    full.set(full.items);
    expect(storedIds()).toEqual(['old', 'new']);
    expect(ids(library.items)).toEqual(['old']);
  });

  it('keeps an item held only in memory through a storage event', () => {
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    b.subscribe(() => undefined);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(quotaFull);
    b.set([item('m')]);
    a.set([item('a')]);
    fireStorage();
    expect(ids(b.items)).toEqual(['m', 'a']);
  });

  it('stores a reorder in the new order', () => {
    const library = createLocalLibrary(KEY);
    library.set([item('a'), item('b')]);
    library.set([...library.items].reverse());
    expect(storedIds()).toEqual(['b', 'a']);
  });

  it('stores two items with one id under two ids, and another tab removing one keeps it gone', () => {
    const a = createLocalLibrary(KEY);
    a.set([item('x'), item('x')]);
    expect(storedIds()).toEqual(['x', 'x~2']);
    expect(ids(a.items)).toEqual(['x', 'x~2']);
    const b = createLocalLibrary(KEY);
    b.set(b.items.filter((entry) => entry.id !== 'x~2'));
    a.set([...a.items, item('y')]);
    expect(storedIds()).toEqual(['x', 'y']);
  });

  it('keeps an unchanged item object through a merge', () => {
    createLocalLibrary(KEY).set([item('x'), item('y')]);
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    const mine = a.items[0];
    b.set([...b.items, item('z')]);
    a.set([...a.items, item('w')]);
    expect(a.items[0]).toBe(mine);
    expect(ids(a.items)).toEqual(['x', 'y', 'w', 'z']);
  });

  it("takes another tab's new name for an item this tab did not touch", () => {
    createLocalLibrary(KEY).set([item('x', 'Old')]);
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    b.set(b.items.map((entry) => ({ ...entry, name: 'New' })));
    a.set([...a.items, item('w')]);
    expect(a.items.map((entry) => [entry.id, entry.name])).toEqual([
      ['x', 'New'],
      ['w', undefined],
    ]);
  });

  it('reads back a list with a blob: image without a report and keeps saving', () => {
    localStorage.setItem(SLOT, 'older junk');
    const blob = createImage({ position: { x: 0, y: 0 }, size: { w: 4, h: 4 }, src: 'blob:x/1' });
    const shape = box.elements[0];
    if (!shape) throw new Error('box has no element');
    createLocalLibrary(KEY).set([
      { id: 'mixed', elements: [shape, { ...blob, index: 'a1' }] },
      { id: 'only', elements: [{ ...blob, index: 'a0' }] },
    ]);
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { onError });
    library.set([...library.items, item('next')]);
    expect(onError).not.toHaveBeenCalled();
    expect(storedIds()).toEqual(['mixed', 'next']);
  });

  it('refuses a list parseLibrary would refuse, reporting write-failed', () => {
    createLocalLibrary(KEY).set([box]);
    const text = localStorage.getItem(KEY);
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { onError });
    library.set(Array.from({ length: 1001 }, (_, i) => ({ ...box, id: `b${i}` })));
    expect(localStorage.getItem(KEY)).toBe(text);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'write-failed');
  });

  it('reports a reason once until a save succeeds, then again', () => {
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { onError });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(quotaFull);
    library.set([box]);
    library.set([box]);
    expect(onError).toHaveBeenCalledTimes(1);
    setItem.mockRestore();
    library.set([box]);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(quotaFull);
    library.set([]);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('contains a throwing onError and passes the error to reportError', () => {
    const report = vi.fn();
    vi.stubGlobal('reportError', report);
    localStorage.setItem(KEY, '{not a library');
    const thrown = new Error('host bug');
    const library = createLocalLibrary(KEY, {
      onError: () => {
        throw thrown;
      },
    });
    vi.unstubAllGlobals();
    expect(report).toHaveBeenCalledWith(thrown);
    expect(library.items).toEqual([]);
  });

  it('keeps both items when two tabs add one id with different contents', () => {
    createLocalLibrary(KEY).set([item('x')]);
    const a = createLocalLibrary(KEY);
    const b = createLocalLibrary(KEY);
    b.set([...b.items, item('x', 'fromFileB')]);
    a.set([...a.items, item('x', 'fromFileA')]);
    b.set(b.items);
    const names = (list: readonly { name?: string }[]) =>
      list.map((entry) => entry.name).filter((name) => name !== undefined);
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '') as { items: { name?: string }[] };
    expect(names(stored.items)).toEqual(['fromFileA', 'fromFileB']);
    expect(names(b.items)).toEqual(['fromFileA', 'fromFileB']);
    expect(new Set(ids(b.items)).size).toBe(b.items.length);
    a.subscribe(() => undefined);
    fireStorage();
    expect(names(a.items)).toEqual(['fromFileA', 'fromFileB']);
  });

  it('keeps a set made from inside onError', () => {
    let library = createLocalLibrary(KEY);
    library = createLocalLibrary(KEY, {
      onError: () => library.set([...library.items, item('fromErr')]),
    });
    library.set([item('x')]);
    localStorage.setItem(KEY, '{junk');
    library.set([...library.items, item('two')]);
    expect(ids(library.items)).toEqual(['x', 'two', 'fromErr']);
    expect(storedIds()).toEqual(['x', 'two', 'fromErr']);
  });

  it('reports read-failed instead of throwing when storage access throws in a storage event', () => {
    createLocalLibrary(KEY).set([item('a')]);
    const onError = vi.fn();
    const c = createLocalLibrary(KEY, { onError });
    c.subscribe(() => undefined);
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(denied);
    expect(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    }).not.toThrow();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'read-failed');
  });

  it('reports unreadable text that a set copied and then wrote over', () => {
    const onError = vi.fn();
    const library = createLocalLibrary(KEY, { onError });
    localStorage.setItem(KEY, '{junk');
    library.set([item('a')]);
    expect(localStorage.getItem(SLOT)).toBe('{junk');
    expect(onError.mock.calls.map(([, reason]: unknown[]) => reason)).toEqual(['unreadable']);
  });

  it('drops a queued write-failed once a set made from onError saves', () => {
    const reasons: string[] = [];
    const library: LocalLibrary = createLocalLibrary(KEY, {
      onError: (_, reason) => {
        reasons.push(reason);
        if (reason !== 'unreadable') return;
        localStorage.removeItem(SLOT);
        library.set(library.items);
      },
    });
    localStorage.setItem(KEY, '{junk');
    localStorage.setItem(SLOT, 'older junk');
    library.set([item('a')]);
    expect(reasons).toEqual(['unreadable']);
    expect(storedIds()).toEqual(['a']);
    expect(localStorage.getItem(SLOT)).toBe('{junk');
  });
});
