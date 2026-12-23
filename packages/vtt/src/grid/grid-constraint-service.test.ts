import { describe, expect, it } from 'vitest';
import { GridConstraintService } from './grid-constraint-service';
import type { GridInfo } from './grid-controller';

describe('GridConstraintService.constrainPoint', () => {
  it.each([
    ['square', 0],
    ['square', -10],
    ['hex', 0],
    ['hex', -10],
  ] as const)('returns the point unchanged on a %s grid with cellSize %d', (gridType, cellSize) => {
    const service = new GridConstraintService(() => ({
      gridType,
      hexOrientation: 'pointy',
      cellSize,
      cellRadius: cellSize,
    }));

    expect(service.constrainPoint({ x: 37, y: -12 })).toEqual({ x: 37, y: -12 });
    expect(service.constrainPoint({ x: 37, y: -12 }, { mode: 'cell-center' })).toEqual({
      x: 37,
      y: -12,
    });
  });
});

const square = (): GridInfo => ({
  gridType: 'square',
  hexOrientation: 'pointy',
  cellSize: 40,
  cellRadius: 20,
});

const hex = (hexOrientation: 'pointy' | 'flat'): GridInfo => ({
  gridType: 'hex',
  hexOrientation,
  cellSize: 20,
  cellRadius: 20,
});

describe('GridConstraintService without a grid', () => {
  const service = new GridConstraintService(() => null);

  it('leaves points alone, reports no info and no capability', () => {
    expect(service.constrainPoint({ x: 57, y: 13 }, { mode: 'cell-center' })).toEqual({
      x: 57,
      y: 13,
    });
    expect(service.getConstraintInfo()).toBeNull();
    expect(service.hasCapability('grid:snap')).toBe(false);
  });
});

describe('GridConstraintService on a hex grid', () => {
  it('snaps to the centre of a pointy hex in an odd row', () => {
    const point = new GridConstraintService(() => hex('pointy')).constrainPoint({ x: 36, y: 29 });
    expect(point.x).toBeCloseTo(51.9615, 3);
    expect(point.y).toBeCloseTo(30, 6);
  });

  it('snaps to the centre of a flat hex in an odd column', () => {
    const point = new GridConstraintService(() => hex('flat')).constrainPoint({ x: 29, y: 36 });
    expect(point.x).toBeCloseTo(30, 6);
    expect(point.y).toBeCloseTo(51.9615, 3);
  });

  it('ignores a footprint, which only square grids honour', () => {
    const point = new GridConstraintService(() => hex('pointy')).constrainPoint(
      { x: 36, y: 29 },
      { footprint: { width: 2, height: 2 } },
    );
    expect(point.x).toBeCloseTo(51.9615, 3);
    expect(point.y).toBeCloseTo(30, 6);
  });
});

describe('GridConstraintService on a square grid', () => {
  const service = new GridConstraintService(square);

  it.each([
    ['no options: the nearest intersection', undefined, { x: 40, y: 0 }],
    ['cell-center mode: the nearest cell centre', { mode: 'cell-center' }, { x: 60, y: 20 }],
    [
      'a 2x1 footprint: intersection across, centre down',
      { footprint: { width: 2, height: 1 } },
      { x: 40, y: 20 },
    ],
    ['an 80x30 element: a 2x1 footprint', { elementSize: { w: 80, h: 30 } }, { x: 40, y: 20 }],
    ['a 10x10 element: never under one cell', { elementSize: { w: 10, h: 10 } }, { x: 60, y: 20 }],
    [
      'a footprint wins over the element size',
      { footprint: { width: 1, height: 1 }, elementSize: { w: 80, h: 80 } },
      { x: 60, y: 20 },
    ],
  ] as const)('snaps (57, 13) with %s', (_name, options, expected) => {
    expect(service.constrainPoint({ x: 57, y: 13 }, options)).toEqual(expected);
  });

  it('reports the cell size as snap and nudge step', () => {
    expect(service.getConstraintInfo()).toEqual({
      type: 'square',
      gridType: 'square',
      cellSize: 40,
      hexOrientation: 'pointy',
      snapStep: 40,
      nudgeStep: 40,
    });
  });
});

describe('GridConstraintService.hasCapability', () => {
  it.each([
    ['grid:snap', true, true],
    ['grid:square', true, false],
    ['grid:hex', false, true],
    ['grid:cell-center', true, false],
    ['grid:footprint', true, false],
    ['grid:unknown', false, false],
  ] as const)('%s is %s on a square grid and %s on a hex grid', (capability, onSquare, onHex) => {
    expect(new GridConstraintService(square).hasCapability(capability)).toBe(onSquare);
    expect(new GridConstraintService(() => hex('pointy')).hasCapability(capability)).toBe(onHex);
  });
});
