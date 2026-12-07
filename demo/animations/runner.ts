/** Axis-aligned rectangle in world coordinates. */
export interface WorldRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A finite procedural effect drawn on the shared overlay. */
export interface Clip {
  /** Milliseconds; finite and > 0. */
  readonly duration: number;
  /** World rect the clip paints inside, used to skip offscreen drawing. */
  readonly bounds?: WorldRect;
  draw(ctx: CanvasRenderingContext2D, elapsed: number): void;
}

/** The viewport surface the runner draws through. */
export interface OverlayHost {
  registerOverlay(draw: (ctx: CanvasRenderingContext2D) => void): () => void;
  requestOverlayRender(): void;
  getVisibleRect?(): WorldRect;
}

/** Clock, motion switch, and capacity for a runner. */
export interface ClipRunnerOptions {
  now(): number;
  enabled(): boolean;
  maxClips?: number;
}

/** Plays clips on one overlay and goes idle when none are active. */
export interface ClipRunner {
  /** Returns an idempotent cancel. A key replaces an earlier clip with the same key. */
  play(clip: Clip, key?: string): () => void;
  clear(): void;
  active(): number;
  dispose(): void;
}

interface Entry {
  readonly clip: Clip;
  readonly start: number;
  readonly key: string | undefined;
}

function intersects(a: WorldRect, b: WorldRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Creates a runner that shares one world-space overlay across all its clips. */
export function createClipRunner(host: OverlayHost, options: ClipRunnerOptions): ClipRunner {
  const maxClips = options.maxClips ?? 8;
  let entries: Entry[] = [];
  let unregister: (() => void) | undefined;
  let disposed = false;

  const draw = (ctx: CanvasRenderingContext2D): void => {
    const now = options.now();
    if (!options.enabled()) {
      entries = [];
      return;
    }
    const visible = host.getVisibleRect?.();
    const kept: Entry[] = [];
    for (const entry of entries) {
      const elapsed = now - entry.start;
      if (elapsed >= entry.clip.duration) continue;
      const { bounds } = entry.clip;
      if (bounds && visible && !intersects(bounds, visible)) {
        kept.push(entry);
        continue;
      }
      ctx.save();
      try {
        entry.clip.draw(ctx, elapsed);
        kept.push(entry);
      } catch {
        // A faulty clip is dropped so its siblings keep playing.
      } finally {
        ctx.restore();
      }
    }
    entries = kept;
    if (entries.length > 0) host.requestOverlayRender();
  };

  const remove = (predicate: (entry: Entry) => boolean): void => {
    const next = entries.filter((entry) => !predicate(entry));
    if (next.length === entries.length) return;
    entries = next;
    host.requestOverlayRender();
  };

  return {
    play(clip, key) {
      const { duration } = clip;
      if (disposed || !options.enabled() || !Number.isFinite(duration) || duration <= 0) {
        return () => undefined;
      }
      const entry: Entry = { clip, start: options.now(), key };
      if (key !== undefined) entries = entries.filter((e) => e.key !== key);
      if (entries.length >= maxClips) entries = entries.slice(entries.length - maxClips + 1);
      entries.push(entry);
      unregister ??= host.registerOverlay(draw);
      host.requestOverlayRender();
      return () => remove((e) => e === entry);
    },
    clear() {
      remove(() => true);
    },
    active() {
      return entries.length;
    },
    dispose() {
      if (disposed) return;
      remove(() => true);
      unregister?.();
      disposed = true;
    },
  };
}
