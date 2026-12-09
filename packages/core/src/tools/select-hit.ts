import type { Bounds, Point } from '../core/types';
import { normalizeConstraintStep } from '../core/constraint-service';
import type { ToolContext } from './types';
import {
  distSqToSegment,
  pointInPolygon,
  rotatePoint,
  rotatedAABB,
  segmentsIntersect,
} from '../core/geometry';
import type { CanvasElement } from '../elements/types';
import { isNearArrowCurve, isNearPolyline } from '../elements/arrow-geometry';
import { getElbowRoute } from '../elements/elbow-cache';
import { getElementBounds } from '../elements/element-bounds';
import { hasSize } from '../elements/element-size';
import { hitTestStroke } from '../elements/stroke-hit';
import { lineEndpoints } from '../elements/shape-geometry';
import type { HandlePosition } from './select-overlay';
import { getDefaultElementRegistry } from '../elements/default-registry';
import { getBoundText } from '../elements/bound-text';
import { expandToGroups } from '../elements/group';
import {
  HANDLE_SIZE,
  HANDLE_HIT_PADDING,
  ROTATABLE_TYPES,
  getOverlayLayout,
  linkBadgeCenter,
} from './select-overlay';

export function hitTest(
  world: Point,
  ctx: ToolContext,
  match?: (element: CanvasElement) => boolean,
): CanvasElement | null {
  // Inflate query by hit radius so strokes/arrows near the point are included.
  // Tolerances are screen pixels: divide by zoom so a stroke stays clickable
  // when zoomed out and does not grow a 100px halo when zoomed in.
  const r = HIT_TOLERANCE_PX / ctx.camera.zoom;
  const candidates = ctx.store
    .queryRect({ x: world.x - r, y: world.y - r, w: r * 2, h: r * 2 })
    .reverse();
  for (const el of candidates) {
    const boundContainer =
      el.type === 'text' && el.parentId === el.containerId && el.parentId
        ? ctx.store.getById(el.parentId)
        : undefined;
    const target =
      boundContainer && getBoundText(boundContainer, ctx.store)?.id === el.id ? boundContainer : el;
    if (ctx.isLayerVisible && !ctx.isLayerVisible(target.layerId)) continue;
    if (ctx.isLayerLocked && ctx.isLayerLocked(target.layerId)) continue;
    if (match && !match(target)) continue;
    if (isInsideBounds(world, el, ctx)) return target;
  }
  return null;
}

/** Screen-pixel tolerance for strokes and arrows (world units = px / zoom). */
export const HIT_TOLERANCE_PX = 10;
/** Screen-pixel minimum half-width for line shapes. */
const LINE_MIN_HALF_WIDTH_PX = 6;

export function isInsideBounds(point: Point, el: CanvasElement, ctx?: ToolContext): boolean {
  if (ctx && !isInsideEffectiveClip(point, el.id, ctx)) return false;
  const zoom = ctx?.camera.zoom ?? 1;
  const tolerance = HIT_TOLERANCE_PX / zoom;
  if (el.type === 'extension') {
    const registry = ctx?.elementRegistry ?? getDefaultElementRegistry();
    const adapter = registry.getAdapter(el.extensionType);
    if (!adapter || adapter.fullCanvas) return false;
    if (adapter.hitTest) return adapter.hitTest(el, point);
    const bounds = adapter.bounds(el);
    return (
      !!bounds &&
      point.x >= bounds.x &&
      point.x <= bounds.x + bounds.w &&
      point.y >= bounds.y &&
      point.y <= bounds.y + bounds.h
    );
  }
  const angle = el.rotation ?? 0;
  if (angle !== 0) {
    const b = getElementBounds(el);
    if (b) {
      point = rotatePoint(point, { x: b.x + b.w / 2, y: b.y + b.h / 2 }, -angle);
    }
  }
  if (el.type === 'shape' && el.shape === 'line') {
    const [a, b] = lineEndpoints(el);
    const threshold = Math.max(el.strokeWidth / 2, LINE_MIN_HALF_WIDTH_PX / zoom);
    return distSqToSegment(point, a, b) <= threshold * threshold;
  }
  if ('size' in el) {
    const s = el.size;
    return (
      point.x >= el.position.x &&
      point.x <= el.position.x + s.w &&
      point.y >= el.position.y &&
      point.y <= el.position.y + s.h
    );
  }

  if (el.type === 'stroke') {
    return hitTestStroke(el, point, tolerance);
  }

  if (el.type === 'arrow') {
    const route = getElbowRoute(ctx?.store ?? null, el);
    if (route) return isNearPolyline(point, route.points, tolerance);
    return isNearArrowCurve(point, el, tolerance, (id) => {
      const bound = ctx?.store.getById(id);
      return bound ? getElementBounds(bound) : null;
    });
  }

  return false;
}

