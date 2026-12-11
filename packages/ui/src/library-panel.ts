import {
  convertExcalidrawLibrary,
  createLibraryItem,
  formatString,
  LIBRARY_FILE_EXTENSION,
  LIBRARY_MIME_TYPE,
  parseLibrary,
  serializeLibrary,
} from '@fieldnotes/core';
import type { LibraryItem, Point, Viewport } from '@fieldnotes/core';
import { createButton } from './button';
import { isRtl } from './direction';
import { createLibraryDrag } from './library-drag';
import { createThumbnails } from './library-thumbnails';
import { createPieceBase } from './piece';
import type { PieceOptions, UiPiece } from './types';

const MAX_FILE_BYTES = 16 * 1024 * 1024;
// Match core's parseLibrary, which reads a whole file over any of them as no library at all.
const MAX_ITEMS = 1000;
const MAX_ITEM_ELEMENTS = 2000;
const MAX_LIBRARY_CHARS = 16 * 1024 * 1024;

/** Options for createLibraryPanel. The panel stores nothing: it shows `items` and reports changes. */
export interface LibraryPanelOptions extends PieceOptions {
  readonly items: readonly LibraryItem[];
  /** Called with the whole new list after an add, import or remove. */
  onItemsChange(items: LibraryItem[]): void;
  /** Called when a drag starts, e.g. to hide a sheet. */
  onDragStart?(): void;
  /** Called once when a started drag ends, by a drop or a cancel. */
  onDragEnd?(): void;
}

