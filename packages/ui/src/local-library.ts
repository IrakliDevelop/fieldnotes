import {
  CANVAS_STATE_VERSION,
  FIELDNOTES_LIBRARY_TYPE,
  parseLibrary,
  serializeLibrary,
} from '@fieldnotes/core';
import type { ElementRegistry, LibraryItem } from '@fieldnotes/core';

// Match core's parseLibrary, which reads a whole file over any of them as no library at all.
export const MAX_ITEMS = 1000;
export const MAX_ITEM_ELEMENTS = 2000;
export const MAX_LIBRARY_CHARS = 16 * 1024 * 1024;

/** A library list kept in localStorage. */
export interface LocalLibrary {
  readonly items: readonly LibraryItem[];
  /** Merges other tabs' changes into the list, saves it and notifies subscribers. A failed save keeps it in memory. */
  set(items: readonly LibraryItem[]): void;
  /** Returns an unsubscribe function. */
  subscribe(listener: (items: readonly LibraryItem[]) => void): () => void;
}

/** Why createLocalLibrary could not read or save the stored list. */
export type LocalLibraryErrorReason =
  'newer-version' | 'unreadable' | 'read-failed' | 'write-failed';

/** Options for createLocalLibrary. */
export interface LocalLibraryOptions {
  /** Used only while the key has never been written. Default []. */
  readonly seed?: readonly LibraryItem[];
  /** Passed to parseLibrary on read, so extension elements survive a reload. */
  readonly registry?: ElementRegistry;
  /** Called once per reason until the next successful save. */
  readonly onError?: (error: Error, reason: LocalLibraryErrorReason) => void;
}

type Read =
  | { readonly kind: 'absent' | 'unchanged' }
  | { readonly kind: 'failed'; readonly error: Error }
  | { readonly kind: 'newer' | 'unreadable'; readonly text: string }
  | {
      readonly kind: 'ok';
      readonly text: string;
      readonly items: LibraryItem[];
      readonly lossy: boolean;
    };

/** Keeps a library list under `key` in localStorage, never overwriting a list it could not read, and merges other tabs' changes. */
export function createLocalLibrary(
  key = 'fieldnotes-library',
  { seed = [], registry, onError }: LocalLibraryOptions = {},
): LocalLibrary {
  const slot = `${key}:unreadable`;
  const listeners = new Set<(items: readonly LibraryItem[]) => void>();
  const reported = new Set<LocalLibraryErrorReason>();
  let lastText: string | null = null;
  let unbacked: string | null = null;
  let base: readonly LibraryItem[] = [];
  const pending: [Error, LocalLibraryErrorReason][] = [];

  const report = (reason: LocalLibraryErrorReason, error: Error): void => {
    if (reported.has(reason)) return;
    reported.add(reason);
    pending.push([error, reason]);
  };

  // Runs after items, the save and subscribers settle, so a set made from onError is not overwritten.
  const flush = (): void => {
    // One at a time, so a save made from onError can drop the rest.
    for (let next = pending.shift(); next; next = pending.shift()) {
      const [error, reason] = next;
      try {
        onError?.(error, reason);
      } catch (thrown) {
        if (typeof reportError === 'function') reportError(thrown);
        else console.error('[fieldnotes] local library onError', thrown);
      }
    }
  };

  // Merges a read of the key into `mine`; null when the stored text must not be overwritten.
  const pull = (mine: readonly LibraryItem[], read: Read): LibraryItem[] | null => {
    switch (read.kind) {
      case 'unchanged':
        return [...mine];
      case 'absent':
        unbacked = null;
        return [...mine];
      case 'failed':
        report('read-failed', read.error);
        return null;
      case 'newer':
        report('newer-version', new Error(`${key} was saved by a newer version`));
        return null;
      case 'unreadable':
        unbacked = read.text;
        report('unreadable', new Error(`${key} could not be read`));
        return [...mine];
      case 'ok': {
        const merged = merge(base, mine, read.items);
        base = read.items;
        lastText = read.text;
        unbacked = read.lossy ? read.text : null;
        if (read.lossy) report('unreadable', new Error(`${key} could not be read in full`));
        return merged;
      }
    }
  };

  // `queued` reports came before this set; a successful save makes them stale.
  const save = (list: readonly LibraryItem[], queued: number): void => {
    if (noStorage()) return;
    const text = serializeLibrary(list);
    if (
      list.length > MAX_ITEMS ||
      list.some((entry) => entry.elements.length > MAX_ITEM_ELEMENTS) ||
      text.length > MAX_LIBRARY_CHARS
    ) {
      report('write-failed', new Error(`${key} is over the library limits`));
      return;
    }
    try {
      if (unbacked !== null) {
        const backup = localStorage.getItem(slot);
        if (backup === null) localStorage.setItem(slot, unbacked);
        else if (backup !== unbacked) throw new Error(`${slot} holds another unreadable library`);
      }
      localStorage.setItem(key, text);
    } catch (error) {
      report('write-failed', toError(error));
      return;
    }
    unbacked = null;
    lastText = text;
    base = list;
    reported.clear();
    pending.splice(0, queued);
  };

  const onStorage = (event: StorageEvent): void => {
    if (event.key !== key && event.key !== null) return;
    const merged = pull(items, readKey(key, lastText, registry));
    if (
      merged &&
      (merged.length !== items.length || merged.some((entry, i) => entry !== items[i]))
    ) {
      items = merged;
      for (const listener of [...listeners]) listener(items);
    }
    flush();
  };

  const first = readKey(key, null, registry);
  const pulled = pull([], first);
  let items: LibraryItem[] =
    first.kind === 'absent' || first.kind === 'failed' ? [...seed] : (pulled ?? []);
  base = items;
  flush();

  return {
    get items() {
      return items;
    },
    set(next) {
      const queued = pending.length;
      const mine = uniqueIds(next);
      const merged = pull(mine, readKey(key, lastText, registry));
      items = merged ?? mine;
      if (merged) save(items, queued);
      for (const listener of [...listeners]) listener(items);
      flush();
    },
    subscribe(listener) {
      if (listeners.size === 0 && typeof window !== 'undefined') {
        window.addEventListener('storage', onStorage);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && typeof window !== 'undefined') {
          window.removeEventListener('storage', onStorage);
        }
      };
    },
  };
}

