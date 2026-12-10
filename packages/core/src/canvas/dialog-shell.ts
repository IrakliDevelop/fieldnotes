import { ensurePaletteStyles } from './palette-styles';
import { DEFAULT_THEME, LIGHT_THEME_TOKENS } from './theme';
import type { ResolvedTheme } from './theme';

export interface DialogShellOptions {
  container: HTMLElement;
  root: HTMLElement;
  initialFocus: HTMLElement;
  /** The one element whose mousedown/pointerdown keeps the default (caret placement). */
  textInput?: HTMLElement;
  theme?: ResolvedTheme;
  onKeyDown(event: KeyboardEvent): void;
  onDismiss(): void;
}

function pathIncludes(event: Event, node: Node): boolean {
  return event.composedPath().includes(node);
}

/** Mounts `root`, traps focus, isolates its keys, dismisses on Escape or an outside pointerdown. Returns dispose. */
export function openDialogShell(options: DialogShellOptions): () => void {
  const {
    container,
    root,
    initialFocus,
    textInput,
    onKeyDown,
    onDismiss,
    theme = DEFAULT_THEME,
  } = options;
  const doc = container.ownerDocument;
  const eventRoot = container.getRootNode();
  const hasSeparateDocumentRoot = eventRoot !== doc;
  root.tabIndex = -1;
  root.classList.add('fieldnotes-dialog');
  if (theme.base === 'dark') {
    root.dataset.fieldnotesTheme = 'dark';
    root.style.colorScheme = 'dark';
  }
  if (theme.tokens.paletteBackground !== LIGHT_THEME_TOKENS.paletteBackground) {
    root.style.setProperty('--fieldnotes-palette-theme-bg', theme.tokens.paletteBackground);
  }
  if (theme.tokens.paletteBorder !== LIGHT_THEME_TOKENS.paletteBorder) {
    root.style.setProperty('--fieldnotes-palette-theme-border', theme.tokens.paletteBorder);
  }
  if (theme.tokens.paletteShadow !== LIGHT_THEME_TOKENS.paletteShadow) {
    root.style.setProperty('--fieldnotes-palette-theme-shadow', theme.tokens.paletteShadow);
  }
  if (theme.tokens.paletteText !== LIGHT_THEME_TOKENS.paletteText) {
    root.style.setProperty('--fieldnotes-palette-theme-fg', theme.tokens.paletteText);
  }
  if (theme.tokens.paletteActive !== LIGHT_THEME_TOKENS.paletteActive) {
    root.style.setProperty('--fieldnotes-palette-theme-active', theme.tokens.paletteActive);
  }
  if (theme.tokens.paletteMuted !== LIGHT_THEME_TOKENS.paletteMuted) {
    root.style.setProperty('--fieldnotes-palette-theme-muted', theme.tokens.paletteMuted);
  }
  if (theme.tokens.focusRing !== LIGHT_THEME_TOKENS.focusRing) {
    root.style.setProperty('--fieldnotes-palette-theme-focus-ring', theme.tokens.focusRing);
  }
  Object.assign(root.style, {
    position: 'fixed',
    top: '10vh',
    left: '50%',
    transform: 'translateX(-50%)',
    width: 'min(560px, 92vw)',
    zIndex: '2147483647',
  });
  ensurePaletteStyles(container.getRootNode());
  container.append(root);
  initialFocus.focus({ preventScroll: true });

  const onRootKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onDismiss();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = [
        ...root.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ];
      if (focusable.length) {
        const index = focusable.findIndex((element) => element === doc.activeElement);
        const next = event.shiftKey
          ? index <= 0
            ? focusable.length - 1
            : index - 1
          : index === focusable.length - 1
            ? 0
            : index + 1;
        focusable[next]?.focus({ preventScroll: true });
      }
      event.preventDefault();
      return;
    }
    onKeyDown(event);
  };
  const onRootPointer = (event: MouseEvent | PointerEvent) => {
    if (event.target !== textInput) event.preventDefault();
  };
  const onDocumentKeyDown: EventListener = (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (
      event.key !== 'Escape' ||
      event
        .composedPath()
        .some((node) => node instanceof Element && node.classList.contains('fieldnotes-dialog'))
    ) {
      return;
    }
    const target = event.target;
    if (target !== doc.body && target !== null && !pathIncludes(event, container)) return;
    event.preventDefault();
    event.stopPropagation();
    onDismiss();
  };
  const seenPointerEvents = new WeakSet<Event>();
  const onRootPointerDown: EventListener = (event) => {
    if (!(event instanceof PointerEvent)) return;
    seenPointerEvents.add(event);
    if (!pathIncludes(event, root)) onDismiss();
  };
  const onDocumentPointerDown: EventListener = (event) => {
    if (!(event instanceof PointerEvent) || seenPointerEvents.has(event)) return;
    if (!pathIncludes(event, root)) onDismiss();
  };
  root.addEventListener('keydown', onRootKeyDown);
  root.addEventListener('mousedown', onRootPointer);
  root.addEventListener('pointerdown', onRootPointer);
  eventRoot.addEventListener('keydown', onDocumentKeyDown, true);
  if (hasSeparateDocumentRoot) doc.addEventListener('keydown', onDocumentKeyDown, true);
  const timer = setTimeout(() => {
    eventRoot.addEventListener('pointerdown', onRootPointerDown);
    if (hasSeparateDocumentRoot) doc.addEventListener('pointerdown', onDocumentPointerDown);
  }, 0);
  return () => {
    root.removeEventListener('keydown', onRootKeyDown);
    root.removeEventListener('mousedown', onRootPointer);
    root.removeEventListener('pointerdown', onRootPointer);
    eventRoot.removeEventListener('keydown', onDocumentKeyDown, true);
    if (hasSeparateDocumentRoot) doc.removeEventListener('keydown', onDocumentKeyDown, true);
    clearTimeout(timer);
    eventRoot.removeEventListener('pointerdown', onRootPointerDown);
    if (hasSeparateDocumentRoot) doc.removeEventListener('pointerdown', onDocumentPointerDown);
    root.remove();
  };
}

/** Focuses `opener` when it is a connected element other than body and outside `root`, else the board, unless focus already moved outside the dialog. */
export function focusBoard(wrapper: HTMLElement, root: HTMLElement, opener: Element | null): void {
  const doc = root.ownerDocument;
  const active = doc.activeElement;
  if (active !== null && active !== doc.body && active !== root && !root.contains(active)) return;
  const returnTo =
    opener instanceof HTMLElement &&
    opener.isConnected &&
    opener !== doc.body &&
    !root.contains(opener)
      ? opener
      : wrapper;
  returnTo.focus({ preventScroll: true });
}
