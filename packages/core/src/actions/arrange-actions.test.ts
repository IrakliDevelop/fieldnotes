import { describe, expect, it, vi } from 'vitest';
import { createArrangeActions } from './arrange-actions';
import type { ArrangeActionDeps } from './arrange-actions';
import type { ActionContext, ActionInvocation } from './types';

// The arrange actions read nothing from the context; perform and enabled only consult deps.
const ctx = {} as ActionContext;
const invocation: ActionInvocation = { source: 'api', shiftKey: false, repeat: false };

function deps(can: boolean) {
  return {
    align: vi.fn<ArrangeActionDeps['align']>(),
    distribute: vi.fn<ArrangeActionDeps['distribute']>(),
    canAlign: () => can,
    canDistribute: () => can,
  };
}

describe('createArrangeActions', () => {
  it('defines the eight align and distribute actions in order', () => {
    expect(createArrangeActions(deps(true)).map((a) => a.id)).toEqual([
      'arrange.align-left',
      'arrange.align-center',
      'arrange.align-right',
      'arrange.align-top',
      'arrange.align-middle',
      'arrange.align-bottom',
      'arrange.distribute-horizontal',
      'arrange.distribute-vertical',
    ]);
  });

  it('align center aligns on center-x', () => {
    const d = deps(true);
    const action = createArrangeActions(d).find((a) => a.id === 'arrange.align-center');
    expect(action?.perform(ctx, invocation)).toBe(true);
    expect(d.align).toHaveBeenCalledWith('center-x');
  });

  it('distribute vertical distributes on the vertical axis', () => {
    const d = deps(true);
    const action = createArrangeActions(d).find((a) => a.id === 'arrange.distribute-vertical');
    action?.perform(ctx, invocation);
    expect(d.distribute).toHaveBeenCalledWith('vertical');
  });

  it('reports nothing happened and does not align when alignment is not possible', () => {
    const d = deps(false);
    const action = createArrangeActions(d).find((a) => a.id === 'arrange.align-left');
    expect(action?.enabled?.(ctx)).toBe(false);
    expect(action?.perform(ctx, invocation)).toBe(false);
    expect(d.align).not.toHaveBeenCalled();
  });

  it('labels align and distribute actions in words', () => {
    const actions = createArrangeActions(deps(true));
    expect(actions.find((a) => a.id === 'arrange.align-left')?.label).toBe('Align left');
    expect(actions.find((a) => a.id === 'arrange.distribute-horizontal')?.label).toBe(
      'Distribute horizontally',
    );
  });

  it('has no shortcut and no menu placement', () => {
    for (const action of createArrangeActions(deps(true))) {
      expect([action.shortcut, action.menu]).toEqual([undefined, undefined]);
    }
  });
});
