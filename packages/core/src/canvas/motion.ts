import { notifyEach } from '../core/report-failure';

/** `'system'` follows prefers-reduced-motion; the others pin the preference. */
export type MotionSetting = 'system' | 'full' | 'reduced';

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

// Some hosts and test stubs return nothing, or a list without `matches` or listener methods.
type MediaLike = Partial<MediaQueryList> | undefined;

function queryMedia(): MediaLike {
  return typeof matchMedia === 'function' ? matchMedia(REDUCED_MOTION_QUERY) : undefined;
}

/** True when the system asks for less motion; false without matchMedia. */
export function systemPrefersReducedMotion(): boolean {
  return queryMedia()?.matches === true;
}

/** One viewport's motion preference, resolved against the system and kept current. */
export class MotionSource {
  private current: MotionSetting;
  private reduced: boolean;
  /** `null` when matchMedia was missing at construction: reads then query it each time. */
  private readonly media: MediaLike | null;
  private readonly stopMedia: () => void;
  private readonly listeners = new Set<(reduced: boolean) => void>();

  /** `target` gets data-fieldnotes-motion="full" | "reduced", kept current. */
  constructor(
    setting: MotionSetting,
    private readonly target?: HTMLElement,
  ) {
    this.current = setting;
    this.media = typeof matchMedia === 'function' ? queryMedia() : null;
    this.stopMedia = this.listen();
    this.reduced = this.isReduced();
    this.mark();
  }

  get setting(): MotionSetting {
    return this.current;
  }

  set(setting: MotionSetting): void {
    this.current = setting;
    this.update();
  }

  isReduced(): boolean {
    if (this.current !== 'system') return this.current === 'reduced';
    return this.media === null ? systemPrefersReducedMotion() : this.media?.matches === true;
  }

  /** Fires when isReduced() changes, from set() or a media change. */
  onChange(listener: (reduced: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Removes the media listener; later reads still work. */
  dispose(): void {
    this.stopMedia();
  }

  private listen(): () => void {
    const media = this.media;
    // The listener reads `.matches` itself: some stubs call it with no event.
    const listener = (): void => this.update();
    if (typeof media?.addEventListener === 'function') {
      media.addEventListener('change', listener);
      return () => media.removeEventListener?.('change', listener);
    }
    if (typeof media?.addListener === 'function') {
      media.addListener(listener);
      return () => media.removeListener?.(listener);
    }
    return () => undefined;
  }

  private update(): void {
    const reduced = this.isReduced();
    if (reduced === this.reduced) return;
    this.reduced = reduced;
    this.mark();
    notifyEach(
      [...this.listeners].map((listener) => () => listener(reduced)),
      'onMotionChange listener failed',
    );
  }

  private mark(): void {
    if (this.target) this.target.dataset.fieldnotesMotion = this.reduced ? 'reduced' : 'full';
  }
}
