import { notifyEach, reportFailure } from '../core/report-failure';
import { DEFAULT_A11Y_STRINGS, fillTemplate } from './a11y-strings';
import type { A11yStrings } from './a11y-strings';
import { DEFAULT_PALETTE_STRINGS } from './palette-strings';
import type { PaletteStrings } from './palette-strings';
import type { ViewportOptions } from './viewport-options';

/** Values an entry is filled with. */
export type StringValues = Readonly<Record<string, string | number>>;
/** A plain template with `{name}` slots, or a function of the values. */
export type StringEntry<V extends StringValues = StringValues> = string | ((values: V) => string);

/** Key names formatBinding prints; Mac modifier symbols, arrows and ⌫ are not entries. */
export interface KeyStrings {
  readonly ctrl: string;
  readonly alt: string;
  readonly shift: string;
  readonly meta: string;
  readonly space: string;
  readonly escape: string;
  readonly delete: string;
  readonly backspace: string;
  readonly enter: string;
  readonly tab: string;
  readonly home: string;
  readonly end: string;
  readonly pageup: string;
  readonly pagedown: string;
}

const DEFAULT_ACTION_LABELS = {
  'edit.delete': 'Delete',
  'select.none': 'Deselect',
  'edit.undo': 'Undo',
  'edit.redo': 'Redo',
  'select.all': 'Select all',
  'select.cycle': 'Next selection',
  'select.cycle-reverse': 'Previous selection',
  'edit.copy': 'Copy',
  'edit.paste': 'Paste',
  'edit.duplicate': 'Duplicate',
  'arrange.bring-forward': 'Bring Forward',
  'arrange.send-backward': 'Send Backward',
  'arrange.bring-to-front': 'Bring to Front',
  'arrange.send-to-back': 'Send to Back',
  'selection.frame': 'Frame selection',
  'selection.remove-from-frame': 'Remove from frame',
  'selection.dissolve-frame': 'Dissolve frame',
  'view.zoom-to-fit': 'Zoom to fit',
  'view.zoom-in': 'Zoom in',
  'view.zoom-out': 'Zoom out',
  'view.zoom-reset': 'Reset zoom',
  'arrange.group': 'Group',
  'arrange.ungroup': 'Ungroup',
  'edit.cut': 'Cut',
  'arrange.toggle-lock:lock': 'Lock',
  'arrange.toggle-lock:unlock': 'Unlock',
  'arrange.rotate-cw': 'Rotate 90° CW',
  'arrange.rotate-ccw': 'Rotate 90° CCW',
  'arrange.nudge-left': 'Nudge left',
  'arrange.nudge-right': 'Nudge right',
  'arrange.nudge-up': 'Nudge up',
  'arrange.nudge-down': 'Nudge down',
  'link.set:add': 'Add link',
  'link.set:edit': 'Edit link',
  'link.remove': 'Remove link',
  'link.open': 'Open link',
  'selection.edit-text': 'Edit text',
  'arrange.align-left': 'Align left',
  'arrange.align-center': 'Align center',
  'arrange.align-right': 'Align right',
  'arrange.align-top': 'Align top',
  'arrange.align-middle': 'Align middle',
  'arrange.align-bottom': 'Align bottom',
  'arrange.distribute-horizontal': 'Distribute horizontally',
  'arrange.distribute-vertical': 'Distribute vertically',
  'arrange.flip-horizontal': 'Flip horizontally',
  'arrange.flip-vertical': 'Flip vertically',
  'presentation.start': 'Present',
  'presentation.exit': 'Exit presentation',
  'presentation.next': 'Next slide',
  'presentation.previous': 'Previous slide',
  'palette.open': 'Command palette',
  'palette.help': 'Keyboard shortcuts',
} as const;

// Literal-typed so tool classes declare `readonly label: "Hand tool"`, not string.
export const DEFAULT_TOOL_NAMES = {
  select: 'Select tool',
  hand: 'Hand tool',
  pencil: 'Pencil tool',
  eraser: 'Eraser tool',
  arrow: 'Arrow tool',
  note: 'Note tool',
  image: 'Image tool',
  text: 'Text tool',
  shape: 'Shape tool',
  frame: 'Frame tool',
  laser: 'Laser tool',
  ping: 'Ping tool',
} as const;

type ActionLabelKey = keyof typeof DEFAULT_ACTION_LABELS;
type ToolNameKey = keyof typeof DEFAULT_TOOL_NAMES;

