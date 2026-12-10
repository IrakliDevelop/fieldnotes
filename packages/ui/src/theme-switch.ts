import type { Theme, Viewport } from '@fieldnotes/core';
import { createButton } from './button';
import { isRtl } from './direction';
import { createPieceBase } from './piece';
import type { PieceOptions, UiPiece } from './types';

/** Options for createThemeSwitch. */
export interface ThemeSwitchOptions extends PieceOptions {
  /** The three choices, each a full theme spec. Default ['light', 'dark', 'system']. */
  themes?: readonly [Theme, Theme, Theme];
}

const DEFAULT_THEMES: readonly [Theme, Theme, Theme] = ['light', 'dark', 'system'];

/** Renders three radios that set the board theme and follow the current theme spec. */
export function createThemeSwitch(
  viewport: Viewport,
  options: ThemeSwitchOptions = {},
): UiPiece<ThemeSwitchOptions> {
  const base = createPieceBase(
    viewport,
    'fieldnotes-ui-theme-switch fieldnotes-ui-island',
    options,
  );
  const root = base.element;
  const doc = root.ownerDocument;
  root.setAttribute('role', 'radiogroup');
  let current = options;
  let destroyed = false;
  // Built once, so update() never replaces a node that may hold focus; render() sets each theme.
  const radio = (icon: string) => {
    const entry: { theme: Theme; button: HTMLButtonElement } = {
      theme: 'system',
      button: createButton(doc, { label: '', icon }),
    };
    entry.button.setAttribute('role', 'radio');
    entry.button.addEventListener('click', () => viewport.setTheme(entry.theme));
    return entry;
  };
  const entries = [radio('sun'), radio('moon'), radio('monitor')] as const;
  root.replaceChildren(...entries.map(({ button }) => button));

  const sync = () => {
    const spec = viewport.getThemeSpec();
    for (const { theme, button } of entries) {
      button.setAttribute('aria-checked', String(Object.is(theme, spec)));
    }
    const stop = entries.find(({ theme }) => Object.is(theme, spec)) ?? entries[0];
    for (const entry of entries) entry.button.tabIndex = entry === stop ? 0 : -1;
  };

  const render = () => {
    const { strings } = base;
    root.setAttribute('aria-label', strings.themeSwitch);
    const [light, dark, system] = current.themes ?? DEFAULT_THEMES;
    const slots = [
      [entries[0], light, strings.themeLight],
      [entries[1], dark, strings.themeDark],
      [entries[2], system, strings.themeSystem],
    ] as const;
    for (const [entry, theme, label] of slots) {
      entry.theme = theme;
      entry.button.setAttribute('aria-label', label);
      entry.button.title = label;
    }
    sync();
  };

  root.addEventListener('keydown', (event) => {
    // WAI-ARIA radiogroup: Down moves like the inline-end arrow, Up like the inline-start one.
    const [back, ahead] = isRtl(root) ? ['ArrowRight', 'ArrowLeft'] : ['ArrowLeft', 'ArrowRight'];
    const forward = event.key === ahead || event.key === 'ArrowDown';
    if (!forward && event.key !== back && event.key !== 'ArrowUp') return;
    const index = entries.findIndex(({ button }) => button === doc.activeElement);
    const next = entries.at(forward ? (index + 1) % entries.length : index - 1);
    if (!next) return;
    event.preventDefault();
    next.button.focus();
    viewport.setTheme(next.theme);
  });

  base.onCleanup(viewport.onThemeSpecChange(sync));
  base.onCleanup(() => {
    destroyed = true;
  });
  render();

  return {
    element: root,
    update: (next) => {
      if (destroyed) return;
      current = next ?? {};
      base.setStrings(current.strings);
      render();
    },
    destroy: base.destroy,
  };
}
