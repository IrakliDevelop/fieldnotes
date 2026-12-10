import { parseLibrary, serializeLibrary } from '@fieldnotes/core';
import type { ElementRegistry, LibraryItem } from '@fieldnotes/core';

/** A library list kept in localStorage. */
export interface LocalLibrary {
  readonly items: readonly LibraryItem[];
  /** Replaces the list, saves it and notifies subscribers. A full or missing store keeps it in memory. */
  set(items: readonly LibraryItem[]): void;
  /** Returns an unsubscribe function. */
  subscribe(listener: (items: readonly LibraryItem[]) => void): () => void;
}

/** Options for createLocalLibrary. */
export interface LocalLibraryOptions {
  /** Used only while the key has never been written. Default []. */
  readonly seed?: readonly LibraryItem[];
  /** Passed to parseLibrary on read, so extension elements survive a reload. */
  readonly registry?: ElementRegistry;
}

/** Keeps a library list under `key` in localStorage, falling back to memory when storage fails. */
export function createLocalLibrary(
  key = 'fieldnotes-library',
  options: LocalLibraryOptions = {},
): LocalLibrary {
  let items = read(key, options);
  const listeners = new Set<(items: readonly LibraryItem[]) => void>();
  return {
    get items() {
      return items;
    },
    set(next) {
      items = [...next];
      try {
        localStorage.setItem(key, serializeLibrary(items));
      } catch {
        // A full, blocked or absent store keeps the list in memory only.
      }
      for (const listener of listeners) listener(items);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function read(key: string, { seed = [], registry }: LocalLibraryOptions): LibraryItem[] {
  let text: string | null;
  try {
    text = localStorage.getItem(key);
  } catch {
    // Blocked or absent storage (private mode, SSR) reads as never written.
    return [...seed];
  }
  if (text === null) return [...seed];
  return parseLibrary(text, registry) ?? [];
}
