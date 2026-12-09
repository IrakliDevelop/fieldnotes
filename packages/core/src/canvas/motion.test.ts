import { describe, it, expect, vi, afterEach } from 'vitest';
import { MotionSource, REDUCED_MOTION_QUERY, systemPrefersReducedMotion } from './motion';

function stubMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches,
    addEventListener: vi.fn((_type: string, fn: () => void) => listeners.add(fn)),
    removeEventListener: vi.fn((_type: string, fn: () => void) => listeners.delete(fn)),
  };
  const matchMedia = vi.fn((query: string) => (query === REDUCED_MOTION_QUERY ? media : {}));
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    media,
    listeners,
    matchMedia,
    flip(next: boolean) {
      media.matches = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MotionSource', () => {
  it.each([
    { setting: 'full', matches: true, reduced: false },
    { setting: 'reduced', matches: false, reduced: true },
    { setting: 'system', matches: true, reduced: true },
    { setting: 'system', matches: false, reduced: false },
  ] as const)('$setting with the query matching $matches is reduced: $reduced', (row) => {
    stubMedia(row.matches);
    expect(new MotionSource(row.setting).isReduced()).toBe(row.reduced);
  });

  it('system follows a media change and notifies once', () => {
    const stub = stubMedia(false);
    const source = new MotionSource('system');
    const change = vi.fn();
    source.onChange(change);

    stub.flip(true);

    expect(source.isReduced()).toBe(true);
    expect(change).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledWith(true);
  });

  it('a media change under an explicit setting does not notify', () => {
    const stub = stubMedia(false);
    const source = new MotionSource('full');
    const change = vi.fn();
    source.onChange(change);

    stub.flip(true);

    expect(source.isReduced()).toBe(false);
    expect(change).not.toHaveBeenCalled();
  });

  it('set notifies only when the resolved value changes', () => {
    stubMedia(false);
    const source = new MotionSource('system');
    const change = vi.fn();
    source.onChange(change);

    source.set('reduced');
    expect(change.mock.calls).toEqual([[true]]);
    source.set('full');
    expect(change.mock.calls).toEqual([[true], [false]]);
    source.set('full');
    expect(change.mock.calls).toEqual([[true], [false]]);
    expect(source.setting).toBe('full');
  });

  it('an unsubscribed listener is not called', () => {
    stubMedia(false);
    const source = new MotionSource('full');
    const change = vi.fn();
    source.onChange(change)();

    source.set('reduced');

    expect(change).not.toHaveBeenCalled();
  });

  it('keeps the target attribute on the resolved value', () => {
    const stub = stubMedia(false);
    const target = document.createElement('div');
    new MotionSource('system', target);
    expect(target.dataset.fieldnotesMotion).toBe('full');

    stub.flip(true);

    expect(target.dataset.fieldnotesMotion).toBe('reduced');
  });

  it('dispose removes exactly the listener it added', () => {
    const stub = stubMedia(false);
    const source = new MotionSource('system');
    const added = stub.media.addEventListener.mock.calls[0]?.[1];

    source.dispose();

    expect(added).toBeTypeOf('function');
    expect(stub.media.removeEventListener).toHaveBeenCalledWith('change', added);
    expect(stub.listeners.size).toBe(0);
    expect(source.isReduced()).toBe(false);
  });

  it('uses the legacy addListener API when addEventListener is missing', () => {
    let listener: (() => void) | undefined;
    const media = {
      matches: false,
      addListener: vi.fn((fn: () => void) => {
        listener = fn;
      }),
      removeListener: vi.fn(),
    };
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => media),
    );
    const source = new MotionSource('system');
    const change = vi.fn();
    source.onChange(change);

    media.matches = true;
    listener?.();
    source.dispose();

    expect(change.mock.calls).toEqual([[true]]);
    expect(media.removeListener).toHaveBeenCalledWith(listener);
  });

  it('reads false and does not throw without matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    const source = new MotionSource('system');

    expect(source.isReduced()).toBe(false);
    expect(systemPrefersReducedMotion()).toBe(false);
    source.dispose();
  });

  it.each([
    { label: 'undefined', result: undefined },
    { label: 'an empty object', result: {} },
  ])('reads false when matchMedia returns $label', ({ result }) => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => result),
    );
    const source = new MotionSource('system');

    expect(source.isReduced()).toBe(false);
    expect(systemPrefersReducedMotion()).toBe(false);
    source.dispose();
  });

  it('reads a matchMedia stubbed after construction on each call', () => {
    vi.stubGlobal('matchMedia', undefined);
    const source = new MotionSource('system');
    const stub = stubMedia(true);

    expect(source.isReduced()).toBe(true);
    stub.media.matches = false;
    expect(source.isReduced()).toBe(false);
  });
});
