import type { Point } from '@fieldnotes/core';
import type { Clip } from './runner';

/** Total length of the Misty Step effect in milliseconds. */
export const MISTY_STEP_MS = 480;

/** One ring's radius in world units and its opacity. */
export interface RingState {
  readonly radius: number;
  readonly alpha: number;
}

const PARTICLES = 12;
const STEP = (2 * Math.PI) / PARTICLES;
const ORIGIN_COLOR = 'rgb(167, 139, 250)';
const DESTINATION_COLOR = 'rgb(110, 231, 183)';

function ring(
  t: number,
  start: number,
  end: number,
  from: number,
  to: number,
  r: number,
): RingState | null {
  if (t < start || t >= end) return null;
  const p = (t - start) / (end - start);
  const eased = 1 - (1 - p) ** 3;
  return { radius: r * (from + (to - from) * eased), alpha: 1 - p * p };
}

/** Origin and destination ring at `elapsed` for a token of half-width `r`; null when that ring is not showing. */
export function mistyStepRings(
  elapsed: number,
  r: number,
): { origin: RingState | null; destination: RingState | null } {
  return {
    origin: ring(elapsed, 0, 320, 0.64, 1.64, r),
    destination: ring(elapsed, 60, MISTY_STEP_MS, 1.65, 0.99, r),
  };
}

function paintRing(
  ctx: CanvasRenderingContext2D,
  centre: Point,
  state: RingState,
  color: string,
  spin: number,
  r: number,
): void {
  ctx.fillStyle = color;
  for (let i = 0; i < PARTICLES; i++) {
    const a = i * STEP + spin;
    ctx.globalAlpha = state.alpha * 0.35;
    ctx.beginPath();
    ctx.arc(
      centre.x + Math.cos(a) * state.radius,
      centre.y + Math.sin(a) * state.radius,
      r * 0.12,
      0,
      2 * Math.PI,
    );
    ctx.fill();
    const s = a + STEP / 2;
    ctx.globalAlpha = state.alpha;
    ctx.beginPath();
    ctx.arc(
      centre.x + Math.cos(s) * state.radius * 1.1,
      centre.y + Math.sin(s) * state.radius * 1.1,
      r * 0.05,
      0,
      2 * Math.PI,
    );
    ctx.fill();
  }
}

/** A clip that expands violet mist at `from` and gathers a mint ring at `to`. */
export function mistyStepClip(from: Point, to: Point, r: number): Clip {
  // 1.9 radii covers the largest ring (1.65r) plus its sparks.
  const pad = r * 1.9;
  const x = Math.min(from.x, to.x) - pad;
  const y = Math.min(from.y, to.y) - pad;
  return {
    duration: MISTY_STEP_MS,
    bounds: {
      x,
      y,
      w: Math.max(from.x, to.x) + pad - x,
      h: Math.max(from.y, to.y) + pad - y,
    },
    draw(ctx, elapsed) {
      const { origin, destination } = mistyStepRings(elapsed, r);
      const spin = elapsed * 0.002;
      if (origin) paintRing(ctx, from, origin, ORIGIN_COLOR, spin, r);
      if (destination) paintRing(ctx, to, destination, DESTINATION_COLOR, -spin, r);
    },
  };
}