function isInsideEffectiveClip(point: Point, id: string, ctx: ToolContext): boolean {
  const clip = ctx.store.getEffectiveClip(id);
  return (
    clip !== undefined &&
    (!clip ||
      (point.x >= clip.x &&
        point.x <= clip.x + clip.w &&
        point.y >= clip.y &&
        point.y <= clip.y + clip.h))
  );
}

export function hitTestExtensionHandle(
  world: Point,
  ctx: ToolContext,
  selectedIds: string[],
  shiftKey: boolean,
): { elementId: string; handleId: string; cursor: string } | null {
  for (const id of selectedIds) {
    const element = ctx.store.getById(id);
    if (!isInsideEffectiveClip(world, id, ctx)) continue;
    if (
      !element ||
      element.type !== 'extension' ||
      element.locked ||
      (ctx.isLayerLocked?.(element.layerId) ?? false)
    )
      continue;
    const adapter = ctx.elementRegistry?.getAdapter(element.extensionType);
    const handle = adapter?.hitTestHandle?.(element, world, {
      zoom: ctx.camera.zoom,
      shiftKey,
      selectedCount: selectedIds.length,
      snap: (() => {
        const cs = ctx.constraintService;
        if (!cs?.isActive) return { enabled: false };
        const info = cs.getConstraintInfo();
        return { enabled: true, size: normalizeConstraintStep(info?.snapStep), mode: info?.type };
      })(),
    });
    if (handle) return { elementId: id, handleId: handle.id, cursor: handle.cursor };
  }
  return null;
}

export function hitTestResizeHandle(
  world: Point,
  ctx: ToolContext,
  selectedIds: string[],
): { elementId: string; handle: HandlePosition } | null {
  if (selectedIds.length === 0) return null;

  const zoom = ctx.camera.zoom;
  const handleHalf = (HANDLE_SIZE / 2 + HANDLE_HIT_PADDING) / zoom;

  for (const id of selectedIds) {
    const el = ctx.store.getById(id);
    if (!isInsideEffectiveClip(world, id, ctx)) continue;
    if (!el || !hasSize(el)) continue;
    if (el.locked) continue;
    if (el.type === 'shape' && el.shape === 'line') continue;

    const layout = getOverlayLayout(el, zoom, ctx.elementRegistry);
    if (!layout) continue;
    for (const [handle, pos] of layout.corners) {
      if (Math.abs(world.x - pos.x) <= handleHalf && Math.abs(world.y - pos.y) <= handleHalf) {
        return { elementId: id, handle };
      }
    }
  }

  return null;
}

export function hitTestRotateHandle(
  world: Point,
  ctx: ToolContext,
  selectedIds: string[],
): { elementId: string } | null {
  if (selectedIds.length !== 1) return null;
  const id = selectedIds[0];
  if (!id) return null;
  const el = ctx.store.getById(id);
  if (!isInsideEffectiveClip(world, id, ctx)) return null;
  if (!el || el.locked || !ROTATABLE_TYPES.has(el.type)) return null;
  const layout = getOverlayLayout(el, ctx.camera.zoom, ctx.elementRegistry);
  if (!layout) return null;
  const r = (HANDLE_SIZE / 2 + HANDLE_HIT_PADDING) / ctx.camera.zoom;
  const dx = world.x - layout.rotateHandle.x;
  const dy = world.y - layout.rotateHandle.y;
  return dx * dx + dy * dy <= r * r ? { elementId: id } : null;
}

/** Screen-pixel hit radius of a link badge. */
export const LINK_BADGE_HIT_RADIUS = 12;

/** The first candidate with a link whose badge is under `world`, or `null`. */
export function hitTestLinkBadge(
  world: Point,
  ctx: ToolContext,
  candidateIds: readonly string[],
): string | null {
  const zoom = ctx.camera.zoom;
  const r = LINK_BADGE_HIT_RADIUS / zoom;
  for (const id of candidateIds) {
    const el = ctx.store.getById(id);
    if (el?.link === undefined) continue;
    const layout = getOverlayLayout(el, zoom, ctx.elementRegistry);
    if (!layout) continue;
    const c = linkBadgeCenter(layout, zoom);
    if ((world.x - c.x) ** 2 + (world.y - c.y) ** 2 <= r * r) return id;
  }
  return null;
}

