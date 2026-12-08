import type { Theme, Viewport } from '@fieldnotes/core';
import { createButton } from './button';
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
  let entries: { theme: Theme; button: HTMLButtonElement }[] = [];
  let destroyed = false;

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
    entries = [
      { theme: light, icon: 'sun', label: strings.themeLight },
      { theme: dark, icon: 'moon', label: strings.themeDark },
      { theme: system, icon: 'monitor', label: strings.themeSystem },
    ].map(({ theme, icon, label }) => {
      const button = createButton(doc, { label, icon });
      button.setAttribute('role', 'radio');
      button.addEventListener('click', () => viewport.setTheme(theme));
      return { theme, button };
    });
    root.replaceChildren(...entries.map(({ button }) => button));
    sync();
  };

  root.addEventListener('keydown', (event) => {
    // WAI-ARIA radiogroup: Down moves like Right, Up like Left.
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    if (!forward && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp') return;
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
