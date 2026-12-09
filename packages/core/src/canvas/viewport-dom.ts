import { ensureBoardStyles } from './board-styles';
import type { ResolvedTheme } from './theme';

/** Adds class `fieldnotes-board` and calls ensureBoardStyles(root); Viewport passes container.getRootNode(). */
export function createWrapper(root: Node): HTMLDivElement {
  const el = document.createElement('div');
  el.classList.add('fieldnotes-board');
  ensureBoardStyles(root);
  Object.assign(el.style, {
    position: 'relative',
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    overscrollBehavior: 'none',
    userSelect: 'none',
    webkitUserSelect: 'none',
  });
  return el;
}

/** Sets data-fieldnotes-theme and --fieldnotes-theme-focus-ring. */
export function applyBoardTheme(wrapper: HTMLElement, theme: ResolvedTheme): void {
  wrapper.dataset.fieldnotesTheme = theme.base;
  wrapper.style.setProperty('--fieldnotes-theme-focus-ring', theme.tokens.focusRing);
}

/** The palette status node's off-screen style, shared. */
export function visuallyHidden(el: HTMLElement): void {
  Object.assign(el.style, {
    position: 'absolute',
    width: '1px',
    height: '1px',
    padding: '0',
    margin: '-1px',
    overflow: 'hidden',
    clip: 'rect(0, 0, 0, 0)',
    whiteSpace: 'nowrap',
    border: '0',
  });
}

export function createCanvas(): HTMLCanvasElement {
  const el = document.createElement('canvas');
  Object.assign(el.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    height: '100%',
  });
  return el;
}

export function createDomLayer(): HTMLDivElement {
  const el = document.createElement('div');
  Object.assign(el.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    transformOrigin: '0 0',
  });
  return el;
}

export function createPaintStack(): HTMLDivElement {
  const el = createDomLayer();
  el.dataset['fieldnotesPaintStack'] = '';
  el.style.transformOrigin = '';
  return el;
}
