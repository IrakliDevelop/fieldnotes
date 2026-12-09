import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchPixelDensity } from './pixel-density';

type Listener = () => void;

interface FakeList {
  query: string;
  listeners: Set<Listener>;
}

function stubMedia(kind: 'standard' | 'legacy' | 'none'): FakeList[] {
  const lists: FakeList[] = [];
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('matchMedia', (query: string) => {
    const list: FakeList = { query, listeners: new Set() };
    lists.push(list);
    if (kind === 'standard') {
      return {
        addEventListener: (_type: string, fn: Listener) => list.listeners.add(fn),
        removeEventListener: (_type: string, fn: Listener) => list.listeners.delete(fn),
      };
    }
    if (kind === 'legacy') {
      return {
        addListener: (fn: Listener) => list.listeners.add(fn),
        removeListener: (fn: Listener) => list.listeners.delete(fn),
      };
    }
    return {};
  });
  return lists;
}

function fire(list: FakeList | undefined): void {
  if (list === undefined) throw new Error('no media list');
  for (const fn of [...list.listeners]) fn();
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('watchPixelDensity', () => {
  it.each(['standard', 'legacy'] as const)(
    'calls onChange and re-arms on the new ratio (%s listeners)',
    (kind) => {
      const lists = stubMedia(kind);
      const onChange = vi.fn();
      const stop = watchPixelDensity(onChange);
      expect(lists.map((l) => l.query)).toEqual(['(resolution: 1dppx)']);

      vi.stubGlobal('devicePixelRatio', 2);
      fire(lists[0]);

      expect(onChange).toHaveBeenCalledOnce();
      expect(lists[0]?.listeners.size).toBe(0);
      expect(lists.map((l) => l.query)).toEqual(['(resolution: 1dppx)', '(resolution: 2dppx)']);
      expect(lists[1]?.listeners.size).toBe(1);

      stop();
      expect(lists[1]?.listeners.size).toBe(0);
      fire(lists[1]);
      expect(onChange).toHaveBeenCalledOnce();
    },
  );

  it('throws nothing for a list without listener methods', () => {
    stubMedia('none');
    const stop = watchPixelDensity(vi.fn());
    expect(stop()).toBeUndefined();
  });

  it('throws nothing when matchMedia is missing', () => {
    vi.stubGlobal('matchMedia', undefined);
    const stop = watchPixelDensity(vi.fn());
    expect(stop()).toBeUndefined();
  });
});
