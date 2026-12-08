import type { ResolvedTheme, Viewport } from '@fieldnotes/core';
import { injectStyles, requireDocument } from './inject-styles';
import { DEFAULT_UI_STRINGS } from './strings';
import type { UiStrings } from './strings';
import type { PieceOptions } from './types';

// Core binds these to select.cycle and the nudges; inside a piece they belong to the browser.
const ISOLATED_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

export interface PieceBase {
  readonly element: HTMLDivElement;
  readonly strings: UiStrings;
  /** Runs on destroy, in reverse order. */
  onCleanup(dispose: () => void): void;
  setStrings(overrides: Partial<UiStrings> | undefined): void;
  destroy(): void;
}

/** `className` is one or more space-separated class names (split before `classList.add`). */
export function createPieceBase(
  viewport: Viewport,
  className: string,
  options: PieceOptions = {},
): PieceBase {
  const element = requireDocument().createElement('div');
  element.classList.add('fieldnotes-ui', ...className.split(/\s+/).filter(Boolean));
  const cleanups: (() => void)[] = [];
  let strings: UiStrings = { ...DEFAULT_UI_STRINGS, ...options.strings };
  let destroyed = false;

  const applyTheme = (theme: ResolvedTheme) => {
    element.dataset.fieldnotesTheme = theme.base;
    element.style.colorScheme = theme.base;
  };
  const isolateKeys = (event: KeyboardEvent) => {
    if (ISOLATED_KEYS.has(event.key)) event.stopPropagation();
  };
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    for (const dispose of cleanups.splice(0).reverse()) dispose();
    element.remove();
  };

  applyTheme(viewport.getTheme());
  cleanups.push(viewport.onThemeChange(applyTheme));
  if (options.injectStyles !== false) injectStyles(options.styleRoot);
  cleanups.push(viewport.addKeyboardScope(element));
  element.addEventListener('keydown', isolateKeys);
  cleanups.push(() => element.removeEventListener('keydown', isolateKeys));
  cleanups.push(viewport.onDestroy(destroy));

  return {
    element,
    get strings() {
      return strings;
    },
    onCleanup: (dispose) => {
      if (destroyed) dispose();
      else cleanups.push(dispose);
    },
    setStrings: (overrides) => {
      strings = { ...DEFAULT_UI_STRINGS, ...overrides };
    },
    destroy,
  };
}
