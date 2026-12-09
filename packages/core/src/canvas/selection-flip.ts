import type { Bounds } from '../core/types';
import { normalizeAngle } from '../core/geometry';
import type { CanvasElement, FlipAxis } from '../elements/types';
import type { ElementRegistry } from '../elements/element-registry';

/** Patch that mirrors `el` about the line x = `line` (horizontal) or y = `line` (vertical). */
export function flipElementPatch(
  el: CanvasElement,
  bounds: Bounds,
  axis: FlipAxis,
  line: number,
  registry?: ElementRegistry,
): Partial<CanvasElement> {
  const horizontal = axis === 'horizontal';
  const centre = horizontal ? bounds.x + bounds.w / 2 : bounds.y + bounds.h / 2;
  const shift = 2 * (line - centre);
  const patch: Pick<CanvasElement, 'position' | 'rotation'> = {
    position: horizontal
      ? { x: el.position.x + shift, y: el.position.y }
      : { x: el.position.x, y: el.position.y + shift },
    ...(el.rotation === undefined ? {} : { rotation: normalizeAngle(-el.rotation) }),
  };
  switch (el.type) {
    case 'stroke': {
      const local = centre - (horizontal ? el.position.x : el.position.y);
      const points = el.points.map((p) =>
        horizontal ? { ...p, x: 2 * local - p.x } : { ...p, y: 2 * local - p.y },
      );
      return { ...patch, points };
    }
    case 'arrow': {
      const mirror = (p: { x: number; y: number }) =>
        horizontal ? { x: 2 * line - p.x, y: p.y } : { x: p.x, y: 2 * line - p.y };
      const flippedAxis = horizontal ? 'x' : 'y';
      return {
        ...patch,
        from: mirror(el.from),
        to: mirror(el.to),
        bend: -el.bend,
        ...(el.fixedSegments
          ? {
              fixedSegments: el.fixedSegments.map((s) =>
                s.axis === flippedAxis ? { axis: s.axis, value: 2 * line - s.value } : s,
              ),
            }
          : {}),
      };
    }
    case 'shape':
      return el.shape === 'line' ? { ...patch, flip: !el.flip } : patch;
    case 'image':
      return horizontal ? { ...patch, flipX: !el.flipX } : { ...patch, flipY: !el.flipY };
    case 'extension':
      return registry?.getAdapter(el.extensionType)?.flip?.({ ...el, ...patch }, axis) ?? patch;
    default:
      return patch;
  }
}
