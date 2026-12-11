import { ElementStore, exportSvg } from '@fieldnotes/core';
import type { CanvasElement, LibraryItem, Viewport } from '@fieldnotes/core';

/** Lazily built SVG data URLs for library items, cached per item object. */
export interface Thumbnails {
  get(item: LibraryItem): Promise<string>;
  clear(): void;
}

// Library files are untrusted, so a thumbnail never fetches a remote image.
const isLocal = (el: CanvasElement): boolean =>
  el.type !== 'image' || el.src.startsWith('data:') || el.src.startsWith('blob:');

async function draw(viewport: Viewport, item: LibraryItem): Promise<string> {
  const store = new ElementStore(viewport.elementRegistry);
  for (const el of item.elements) store.add(el);
  const svg = await exportSvg(store, {
    theme: viewport.getTheme(),
    padding: 8,
    background: '',
    elementRegistry: viewport.elementRegistry,
    filter: isLocal,
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Thumbnails drawn with the viewport's theme and registry; '' when an export fails. */
export function createThumbnails(viewport: Viewport): Thumbnails {
  let cache = new WeakMap<LibraryItem, Promise<string>>();
  return {
    get(item) {
      let url = cache.get(item);
      if (!url) {
        url = draw(viewport, item).catch(() => '');
        cache.set(item, url);
      }
      return url;
    },
    clear() {
      cache = new WeakMap();
    },
  };
}