export function hitTestLineHandles(
  world: Point,
  ctx: ToolContext,
  selectedIds: string[],
): { elementId: string; fixed: Point } | null {
  if (selectedIds.length === 0) return null;
  const zoom = ctx.camera.zoom;
  const r = (HANDLE_SIZE / 2 + HANDLE_HIT_PADDING) / zoom;
  const r2 = r * r;
  for (const id of selectedIds) {
    const el = ctx.store.getById(id);
    if (!isInsideEffectiveClip(world, id, ctx)) continue;
    if (
      !el ||
      el.type !== 'shape' ||
      el.shape !== 'line' ||
      el.locked ||
      (ctx.isLayerLocked?.(el.layerId) ?? false)
    )
      continue;
    const [a, b] = lineEndpoints(el);
    if ((world.x - a.x) ** 2 + (world.y - a.y) ** 2 <= r2) return { elementId: id, fixed: b };
    if ((world.x - b.x) ** 2 + (world.y - b.y) ** 2 <= r2) return { elementId: id, fixed: a };
  }
  return null;
}

/** Bound text, hidden or locked layers and full-canvas extensions are not selectable. */
export function isSelectable(el: CanvasElement, ctx: ToolContext): boolean {
  const boundContainer =
    el.type === 'text' && el.parentId === el.containerId && el.parentId
      ? ctx.store.getById(el.parentId)
      : undefined;
  if (boundContainer && getBoundText(boundContainer, ctx.store)?.id === el.id) return false;
  if (ctx.isLayerVisible && !ctx.isLayerVisible(el.layerId)) return false;
  if (ctx.isLayerLocked && ctx.isLayerLocked(el.layerId)) return false;
  return !(
    el.type === 'extension' &&
    (ctx.elementRegistry ?? getDefaultElementRegistry()).getAdapter(el.extensionType)?.fullCanvas
  );
}

/** Known, selectable ids: filter, expandToGroups, filter again (a group may reach a hidden or locked layer). */
export function selectableIds(ids: readonly string[], ctx: ToolContext): string[] {
  const keep = (id: string): boolean => {
    const el = ctx.store.getById(id);
    return el !== undefined && isSelectable(el, ctx);
  };
  return expandToGroups(ids.filter(keep), ctx.store.getAll()).filter(keep);
}

function selectionBounds(el: CanvasElement, ctx: ToolContext): Bounds | null | undefined {
  return el.type === 'extension'
    ? (ctx.elementRegistry ?? getDefaultElementRegistry()).getAdapter(el.extensionType)?.bounds(el)
    : getElementBounds(el);
}

export function findElementsInRect(marquee: Bounds, ctx: ToolContext): string[] {
  const candidates = ctx.store.queryRect(marquee);
  const ids: string[] = [];
  for (const el of candidates) {
    if (!isSelectable(el, ctx)) continue;
    const bounds = selectionBounds(el, ctx);
    if (bounds && rectsOverlap(marquee, rotatedAABB(bounds, el.rotation ?? 0))) {
      ids.push(el.id);
    }
  }
  return ids;
}

/** Ids whose bounds centre is inside the closed path or whose rotated bounds the path crosses. */
export function findElementsInLasso(path: readonly Point[], ctx: ToolContext): string[] {
  if (path.length < 3) return [];
  const xs = path.map((p) => p.x);
  const ys = path.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const candidates = ctx.store.queryRect({
    x: minX,
    y: minY,
    w: Math.max(...xs) - minX,
    h: Math.max(...ys) - minY,
  });
  const ids: string[] = [];
  for (const el of candidates) {
    if (!isSelectable(el, ctx)) continue;
    const b = selectionBounds(el, ctx);
    if (!b) continue;
    const center = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const angle = el.rotation ?? 0;
    const quad = [
      { x: b.x, y: b.y },
      { x: b.x + b.w, y: b.y },
      { x: b.x + b.w, y: b.y + b.h },
      { x: b.x, y: b.y + b.h },
    ].map((p) => rotatePoint(p, center, angle));
    if (pointInPolygon(center, path) || polygonsCross(path, quad)) ids.push(el.id);
  }
  return ids;
}

function polygonsCross(a: readonly Point[], b: readonly Point[]): boolean {
  let a0 = a[a.length - 1];
  for (const a1 of a) {
    let b0 = b[b.length - 1];
    for (const b1 of b) {
      if (a0 && b0 && segmentsIntersect(a0, a1, b0, b1)) return true;
      b0 = b1;
    }
    a0 = a1;
  }
  return false;
}

export function rectsOverlap(a: Bounds, b: Bounds): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}
