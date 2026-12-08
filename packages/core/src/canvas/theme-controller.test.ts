import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedTheme } from './theme';
import { ThemeController } from './theme-controller';

describe('ThemeController', () => {
  let mediaListener: ((event: MediaQueryListEvent) => void) | undefined;
  let media: {
    matches: boolean;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mediaListener = undefined;
    media = {
      matches: false,
      addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
        mediaListener = listener;
      }),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => media),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves the initial spec without calling apply', () => {
    const apply = vi.fn();
    const themes = new ThemeController('dark', apply);

    expect(themes.resolved.base).toBe('dark');
    expect(apply).not.toHaveBeenCalled();
  });

  it('calls apply then listeners once when the resolved theme changes', () => {
    const calls: string[] = [];
    const themes = new ThemeController('light', (t) => calls.push(`apply:${t.base}`));
    themes.onChange((t) => calls.push(`listener:${t.base}`));

    themes.set('dark');

    expect(calls).toEqual(['apply:dark', 'listener:dark']);
  });

  it('calls neither apply nor listeners when the resolved theme is unchanged', () => {
    const apply = vi.fn();
    const listener = vi.fn();
    const themes = new ThemeController('light', apply);
    themes.onChange(listener);

    themes.set('light');

    expect(apply).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
  });

  it('follows a system media change while the spec is system', () => {
    const listener = vi.fn();
    const themes = new ThemeController('system', vi.fn());
    themes.onChange(listener);
    expect(themes.resolved.base).toBe('light');

    mediaListener?.({ matches: true } as MediaQueryListEvent);

    expect(themes.resolved.base).toBe('dark');
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ base: 'dark' }));
  });

  it('removes the media listener when leaving system', () => {
    const themes = new ThemeController('system', vi.fn());

    themes.set('dark');

    expect(media.removeEventListener).toHaveBeenCalledOnce();
    expect(media.removeEventListener).toHaveBeenCalledWith('change', mediaListener);
  });

  it('stops notifying about an older theme once a listener sets a newer one', () => {
    const themes = new ThemeController('light', vi.fn());
    const seen: string[] = [];
    themes.onChange((t) => {
      if (t.base === 'dark') themes.set('light');
    });
    themes.onChange((t: ResolvedTheme) => seen.push(t.base));

    themes.set('dark');

    expect(seen).toEqual(['light']);
  });

  it('reports the constructor spec, then the last spec set', () => {
    const themes = new ThemeController('dark', vi.fn());
    expect(themes.spec).toBe('dark');
    themes.set('system');
    expect(themes.spec).toBe('system');
  });

  it('fires spec listeners after theme listeners on every set, also when the resolved theme is unchanged', () => {
    const calls: string[] = [];
    const themes = new ThemeController('light', vi.fn());
    themes.onChange((t) => calls.push(`theme:${t.base}`));
    themes.onSpecChange((spec) => calls.push(`spec:${String(spec)}`));

    themes.set('system');
    themes.set('dark');

    expect(calls).toEqual(['spec:system', 'theme:dark', 'spec:dark']);
  });

  it('delivers the newest spec last when a theme listener sets another theme', () => {
    const specs: unknown[] = [];
    const themes = new ThemeController('light', vi.fn());
    themes.onChange((t) => {
      if (t.base === 'dark') themes.set('light');
    });
    themes.onSpecChange((spec) => specs.push(spec));

    themes.set('dark');

    expect(specs.at(-1)).toBe('light');
  });

  it('does not fire spec listeners on a system media change', () => {
    const listener = vi.fn();
    const themes = new ThemeController('system', vi.fn());
    themes.onSpecChange(listener);

    mediaListener?.({ matches: true } as MediaQueryListEvent);

    expect(themes.resolved.base).toBe('dark');
    expect(listener).not.toHaveBeenCalled();
  });

  it('ignores set and onChange after dispose', () => {
    const apply = vi.fn();
    const listener = vi.fn();
    const themes = new ThemeController('system', apply);
    themes.onChange(listener);

    themes.dispose();
    themes.dispose();
    themes.set('dark');
    mediaListener?.({ matches: true } as MediaQueryListEvent);
    const unsubscribe = themes.onChange(listener);

    expect(themes.resolved.base).toBe('light');
    expect(apply).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(media.removeEventListener).toHaveBeenCalledOnce();
    expect(() => unsubscribe()).not.toThrow();
  });
});
