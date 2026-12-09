import { describe, it, expect } from 'vitest';
import { renderPingPulse } from './ping-pulse';
import { makeMockCtx } from './__test-utils__/overlay-host';

const STYLE = { color: '#ff3b30', durationMs: 1800, radius: 48 };

describe('renderPingPulse', () => {
  it.each([0, 1620])('still draws one full ring and the dot at alpha 1 at age %i', (age) => {
    const arcs: number[] = [];
    const alphas: number[] = [];
    renderPingPulse(makeMockCtx(arcs, alphas), 0, 0, age, { ...STYLE, still: true });
    expect(arcs).toEqual([48, 6]);
    expect(alphas.every((alpha) => alpha === 1)).toBe(true);
  });

  it('still draws nothing once the duration has passed', () => {
    const arcs: number[] = [];
    renderPingPulse(makeMockCtx(arcs, []), 0, 0, 1800, { ...STYLE, still: true });
    expect(arcs).toEqual([]);
  });

  it('without still, age 0 draws only the dot', () => {
    const arcs: number[] = [];
    renderPingPulse(makeMockCtx(arcs, []), 0, 0, 0, STYLE);
    expect(arcs).toEqual([6]);
  });
});
