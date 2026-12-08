import type { Viewport } from '@fieldnotes/core';
import { layoutTier } from './layout-tier';
import { createPieceBase } from './piece';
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
}

/** The editor mountEditor placed; a piece left out is null. */
export interface MountedEditor {
  readonly element: HTMLElement;
  readonly toolbar: UiPiece<ToolbarOptions> | null;
  readonly zoomBar: UiPiece<ZoomBarOptions> | null;
  readonly themeSwitch: UiPiece<ThemeSwitchOptions> | null;
  update(options?: EditorOptions): void;
  destroy(): void;
}

// nodeType 11 (DOCUMENT_FRAGMENT_NODE), not instanceof: another frame has its own ShadowRoot class.
const isShadowRoot = (node: Node): node is ShadowRoot => node.nodeType === 11 && 'host' in node;

/** Places the toolbar, zoom bar and theme switch as islands that follow the container's size. */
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

  /** Creates, updates or destroys one piece; returns what is mounted afterwards. */
  const place = <O>(
    piece: UiPiece<O> | null,
    next: O | false,
    create: (viewport: Viewport, options: O) => UiPiece<O>,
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
    root.append(made.element);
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
    toolbar = place(toolbar, next.toolbar !== false && merge(common, next.toolbar), createToolbar);
    zoomBar = place(zoomBar, next.zoomBar !== false && merge(common, next.zoomBar), createZoomBar);
    themeSwitch = place(
      themeSwitch,
      next.themeSwitch !== false && merge(common, next.themeSwitch),
      createThemeSwitch,
    );
  };
  // Same guard as core: matchMedia is missing in some DOM test environments.
  const fine: MediaQueryList | undefined = view.matchMedia?.('(pointer: fine)');
  const layout = () => {
    root.dataset.fieldnotesUiLayout = layoutTier(container.clientWidth, fine?.matches ?? false);
  };

  apply(options);
  layout();
  container.append(root);
  if (typeof view.ResizeObserver !== 'undefined') {
    const observer = new view.ResizeObserver(layout);
    observer.observe(container);
    base.onCleanup(() => observer.disconnect());
  }
  if (fine) {
    fine.addEventListener('change', layout);
    base.onCleanup(() => fine.removeEventListener('change', layout));
  }
  // Cleanups run in reverse, so the pieces go before the root.
  base.onCleanup(() => {
    destroyed = true;
    toolbar?.destroy();
    zoomBar?.destroy();
    themeSwitch?.destroy();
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
    update: (next = {}) => {
      if (!destroyed) apply(next);
    },
    destroy: base.destroy,
  };
}
