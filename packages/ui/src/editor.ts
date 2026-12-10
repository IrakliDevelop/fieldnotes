import type { BoardStringsInput, Viewport } from '@fieldnotes/core';
import { createButton } from './button';
import { createFormatPanel } from './format-panel';
import type { FormatPanelOptions } from './format-panel';
import { createLayersPanel } from './layers-panel';
import type { LayersPanelOptions } from './layers-panel';
import { layoutTier } from './layout-tier';
import { createLibraryPanel } from './library-panel';
import type { LibraryPanelOptions } from './library-panel';
import { createPieceBase, nextId } from './piece';
import { createThemeSwitch } from './theme-switch';
import type { ThemeSwitchOptions } from './theme-switch';
import { createToolbar } from './toolbar';
import type { ToolbarOptions } from './toolbar';
import type { PieceOptions, UiPiece } from './types';
import { createZoomBar } from './zoom-bar';
import type { ZoomBarOptions } from './zoom-bar';

/** Options for mountEditor; the shared piece options apply to every piece that does not set its own. */
export interface EditorOptions extends PieceOptions {
  /** Options for a piece, or false to leave it out. */
  toolbar?: ToolbarOptions | false;
  zoomBar?: ZoomBarOptions | false;
  themeSwitch?: ThemeSwitchOptions | false;
  formatPanel?: FormatPanelOptions | false;
  layersPanel?: LayersPanelOptions | false;
  /** Adds the library panel and its toggle; absent, nothing is added. */
  library?: LibraryPanelOptions;
  /** Passed to viewport.setStrings on mount and whenever update() gets a different object. */
  boardStrings?: BoardStringsInput;
}

/** The editor mountEditor placed; a piece left out is null. */
export interface MountedEditor {
  readonly element: HTMLElement;
  readonly toolbar: UiPiece<ToolbarOptions> | null;
  readonly zoomBar: UiPiece<ZoomBarOptions> | null;
  readonly themeSwitch: UiPiece<ThemeSwitchOptions> | null;
  readonly formatPanel: UiPiece<FormatPanelOptions> | null;
  readonly layersPanel: UiPiece<LayersPanelOptions> | null;
  readonly libraryPanel: UiPiece<LibraryPanelOptions> | null;
  update(options?: EditorOptions): void;
  destroy(): void;
}

type Sheet = 'format' | 'layers' | 'library';

// nodeType 11 (DOCUMENT_FRAGMENT_NODE), not instanceof: another frame has its own ShadowRoot class.
const isShadowRoot = (node: Node): node is ShadowRoot => node.nodeType === 11 && 'host' in node;

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

