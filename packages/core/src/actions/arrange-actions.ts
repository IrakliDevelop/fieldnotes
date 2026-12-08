import type { ActionDefinition } from './types';
import type { AlignEdge, DistributeAxis } from '../canvas/selection-ops';

export interface ArrangeActionDeps {
  align(edge: AlignEdge): void;
  distribute(axis: DistributeAxis): void;
  canAlign(): boolean;
  canDistribute(): boolean;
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

/** The `arrange.align-*` and `arrange.distribute-*` actions; no shortcut and no menu entry. */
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
  ];
}
