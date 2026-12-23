import { describe, expect, it } from 'vitest';
import { GridConstraintService } from './grid-constraint-service';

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
