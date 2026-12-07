import type { Point, Viewport } from '@fieldnotes/core';
import type { FogManager, MovementTracker } from '@fieldnotes/vtt';
import { MISTY_STEP_MS, mistyStepClip } from './misty-step';
import { createClipRunner } from './runner';
import type { ClipRunner } from './runner';

/** Handle on the demo's Misty Step effect. */
export interface MistyStepEffects {
  active(): number;
  /** Largest `active()` reached by a cast since the last `resetPeak`. */
  peakActive(): number;
  resetPeak(): void;
  setEnabled(on: boolean): void;
  /** Measurement only: loops `count` uncapped clips over the visible rect; returns a cancel. */
  stress(count: number, durationMs: number): () => void;
  dispose(): void;
}

/** Plays the Misty Step clip after each successful placement of `kindId`. */
export function connectMistyStep(deps: {
  viewport: Viewport;
  movement: MovementTracker;
  fog: FogManager;
  kindId: string;
}): MistyStepEffects {
  const { viewport, movement, fog, kindId } = deps;
  const media =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let switchOn = true;
  // Any player fog view skips the effect, so no concealed position can show.
  const fogAllows = () => fog.getViewMode() !== 'player' || fog.getState() === null;
  const runner = createClipRunner(viewport, {
    now: () => performance.now(),
    enabled: () => switchOn && !(media?.matches ?? false) && fogAllows(),
  });
  const playing = new Map<string, { to: Point; cancel: () => void }>();
  let peak = 0;

  const cancel = (id: string) => {
    playing.get(id)?.cancel();
    playing.delete(id);
  };
  const clear = () => {
    playing.clear();
    runner.clear();
  };

  const disposers = [
    movement.onPlacementEnd((result) => {
      const { travel } = result;
      if (!result.placed || result.kind.id !== kindId || !travel) return;
      const { from, to } = travel;
      if (from.x === to.x && from.y === to.y) return;
      const token = viewport.store.getById(result.elementId);
      const size = token && 'size' in token ? token.size : undefined;
      if (!size) return;
      if (runner.active() === 0) playing.clear();
      const stop = runner.play(mistyStepClip(from, to, size.w / 2), result.elementId);
      playing.set(result.elementId, { to, cancel: stop });
      peak = Math.max(peak, runner.active());
    }),
    viewport.store.on('update', ({ current }) => {
      const entry = playing.get(current.id);
      const size = 'size' in current ? current.size : undefined;
      if (!entry || !size) return;
      const cx = current.position.x + size.w / 2;
      const cy = current.position.y + size.h / 2;
      if (cx !== entry.to.x || cy !== entry.to.y) cancel(current.id);
    }),
    viewport.store.on('remove', (element) => cancel(element.id)),
    viewport.store.on('clear', clear),
    viewport.store.on('batch', clear),
    fog.on('change', clear),
    fog.on('view', clear),
  ];
  if (media) {
    media.addEventListener('change', clear);
    disposers.push(() => media.removeEventListener('change', clear));
  }

  let stressRunner: ClipRunner | undefined;
  let disposed = false;
  return {
    active: () => runner.active(),
    peakActive: () => peak,
    resetPeak() {
      peak = 0;
    },
    setEnabled(on) {
      switchOn = on;
      clear();
    },
    stress(count, durationMs) {
      stressRunner ??= createClipRunner(viewport, {
        now: () => performance.now(),
        enabled: () => true,
        maxClips: Number.POSITIVE_INFINITY,
      });
      const rect = viewport.getVisibleRect();
      const cols = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / cols);
      const cancels: (() => void)[] = [];
      for (let i = 0; i < count; i++) {
        const at = {
          x: rect.x + (rect.w * ((i % cols) + 0.5)) / cols,
          y: rect.y + (rect.h * (Math.floor(i / cols) + 0.5)) / rows,
        };
        const clip = mistyStepClip(at, at, 20);
        // Looping the elapsed time keeps the rings mid-animation for the whole run.
        cancels.push(
          stressRunner.play({
            duration: durationMs,
            bounds: clip.bounds,
            draw: (ctx, elapsed) => clip.draw(ctx, elapsed % MISTY_STEP_MS),
          }),
        );
      }
      return () => {
        for (const cancel of cancels) cancel();
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers) dispose();
      runner.dispose();
      stressRunner?.dispose();
      playing.clear();
    },
  };
}
