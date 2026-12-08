import { createField } from './controls';
import { injectStyles, requireDocument } from './inject-styles';
import { DEFAULT_UI_STRINGS } from './strings';
import type { PieceOptions, UiPiece } from './types';

/** A swatch colour, optionally with its own label. */
export type ColorSwatch = string | { readonly color: string; readonly label: string };

/** The stroke palette. */
export const DEFAULT_SWATCHES: readonly ColorSwatch[] = [
  '#1e1e1e',
  '#e03131',
  '#2f9e44',
  '#1971c2',
  '#f08c00',
  '#9c36b5',
  '#868e96',
  '#ffffff',
];

/** The fill palette. */
export const DEFAULT_FILL_SWATCHES: readonly ColorSwatch[] = [
  '#ffc9c9',
  '#b2f2bb',
  '#a5d8ff',
  '#ffec99',
  '#eebefa',
  '#e9ecef',
];

/** Options for `createColorPicker`. */
export interface ColorPickerOptions extends PieceOptions {
  /** Visible label and accessible name of the group. */
  label: string;
  /** The current colour, 'none', or undefined when there is none to show (mixed). */
  value?: string;
  /** Default DEFAULT_SWATCHES. */
  swatches?: readonly ColorSwatch[];
  /** Adds a swatch that reports 'none'. Default false. */
  allowNone?: boolean;
  /** Marks the group as mixed. Default false. */
  mixed?: boolean;
  /** Sets data-fieldnotes-theme when the picker is used outside a piece. */
  theme?: 'light' | 'dark';
  /** Called once per user choice: a swatch click, a committed hex value, or the colour input closing. */
  onChange(color: string): void;
}

/** Lower-case `#rrggbb` for `#rgb` or `#rrggbb` in any case, else undefined. */
function normalizeHex(text: string): string | undefined {
  const hex = text.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(hex)) return hex;
  if (!/^#[0-9a-f]{3}$/.test(hex)) return undefined;
  return `#${[...hex.slice(1)].map((c) => c + c).join('')}`;
}

/** A swatch grid, a hex field and the browser's colour input; usable alone or inside a panel. */
export function createColorPicker(options: ColorPickerOptions): UiPiece<ColorPickerOptions> {
  const doc = options.document ?? requireDocument();
  let current = options;
  const field = createField(doc, current.label);
  const { element, body } = field;
  element.classList.add('fieldnotes-ui', 'fieldnotes-ui-color-picker');
  const caption = element.querySelector('.fieldnotes-ui-field-label');
  const grid = doc.createElement('div');
  grid.className = 'fieldnotes-ui-choices';

  const moreLabel = doc.createElement('label');
  moreLabel.className = 'fieldnotes-ui-swatch fieldnotes-ui-swatch-more';
  const more = doc.createElement('input');
  more.type = 'color';
  more.className = 'fieldnotes-ui-color-input';
  moreLabel.append(more);
  // `change` fires once when the browser's picker closes; `input` fires on every drag.
  more.addEventListener('change', () => current.onChange(more.value));

  const hex = doc.createElement('input');
  hex.type = 'text';
  hex.className = 'fieldnotes-ui-hex';
  hex.maxLength = 7;
  hex.spellcheck = false;
  let shown = '';
  const commitHex = () => {
    const next = normalizeHex(hex.value);
    hex.value = next ?? shown;
    // Enter is followed by a `change` on blur; the second one finds nothing new.
    if (next === undefined || next === shown) return;
    shown = next;
    current.onChange(next);
  };
  hex.addEventListener('change', commitHex);
  hex.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitHex();
    }
    // A sheet closes on a bubbling Escape; here Escape only restores the field.
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hex.value = shown;
    }
  });
  body.append(grid, moreLabel, hex);

  let swatchKey = '';
  let swatchButtons: { button: HTMLButtonElement; color: string }[] = [];
  const renderSwatches = (swatches: readonly { color: string; label: string }[]) => {
    // Rebuilding only on a palette change keeps a focused swatch across value updates.
    const key = JSON.stringify(swatches);
    if (key === swatchKey) return;
    swatchKey = key;
    swatchButtons = swatches.map(({ color, label }) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'fieldnotes-ui-swatch';
      button.setAttribute('aria-label', label);
      button.title = label;
      const chip = doc.createElement('span');
      chip.className = 'fieldnotes-ui-swatch-chip';
      if (color === 'none') button.classList.add('fieldnotes-ui-swatch-none');
      else chip.style.background = color;
      button.append(chip);
      button.addEventListener('click', () => current.onChange(color));
      return { button, color };
    });
    grid.replaceChildren(...swatchButtons.map(({ button }) => button));
  };

  const render = () => {
    const strings = { ...DEFAULT_UI_STRINGS, ...current.strings };
    element.setAttribute('aria-label', current.label);
    if (caption) caption.textContent = current.label;
    if (current.theme) {
      element.dataset.fieldnotesTheme = current.theme;
      element.style.colorScheme = current.theme;
    } else {
      delete element.dataset.fieldnotesTheme;
      element.style.removeProperty('color-scheme');
    }
    const mixed = current.mixed ?? false;
    field.setMixed(mixed, strings.mixed);
    const swatches = (current.swatches ?? DEFAULT_SWATCHES).map((s) =>
      typeof s === 'string' ? { color: s, label: s } : s,
    );
    if (current.allowNone) swatches.unshift({ color: 'none', label: strings.colorNone });
    renderSwatches(swatches);
    const value = mixed ? undefined : current.value?.toLowerCase();
    for (const { button, color } of swatchButtons) {
      button.setAttribute('aria-pressed', String(color.toLowerCase() === value));
    }
    more.setAttribute('aria-label', strings.colorMore);
    hex.setAttribute('aria-label', strings.colorHex);
    shown = (value && normalizeHex(value)) ?? '';
    more.value = shown || '#000000';
    // A focused field keeps what the user is typing.
    if (doc.activeElement !== hex) hex.value = shown;
  };

  render();
  if (options.injectStyles !== false) injectStyles(options.styleRoot ?? doc);

  return {
    element,
    update(next) {
      current = next ?? { label: current.label, onChange: current.onChange };
      render();
    },
    destroy() {
      element.remove();
    },
  };
}
