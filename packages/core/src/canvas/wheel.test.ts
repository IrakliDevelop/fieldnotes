import { describe, it, expect } from 'vitest';
import { normalizeWheel, wheelZoomFactor } from './wheel';

describe('normalizeWheel', () => {
  it.each([
    [
      { deltaX: 3, deltaY: -2, deltaMode: 0 },
      { dx: 3, dy: -2 },
    ],
    [
      { deltaX: 0, deltaY: 3, deltaMode: 1 },
      { dx: 0, dy: 48 },
    ],
    [
      { deltaX: 0, deltaY: 1, deltaMode: 2 },
      { dx: 0, dy: 600 },
    ],
    [
      { deltaX: 1, deltaY: 0, deltaMode: 2 },
      { dx: 600, dy: 0 },
    ],
  ])('converts %o to screen pixels %o with a 600 px page', (e, expected) => {
    expect(normalizeWheel(e, 600)).toEqual(expected);
  });
});

describe('wheelZoomFactor', () => {
  it('zooms in by 1.1 at -100 and out by 0.9 at 100', () => {
    expect(wheelZoomFactor(-100)).toBeCloseTo(1.1);
    expect(wheelZoomFactor(100)).toBeCloseTo(0.9);
  });

  it('clamps large deltas to [0.5, 1.5]', () => {
    expect(wheelZoomFactor(1800)).toBe(0.5);
    expect(wheelZoomFactor(-1800)).toBe(1.5);
  });
});
