import type { ResolvedTheme, Viewport } from '@fieldnotes/core';
import { injectStyles, requireDocument } from './inject-styles';
import { DEFAULT_UI_STRINGS } from './strings';
import type { UiStrings } from './strings';
import type { PieceOptions } from './types';

// Core binds these to select.cycle and the nudges; inside a piece they belong to the browser.
const ISOLATED_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
// Inputs that keep focus after a pointer change would swallow core's shortcuts.
const POINTER_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'color']);

// tagName, not instanceof: an element from another frame has its own classes.
const isInput = (target: EventTarget | null): target is HTMLInputElement =>
  target !== null && 'tagName' in target && target.tagName === 'INPUT';

let idCount = 0;
/** `fieldnotes-ui-<prefix>-<n>`, unique per page. */
export function nextId(prefix: string): string {
  return `fieldnotes-ui-${prefix}-${++idCount}`;
}

export interface PieceBase {
  readonly element: HTMLDivElement;
  readonly strings: UiStrings;
  /** Runs on destroy, in reverse order. */
  onCleanup(dispose: () => void): void;
  setStrings(overrides: Partial<UiStrings> | undefined): void;
  /** Focuses the board wrapper, so Space pans and Enter edits. */
  focusBoard(): void;
  destroy(): void;
}

/** `className` is one or more space-separated class names (split before `classList.add`). */
export function createPieceBase(
  viewport: Viewport,
  className: string,
  options: PieceOptions = {},
): PieceBase {
  const doc = options.document ?? requireDocument();
  const element = doc.createElement('div');
  element.classList.add('fieldnotes-ui', ...className.split(/\s+/).filter(Boolean));
  const cleanups: (() => void)[] = [];
  let strings: UiStrings = { ...DEFAULT_UI_STRINGS, ...options.strings };
  let destroyed = false;

  const applyTheme = (theme: ResolvedTheme) => {
    element.dataset.fieldnotesTheme = theme.base;
    element.style.colorScheme = theme.base;
    // Undeclared in the stylesheet, so nested pieces inherit it instead of resetting it.
    element.style.setProperty('--fieldnotes-ui-board-focus-ring', theme.tokens.focusRing);
  };
  // ui chrome sits beside the board wrapper, so it mirrors the wrapper's motion attribute.
  const applyMotion = (reduced: boolean) => {
    element.dataset.fieldnotesMotion = reduced ? 'reduced' : 'full';
  };
  const isolateKeys = (event: KeyboardEvent) => {
    if (ISOLATED_KEYS.has(event.key)) event.stopPropagation();
  };
  const focusBoard = () => viewport.domLayer.parentElement?.focus({ preventScroll: true });
  // Only a pointer click (detail > 0) that left focus on its button; a handler that moved focus wins.
  const onClick = (event: MouseEvent) => {
    const focused = doc.activeElement;
    if (event.detail === 0 || focused?.tagName !== 'BUTTON' || !element.contains(focused)) return;
    if (event.composedPath().includes(focused)) focusBoard();
  };
  // The pointerdown's path, so a press on a label's text still counts for its input.
  let pointerPath: readonly EventTarget[] = [];
  const onPointerDown = (event: PointerEvent) => {
    pointerPath = event.composedPath();
  };
  const forgetPointer = () => {
    pointerPath = [];
  };
  const onChange = (event: Event) => {
    const input = event.target;
    const path = pointerPath;
    pointerPath = [];
    if (!isInput(input) || !POINTER_INPUT_TYPES.has(input.type)) return;
    const labels = [...(input.labels ?? [])];
    if (path.includes(input) || labels.some((label) => path.includes(label))) focusBoard();
  };
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    for (const dispose of cleanups.splice(0).reverse()) dispose();
    element.remove();
  };

  applyTheme(viewport.getTheme());
  cleanups.push(viewport.onThemeChange(applyTheme));
  applyMotion(viewport.isMotionReduced());
  cleanups.push(viewport.onMotionChange(applyMotion));
  if (options.injectStyles !== false) injectStyles(options.styleRoot ?? doc);
  cleanups.push(viewport.addKeyboardScope(element));
  element.addEventListener('keydown', isolateKeys);
  cleanups.push(() => element.removeEventListener('keydown', isolateKeys));
  element.addEventListener('click', onClick);
  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('change', onChange);
  element.addEventListener('keydown', forgetPointer);
  cleanups.push(() => {
    element.removeEventListener('click', onClick);
    element.removeEventListener('pointerdown', onPointerDown);
    element.removeEventListener('change', onChange);
    element.removeEventListener('keydown', forgetPointer);
  });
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
    focusBoard,
    destroy,
  };
}
