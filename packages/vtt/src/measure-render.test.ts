import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveBoardStrings } from '@fieldnotes/core';
import type { BoardStrings } from '@fieldnotes/core';
import { drawMeasurement, formatMeasureLabel } from './measure-render';

function makeCanvasCtx(zoom?: number): CanvasRenderingContext2D {
  // jsdom provides no real 2D context; a recording stub is enough — the
  // pixel-level contract is covered by the measure-share e2e.
  const calls: string[] = [];
  const ctx = {
    calls,
    save: vi.fn(() => calls.push('save')),
    restore: vi.fn(() => calls.push('restore')),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    roundRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 40 })),
    ...(zoom === undefined ? {} : { getTransform: () => ({ a: zoom, b: 0, c: 0, d: zoom }) }),
    set globalAlpha(v: number) {
      calls.push(`alpha:${v}`);
    },
  } as unknown as CanvasRenderingContext2D & { calls: string[] };
  return ctx;
}

describe('formatMeasureLabel', () => {
  it('rounds feet and appends the unit', () => {
    expect(formatMeasureLabel(29.4)).toBe('29 ft');
    expect(formatMeasureLabel(30)).toBe('30 ft');
    expect(formatMeasureLabel(30.5)).toBe('31 ft');
    expect(formatMeasureLabel(32.4)).toBe('32 ft');
  });

  it("passes the rounded feet to the board's distance function", () => {
    const strings = {
      extra: { 'vtt.distance': ({ feet }) => `${String(Number(feet) * 0.3)} m` },
    } satisfies Pick<BoardStrings, 'extra'>;
    expect(formatMeasureLabel(32.4, strings)).toBe('9.6 m');
  });
});

describe('drawMeasurement', () => {
  const model = { start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, feet: 30, color: '#FF5722' };

  it('renders the label text through formatMeasureLabel', () => {
    const ctx = makeCanvasCtx();
    drawMeasurement(ctx, model);
    expect(ctx.fillText).toHaveBeenCalledWith('30 ft', 50, 0);
  });

  it('throwing distance entry still draws', () => {
    vi.stubGlobal('reportError', vi.fn());
    const strings = resolveBoardStrings({
      extra: {
        'vtt.distance': () => {
          throw new Error('boom');
        },
      },
    });
    const ctx = makeCanvasCtx();
    drawMeasurement(ctx, model, { strings });
    expect(ctx.fillText).toHaveBeenCalledWith('', 50, 0);
    expect(ctx.stroke).toHaveBeenCalled();
  });

  it('applies the alpha option and restores state', () => {
    const ctx = makeCanvasCtx() as CanvasRenderingContext2D & { calls: string[] };
    drawMeasurement(ctx, model, { alpha: 0.5 });
    expect(ctx.calls).toContain('alpha:0.5');
    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
  });

  it('strokes with the model color', () => {
    const ctx = makeCanvasCtx();
    drawMeasurement(ctx, { ...model, color: '#00AA00' });
    expect((ctx as unknown as { strokeStyle?: string }).strokeStyle).toBe('#00AA00');
  });

  it.each([
    {
      zoom: 0.25,
      font: 'bold 56px sans-serif',
      lineWidth: 8,
      dash: [32, 16],
      dot: 16,
      pill: [6, -44, 88, 88, 16],
    },
    {
      zoom: 1,
      font: 'bold 14px sans-serif',
      lineWidth: 2,
      dash: [8, 4],
      dot: 4,
      pill: [24, -11, 52, 22, 4],
    },
  ])(
    'drawMeasurement at zoom $zoom uses a $font world font and line width $lineWidth',
    ({ zoom, font, lineWidth, dash, dot, pill }) => {
      vi.stubGlobal('devicePixelRatio', 1);
      const ctx = makeCanvasCtx(zoom);
      drawMeasurement(ctx, model);

      expect(ctx.font).toBe(font);
      expect(ctx.lineWidth).toBe(lineWidth);
      expect(ctx.setLineDash).toHaveBeenCalledWith(dash);
      expect(ctx.arc).toHaveBeenCalledWith(100, 0, dot, 0, Math.PI * 2);
      expect(ctx.roundRect).toHaveBeenCalledWith(...pill);
      expect(ctx.fillText).toHaveBeenCalledWith('30 ft', 50, 0);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});
