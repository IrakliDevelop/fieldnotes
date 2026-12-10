import { formatString } from '@fieldnotes/core';
import type { LibraryItem, Viewport } from '@fieldnotes/core';
import { createButton } from './button';
import { isRtl } from './direction';
import { createThumbnails } from './library-thumbnails';
import { createPieceBase } from './piece';
import type { PieceOptions, UiPiece } from './types';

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
  header.append(title);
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
  // The roving tab stop, kept by position so it survives a render.
  let active = 0;
  const itemButtons = () => [
    ...grid.querySelectorAll<HTMLButtonElement>('.fieldnotes-ui-library-item'),
  ];
  const nameOf = (index: number) =>
    current.items[index]?.name ?? formatString(base.strings.libraryItem, { n: index + 1 });
  const removeAt = (index: number) => {
    const name = nameOf(index);
    current.onItemsChange(current.items.filter((_, i) => i !== index));
    viewport.announce(formatString(base.strings.libraryRemoved, { name }));
  };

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
    insert.addEventListener('click', () => {
      const rect = viewport.getVisibleRect();
      const at = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      void viewport.insertElements(item.elements, { at }).then((ids) => {
        if (ids.length > 0 && !destroyed)
          viewport.announce(formatString(base.strings.libraryInserted, { name }));
      });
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

  grid.addEventListener('focusin', (event) => {
    const buttons = itemButtons();
    const index = buttons.findIndex((b) => b === event.target);
    if (index < 0) return;
    active = index;
    buttons.forEach((b, i) => (b.tabIndex = i === index ? 0 : -1));
  });
  // Handled keys stop here, so core's window Delete never removes the board selection.
  grid.addEventListener('keydown', (event) => {
    const buttons = itemButtons();
    const index = buttons.findIndex((b) => b === event.target);
    if (index < 0) return;
    // Columns are the buttons on the first row; no layout (jsdom) reports one row of all.
    const top = buttons[0]?.offsetTop;
    const columns = Math.max(
      1,
      buttons.findIndex((b) => b.offsetTop !== top),
    );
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
    if (to !== undefined) buttons[Math.max(0, Math.min(to, buttons.length - 1))]?.focus();
    else if (event.key === 'Delete' || event.key === 'Backspace') removeAt(index);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  const render = () => {
    const { strings } = base;
    root.setAttribute('aria-label', strings.libraryPanel);
    title.textContent = strings.libraryPanel;
    grid.setAttribute('aria-label', strings.libraryItems);
    empty.textContent = strings.libraryEmpty;
    observer?.disconnect();
    waiting.clear();
    drawn.clear();
    const refocus = grid.contains(doc.activeElement);
    active = Math.max(0, Math.min(active, current.items.length - 1));
    grid.replaceChildren(...current.items.map(createItem));
    root.replaceChildren(header, current.items.length > 0 ? grid : empty);
    if (!refocus) return;
    // The focused button was replaced: focus the item now at its place, else a header button.
    (
      itemButtons()[active] ?? header.querySelector<HTMLButtonElement>('button:not(:disabled)')
    )?.focus();
  };

  base.onCleanup(
    viewport.onThemeChange(() => {
      thumbnails.clear();
      for (const [img, { item }] of drawn) draw(img, item);
    }),
  );
  base.onCleanup(() => {
    destroyed = true;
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
