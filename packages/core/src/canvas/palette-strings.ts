import type { StringEntry } from './board-strings';

/** The strings used by the command palette and shortcuts help. */
export interface PaletteStrings {
  readonly placeholder: string;
  readonly noResults: string;
  /** Live result count; `{count}` is replaced with the number of rows. */
  readonly results: StringEntry<{ count: number }>;
  readonly actions: string;
  readonly board: string;
  readonly helpTitle: string;
  readonly close: string;
  /** Help section headings by action namespace; unknown namespaces show capitalised. */
  readonly groups: Readonly<Record<string, string>>;
  /** Result badge by element type (`extensionType` for extension elements); unknown shows the type. */
  readonly types: Readonly<Record<string, string>>;
}

/** Options for the command palette. */
export interface PaletteOptions {
  readonly strings?: Partial<PaletteStrings>;
}

/** Default strings used by the command palette and shortcuts help. */
export const DEFAULT_PALETTE_STRINGS: PaletteStrings = {
  placeholder: 'Search actions and the board',
  noResults: 'No matches. Try a shorter search.',
  results: 'Results: {count}',
  actions: 'Actions',
  board: 'On the board',
  helpTitle: 'Keyboard shortcuts',
  close: 'Close',
  groups: {
    edit: 'Edit',
    select: 'Select',
    arrange: 'Arrange',
    view: 'View',
    tool: 'Tools',
    palette: 'Palette',
    presentation: 'While presenting',
    selection: 'Selection',
    link: 'Link',
  },
  types: {
    note: 'Note',
    text: 'Text',
    arrow: 'Arrow',
    'core:frame': 'Frame',
  },
};

/** Merges palette string overrides with the defaults. */
export function resolvePaletteStrings(
  overrides: Partial<PaletteStrings> | undefined,
): PaletteStrings {
  return {
    ...DEFAULT_PALETTE_STRINGS,
    ...overrides,
    groups: { ...DEFAULT_PALETTE_STRINGS.groups, ...overrides?.groups },
    types: { ...DEFAULT_PALETTE_STRINGS.types, ...overrides?.types },
  };
}
