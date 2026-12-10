import type { StringEntry } from './board-strings';

/** Every phrase the board speaks to assistive technology; `{key}` marks a value filled in. */
export interface A11yStrings {
  readonly hint: string;
  readonly hintShortcuts: string;
  readonly selected: StringEntry<{ count: number }>;
  readonly selectionCleared: string;
  readonly one: string;
  readonly many: StringEntry<{ count: number }>;
  readonly deleted: StringEntry<{ elements: string; count: number }>;
  readonly duplicated: StringEntry<{ elements: string; count: number }>;
  readonly pasted: StringEntry<{ elements: string; count: number }>;
  readonly grouped: StringEntry<{ elements: string; count: number }>;
  readonly ungrouped: string;
  readonly flippedHorizontally: string;
  readonly flippedVertically: string;
  readonly locked: StringEntry<{ elements: string; count: number }>;
  readonly unlocked: StringEntry<{ elements: string; count: number }>;
  readonly undone: string;
  readonly redone: string;
  readonly slide: StringEntry<{ index: number; count: number }>;
  readonly slideTitled: StringEntry<{ index: number; count: number; title: string }>;
  readonly arrowFrom: StringEntry<{ element: string }>;
  readonly arrowTo: StringEntry<{ element: string }>;
  readonly editNote: string;
  readonly editText: string;
  readonly editLabel: string;
  /** The board's default accessible name; `A11yOptions.label` wins. */
  readonly board: string;
  readonly description: StringEntry<{ kind: string; text: string }>;
  readonly bold: string;
  readonly italic: string;
  readonly underline: string;
  readonly strikethrough: string;
  /** Spoken kind by element type, shape kind or extensionType. */
  readonly kinds: Readonly<Record<string, string>>;
}

/** Accessibility options for the board. */
export interface A11yOptions {
  /** The board's accessible name. Default 'Board'. */
  label?: string;
  strings?: Partial<A11yStrings>;
  /** False leaves out the live region; announce() then does nothing. Default true. */
  announce?: boolean;
  /** False leaves out role="application", the key hint and aria-describedby; label and live region stay. Default true. */
  application?: boolean;
}

/** The English phrases. */
export const DEFAULT_A11Y_STRINGS: A11yStrings = {
  hint: 'Press Enter to select the first element, Tab to move to the next one and Escape to clear the selection.',
  hintShortcuts: 'Press ? to list the keyboard shortcuts.',
  selected: '{count} elements selected',
  selectionCleared: 'Selection cleared',
  one: '1 element',
  many: '{count} elements',
  deleted: 'Deleted {elements}',
  duplicated: 'Duplicated {elements}',
  pasted: 'Pasted {elements}',
  grouped: 'Grouped {elements}',
  ungrouped: 'Ungrouped',
  flippedHorizontally: 'Flipped horizontally',
  flippedVertically: 'Flipped vertically',
  locked: 'Locked {elements}',
  unlocked: 'Unlocked {elements}',
  undone: 'Undone',
  redone: 'Redone',
  slide: 'Slide {index} of {count}',
  slideTitled: 'Slide {index} of {count}: {title}',
  arrowFrom: 'from {element}',
  arrowTo: 'to {element}',
  editNote: 'Note text',
  editText: 'Text',
  editLabel: 'Label',
  board: 'Board',
  description: '{kind}: {text}',
  bold: 'Bold',
  italic: 'Italic',
  underline: 'Underline',
  strikethrough: 'Strikethrough',
  kinds: {
    note: 'Note',
    text: 'Text',
    rectangle: 'Rectangle',
    ellipse: 'Ellipse',
    line: 'Line',
    arrow: 'Arrow',
    image: 'Image',
    stroke: 'Drawing',
    html: 'Embedded content',
    'core:frame': 'Frame',
  },
};

/** Shallow merge; `kinds` merged one level deeper, as resolvePaletteStrings does. */
export function resolveA11yStrings(overrides?: Partial<A11yStrings>): A11yStrings {
  return {
    ...DEFAULT_A11Y_STRINGS,
    ...overrides,
    kinds: { ...DEFAULT_A11Y_STRINGS.kinds, ...overrides?.kinds },
  };
}

/** Replaces each `{key}`. */
export function fillTemplate(
  template: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = values[key];
    return value === undefined ? match : String(value);
  });
}
