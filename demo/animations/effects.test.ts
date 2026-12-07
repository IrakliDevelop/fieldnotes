import type { Viewport } from '@fieldnotes/core';
import type { FogManager, MovementPlacementResult, MovementTracker } from '@fieldnotes/vtt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectTeleportEffect } from './effects';

type Listener = (payload: unknown) => void;

interface Token {
  id: string;
  position: { x: number; y: number };
  size?: { w: number; h: number };
}

function setup() {
  const elements = new Map<string, Token>();
  const storeListeners = new Map<string, Set<Listener>>();
  const fogListeners = new Map<string, Set<Listener>>();
  const placementListeners = new Set<(result: MovementPlacementResult) => void>();
  const counts = { on: 0, off: 0, register: 0, unregister: 0, getState: 0 };
  let draw: ((ctx: CanvasRenderingContext2D) => void) | undefined;
  const fogState: { value: object | null; mode: 'off' | 'editor' | 'player' } = {
    value: null,
    mode: 'off',
  };

  const subscribe = (map: Map<string, Set<Listener>>, event: string, fn: Listener) => {
    counts.on++;
    const set = map.get(event) ?? new Set<Listener>();
    map.set(event, set);
    set.add(fn);
    return () => {
      counts.off++;
      set.delete(fn);
    };
  };
  const emit = (map: Map<string, Set<Listener>>, event: string, payload: unknown = null) => {
    for (const fn of map.get(event) ?? []) fn(payload);
  };

  const viewport = {
    store: {
      getById: (id: string) => elements.get(id),
      on: (event: string, fn: Listener) => subscribe(storeListeners, event, fn),
    },
    registerOverlay(fn: (ctx: CanvasRenderingContext2D) => void) {
      counts.register++;
      draw = fn;
      return () => {
        counts.unregister++;
      };
    },
    requestOverlayRender: () => undefined,
    getVisibleRect: () => ({ x: -1000, y: -1000, w: 2000, h: 2000 }),
  };
  const movement = {
    onPlacementEnd(fn: (result: MovementPlacementResult) => void) {
      counts.on++;
      placementListeners.add(fn);
      return () => {
        counts.off++;
        placementListeners.delete(fn);
      };
    },
  };
  const fog = {
    getState() {
      counts.getState++;
      return fogState.value;
    },
    getViewMode: () => fogState.mode,
    on: (event: string, fn: Listener) => subscribe(fogListeners, event, fn),
  };
  const noop = () => undefined;
  const ctx = {
    save: noop,
    restore: noop,
    beginPath: noop,
    arc: noop,
    fill: noop,
    fillStyle: '',
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;

  const effects = connectTeleportEffect({
    viewport: viewport as unknown as Viewport,
    movement: movement as unknown as MovementTracker,
    fog: fog as unknown as FogManager,
    kindId: 'teleport',
  });

  elements.set('t1', { id: 't1', position: { x: 90, y: -10 }, size: { w: 20, h: 20 } });
  const valid: MovementPlacementResult = {
    elementId: 't1',
    kind: { id: 'teleport' } as MovementPlacementResult['kind'],
    placed: true,
    travel: { from: { x: 0, y: 0 }, to: { x: 100, y: 0 } },
  };
  const place = (overrides: Partial<MovementPlacementResult> = {}) => {
    for (const fn of placementListeners) fn({ ...valid, ...overrides });
  };

  return {
    effects,
    elements,
    counts,
    fogState,
    place,
    store: (event: string, payload?: unknown) => emit(storeListeners, event, payload),
    fog: (event: string) => emit(fogListeners, event),
    frame: () => draw?.(ctx),
  };
}

beforeEach(() => {
  vi.spyOn(performance, 'now').mockReturnValue(1000);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('connectTeleportEffect', () => {
  it('plays a valid cast', () => {
    const t = setup();
    t.place();
    expect(t.effects.active()).toBe(1);
  });

  it.each([
    ['another kind', { kind: { id: 'walk' } as MovementPlacementResult['kind'] }],
    ['a placement that did not place', { placed: false }],
    ['a placement without travel', { travel: undefined }],
    ['identical from and to', { travel: { from: { x: 100, y: 0 }, to: { x: 100, y: 0 } } }],
    ['an element missing from the store', { elementId: 'gone' }],
  ])('does not play for %s', (_name, overrides: Partial<MovementPlacementResult>) => {
    const t = setup();
    t.place(overrides);
    expect(t.effects.active()).toBe(0);
  });

  it('does not play for a token without a size', () => {
    const t = setup();
    t.elements.set('t1', { id: 't1', position: { x: 90, y: -10 } });
    t.place();
    expect(t.effects.active()).toBe(0);
  });

  it('cancels when an update moves the token off its destination', () => {
    const t = setup();
    t.place();
    t.store('update', {
      current: { id: 't1', position: { x: 50, y: -10 }, size: { w: 20, h: 20 } },
    });
    expect(t.effects.active()).toBe(0);
  });

  it('keeps playing when an update leaves the token at its destination', () => {
    const t = setup();
    t.place();
    t.store('update', {
      current: { id: 't1', position: { x: 90, y: -10 }, size: { w: 20, h: 20 } },
    });
    expect(t.effects.active()).toBe(1);
  });

  it('cancels when the token is removed', () => {
    const t = setup();
    t.place();
    t.store('remove', { id: 't1' });
    expect(t.effects.active()).toBe(0);
  });

  it.each(['clear', 'batch'])('clears on a store %s', (event) => {
    const t = setup();
    t.place();
    t.store(event);
    expect(t.effects.active()).toBe(0);
  });

  it('does not play under a player fog view with fog state', () => {
    const t = setup();
    t.fogState.value = {};
    t.fogState.mode = 'player';
    t.place();
    expect(t.effects.active()).toBe(0);
  });

  it.each(['change', 'view'])('clears on a fog %s mid-effect', (event) => {
    const t = setup();
    t.place();
    t.fog(event);
    expect(t.effects.active()).toBe(0);
  });

  it('drops the clip on the next draw after a silent switch to a player fog view', () => {
    const t = setup();
    t.fogState.value = {};
    t.fogState.mode = 'editor';
    t.place();
    t.frame();
    expect(t.effects.active()).toBe(1);
    t.fogState.mode = 'player';
    t.frame();
    expect(t.effects.active()).toBe(0);
  });

  it('does not read the fog state while the view mode is not player', () => {
    const t = setup();
    t.fogState.value = {};
    t.fogState.mode = 'editor';
    t.place();
    t.frame();
    expect(t.effects.active()).toBe(1);
    expect(t.counts.getState).toBe(0);
  });

  it('records the peak active count until reset', () => {
    const t = setup();
    t.place();
    t.store('clear');
    expect(t.effects.peakActive()).toBe(1);
    t.effects.resetPeak();
    expect(t.effects.peakActive()).toBe(0);
  });

  it('dispose detaches every listener once', () => {
    const t = setup();
    t.place();
    t.effects.dispose();
    t.effects.dispose();
    expect(t.counts.off).toBe(t.counts.on);
    expect(t.counts.unregister).toBe(1);
    t.elements.set('t1', { id: 't1', position: { x: 90, y: -10 }, size: { w: 20, h: 20 } });
    t.place();
    expect(t.effects.active()).toBe(0);
  });
});
