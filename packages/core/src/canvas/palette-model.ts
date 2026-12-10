import type { ActionDefinition } from '../actions/types';
import type { Bounds } from '../core/types';
import { foldText } from '../elements/scene-search';
import type { BoardStrings } from './board-strings';
import type { CameraView } from './camera-view';

interface HelpFixedRow {
  readonly group: string;
  readonly key: keyof BoardStrings['help'];
  readonly keys: readonly string[];
  readonly requires?: 'select.cycle' | 'context-menu';
}

/** Fixed shortcut rows that do not correspond to registered actions. */
export const FIXED_HELP_ROWS: readonly HelpFixedRow[] = [
  { group: 'edit', key: 'paste', keys: ['mod+v'] },
  { group: 'select', key: 'selectFirst', keys: ['enter'], requires: 'select.cycle' },
  { group: 'edit', key: 'contextMenu', keys: ['shift+f10'], requires: 'context-menu' },
  { group: 'palette', key: 'resultsMove', keys: ['arrowup', 'arrowdown'] },
  { group: 'palette', key: 'resultsRun', keys: ['enter'] },
  { group: 'palette', key: 'paletteClose', keys: ['escape'] },
  {
    group: 'presentation',
    key: 'slideNext',
    keys: ['arrowright', 'arrowdown', 'pagedown', 'space'],
  },
  {
    group: 'presentation',
    key: 'slidePrevious',
    keys: ['arrowleft', 'arrowup', 'pageup', 'shift+space'],
  },
  { group: 'presentation', key: 'slideFirst', keys: ['home'] },
  { group: 'presentation', key: 'slideLast', keys: ['end'] },
  { group: 'presentation', key: 'presentationEnd', keys: ['escape'] },
];

/** A command palette row for a registered action. */
export interface PaletteActionRow {
  readonly kind: 'action';
  readonly id: string;
  readonly label: string;
  readonly keys: readonly string[];
}

/** Searches enabled actions using palette ranking rules. */
export function searchActions(
  definitions: readonly ActionDefinition[],
  query: string,
  deps: {
    isEnabled(id: string): boolean;
    label(def: ActionDefinition): string;
    bindings: Readonly<Record<string, readonly string[]>>;
  },
): PaletteActionRow[] {
  const foldedQuery = foldText(query).trim();
  const matches: { row: PaletteActionRow; score: number; index: number }[] = [];

  for (const [index, definition] of definitions.entries()) {
    if (!deps.isEnabled(definition.id) || definition.id === 'palette.open') continue;

    const label = deps.label(definition);
    const row = {
      kind: 'action' as const,
      id: definition.id,
      label,
      keys: deps.bindings[definition.id] ?? [],
    };
    if (!foldedQuery) {
      matches.push({ row, score: 0, index });
      continue;
    }

    const foldedLabel = foldText(label);
    let score = -1;
    if (foldedLabel.startsWith(foldedQuery)) score = 0;
    else if (foldedLabel.split(/\s+/u).some((word) => word.startsWith(foldedQuery))) score = 1;
    else if (foldedLabel.includes(foldedQuery)) score = 2;
    else {
      const dot = definition.id.indexOf('.');
      const idTail = definition.id.slice(dot === -1 ? 0 : dot + 1);
      if (
        definition.keywords?.some((keyword) => foldText(keyword).includes(foldedQuery)) ||
        foldText(idTail).includes(foldedQuery)
      ) {
        score = 3;
      }
    }
    if (score !== -1) matches.push({ row, score, index });
  }

  if (foldedQuery) matches.sort((a, b) => a.score - b.score || a.index - b.index);
  return matches.map(({ row }) => row);
}

/** A section in the shortcuts help dialog. */
export interface HelpSection {
  readonly title: string;
  readonly rows: readonly { label: string; keys: readonly string[] }[];
}

/** Builds shortcut help sections from current action bindings. */
export function buildHelpSections(
  definitions: readonly ActionDefinition[],
  bindings: Readonly<Record<string, readonly string[]>>,
  label: (def: ActionDefinition) => string,
  strings: Pick<BoardStrings, 'palette' | 'help'>,
  options?: { readonly contextMenu?: boolean },
): HelpSection[] {
  const groups = new Map<string, { label: string; keys: readonly string[] }[]>();
  for (const definition of definitions) {
    const keys = bindings[definition.id];
    if (!keys?.length) continue;
    const dot = definition.id.indexOf('.');
    const group = definition.id.slice(0, dot === -1 ? definition.id.length : dot);
    const rows = groups.get(group);
    const row = { label: label(definition), keys };
    if (rows) rows.push(row);
    else groups.set(group, [row]);
  }
  const presenting = definitions.some((definition) => definition.id.startsWith('presentation.'));
  for (const fixed of FIXED_HELP_ROWS) {
    if (fixed.group === 'presentation' && !presenting) continue;
    if (fixed.requires === 'select.cycle' && !bindings['select.cycle']?.length) continue;
    if (fixed.requires === 'context-menu' && options?.contextMenu === false) continue;
    const rows = groups.get(fixed.group);
    const row = { label: strings.help[fixed.key], keys: fixed.keys };
    if (rows) rows.push(row);
    else groups.set(fixed.group, [row]);
  }

  const sections: HelpSection[] = [];
  for (const [group, title] of Object.entries(strings.palette.groups)) {
    const rows = groups.get(group);
    if (rows?.length) sections.push({ title, rows });
  }
  for (const [group, rows] of groups) {
    if (Object.prototype.hasOwnProperty.call(strings.palette.groups, group)) continue;
    sections.push({ title: group[0]?.toUpperCase() + group.slice(1), rows });
  }
  return sections;
}

/** Returns a camera view that reveals bounds with comfortable padding. */
export function revealView(bounds: Bounds, visible: Bounds): CameraView {
  const pad = Math.max(0.1 * Math.max(bounds.w, bounds.h), 1);
  const padded = {
    x: bounds.x - pad,
    y: bounds.y - pad,
    w: bounds.w + pad * 2,
    h: bounds.h + pad * 2,
  };
  if (padded.w <= visible.w && padded.h <= visible.h) {
    return {
      x: padded.x + padded.w / 2 - visible.w / 2,
      y: padded.y + padded.h / 2 - visible.h / 2,
      w: visible.w,
      h: visible.h,
    };
  }
  return padded;
}
