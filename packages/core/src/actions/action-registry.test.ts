import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import type { Viewport } from '../canvas/viewport';
import type { ElementStore } from '../elements/element-store';
import type { ActionContext, ActionDefinition, ActionInvocation } from './types';
import { ActionRegistry } from './action-registry';
import type { ShortcutDefaultsSink } from './action-registry';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';

function createContextFactory(): () => ActionContext {
  return () => ({
    viewport: {} as unknown as Viewport,
    store: {} as unknown as ElementStore,
    selectedIds: ['el-1', 'el-2'],
  });
}

function createAction(overrides: Partial<ActionDefinition> & { id: string }): ActionDefinition {
  return {
    label: overrides.id,
    perform: () => undefined,
    ...overrides,
  };
}

describe('ActionRegistry', () => {
  it('label', () => {
    const plain = new ActionRegistry(createContextFactory());
    plain.register(createAction({ id: 'acme.go', label: 'Go' }));
    expect(plain.label('acme.go')).toBe('Go');

    const table = new ActionRegistry(createContextFactory(), () => ({
      ...DEFAULT_BOARD_STRINGS.actions,
      'acme.go': 'Los',
    }));
    table.register(createAction({ id: 'acme.go', label: 'Go' }));
    expect(table.label('acme.go')).toBe('Los');
  });

  it('label ignores inherited record properties for ids like constructor', () => {
    const registry = new ActionRegistry(createContextFactory());
    registry.register(createAction({ id: 'constructor', label: 'Build' }));
    expect(registry.label('constructor')).toBe('Build');
  });

  it('register returns an unregister function and list keeps registration order', () => {
    const registry = new ActionRegistry(createContextFactory());
    const unregA = registry.register(createAction({ id: 'a.first' }));
    registry.register(createAction({ id: 'b.second' }));
    registry.register(createAction({ id: 'c.third' }));

    const ids = registry.list().map((d) => d.id);
    expect(ids).toEqual(['a.first', 'b.second', 'c.third']);
    expect(typeof unregA).toBe('function');

    unregA();
    expect(registry.list().map((d) => d.id)).toEqual(['b.second', 'c.third']);
  });

  it('register throws on duplicate id', () => {
    const registry = new ActionRegistry(createContextFactory());
    registry.register(createAction({ id: 'dup.action' }));
    expect(() => registry.register(createAction({ id: 'dup.action' }))).toThrowError('dup.action');
  });

  it('register throws on empty id', () => {
    const registry = new ActionRegistry(createContextFactory());
    expect(() => registry.register(createAction({ id: '' }))).toThrowError();
  });

  it.each([
    ['undo', 'edit.undo'],
    ['tool:pencil', 'tool.pencil'],
  ])('register rejects legacy id %s in favor of %s before mutation', (id, canonicalId) => {
    const registry = new ActionRegistry(createContextFactory());
    const sink: ShortcutDefaultsSink = {
      setDefault: vi.fn(),
      clearDefault: vi.fn(),
    };
    const onChange = vi.fn();
    registry.attachShortcuts(sink);
    registry.onChange(onChange);

    expect(() => registry.register(createAction({ id, shortcut: ['mod+k'] }))).toThrow(
      new RegExp(`${id}.*${canonicalId}`),
    );

    expect(registry.get(id)).toBeUndefined();
    expect(registry.get(canonicalId)).toBeUndefined();
    expect(registry.list()).toEqual([]);
    expect(sink.setDefault).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not retain or announce an action when shortcut installation throws', () => {
    const registry = new ActionRegistry(createContextFactory());
    const setDefault = vi.fn(() => {
      throw new Error('invalid shortcut');
    });
    const onChange = vi.fn();
    registry.attachShortcuts({ setDefault, clearDefault: vi.fn() });
    registry.onChange(onChange);

    expect(() =>
      registry.register(createAction({ id: 'plugin.bad', shortcut: ['ctrl+'] })),
    ).toThrow('invalid shortcut');

    expect(registry.get('plugin.bad')).toBeUndefined();
    expect(registry.list()).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('run passes a fresh context and full invocation defaults', () => {
    const registry = new ActionRegistry(createContextFactory());
    const spy = vi.fn();
    registry.register(createAction({ id: 'test.spy', perform: spy }));

    registry.run('test.spy');

    expect(spy).toHaveBeenCalledOnce();
    const [ctx, inv] = spy.mock.calls[0] as [ActionContext, ActionInvocation];
    expect(inv).toEqual({ source: 'api', shiftKey: false, repeat: false });
    expect(ctx.selectedIds).toEqual(['el-1', 'el-2']);
  });

  it('run returns false for unknown id, disabled action, and perform returning false', () => {
    const registry = new ActionRegistry(createContextFactory());

    // unknown
    expect(registry.run('no.such.action')).toBe(false);

    // disabled
    registry.register(createAction({ id: 'dis.abled', enabled: () => false }));
    expect(registry.run('dis.abled')).toBe(false);

    // perform returns false
    registry.register(createAction({ id: 'false.return', perform: () => false }));
    expect(registry.run('false.return')).toBe(false);
  });

  it('run returns true when perform returns undefined or true', () => {
    const registry = new ActionRegistry(createContextFactory());

    registry.register(createAction({ id: 'void.action', perform: () => undefined }));
    expect(registry.run('void.action')).toBe(true);

    registry.register(createAction({ id: 'true.action', perform: () => true }));
    expect(registry.run('true.action')).toBe(true);
  });

  it('get/isEnabled/run resolve legacy ids', () => {
    const registry = new ActionRegistry(createContextFactory());
    registry.register(createAction({ id: 'edit.undo' }));

    expect(registry.get('undo')).toBeDefined();
    expect(registry.get('undo')?.id).toBe('edit.undo');
    expect(registry.isEnabled('undo')).toBe(true);
    expect(registry.run('undo')).toBe(true);
  });

  it('onChange fires on register and unregister; a throwing listener does not block others', () => {
    const registry = new ActionRegistry(createContextFactory());
    const calls: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    registry.onChange(() => {
      throw new Error('boom');
    });
    registry.onChange(() => calls.push('second'));

    registry.register(createAction({ id: 'change.test' }));
    expect(calls).toEqual(['second']);
    expect(errorSpy).toHaveBeenCalledOnce();
    expect(errorSpy.mock.calls[0]?.[0]).toContain('[fieldnotes]');

    calls.length = 0;
    errorSpy.mockClear();

    // unregister also fires onChange
    const unreg = registry.register(createAction({ id: 'change.test2' }));
    calls.length = 0;
    errorSpy.mockClear();
    unreg();
    expect(calls).toEqual(['second']);
    expect(errorSpy).toHaveBeenCalledOnce();

    errorSpy.mockRestore();
  });

  it('attachShortcuts replays defaults for earlier registrations in order, then forwards later ones; unregister calls clearDefault', () => {
    const registry = new ActionRegistry(createContextFactory());

    registry.register(createAction({ id: 'first.action', shortcut: ['mod+a'], allowShift: true }));
    registry.register(createAction({ id: 'second.action', shortcut: ['mod+b'] }));

    const sink: ShortcutDefaultsSink = {
      setDefault: vi.fn(),
      clearDefault: vi.fn(),
    };

    registry.attachShortcuts(sink);

    // replay order matches registration order
    expect(sink.setDefault).toHaveBeenCalledTimes(2);
    const calls = (sink.setDefault as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0]).toEqual(['first.action', ['mod+a'], true]);
    expect(calls[1]).toEqual(['second.action', ['mod+b'], false]);

    // new registration after attach forwards immediately
    (sink.setDefault as ReturnType<typeof vi.fn>).mockClear();
    const unreg = registry.register(createAction({ id: 'third.action', shortcut: ['mod+c'] }));
    expect(sink.setDefault).toHaveBeenCalledWith('third.action', ['mod+c'], false);

    // unregister calls clearDefault
    unreg();
    expect(sink.clearDefault).toHaveBeenCalledWith('third.action');
  });

  it('run passes the same context to enabled and perform', () => {
    const registry = new ActionRegistry(createContextFactory());
    let enabledCtx: unknown;
    let performCtx: unknown;
    registry.register(
      createAction({
        id: 'ctx.shared',
        enabled: (ctx) => {
          enabledCtx = ctx;
          return true;
        },
        perform: (ctx) => {
          performCtx = ctx;
        },
      }),
    );

    registry.run('ctx.shared');

    expect(enabledCtx).toBeDefined();
    expect(performCtx).toBeDefined();
    // Both callbacks must have received the identical context object
    expect(enabledCtx).toBe(performCtx);
  });

  it('unregister without shortcut does not call clearDefault', () => {
    const registry = new ActionRegistry(createContextFactory());
    const sink: ShortcutDefaultsSink = {
      setDefault: vi.fn(),
      clearDefault: vi.fn(),
    };
    registry.attachShortcuts(sink);

    const unreg = registry.register(createAction({ id: 'no.keys' }));
    unreg();
    expect(sink.clearDefault).not.toHaveBeenCalled();
  });

  it('accepts a perform callback that returns nothing', () => {
    const registry = new ActionRegistry(createContextFactory());
    let calls = 0;
    registry.register({
      id: 'probe.void',
      label: 'Probe',
      perform: () => {
        calls += 1;
      },
    });

    const result = registry.run('probe.void');
    expect(result).toBe(true);
    expect(calls).toBe(1);
  });

  it('throwing enabled() makes isEnabled return false and run return false without calling perform', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const registry = new ActionRegistry(createContextFactory());
    const performSpy = vi.fn();
    registry.register(
      createAction({
        id: 'boom.enabled',
        enabled: () => {
          throw new Error('plugin bug');
        },
        perform: performSpy,
      }),
    );

    expect(registry.isEnabled('boom.enabled')).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[fieldnotes]'),
      expect.any(Error),
    );
    errorSpy.mockClear();

    expect(registry.run('boom.enabled')).toBe(false);
    expect(performSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it('register without shortcut never calls the sink', () => {
    const registry = new ActionRegistry(createContextFactory());
    const sink: ShortcutDefaultsSink = {
      setDefault: vi.fn(),
      clearDefault: vi.fn(),
    };
    registry.attachShortcuts(sink);

    registry.register(createAction({ id: 'no.shortcut' }));
    expect(sink.setDefault).not.toHaveBeenCalled();
  });
});

describe('ActionRegistry checked state', () => {
  it.each([
    ['an unknown id', undefined, 'missing', false],
    ['an action without checked', undefined, 'x', false],
    ['checked returning true', () => true, 'x', true],
    ['checked returning false', () => false, 'x', false],
  ])('isChecked is correct for %s', (_name, checked, id, expected) => {
    const registry = new ActionRegistry(createContextFactory());
    registry.register(createAction({ id: 'x', checked }));
    expect(registry.isChecked(id)).toBe(expected);
  });

  it('isChecked is false and logs once when checked throws', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const registry = new ActionRegistry(createContextFactory());
    registry.register(
      createAction({
        id: 'x',
        checked: () => {
          throw new Error('plugin bug');
        },
      }),
    );
    expect(registry.isChecked('x')).toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });
});

describe('ActionRegistry state notifications', () => {
  let registry: ActionRegistry;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    registry = new ActionRegistry(createContextFactory());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('coalesces notifications into one call per frame', () => {
    const listener = vi.fn();
    registry.onStateChange(listener);
    registry.notifyStateChange();
    registry.notifyStateChange();
    registry.notifyStateChange();
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(listener).toHaveBeenCalledTimes(1);
    vi.advanceTimersToNextFrame();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('schedules no frame while nobody listens', () => {
    registry.notifyStateChange();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a listener that unsubscribes before the frame is not called', () => {
    const listener = vi.fn();
    const unsubscribe = registry.onStateChange(listener);
    registry.notifyStateChange();
    unsubscribe();
    vi.advanceTimersToNextFrame();
    expect(listener).not.toHaveBeenCalled();
  });

  it('dispose cancels a pending frame', () => {
    const listener = vi.fn();
    registry.onStateChange(listener);
    registry.notifyStateChange();
    registry.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersToNextFrame();
    expect(listener).not.toHaveBeenCalled();
  });

  it('a listener added after dispose gets no frame', () => {
    registry.dispose();
    const listener = vi.fn();
    registry.onStateChange(listener);
    registry.notifyStateChange();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersToNextFrame();
    expect(listener).not.toHaveBeenCalled();
  });

  it('register and unregister alone schedule nothing', () => {
    registry.onStateChange(vi.fn());
    const unregister = registry.register(createAction({ id: 'x' }));
    unregister();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a throwing listener is logged and does not stop the others', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new Error('listener bug');
    const after = vi.fn();
    registry.onStateChange(() => {
      throw error;
    });
    registry.onStateChange(after);
    registry.notifyStateChange();
    vi.advanceTimersToNextFrame();
    expect(errorSpy).toHaveBeenCalledWith('[fieldnotes] action state listener failed', error);
    expect(after).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it('falls back to a 16 ms timeout without requestAnimationFrame', () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('requestAnimationFrame', undefined);
    const listener = vi.fn();
    registry.onStateChange(listener);
    registry.notifyStateChange();
    vi.advanceTimersByTime(15);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('ActionRegistry.onRun', () => {
  function contextWithTool(selectedIds: string[], tool: { name: string }): () => ActionContext {
    return () => ({
      viewport: { toolManager: { activeTool: tool } } as unknown as Viewport,
      store: {} as unknown as ElementStore,
      selectedIds,
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports the id, the selection and tool from before perform, and what perform returned', () => {
    const selected = ['a', 'b'];
    const tool = { name: 'select' };
    const registry = new ActionRegistry(contextWithTool(selected, tool));
    registry.register(
      createAction({
        id: 'x.y',
        perform: () => {
          selected.length = 0;
          tool.name = 'pencil';
          return true;
        },
      }),
    );
    const runs: unknown[] = [];
    registry.onRun((run) => runs.push({ ...run, selectedIds: [...run.selectedIds] }));
    registry.run('x.y');
    expect(runs).toEqual([
      { id: 'x.y', selectedIds: ['a', 'b'], toolBefore: 'select', result: true },
    ]);
  });

  it('is not called for a disabled action or a perform that returns false', () => {
    const registry = new ActionRegistry(createContextFactory());
    registry.register(createAction({ id: 'x.off', enabled: () => false }));
    registry.register(createAction({ id: 'x.no', perform: () => false }));
    const listener = vi.fn();
    registry.onRun(listener);
    registry.run('x.off');
    registry.run('x.no');
    expect(listener).not.toHaveBeenCalled();
  });

  it('reports a throwing listener and still returns true', () => {
    const report = vi.fn();
    vi.stubGlobal('reportError', report);
    const registry = new ActionRegistry(createContextFactory());
    registry.register(createAction({ id: 'x.y' }));
    const error = new Error('listener bug');
    registry.onRun(() => {
      throw error;
    });
    expect(registry.run('x.y')).toBe(true);
    expect(report).toHaveBeenCalledWith(error);
  });

  it('stops calling a listener after unsubscribe', () => {
    const registry = new ActionRegistry(createContextFactory());
    registry.register(createAction({ id: 'x.y' }));
    const listener = vi.fn();
    const off = registry.onRun(listener);
    off();
    registry.run('x.y');
    expect(listener).not.toHaveBeenCalled();
  });

  it('gives toolBefore null for a context without a viewport', () => {
    const registry = new ActionRegistry(
      () => ({ store: {}, selectedIds: [] }) as unknown as ActionContext,
    );
    registry.register(createAction({ id: 'x.y' }));
    const listener = vi.fn();
    registry.onRun(listener);
    registry.run('x.y');
    expect(listener).toHaveBeenCalledWith({
      id: 'x.y',
      selectedIds: [],
      toolBefore: null,
      result: undefined,
    });
  });
});