/** Everything core says, by section. */
export interface BoardStrings {
  /** By action id; `<id>:<face>` for an action with two faces. Extra keys label plugin actions. */
  readonly actions: Readonly<Record<ActionLabelKey, string>> & Readonly<Record<string, string>>;
  /** By tool name. */
  readonly tools: Readonly<Record<ToolNameKey, string>> & Readonly<Record<string, string>>;
  readonly keys: KeyStrings;
  /** The fixed rows of the shortcuts help. */
  readonly help: {
    readonly paste: string;
    readonly selectFirst: string;
    readonly contextMenu: string;
    readonly resultsMove: string;
    readonly resultsRun: string;
    readonly paletteClose: string;
    readonly slideNext: string;
    readonly slidePrevious: string;
    readonly slideFirst: string;
    readonly slideLast: string;
    readonly presentationEnd: string;
  };
  readonly palette: PaletteStrings;
  readonly a11y: A11yStrings;
  readonly editor: {
    readonly placeholder: string;
    readonly linkPlaceholder: string;
    /** The placeholder of an html element with no mount handler. */
    readonly htmlWidget: string;
    readonly htmlTypeWidget: StringEntry<{ type: string }>;
    /** Font-size preset names by size in px. */
    readonly fontSizes: Readonly<Record<string, string>>;
  };
  readonly names: { readonly frame: string; readonly layer: StringEntry<{ n: number }> };
  readonly minimap: { readonly expand: string; readonly collapse: string };
  /** Other packages and plugins; keys prefixed by owner, `vtt.distance`. */
  readonly extra: Readonly<Record<string, StringEntry>>;
}

/** Any section and key may be left out; a missing key falls back on its own. */
export interface BoardStringsInput {
  readonly actions?: Readonly<Record<string, string>>;
  readonly tools?: Readonly<Record<string, string>>;
  readonly keys?: Partial<KeyStrings>;
  readonly help?: Partial<BoardStrings['help']>;
  readonly palette?: Partial<PaletteStrings>;
  readonly a11y?: Partial<A11yStrings>;
  readonly editor?: Partial<BoardStrings['editor']>;
  readonly names?: Partial<BoardStrings['names']>;
  readonly minimap?: Partial<BoardStrings['minimap']>;
  readonly extra?: Readonly<Record<string, StringEntry>>;
}

/** The English table. Copy it, translate it, pass it as `strings`. */
export const DEFAULT_BOARD_STRINGS: BoardStrings = {
  actions: DEFAULT_ACTION_LABELS,
  tools: DEFAULT_TOOL_NAMES,
  keys: {
    ctrl: 'Ctrl',
    alt: 'Alt',
    shift: 'Shift',
    meta: 'Win',
    space: 'Space',
    escape: 'Esc',
    delete: 'Del',
    backspace: 'Backspace',
    enter: 'Enter',
    tab: 'Tab',
    home: 'Home',
    end: 'End',
    pageup: 'PgUp',
    pagedown: 'PgDn',
  },
  help: {
    paste: 'Paste',
    selectFirst: 'Select the first element',
    contextMenu: 'Open the context menu',
    resultsMove: 'Move through results',
    resultsRun: 'Run the action or go to the element',
    paletteClose: 'Close the palette',
    slideNext: 'Next slide',
    slidePrevious: 'Previous slide',
    slideFirst: 'First slide',
    slideLast: 'Last slide',
    presentationEnd: 'End the presentation',
  },
  palette: DEFAULT_PALETTE_STRINGS,
  a11y: DEFAULT_A11Y_STRINGS,
  editor: {
    placeholder: 'Type…',
    linkPlaceholder: 'https://',
    htmlWidget: 'HTML widget',
    htmlTypeWidget: '{type} widget',
    fontSizes: { '14': 'Small', '18': 'Normal', '24': 'Large', '32': 'Heading' },
  },
  names: { frame: 'Frame', layer: 'Layer {n}' },
  minimap: { expand: 'Expand minimap', collapse: 'Collapse minimap' },
  extra: {},
};

function defined<T extends object>(layer: Partial<T> | undefined): Partial<T> {
  const out: Partial<T> = {};
  if (!layer) return out;
  for (const key in layer) if (layer[key] !== undefined) out[key] = layer[key];
  return out;
}

/** Internal: `record[key]` when the record owns it, so `constructor` never reads Object.prototype. */
export function own<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Internal: `layers` over `base`, per key; undefined values skipped. */
export function merge<T extends object>(base: T, layers: readonly (Partial<T> | undefined)[]): T {
  let out = base;
  for (const layer of layers) out = { ...out, ...defined(layer) };
  return out;
}

