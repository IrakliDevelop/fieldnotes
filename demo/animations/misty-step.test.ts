import { describe, expect, it } from 'vitest';
import { MISTY_STEP_MS, mistyStepClip, mistyStepRings } from './misty-step';

const R = 20;

function recordingContext() {
  const calls: string[] = [];
  const assigned: string[] = [];
  const ctx = new Proxy(
    {},
    {
      get: (_target, prop) => (prop === 'canvas' ? undefined : () => calls.push(String(prop))),
      set: (_target, prop) => {
        assigned.push(String(prop));
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  return { ctx, calls, assigned };
}

describe('mistyStepRings', () => {
  it('shows only the origin ring at 30 ms', () => {
    const { origin, destination } = mistyStepRings(30, R);
    expect(destination).toBeNull();
    // p = 0.09375, ease = 1 - 0.90625³ = 0.255707
    expect(origin?.radius).toBeCloseTo(R * 0.895707, 4);
    expect(origin?.alpha).toBeCloseTo(0.991211, 5);
  });

  it('expands the origin and gathers the destination at 160 ms', () => {
    const { origin, destination } = mistyStepRings(160, R);
    expect(origin?.radius).toBeCloseTo(R * 1.515, 6);
    expect(origin?.alpha).toBeCloseTo(0.75, 6);
    // p = 100/420, ease = 1 - (320/420)³ = 0.557715
    expect(destination?.radius).toBeCloseTo(R * 1.281908, 4);
    expect(destination?.alpha).toBeCloseTo(0.943311, 5);
  });

  it('keeps both rings inside their radius ranges with partial opacity at 200 ms', () => {
    const { origin, destination } = mistyStepRings(200, R);
    expect(origin?.radius).toBeGreaterThan(0.64 * R);
    expect(origin?.radius).toBeLessThan(1.64 * R);
    expect(origin?.radius).toBeCloseTo(R * 1.587266, 4);
    expect(origin?.alpha).toBeCloseTo(0.609375, 6);
    expect(destination?.radius).toBeGreaterThan(0.99 * R);
    expect(destination?.radius).toBeLessThan(1.65 * R);
    expect(destination?.radius).toBeCloseTo(R * 1.185556, 4);
    expect(destination?.alpha).toBeCloseTo(0.888889, 5);
  });

  it('hides the origin ring from 320 ms and both rings at 480 ms', () => {
    expect(mistyStepRings(320, R).origin).toBeNull();
    expect(mistyStepRings(320, R).destination).not.toBeNull();
    expect(mistyStepRings(480, R)).toEqual({ origin: null, destination: null });
  });
});

describe('mistyStepClip', () => {
  it('lasts 480 ms and bounds both centres by 1.9 radii', () => {
    const clip = mistyStepClip({ x: 100, y: 50 }, { x: 180, y: 10 }, R);
    expect(MISTY_STEP_MS).toBe(480);
    expect(clip.duration).toBe(480);
    expect(clip.bounds).toEqual({ x: 62, y: -28, w: 156, h: 116 });
  });

  it.each([
    [30, 24],
    [200, 48],
    [400, 24],
  ])('draws 24 arcs per showing ring at %i ms without filters or shadows', (elapsed, arcs) => {
    const { ctx, calls, assigned } = recordingContext();
    mistyStepClip({ x: 0, y: 0 }, { x: 80, y: 0 }, R).draw(ctx, elapsed);
    expect(calls.filter((c) => c === 'arc')).toHaveLength(arcs);
    expect(assigned).not.toContain('filter');
    expect(assigned).not.toContain('shadowBlur');
  });
});
