import { describe, expect, it, vi } from 'vitest';
import { resolveTheme } from '../../canvas/theme';
import { createShape } from '../element-factory';
import { renderShape } from './shape-renderer';

function context(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    ellipse: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
  } as unknown as CanvasRenderingContext2D;
}

describe('renderShape', () => {
  it('adapts dark stroke and fill while preserving no-fill shapes', () => {
    const ctx = context();
    renderShape(
      ctx,
      createShape({
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        strokeColor: '#000000',
        fillColor: '#ffeb3b',
      }),
      resolveTheme('dark'),
    );
    expect(ctx.strokeStyle).toBe('#ededed');
    expect(ctx.fillStyle).toBe('#5c540d');

    const empty = context();
    renderShape(
      empty,
      createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, fillColor: 'none' }),
      resolveTheme('dark'),
    );
    expect(empty.fillRect).not.toHaveBeenCalled();
    expect(empty.fill).not.toHaveBeenCalled();
  });

  it('fills and strokes the closed diamond path', () => {
    const ctx = context();
    renderShape(
      ctx,
      createShape({
        shape: 'diamond',
        position: { x: 10, y: 20 },
        size: { w: 100, h: 60 },
        fillColor: '#ffeeaa',
      }),
    );
    expect(vi.mocked(ctx.moveTo).mock.calls).toEqual([
      [60, 20],
      [60, 20],
    ]);
    expect(vi.mocked(ctx.lineTo).mock.calls).toEqual([
      [110, 50],
      [60, 80],
      [10, 50],
      [110, 50],
      [60, 80],
      [10, 50],
    ]);
    expect(ctx.closePath).toHaveBeenCalledTimes(2);
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.strokeRect).not.toHaveBeenCalled();
  });
});
