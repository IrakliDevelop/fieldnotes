import { describe, expect, it, vi } from 'vitest';
import { formatString, resolveBoardStrings } from '@fieldnotes/core';
import type { BoardStringsInput, StringValues } from '@fieldnotes/core';
import { DEFAULT_VTT_STRINGS, vttString } from './strings';
import { formatMeasureLabel } from './measure-render';
import { drawPath } from './path-render';
import { renderTemplateFeetLabel } from './template/template-measure';
import { formatMovementLabel } from './movement/movement-render';

function fillTextCtx(): CanvasRenderingContext2D & { fillText: ReturnType<typeof vi.fn> } {
  const target: Record<string, unknown> = {
    measureText: () => ({ width: 40 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1 }),
    fillText: vi.fn(),
  };
  const ctx = new Proxy(target, {
    get: (t, name: string) => t[name] ?? (() => undefined),
    set: () => true,
  });
  return ctx as unknown as CanvasRenderingContext2D & { fillText: ReturnType<typeof vi.fn> };
}

const pseudo = resolveBoardStrings({
  extra: Object.fromEntries(
    Object.entries(DEFAULT_VTT_STRINGS).map(([key, entry]) => [
      key,
      (values: StringValues) => `[${formatString(entry, values)}]`,
    ]),
  ),
});
const BRACKETED = /^\[.*\]$/;

describe('vttString', () => {
  it('fills the English default when the board has no entry', () => {
    expect(vttString(undefined, 'vtt.distance', { feet: 30 })).toBe('30 ft');
  });

  it("fills the board's extra entry over the default", () => {
    expect(
      vttString({ extra: { 'vtt.distance': '{feet} pi' } }, 'vtt.distance', { feet: 30 }),
    ).toBe('30 pi');
  });

  it('accepts a function entry in a BoardStringsInput without a cast', () => {
    const input = {
      extra: { 'vtt.distance': ({ feet }) => `${String(feet)} pi` },
    } satisfies BoardStringsInput;
    expect(vttString(resolveBoardStrings(input), 'vtt.distance', { feet: 30 })).toBe('30 pi');
  });
});

describe('pseudo table', () => {
  it('brackets the measure label', () => {
    expect(formatMeasureLabel(30, pseudo)).toMatch(BRACKETED);
  });

  it('brackets the label drawPath draws', () => {
    const ctx = fillTextCtx();
    drawPath(
      ctx,
      {
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        segmentColors: [],
        color: '#000',
        feet: 20,
      },
      { strings: pseudo },
    );
    expect(ctx.fillText.mock.calls[0]?.[0]).toMatch(BRACKETED);
  });

  it('brackets the template feet label', () => {
    const ctx = fillTextCtx();
    renderTemplateFeetLabel(ctx, {
      position: { x: 0, y: 0 },
      radius: 100,
      angle: 0,
      templateShape: 'circle',
      feet: 20,
      color: '#000',
      strings: pseudo,
    });
    expect(ctx.fillText.mock.calls[0]?.[0]).toMatch(BRACKETED);
  });

  it.each([
    ['inside a band', 35],
    ['beyond every band', 65],
  ])('brackets the movement label %s', (_where, feet) => {
    expect(formatMovementLabel(feet, [{ feet: 60, color: 'x' }], pseudo)).toMatch(BRACKETED);
  });

  it('brackets the placement hint', () => {
    expect(vttString(pseudo, 'vtt.placementHint', {})).toMatch(BRACKETED);
  });
});
