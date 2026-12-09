import type { ActionDefinition } from './types';
import type { AlignEdge, DistributeAxis } from '../canvas/selection-ops';
import type { FlipAxis } from '../elements/types';

export interface ArrangeActionDeps {
  align(edge: AlignEdge): void;
  distribute(axis: DistributeAxis): void;
  canAlign(): boolean;
  canDistribute(): boolean;
  flip(axis: FlipAxis): void;
  canFlip(): boolean;
}

const ALIGN: readonly [string, AlignEdge][] = [
  ['left', 'left'],
  ['center', 'center-x'],
  ['right', 'right'],
  ['top', 'top'],
  ['middle', 'middle'],
  ['bottom', 'bottom'],
];

const DISTRIBUTE: readonly [DistributeAxis, string][] = [
  ['horizontal', 'Distribute horizontally'],
  ['vertical', 'Distribute vertically'],
];

const FLIP: readonly [FlipAxis, string, string, number][] = [
  ['horizontal', 'Flip horizontally', 'shift+h', 30],
  ['vertical', 'Flip vertically', 'shift+v', 40],
];

/** The `arrange.align-*`, `arrange.distribute-*` and `arrange.flip-*` actions; only flips have shortcuts and menu entries. */
export function createArrangeActions(deps: ArrangeActionDeps): ActionDefinition[] {
  return [
    ...ALIGN.map(([word, edge]): ActionDefinition => ({
      id: `arrange.align-${word}`,
      label: `Align ${word}`,
      icon: `align-${word}`,
      keywords: ['align', word],
      enabled: () => deps.canAlign(),
      perform: () => deps.canAlign() && (deps.align(edge), true),
    })),
    ...DISTRIBUTE.map(([axis, label]): ActionDefinition => ({
      id: `arrange.distribute-${axis}`,
      label,
      icon: `distribute-${axis}`,
      keywords: ['distribute', 'space'],
      enabled: () => deps.canDistribute(),
      perform: () => deps.canDistribute() && (deps.distribute(axis), true),
    })),
    ...FLIP.map(([axis, label, shortcut, order]): ActionDefinition => ({
      id: `arrange.flip-${axis}`,
      label,
      icon: `flip-${axis}`,
      keywords: ['flip', 'mirror'],
      shortcut: [shortcut],
      menu: { group: 'transform', order },
      enabled: () => deps.canFlip(),
      perform: () => deps.canFlip() && (deps.flip(axis), true),
    })),
  ];
}
