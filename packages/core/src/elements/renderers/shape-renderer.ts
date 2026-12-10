import type { Point, Size } from '../../core/types';
import type { ShapeElement } from '../types';
import { diamondVertices, lineEndpoints } from '../shape-geometry';
import { DEFAULT_THEME } from '../../canvas/theme';
import type { ResolvedTheme } from '../../canvas/theme';

export function renderShape(
  ctx: CanvasRenderingContext2D,
  shape: ShapeElement,
  theme: ResolvedTheme = DEFAULT_THEME,
): void {
  ctx.save();

  if (shape.fillColor !== 'none' && shape.shape !== 'line') {
    ctx.fillStyle = theme.adapt(shape.fillColor);
    fillShapePath(ctx, shape);
  }

  if (shape.strokeWidth > 0) {
    ctx.strokeStyle = theme.adapt(shape.strokeColor);
    ctx.lineWidth = shape.strokeWidth;
    strokeShapePath(ctx, shape);
  }

  ctx.restore();
}

function fillShapePath(ctx: CanvasRenderingContext2D, shape: ShapeElement): void {
  switch (shape.shape) {
    case 'rectangle':
      ctx.fillRect(shape.position.x, shape.position.y, shape.size.w, shape.size.h);
      break;
    case 'ellipse': {
      const cx = shape.position.x + shape.size.w / 2;
      const cy = shape.position.y + shape.size.h / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, shape.size.w / 2, shape.size.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'diamond':
      diamondPath(ctx, shape);
      ctx.fill();
      break;
  }
}

function strokeShapePath(ctx: CanvasRenderingContext2D, shape: ShapeElement): void {
  switch (shape.shape) {
    case 'rectangle':
      ctx.strokeRect(shape.position.x, shape.position.y, shape.size.w, shape.size.h);
      break;
    case 'ellipse': {
      const cx = shape.position.x + shape.size.w / 2;
      const cy = shape.position.y + shape.size.h / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, shape.size.w / 2, shape.size.h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'diamond':
      diamondPath(ctx, shape);
      ctx.stroke();
      break;
    case 'line': {
      const [a, b] = lineEndpoints(shape);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      break;
    }
  }
}

/** Traces a diamond's closed outline. */
export function diamondPath(
  ctx: CanvasRenderingContext2D,
  shape: { position: Point; size: Size },
): void {
  const [top, right, bottom, left] = diamondVertices(shape);
  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(right.x, right.y);
  ctx.lineTo(bottom.x, bottom.y);
  ctx.lineTo(left.x, left.y);
  ctx.closePath();
}