/** Shows library items as thumbnails that insert on tap, click, Enter or Space, or by drag. */
export function createLibraryPanel(
  viewport: Viewport,
  options: LibraryPanelOptions,
): UiPiece<LibraryPanelOptions> {
  const base = createPieceBase(
    viewport,
    'fieldnotes-ui-library-panel fieldnotes-ui-panel fieldnotes-ui-island',
    options,
  );
  let current = options;
  const root = base.element;
  const doc = root.ownerDocument;
  root.setAttribute('role', 'region');
  const header = doc.createElement('div');
  header.className = 'fieldnotes-ui-library-header';
  const title = doc.createElement('span');
  const add = createButton(doc, { label: '', icon: 'plus' });
  const importButton = createButton(doc, { label: '', icon: 'upload' });
  const exportButton = createButton(doc, { label: '', icon: 'download' });
  const input = doc.createElement('input');
  input.type = 'file';
  input.hidden = true;
  input.accept = `.fieldnoteslib,.excalidrawlib,.json,application/json,${LIBRARY_MIME_TYPE}`;
  header.append(title, add, importButton, exportButton, input);
  const grid = doc.createElement('ul');
  grid.className = 'fieldnotes-ui-library-grid';
  const empty = doc.createElement('p');
  empty.className = 'fieldnotes-ui-library-empty';

  const thumbnails = createThumbnails(viewport);
  // The latest request per image, so a slower draw for an old theme never wins.
  const drawn = new Map<HTMLImageElement, { item: LibraryItem; url: Promise<string> }>();
  const waiting = new Map<Element, () => void>();
  const draw = (img: HTMLImageElement, item: LibraryItem) => {
    const url = thumbnails.get(item);
    drawn.set(img, { item, url });
    void url.then((src) => {
      if (src && drawn.get(img)?.url === url) img.src = src;
    });
  };
  const view = doc.defaultView;
  const observer =
    view && 'IntersectionObserver' in view
      ? new view.IntersectionObserver((entries) => {
          for (const { target, isIntersecting } of entries) {
            const run = waiting.get(target);
            if (!isIntersecting || !run) continue;
            waiting.delete(target);
            observer?.unobserve(target);
            run();
          }
        })
      : null;

  let destroyed = false;
  // A render mid-press would replace the captured button, so it waits for the press to end.
  let stale = false;
  // The roving tab stop, kept by position so it survives a render.
  let active = 0;
  const itemButtons = () => [
    ...grid.querySelectorAll<HTMLButtonElement>('.fieldnotes-ui-library-item'),
  ];
  const nameOf = (index: number) =>
    current.items[index]?.name ?? formatString(base.strings.libraryItem, { n: index + 1 });
  const removeAt = (index: number) => {
    // A held render means this index belongs to an older list than `current.items`.
    if (stale) return;
    const name = nameOf(index);
    current.onItemsChange(current.items.filter((_, i) => i !== index));
    viewport.announce(formatString(base.strings.libraryRemoved, { name }));
  };
  const insertItem = (item: LibraryItem, name: string, at: Point) => {
    void viewport.insertElements(item.elements, { at }).then((ids) => {
      if (ids.length > 0 && !destroyed)
        viewport.announce(formatString(base.strings.libraryInserted, { name }));
    });
  };
  const drag = createLibraryDrag(viewport, {
    thumbnail: (item) => thumbnails.get(item),
    onStart: () => {
      root.dataset.dragging = '';
      current.onDragStart?.();
    },
    onEnd: (started) => {
      if (started) {
        delete root.dataset.dragging;
        current.onDragEnd?.();
      }
      if (!stale || destroyed) return;
      if (started) {
        render();
        return;
      }
      // The release's click must reach the pressed button before a render replaces it.
      setTimeout(() => {
        if (!destroyed) render();
      }, 0);
    },
  });

  const fits = (items: LibraryItem[]) => serializeLibrary(items).length <= MAX_LIBRARY_CHARS;
  const readLibrary = (text: string) => {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return null;
    }
    const items = parseLibrary(data, viewport.elementRegistry);
    if (items) return { items, skipped: 0 };
    const converted = convertExcalidrawLibrary(data);
    if (!converted) return null;
    const skipped = Object.values(converted.skipped).reduce((sum, n) => sum + n, 0);
    return { items: converted.items, skipped };
  };
  const importFile = async (file: File) => {
    // A file removed or unreadable since it was picked rejects; that is a failed import too.
    const text = file.size > MAX_FILE_BYTES ? null : await file.text().catch(() => null);
    const read = text === null ? null : readLibrary(text);
    if (destroyed) return;
    if (!read) {
      viewport.announce(base.strings.libraryImportFailed);
      return;
    }
    const room = MAX_ITEMS - current.items.length;
    const fitting = read.items.slice(0, Math.max(0, room));
    const left = read.items.length - fitting.length;
    const next = [...current.items, ...fitting];
    if ((left > 0 && fitting.length === 0) || !fits(next)) {
      viewport.announce(base.strings.libraryFull);
      return;
    }
    current.onItemsChange(next);
    viewport.announce(
      left > 0
        ? formatString(base.strings.libraryImportLimited, { count: fitting.length, left })
        : formatString(base.strings.libraryImported, {
            count: read.items.length,
            skipped: read.skipped,
          }),
    );
  };

  add.addEventListener('click', () => {
    if (current.items.length >= MAX_ITEMS) {
      viewport.announce(base.strings.libraryFull);
      return;
    }
    const item = createLibraryItem(viewport);
    if (!item) return;
    if (item.elements.length > MAX_ITEM_ELEMENTS) {
      viewport.announce(base.strings.libraryItemTooLarge);
      return;
    }
    const next = [...current.items, item];
    if (!fits(next)) {
      viewport.announce(base.strings.libraryFull);
      return;
    }
    const name = formatString(base.strings.libraryItem, { n: current.items.length + 1 });
    current.onItemsChange(next);
    viewport.announce(formatString(base.strings.libraryAdded, { name }));
  });
  importButton.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    // Cleared so picking the same file again fires another change.
    input.value = '';
    if (file) void importFile(file);
  });
  exportButton.addEventListener('click', () => {
    const blob = new Blob([serializeLibrary(current.items)], { type: LIBRARY_MIME_TYPE });
    const url = URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = `library${LIBRARY_FILE_EXTENSION}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  });
  const updateAdd = () => (add.disabled = viewport.getSelectedIds().length === 0);

  const createItem = (item: LibraryItem, index: number) => {
    const { strings } = base;
    const name = nameOf(index);
    const li = doc.createElement('li');
    li.className = 'fieldnotes-ui-library-cell';
    const insert = doc.createElement('button');
    insert.type = 'button';
    insert.className = 'fieldnotes-ui-library-item';
    insert.tabIndex = index === active ? 0 : -1;
    insert.setAttribute('aria-label', name);
    insert.title = name;
    const img = doc.createElement('img');
    img.className = 'fieldnotes-ui-library-thumb';
    img.alt = '';
    img.draggable = false;
    insert.append(img);
    drag.attach(insert, item, (at) => {
      insertItem(item, name, at);
      base.focusBoard();
    });
    insert.addEventListener('click', () => {
      const rect = viewport.getVisibleRect();
      insertItem(item, name, { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
    });
    const remove = createButton(doc, {
      label: formatString(strings.libraryRemove, { name }),
      icon: 'trash',
    });
    remove.classList.add('fieldnotes-ui-library-remove');
    remove.tabIndex = -1;
    remove.addEventListener('click', (event) => {
      removeAt(index);
      // A render replaced the button, so the piece base cannot hand focus back to the board.
      if (event.detail > 0 && !remove.isConnected) base.focusBoard();
    });
    li.append(insert, remove);
    if (observer) {
      waiting.set(img, () => draw(img, item));
      observer.observe(img);
    } else {
      draw(img, item);
    }
    return li;
  };

  root.addEventListener('pointerdown', drag.releaseClick);
  grid.addEventListener(
    'touchmove',
    (event) => {
      if (drag.holdsScroll) event.preventDefault();
    },
    { passive: false },
  );
  grid.addEventListener('focusin', (event) => {
    const buttons = itemButtons();
    const index = buttons.findIndex((b) => b === event.target);
    if (index < 0) return;
    active = index;
    buttons.forEach((b, i) => (b.tabIndex = i === index ? 0 : -1));
  });
  // Handled keys stop here, so core's window Delete never removes the board selection.
  grid.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const buttons = itemButtons();
    const index = buttons.findIndex((b) => b === event.target);
    if (index < 0) return;
    // Columns are the cells on the first row, measured on the <li> since each is its button's
    // offsetParent; without layout (jsdom) each item is a row.
    const cells = buttons.map((b) => b.parentElement);
    const top = cells[0]?.offsetTop;
    let columns = cells.findIndex((c) => c?.offsetTop !== top);
    if (columns < 0) columns = cells[0]?.offsetHeight ? buttons.length : 1;
    const step = isRtl(grid) ? -1 : 1;
    const moves: Record<string, number> = {
      ArrowRight: index + step,
      ArrowLeft: index - step,
      ArrowDown: index + columns,
      ArrowUp: index - columns,
      Home: 0,
      End: buttons.length - 1,
    };
    const to = moves[event.key];
    // A move past either end keeps focus where it is.
    if (to !== undefined) buttons[to]?.focus();
    else if (event.key === 'Delete' || event.key === 'Backspace') removeAt(index);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  const render = () => {
    if (drag.pressing) {
      stale = true;
      return;
    }
    stale = false;
    const { strings } = base;
    root.setAttribute('aria-label', strings.libraryPanel);
    title.textContent = strings.libraryPanel;
    grid.setAttribute('aria-label', strings.libraryItems);
    empty.textContent = strings.libraryEmpty;
    for (const [button, label] of [
      [add, strings.libraryAdd],
      [importButton, strings.libraryImport],
      [exportButton, strings.libraryExport],
    ] as const) {
      button.setAttribute('aria-label', label);
      button.title = label;
    }
    updateAdd();
    exportButton.disabled = current.items.length === 0;
    observer?.disconnect();
    waiting.clear();
    drawn.clear();
    const refocus = grid.contains(doc.activeElement);
    active = Math.max(0, Math.min(active, current.items.length - 1));
    grid.replaceChildren(...current.items.map(createItem));
    root.replaceChildren(header, current.items.length > 0 ? grid : empty);
    if (!refocus) return;
    // The focused button was replaced: focus the item now at its place, else Import.
    (itemButtons()[active] ?? importButton).focus();
  };

  base.onCleanup(viewport.onSelectionChange(updateAdd));
  base.onCleanup(
    viewport.onThemeChange(() => {
      thumbnails.clear();
      for (const [img, { item }] of drawn) draw(img, item);
    }),
  );
  base.onCleanup(() => {
    destroyed = true;
    drag.destroy();
    observer?.disconnect();
  });
  render();

  return {
    element: root,
    update: (next) => {
      if (destroyed) return;
      if (next) current = next;
      base.setStrings(next?.strings);
      render();
    },
    destroy: base.destroy,
  };
}