/** Places the toolbar, zoom bar, theme switch and panels as islands that follow the container's size; panels become sheets below wide. */
export function mountEditor(
  viewport: Viewport,
  container: HTMLElement,
  options: EditorOptions = {},
): MountedEditor {
  // The container's window, so a container in another frame reads its own styles and media.
  const view = container.ownerDocument.defaultView ?? globalThis;
  const rootNode = container.getRootNode();
  const styleRoot = isShadowRoot(rootNode) ? rootNode : undefined;
  const shared = (next: EditorOptions): PieceOptions => ({
    strings: next.strings,
    injectStyles: next.injectStyles,
    styleRoot: next.styleRoot ?? styleRoot,
    document: next.document ?? container.ownerDocument,
  });
  const base = createPieceBase(viewport, 'fieldnotes-ui-editor', shared(options));
  const root = base.element;
  if (view.getComputedStyle(container).position === 'static') {
    const previous = container.style.position;
    container.style.position = 'relative';
    base.onCleanup(() => {
      container.style.position = previous;
    });
  }
  let destroyed = false;
  let toolbar: UiPiece<ToolbarOptions> | null = null;
  let zoomBar: UiPiece<ZoomBarOptions> | null = null;
  let themeSwitch: UiPiece<ThemeSwitchOptions> | null = null;
  let formatPanel: UiPiece<FormatPanelOptions> | null = null;
  let layersPanel: UiPiece<LayersPanelOptions> | null = null;
  let libraryPanel: UiPiece<LibraryPanelOptions> | null = null;
  let open: Sheet | null = null;
  let hasFormat = false;
  let boardStrings: BoardStringsInput | undefined;

  const doc = root.ownerDocument;
  const corner = doc.createElement('div');
  corner.className = 'fieldnotes-ui-corner';
  const toggles = doc.createElement('div');
  toggles.className = 'fieldnotes-ui-panel-toggles fieldnotes-ui-island';
  const formatToggle = createButton(doc, { label: '', icon: 'palette' });
  formatToggle.classList.add('fieldnotes-ui-toggle-format');
  const layersToggle = createButton(doc, { label: '', icon: 'layers' });
  layersToggle.classList.add('fieldnotes-ui-toggle-layers');
  const libraryToggle = createButton(doc, { label: '', icon: 'library' });
  libraryToggle.classList.add('fieldnotes-ui-toggle-library');
  root.append(corner);

  const panelOf = (which: Sheet) =>
    ({ format: formatPanel, layers: layersPanel, library: libraryPanel })[which];
  const toggleOf = (which: Sheet) =>
    ({ format: formatToggle, layers: layersToggle, library: libraryToggle })[which];
  // A panel that rebuilds drops focus to the body before it reports, so remember where focus was.
  let focusedPanel: HTMLElement | null = null;
  const onFocusIn = (event: FocusEvent) => {
    const path = event.composedPath();
    focusedPanel =
      [formatPanel?.element, layersPanel?.element, libraryPanel?.element].find(
        (panel) => panel && path.includes(panel),
      ) ?? null;
  };
  const onFocusOut = (event: FocusEvent) => {
    if (event.relatedTarget) focusedPanel = null;
  };
  // Focus inside a panel that hides goes to its toggle, or the board, never to the body.
  const hide = (
    piece: { element: HTMLElement } | null,
    toggle: HTMLButtonElement,
    hidden: boolean,
  ) => {
    if (!piece) return;
    const panel = piece.element;
    const active = doc.activeElement;
    const dropped = (active === null || active === doc.body) && focusedPanel === panel;
    const held = hidden && !panel.hidden && (panel.contains(active) || dropped);
    panel.hidden = hidden;
    if (!held) return;
    if (toggle.hidden || toggle.disabled || toggles.hidden) base.focusBoard();
    else toggle.focus();
  };
  const relate = (
    piece: { element: HTMLElement } | null,
    toggle: HTMLButtonElement,
    prefix: string,
  ) => {
    if (!piece) {
      toggle.removeAttribute('aria-controls');
      return;
    }
    piece.element.id ||= nextId(prefix);
    toggle.setAttribute('aria-controls', piece.element.id);
  };
  const refresh = () => {
    const wide = root.dataset.fieldnotesUiLayout === 'wide';
    if (open === 'format' && (wide || !hasFormat)) open = null;
    if (open === null) delete root.dataset.fieldnotesUiSheet;
    else root.dataset.fieldnotesUiSheet = open;
    formatToggle.hidden = wide;
    formatToggle.disabled = !hasFormat;
    formatToggle.setAttribute('aria-expanded', String(open === 'format'));
    layersToggle.setAttribute('aria-expanded', String(open === 'layers'));
    libraryToggle.setAttribute('aria-expanded', String(open === 'library'));
    toggles.hidden = ![formatToggle, layersToggle, libraryToggle].some(
      (toggle) => toggle.parentElement === toggles && !toggle.hidden,
    );
    hide(formatPanel, formatToggle, !hasFormat || !(wide || open === 'format'));
    hide(layersPanel, layersToggle, open !== 'layers');
    hide(libraryPanel, libraryToggle, open !== 'library');
  };
  const onToggle = (which: Sheet) => (event: MouseEvent) => {
    open = open === which ? null : which;
    refresh();
    // A keyboard click (detail 0) takes focus into the panel it opened.
    if (event.detail !== 0 || open !== which) return;
    const controls = panelOf(which)?.element.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [];
    [...controls].find((control) => control.closest('[hidden]') === null)?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || open === null) return;
    const toggle = toggleOf(open);
    const path = event.composedPath();
    const panel = panelOf(open)?.element;
    if (!path.includes(toggle) && !(panel && path.includes(panel))) return;
    event.preventDefault();
    event.stopPropagation();
    open = null;
    refresh();
    toggle.focus();
  };
  formatToggle.addEventListener('click', onToggle('format'));
  layersToggle.addEventListener('click', onToggle('layers'));
  libraryToggle.addEventListener('click', onToggle('library'));
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('focusin', onFocusIn);
  root.addEventListener('focusout', onFocusOut);
  base.onCleanup(() => {
    root.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('focusin', onFocusIn);
    root.removeEventListener('focusout', onFocusOut);
  });

  /** Creates, updates or destroys one piece; returns what is mounted afterwards. */
  const place = <O>(
    piece: UiPiece<O> | null,
    next: O | false,
    create: (viewport: Viewport, options: O) => UiPiece<O>,
    parent: HTMLElement = root,
    before: Node | null = null,
  ): UiPiece<O> | null => {
    if (next === false) {
      piece?.destroy();
      return null;
    }
    if (piece) {
      piece.update(next);
      return piece;
    }
    const made = create(viewport, next);
    parent.insertBefore(made.element, before);
    return made;
  };
  // Per key with ??, so an explicit undefined in a piece's options keeps the shared value.
  const merge = <O extends PieceOptions>(common: PieceOptions, own: O | undefined) => ({
    ...own,
    strings: own?.strings ?? common.strings,
    injectStyles: own?.injectStyles ?? common.injectStyles,
    styleRoot: own?.styleRoot ?? common.styleRoot,
    document: own?.document ?? common.document,
  });
  const apply = (next: EditorOptions) => {
    const common = shared(next);
    base.setStrings(next.strings);
    if (next.boardStrings !== boardStrings) {
      boardStrings = next.boardStrings;
      viewport.setStrings(boardStrings);
    }
    toolbar = place(
      toolbar,
      next.toolbar !== false && merge(common, next.toolbar),
      createToolbar,
      root,
      corner,
    );
    zoomBar = place(
      zoomBar,
      next.zoomBar !== false && merge(common, next.zoomBar),
      createZoomBar,
      root,
      corner,
    );
    themeSwitch = place(
      themeSwitch,
      next.themeSwitch !== false && merge(common, next.themeSwitch),
      createThemeSwitch,
      corner,
    );
    const format = next.formatPanel;
    // The panel reports during its own construction, before `formatPanel` is assigned.
    formatPanel = place(
      formatPanel,
      format !== false && {
        ...merge(common, format),
        onContentChange: (has: boolean) => {
          hasFormat = has;
          format?.onContentChange?.(has);
          refresh();
        },
      },
      createFormatPanel,
    );
    layersPanel = place(
      layersPanel,
      next.layersPanel !== false && merge(common, next.layersPanel),
      createLayersPanel,
    );
    const library = next.library;
    // Hiding the sheet mid-drag would drop pointer capture and focus, so CSS only makes it invisible.
    libraryPanel = place(
      libraryPanel,
      library !== undefined && {
        // merge spreads an optional generic, which drops the required items and onItemsChange.
        ...library,
        ...merge(common, library),
        onDragStart: () => {
          root.dataset.fieldnotesUiDragging = '';
          library.onDragStart?.();
        },
        onDragEnd: () => {
          delete root.dataset.fieldnotesUiDragging;
          if (!destroyed && root.dataset.fieldnotesUiLayout !== 'wide') {
            open = null;
            refresh();
          }
          library.onDragEnd?.();
        },
      },
      createLibraryPanel,
    );
    relate(formatPanel, formatToggle, 'format');
    relate(layersPanel, layersToggle, 'layers');
    relate(libraryPanel, libraryToggle, 'library');
    const {
      formatPanel: formatLabel,
      layersPanel: layersLabel,
      libraryPanel: libraryLabel,
    } = base.strings;
    formatToggle.setAttribute('aria-label', formatLabel);
    formatToggle.title = formatLabel;
    layersToggle.setAttribute('aria-label', layersLabel);
    layersToggle.title = layersLabel;
    libraryToggle.setAttribute('aria-label', libraryLabel);
    libraryToggle.title = libraryLabel;
    if (open !== null && !panelOf(open)) open = null;
    toggles.replaceChildren(
      ...(formatPanel ? [formatToggle] : []),
      ...(layersPanel ? [layersToggle] : []),
      ...(libraryPanel ? [libraryToggle] : []),
    );
    if (toggles.childElementCount > 0) corner.prepend(toggles);
    else toggles.remove();
    refresh();
  };
  // Same guard as core: matchMedia is missing in some DOM test environments.
  const fine: MediaQueryList | undefined = view.matchMedia?.('(pointer: fine)');
  const layout = () => {
    root.dataset.fieldnotesUiLayout = layoutTier(container.clientWidth, fine?.matches ?? false);
    refresh();
  };

  apply(options);
  layout();
  container.append(root);
  if (typeof view.ResizeObserver !== 'undefined') {
    const observer = new view.ResizeObserver(layout);
    observer.observe(container);
    base.onCleanup(() => observer.disconnect());
  }
  // Old Safari's MediaQueryList has only addListener; there the tier follows resizes alone.
  if (typeof fine?.addEventListener === 'function') {
    fine.addEventListener('change', layout);
    base.onCleanup(() => fine.removeEventListener('change', layout));
  }
  // Cleanups run in reverse, so the pieces go before the root.
  base.onCleanup(() => {
    destroyed = true;
    toolbar?.destroy();
    zoomBar?.destroy();
    themeSwitch?.destroy();
    formatPanel?.destroy();
    layersPanel?.destroy();
    libraryPanel?.destroy();
  });

  return {
    element: root,
    get toolbar() {
      return toolbar;
    },
    get zoomBar() {
      return zoomBar;
    },
    get themeSwitch() {
      return themeSwitch;
    },
    get formatPanel() {
      return formatPanel;
    },
    get layersPanel() {
      return layersPanel;
    },
    get libraryPanel() {
      return libraryPanel;
    },
    update: (next = {}) => {
      if (!destroyed) apply(next);
    },
    destroy: base.destroy,
  };
}
