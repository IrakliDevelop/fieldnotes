import type { ActionDefinition } from './types';
import type { AlignEdge, DistributeAxis } from '../canvas/selection-ops';
import type { FlipAxis } from '../elements/types';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';

export interface ArrangeActionDeps {
  align(edge: AlignEdge): void;
  distribute(axis: DistributeAxis): void;
  canAlign(): boolean;
  canDistribute(): boolean;
  flip(axis: FlipAxis): void;
  canFlip(): boolean;
}

const ALIGN = [
  ['left', 'left'],
  ['center', 'center-x'],
  ['right', 'right'],
  ['top', 'top'],
  ['middle', 'middle'],
  ['bottom', 'bottom'],
] as const satisfies readonly (readonly [string, AlignEdge])[];

const DISTRIBUTE: readonly DistributeAxis[] = ['horizontal', 'vertical'];

const FLIP: readonly [FlipAxis, string, number][] = [
  ['horizontal', 'shift+h', 30],
  ['vertical', 'shift+v', 40],
];

const labels = DEFAULT_BOARD_STRINGS.actions;

/** The `arrange.*` align, distribute and flip actions; only flips have keys and menus. */
export function createArrangeActions(deps: ArrangeActionDeps): ActionDefinition[] {
  return [
    ...ALIGN.map(([word, edge]): ActionDefinition => ({
      id: `arrange.align-${word}`,
      label: labels[`arrange.align-${word}`],
      icon: `align-${word}`,
      keywords: ['align', word],
      enabled: () => deps.canAlign(),
      perform: () => deps.canAlign() && (deps.align(edge), true),
    })),
    ...DISTRIBUTE.map((axis): ActionDefinition => ({
      id: `arrange.distribute-${axis}`,
      label: labels[`arrange.distribute-${axis}`],
      icon: `distribute-${axis}`,
      keywords: ['distribute', 'space'],
      enabled: () => deps.canDistribute(),
      perform: () => deps.canDistribute() && (deps.distribute(axis), true),
    })),
    ...FLIP.map(([axis, shortcut, order]): ActionDefinition => ({
      id: `arrange.flip-${axis}`,
      label: labels[`arrange.flip-${axis}`],
      icon: `flip-${axis}`,
      keywords: ['flip', 'mirror'],
      shortcut: [shortcut],
      menu: { group: 'transform', order },
      enabled: () => deps.canFlip(),
      perform: () => deps.canFlip() && (deps.flip(axis), true),
    })),
  ];
}
