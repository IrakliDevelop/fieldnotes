import { describe, it, expect, vi } from 'vitest';
import type { HexOrientation } from '../elements/types';
import { renderHexGrid } from './grid-renderer';
import type { VisibleBounds } from './grid-renderer';

const CELL = 40;
const SQRT3 = Math.sqrt(3);

function recordingContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    strokeStyle: '',
    lineWidth: 0,
    globalAlpha: 0.5,
  };
}

type RecordingContext = ReturnType<typeof recordingContext>;

function draw(
  ctx: RecordingContext,
  bounds: VisibleBounds,
  orientation: HexOrientation,
  cellSize = CELL,
  opacity = 1,
): void {
  renderHexGrid(
    ctx as unknown as CanvasRenderingContext2D,
    bounds,
    cellSize,
    orientation,
    '#000',
    1,
    opacity,
  );
}

const round = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

function edgeKey(ax: number, ay: number, bx: number, by: number): string {
  const a = `${round(ax)},${round(ay)}`;
  const b = `${round(bx)},${round(by)}`;
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function drawnEdges(ctx: RecordingContext): string[] {
  interface Call {
    op: 'move' | 'line' | 'close';
    x: number;
    y: number;
    order: number;
  }
  const points = (op: 'move' | 'line', fn: typeof ctx.moveTo): Call[] =>
    fn.mock.calls.map(([x, y]: number[], i: number) => ({
      op,
      x: x ?? NaN,
      y: y ?? NaN,
      order: fn.mock.invocationCallOrder[i] ?? 0,
    }));
  const closes = ctx.closePath.mock.invocationCallOrder.map((order) => ({
    op: 'close' as const,
    x: NaN,
    y: NaN,
    order,
  }));
  const calls = [...points('move', ctx.moveTo), ...points('line', ctx.lineTo), ...closes].sort(
    (a, b) => a.order - b.order,
  );

  // closePath counts as an edge back to the subpath start, so the old renderer is measured fairly.
  const keys: string[] = [];
  let start = { x: NaN, y: NaN };
  let current = start;
  for (const call of calls) {
    if (call.op === 'move') {
      start = { x: call.x, y: call.y };
      current = start;
      continue;
    }
    const next = call.op === 'close' ? start : { x: call.x, y: call.y };
    keys.push(edgeKey(current.x, current.y, next.x, next.y));
    current = next;
  }
  return keys;
}

function expectedEdges(bounds: VisibleBounds, orientation: HexOrientation): string[] {
  const pointy = orientation === 'pointy';
  const keys: string[] = [];
  for (let row = -20; row <= 20; row++) {
    for (let col = -20; col <= 20; col++) {
      const x = pointy ? col * SQRT3 * CELL + (row % 2 !== 0 ? SQRT3 * 20 : 0) : col * 60;
      const y = pointy ? row * 60 : row * SQRT3 * CELL + (col % 2 !== 0 ? SQRT3 * 20 : 0);
      if (x < bounds.minX - CELL || x > bounds.maxX + CELL) continue;
      if (y < bounds.minY - CELL || y > bounds.maxY + CELL) continue;
      const vertices = Array.from({ length: 6 }, (_, i) => {
        const angle = ((i * 60 + (pointy ? -90 : 0)) * Math.PI) / 180;
        return { x: x + CELL * Math.cos(angle), y: y + CELL * Math.sin(angle) };
      });
      vertices.forEach((a, i) => {
        const b = vertices[(i + 1) % 6] ?? a;
        const reaches =
          Math.max(a.x, b.x) >= bounds.minX &&
          Math.min(a.x, b.x) <= bounds.maxX &&
          Math.max(a.y, b.y) >= bounds.minY &&
          Math.min(a.y, b.y) <= bounds.maxY;
        if (reaches) keys.push(edgeKey(a.x, a.y, b.x, b.y));
      });
    }
  }
  return keys;
}

const cases: [HexOrientation, VisibleBounds][] = [];
for (const orientation of ['pointy', 'flat'] as const) {
  cases.push([orientation, { minX: 0, minY: 0, maxX: 400, maxY: 300 }]);
  cases.push([orientation, { minX: -300, minY: -200, maxX: 100, maxY: 100 }]);
}

describe('renderHexGrid', () => {
  describe.each(cases)('%s in %j', (orientation, bounds) => {
    it('draws no edge twice', () => {
      const ctx = recordingContext();
      draw(ctx, bounds, orientation);
      const keys = drawnEdges(ctx);
      expect(keys.length).toBe(new Set(keys).size);
    });

    it('draws every edge that reaches the bounds', () => {
      const ctx = recordingContext();
      draw(ctx, bounds, orientation);
      const drawn = new Set(drawnEdges(ctx));
      const missing = expectedEdges(bounds, orientation).filter((key) => !drawn.has(key));
      expect(missing).toEqual([]);
    });

    it('strokes one open path', () => {
      const ctx = recordingContext();
      draw(ctx, bounds, orientation);
      expect(ctx.closePath).not.toHaveBeenCalled();
      expect(ctx.beginPath).toHaveBeenCalledTimes(1);
      expect(ctx.stroke).toHaveBeenCalledTimes(1);
      expect(ctx.save).toHaveBeenCalledTimes(1);
      expect(ctx.restore).toHaveBeenCalledTimes(1);
    });

    it('applies opacity on top of the current alpha', () => {
      const ctx = recordingContext();
      let alphaAtStroke = NaN;
      ctx.stroke.mockImplementation(() => {
        alphaAtStroke = ctx.globalAlpha;
      });
      draw(ctx, bounds, orientation, CELL, 0.3);
      expect(alphaAtStroke).toBeCloseTo(0.15);
    });

    it('draws nothing for a non-positive cell size', () => {
      const ctx = recordingContext();
      draw(ctx, bounds, orientation, 0);
      for (const fn of [
        ctx.save,
        ctx.restore,
        ctx.beginPath,
        ctx.moveTo,
        ctx.lineTo,
        ctx.closePath,
        ctx.stroke,
      ]) {
        expect(fn).not.toHaveBeenCalled();
      }
    });
  });
});