// Layers run bottom to top; each key takes the topmost defined value.
function resolveLayers(layers: readonly (BoardStringsInput | undefined)[]): BoardStrings {
  const d = DEFAULT_BOARD_STRINGS;
  const pick = <K extends keyof BoardStringsInput>(key: K) => layers.map((layer) => layer?.[key]);
  return {
    actions: merge(d.actions, pick('actions')),
    tools: merge(d.tools, pick('tools')),
    keys: merge(d.keys, pick('keys')),
    help: merge(d.help, pick('help')),
    palette: {
      ...merge(d.palette, pick('palette')),
      groups: merge(
        d.palette.groups,
        layers.map((layer) => layer?.palette?.groups),
      ),
      types: merge(
        d.palette.types,
        layers.map((layer) => layer?.palette?.types),
      ),
    },
    a11y: {
      ...merge(d.a11y, pick('a11y')),
      kinds: merge(
        d.a11y.kinds,
        layers.map((layer) => layer?.a11y?.kinds),
      ),
    },
    editor: {
      ...merge(d.editor, pick('editor')),
      fontSizes: merge(
        d.editor.fontSizes,
        layers.map((layer) => layer?.editor?.fontSizes),
      ),
    },
    names: merge(d.names, pick('names')),
    minimap: merge(d.minimap, pick('minimap')),
    extra: merge(d.extra, pick('extra')),
  };
}

/** `fallback` under `input`, both over the defaults, per key; nested records one level deeper; undefined values skipped. */
export function resolveBoardStrings(
  input?: BoardStringsInput,
  fallback?: BoardStringsInput,
): BoardStrings {
  return resolveLayers([fallback, input]);
}

/** Fills `{name}` slots, or calls a function entry; a throwing function is reported and gives ''. */
export function formatString<V extends StringValues>(entry: StringEntry<V>, values: V): string {
  if (typeof entry === 'string') return fillTemplate(entry, values);
  try {
    return entry(values);
  } catch (error) {
    reportFailure(error, 'string entry failed');
    return '';
  }
}

/** The old options as one fallback layer. */
export function legacyStrings(
  options: Pick<ViewportOptions, 'a11y' | 'placeholder' | 'fontSizePresets'>,
): BoardStringsInput {
  const editor: { placeholder?: string; fontSizes?: Record<string, string> } = {};
  if (options.placeholder !== undefined) editor.placeholder = options.placeholder;
  if (options.fontSizePresets) {
    editor.fontSizes = Object.fromEntries(
      options.fontSizePresets.map(({ label, size }) => [String(size), label]),
    );
  }
  const a11y = options.a11y?.strings;
  return {
    ...(a11y && { a11y }),
    ...(Object.keys(editor).length > 0 && { editor }),
  };
}

/** The host table over fallback layers, resolved once per change. */
export class BoardStringsSource {
  private host: BoardStringsInput | undefined;
  private readonly fallbacks: BoardStringsInput[] = [];
  private readonly listeners = new Set<(strings: BoardStrings) => void>();
  private resolved: BoardStrings;

  constructor(input?: BoardStringsInput, fallback?: BoardStringsInput) {
    this.host = input;
    if (fallback) this.fallbacks.push(fallback);
    this.resolved = this.resolve();
  }

  /** The resolved table; the same object until the next set or addFallback. */
  get(): BoardStrings {
    return this.resolved;
  }

  /** What the host last passed. */
  input(): BoardStringsInput | undefined {
    return this.host;
  }

  /** Replaces the host table and notifies once. */
  set(input?: BoardStringsInput): void {
    this.host = input;
    this.resolved = this.resolve();
    const strings = this.resolved;
    notifyEach(
      [...this.listeners].map((listener) => () => listener(strings)),
      'onStringsChange listener failed',
    );
  }

  /** Adds a layer under the host table and over earlier layers; no event. Returns its remover. */
  addFallback(layer: BoardStringsInput): () => void {
    this.fallbacks.push(layer);
    this.resolved = this.resolve();
    return () => {
      const index = this.fallbacks.indexOf(layer);
      if (index === -1) return;
      this.fallbacks.splice(index, 1);
      this.resolved = this.resolve();
    };
  }

  onChange(listener: (strings: BoardStrings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Drops listeners. */
  dispose(): void {
    this.listeners.clear();
  }

  private resolve(): BoardStrings {
    return resolveLayers([...this.fallbacks, this.host]);
  }
}
