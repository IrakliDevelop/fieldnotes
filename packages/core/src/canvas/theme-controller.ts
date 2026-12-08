import { reportFailure } from '../core/report-failure';
import { resolveTheme } from './theme';
import type { ResolvedTheme, Theme } from './theme';

function noop(): void {
  // Stable unsubscribe handle once the controller is disposed.
}

/** Owns the theme spec, its system media listener, and theme change listeners. */
export class ThemeController {
  private theme: ResolvedTheme;
  private themeSpec: Theme;
  private systemMedia: MediaQueryList | null = null;
  private systemThemeDispose: (() => void) | null = null;
  private readonly themeListeners = new Set<(theme: ResolvedTheme) => void>();
  private readonly specListeners = new Set<(spec: Theme) => void>();
  private disposed = false;

  constructor(
    spec: Theme,
    private readonly apply: (theme: ResolvedTheme) => void,
  ) {
    this.themeSpec = spec;
    this.systemMedia = this.createSystemMedia(spec);
    this.theme = resolveTheme(spec, this.systemMedia?.matches ?? false);
    this.listenToSystemTheme();
  }

  get resolved(): ResolvedTheme {
    return this.theme;
  }

  get spec(): Theme {
    return this.themeSpec;
  }

  /** No-op after dispose. Calls `apply`, then listeners, only when the resolved theme differs. */
  set(theme: Theme): void {
    if (this.disposed) return;
    const wasSystem = this.isSystemTheme(this.themeSpec);
    const isSystem = this.isSystemTheme(theme);
    this.themeSpec = theme;
    if (!wasSystem && isSystem) {
      this.systemMedia = this.createSystemMedia(theme);
      this.listenToSystemTheme();
    } else if (wasSystem && !isSystem) {
      this.removeSystemThemeListener();
    }
    this.setResolvedTheme(resolveTheme(theme, this.systemMedia?.matches ?? false));
    for (const listener of [...this.specListeners]) {
      if (this.themeSpec !== theme) break;
      try {
        listener(theme);
      } catch (error) {
        reportFailure(error, 'onThemeSpecChange listener failed');
      }
    }
  }

  /** Returns a no-op unsubscribe after dispose. */
  onChange(listener: (theme: ResolvedTheme) => void): () => void {
    if (this.disposed) return noop;
    this.themeListeners.add(listener);
    return () => this.themeListeners.delete(listener);
  }

  /** Fires on every set(), after the theme listeners, also when the resolved theme is unchanged. */
  onSpecChange(listener: (spec: Theme) => void): () => void {
    if (this.disposed) return noop;
    this.specListeners.add(listener);
    return () => this.specListeners.delete(listener);
  }

  /** Idempotent: removes the system media listener and clears listeners. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.removeSystemThemeListener();
    this.themeListeners.clear();
    this.specListeners.clear();
  }

  private createSystemMedia(theme: Theme): MediaQueryList | null {
    if (!this.isSystemTheme(theme) || typeof matchMedia !== 'function') return null;
    return matchMedia('(prefers-color-scheme: dark)');
  }

  private listenToSystemTheme(): void {
    const media = this.systemMedia;
    if (media === null) return;
    const listener = (event: MediaQueryListEvent) => {
      if (this.disposed) return;
      this.setResolvedTheme(resolveTheme(this.themeSpec, event.matches));
    };
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', listener);
      this.systemThemeDispose = () => media.removeEventListener('change', listener);
    } else {
      media.addListener(listener);
      this.systemThemeDispose = () => media.removeListener(listener);
    }
  }

  private removeSystemThemeListener(): void {
    this.systemThemeDispose?.();
    this.systemMedia = null;
    this.systemThemeDispose = null;
  }

  private isSystemTheme(theme: Theme): boolean {
    return (
      theme === 'system' || (theme !== null && typeof theme === 'object' && theme.base === 'system')
    );
  }

  private setResolvedTheme(theme: ResolvedTheme): void {
    if (this.themesEqual(this.theme, theme)) return;
    this.theme = theme;
    this.apply(theme);
    for (const listener of [...this.themeListeners]) {
      try {
        listener(theme);
      } catch {
        // One theme listener must not prevent the others from observing a change.
      }
      if (this.theme !== theme) break;
    }
  }

  private themesEqual(a: ResolvedTheme, b: ResolvedTheme): boolean {
    const bTokens = Object.values(b.tokens);
    return (
      a.base === b.base && Object.values(a.tokens).every((token, index) => token === bTokens[index])
    );
  }
}
