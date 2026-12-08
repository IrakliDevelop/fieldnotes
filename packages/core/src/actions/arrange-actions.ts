import type { ActionDefinition } from './types';
import type { AlignEdge, DistributeAxis } from '../canvas/selection-ops';

export interface ArrangeActionDeps {
  align(edge: AlignEdge): void;
  distribute(axis: DistributeAxis): void;
  canAlign(): boolean;
  canDistribute(): boolean;
}

const ALIGN: readonly [string, string, AlignEdge][] = [
  ['left', 'Align left', 'left'],
  ['center', 'Align center', 'center-x'],
  ['right', 'Align right', 'right'],
  ['top', 'Align top', 'top'],
  ['middle', 'Align middle', 'middle'],
  ['bottom', 'Align bottom', 'bottom'],
];

const DISTRIBUTE: readonly [DistributeAxis, string][] = [
  ['horizontal', 'Distribute horizontally'],
  ['vertical', 'Distribute vertically'],
];

/** The `arrange.align-*` and `arrange.distribute-*` actions; no shortcut and no menu entry. */
export function createArrangeActions(deps: ArrangeActionDeps): ActionDefinition[] {
  return [
    ...ALIGN.map(([word, label, edge]): ActionDefinition => ({
      id: `arrange.align-${word}`,
      label,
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
