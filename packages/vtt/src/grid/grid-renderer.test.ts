import { describe, it, expect, vi } from 'vitest';
import type { HexOrientation } from '../elements/types';
import {
  getHexCenters,
  getSquareGridLines,
  renderHexGrid,
  renderHexGridTiled,
  renderSquareGrid,
} from './grid-renderer';
import type { HexGridTile, VisibleBounds } from './grid-renderer';

const CELL = 40;
const SQRT3 = Math.sqrt(3);

interface PathOp {
  op: 'move' | 'line' | 'close';
  x: number;
  y: number;
}

function recordingContext() {
  const path: PathOp[] = [];
  return {
    path,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => path.push({ op: 'move', x, y })),
    lineTo: vi.fn((x: number, y: number) => path.push({ op: 'line', x, y })),
    closePath: vi.fn(() => path.push({ op: 'close', x: NaN, y: NaN })),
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
  // closePath counts as an edge back to the subpath start, so the old renderer is measured fairly.
  const keys: string[] = [];
  let start = { x: NaN, y: NaN };
  let current = start;
  for (const call of ctx.path) {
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

function countingContext(): {
  ctx: CanvasRenderingContext2D;
  calls: { moveTo: number; drawImage: number };
} {
  const calls = { moveTo: 0, drawImage: 0 };
  const noop = (): void => undefined;
  const ctx = {
    save: noop,
    restore: noop,
    beginPath: noop,
    lineTo: noop,
    stroke: noop,
    moveTo: () => {
      calls.moveTo++;
    },
    drawImage: () => {
      calls.drawImage++;
    },
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const BOARD_2000: VisibleBounds = { minX: 0, minY: 0, maxX: 2000, maxY: 2000 };

function tile(size: number): HexGridTile {
  return { canvas: {} as HTMLCanvasElement, tileW: size, tileH: size };
}

describe('grid caps', () => {
  it('getSquareGridLines keeps 10,000 lines per axis and drops 10,001', () => {
    const at = getSquareGridLines({ minX: 0, minY: 0, maxX: 9999, maxY: 9999 }, 1);
    expect(at.verticals.length).toBe(10_000);
    expect(at.horizontals.length).toBe(10_000);
    expect(at.verticals[9999]).toBe(9999);

    const over = getSquareGridLines({ minX: 0, minY: 0, maxX: 10_000, maxY: 5 }, 1);
    expect(over).toEqual({ verticals: [], horizontals: [] });
  });

  it('renderSquareGrid draws no line when an axis is over the cap', () => {
    const { ctx, calls } = countingContext();
    renderSquareGrid(ctx, BOARD_2000, 0.1, '#000', 1, 1);
    expect(calls.moveTo).toBe(0);
  });

  it.each(['pointy', 'flat'] as const)(
    'getHexCenters and renderHexGrid give nothing over 1,000,000 %s hexes',
    (orientation) => {
      const board = { minX: 0, minY: 0, maxX: 20_000, maxY: 20_000 };
      expect(getHexCenters(board, 12, orientation)).toEqual([]);
      const { ctx, calls } = countingContext();
      renderHexGrid(ctx, board, 12, orientation, '#000', 1, 1);
      expect(calls.moveTo).toBe(0);
    },
  );

  it.each([
    ['pointy', { x: -10 * SQRT3, y: -30 }],
    ['flat', { x: -30, y: -10 * SQRT3 }],
  ] as const)(
    'a 20,000 x 20,000 board with cellSize 20 still has its %s hexes',
    (orientation, first) => {
      const board = { minX: 0, minY: 0, maxX: 20_000, maxY: 20_000 };
      const centers = getHexCenters(board, 20, orientation);
      expect(centers.length).toBe(389_270);
      expect(centers[0]).toEqual(first);
      const { ctx, calls } = countingContext();
      renderHexGrid(ctx, board, 20, orientation, '#000', 1, 1);
      expect(calls.moveTo).toBe(389_270);
    },
  );

  it('renderHexGridTiled draws every tile under the cap and none over it', () => {
    const under = countingContext();
    renderHexGridTiled(under.ctx, BOARD_2000, 0, tile(10));
    expect(under.calls.drawImage).toBe(203 * 203);

    const over = countingContext();
    renderHexGridTiled(over.ctx, BOARD_2000, 0, tile(1));
    expect(over.calls.drawImage).toBe(0);
  });
});

// Each of these loops forever on the unbounded loops, so they only run against the counted ones.
describe('grid float extremes', () => {
  it.each([1e-300, 1e-13])('getSquareGridLines with cellSize %d returns no lines', (cellSize) => {
    expect(getSquareGridLines(BOARD_2000, cellSize)).toEqual({ verticals: [], horizontals: [] });
    const { ctx, calls } = countingContext();
    renderSquareGrid(ctx, BOARD_2000, cellSize, '#000', 1, 1);
    expect(calls.moveTo).toBe(0);
  });

  it.each(['pointy', 'flat'] as const)(
    'getHexCenters and renderHexGrid end far from the origin (%s)',
    (orientation) => {
      const far = { minX: 0, minY: 1e18, maxX: 4096, maxY: 1e18 + 4096 };
      const centers = getHexCenters(far, 40, orientation);
      expect(centers.length).toBeGreaterThan(0);
      expect(centers.length).toBeLessThan(10_000);
      const { ctx, calls } = countingContext();
      renderHexGrid(ctx, far, 40, orientation, '#000', 1, 1);
      expect(calls.moveTo).toBe(centers.length);
    },
  );

  it.each([
    ['pointy', { minX: 1e300, minY: 0, maxX: 0, maxY: 1e300 }],
    ['flat', { minX: 0, minY: 1e300, maxX: 1e300, maxY: 0 }],
  ] as const)('inverted %s bounds with one huge axis give no hexes', (orientation, bounds) => {
    expect(getHexCenters(bounds, 12, orientation)).toEqual([]);
    const { ctx, calls } = countingContext();
    renderHexGrid(ctx, bounds, 12, orientation, '#000', 1, 1);
    expect(calls.moveTo).toBe(0);
  });

  it('renderHexGridTiled draws nothing for inverted bounds with one huge axis', () => {
    const { ctx, calls } = countingContext();
    renderHexGridTiled(ctx, { minX: 1e300, minY: 0, maxX: 0, maxY: 1e300 }, 0, tile(10));
    expect(calls.drawImage).toBe(0);
  });

  it.each(['pointy', 'flat'] as const)('a tiny %s cellSize gives no hexes', (orientation) => {
    expect(getHexCenters(BOARD_2000, 1e-13, orientation)).toEqual([]);
    const { ctx, calls } = countingContext();
    renderHexGrid(ctx, BOARD_2000, 1e-13, orientation, '#000', 1, 1);
    expect(calls.moveTo).toBe(0);
  });
});