function readKey(key: string, lastText: string | null, registry?: ElementRegistry): Read {
  if (noStorage()) return { kind: 'absent' };
  let text: string | null;
  try {
    text = localStorage.getItem(key);
  } catch (error) {
    return { kind: 'failed', error: toError(error) };
  }
  if (text === null) return { kind: 'absent' };
  if (text === lastText) return { kind: 'unchanged' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: 'unreadable', text };
  }
  const items = parseLibrary(text, registry);
  if (items) return { kind: 'ok', text, items, lossy: lost(raw, items) };
  return { kind: isNewer(raw) ? 'newer' : 'unreadable', text };
}

function isNewer(raw: unknown): boolean {
  if (!isRecord(raw) || raw['type'] !== FIELDNOTES_LIBRARY_TYPE) return false;
  const { version, stateVersion } = raw;
  return (
    (typeof version === 'number' && version > 1) ||
    (typeof stateVersion === 'number' && stateVersion > CANVAS_STATE_VERSION)
  );
}

// Images and html are left out: parseLibrary drops image sources no version can read, such as blob:.
function lost(raw: unknown, items: readonly LibraryItem[]): boolean {
  const kept = new Map<string, number>();
  for (const entry of items) {
    for (const el of entry.elements) kept.set(el.id, (kept.get(el.id) ?? 0) + 1);
  }
  const rawItems = isRecord(raw) && Array.isArray(raw['items']) ? raw['items'] : [];
  for (const rawItem of rawItems) {
    if (!isRecord(rawItem) || !Array.isArray(rawItem['elements'])) return true;
    for (const el of rawItem['elements']) {
      if (isRecord(el) && (el['type'] === 'image' || el['type'] === 'html')) continue;
      const id = isRecord(el) ? el['id'] : undefined;
      if (typeof id !== 'string') return true;
      const left = kept.get(id) ?? 0;
      if (left === 0) return true;
      kept.set(id, left - 1);
    }
  }
  return false;
}

// Three-way merge by id: keeps my order, drops what another tab removed, appends what it added.
function merge(
  base: readonly LibraryItem[],
  mine: readonly LibraryItem[],
  theirs: readonly LibraryItem[],
): LibraryItem[] {
  const baseById = new Map(base.map((entry) => [entry.id, entry]));
  const theirsById = new Map(theirs.map((entry) => [entry.id, entry]));
  const mineIds = new Set(mine.map((entry) => entry.id));
  const taken = new Set([...mineIds, ...theirsById.keys()]);
  // Ids both tabs added with different contents: theirs moves to a free id.
  const clashes = new Set<string>();
  const result: LibraryItem[] = [];
  for (const entry of mine) {
    const was = baseById.get(entry.id);
    const now = theirsById.get(entry.id);
    const untouched = was !== undefined && same(entry, was);
    if (now === undefined) {
      if (!untouched) result.push(entry);
    } else if (untouched && !same(now, was)) {
      result.push(now);
    } else {
      if (was === undefined && !same(entry, now)) clashes.add(entry.id);
      result.push(entry);
    }
  }
  for (const entry of theirs) {
    if (clashes.has(entry.id)) result.push({ ...entry, id: freeId(entry.id, taken) });
    else if (!mineIds.has(entry.id) && !baseById.has(entry.id)) result.push(entry);
  }
  return result;
}

function same(a: LibraryItem, b: LibraryItem | undefined): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

// parseLibrary renames duplicate ids randomly on every read, which would defeat the merge.
function uniqueIds(list: readonly LibraryItem[]): LibraryItem[] {
  const taken = new Set(list.map((entry) => entry.id));
  const seen = new Set<string>();
  return list.map((entry) => {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      return entry;
    }
    const id = freeId(entry.id, taken);
    seen.add(id);
    return { ...entry, id };
  });
}

// The first `<id>~n` (n >= 2) not in `taken`, which it then joins.
function freeId(id: string, taken: Set<string>): string {
  let n = 2;
  while (taken.has(`${id}~${n}`)) n++;
  const free = `${id}~${n}`;
  taken.add(free);
  return free;
}

// Server rendering has no localStorage, or an undefined one (Node 25+); silent, unlike a blocked one that throws.
function noStorage(): boolean {
  try {
    return typeof globalThis.localStorage === 'undefined';
  } catch {
    return false;
  }
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
