import type { Bounds, Point } from '../core/types';
import type { ArrowElement, CanvasElement } from './types';
import type { ElementChangeMeta, ElementStore } from './element-store';
import { getArrowCurve } from './arrow-geometry';
import { getArrowEndBounds, getElementBounds } from './element-bounds';
import type { ElementRegistry } from './element-registry';
import { getBoundText } from './bound-text';
import { getElbowRoute } from './elbow-cache';

const BINDABLE_TYPES = new Set(['note', 'text', 'image', 'html', 'shape']);

export function isBindable(element: CanvasElement): boolean {
  return BINDABLE_TYPES.has(element.type);
}

export function getElementCenter(element: CanvasElement): Point {
  if (!('size' in element) || element.type === 'extension') {
    throw new Error(`getElementCenter: element type "${element.type}" has no size`);
  }
  return {
    x: element.position.x + element.size.w / 2,
    y: element.position.y + element.size.h / 2,
  };
}

export function findBindTarget(
  point: Point,
  store: ElementStore,
  threshold: number,
  excludeId?: string,
  filter?: (el: CanvasElement) => boolean,
): CanvasElement | null {
  let closest: CanvasElement | null = null;
  let closestDist = Infinity;

  for (const el of store.queryRect({
    x: point.x - threshold,
    y: point.y - threshold,
    w: threshold * 2,
    h: threshold * 2,
  })) {
    if (!isBindable(el)) continue;
    if (
      el.type === 'text' &&
      el.parentId === el.containerId &&
      el.parentId &&
      getBoundText(store.getById(el.parentId) ?? el, store)?.id === el.id
    )
      continue;
    if (excludeId && el.id === excludeId) continue;
    if (filter && !filter(el)) continue;

    const bounds = getElementBounds(el);
    if (!bounds) continue;

    const dist = distToBounds(point, bounds);
    if (dist <= threshold && dist < closestDist) {
      closest = el;
      closestDist = dist;
    }
  }

  return closest;
}

function distToBounds(point: Point, bounds: Bounds): number {
  const clampedX = Math.max(bounds.x, Math.min(point.x, bounds.x + bounds.w));
  const clampedY = Math.max(bounds.y, Math.min(point.y, bounds.y + bounds.h));
  return Math.hypot(point.x - clampedX, point.y - clampedY);
}

export function findBoundArrows(elementId: string, store: ElementStore): ArrowElement[] {
  return store
    .getElementsByType('arrow')
    .filter((a) => a.fromBinding?.elementId === elementId || a.toBinding?.elementId === elementId);
}

/** Re-anchor every arrow bound to any of the moved non-arrow elements (each updated once). */
export function updateArrowsBoundToElements(movedIds: Iterable<string>, store: ElementStore): void {
  const movedNonArrowIds = new Set<string>();
  for (const id of movedIds) {
    const el = store.getById(id);
    if (el && el.type !== 'arrow') movedNonArrowIds.add(id);
  }
  if (movedNonArrowIds.size === 0) return;
  const updated = new Set<string>();
  for (const id of movedNonArrowIds) {
    for (const ba of findBoundArrows(id, store)) {
      if (updated.has(ba.id)) continue;
      updated.add(ba.id);
      const updates = updateBoundArrow(ba, (id) => store.getById(id));
      if (updates) store.update(ba.id, updates);
    }
  }
}

export function updateBoundArrow(
  arrow: ArrowElement,
  getElement: (id: string) => CanvasElement | undefined,
): Partial<ArrowElement> | null {
  if (!arrow.fromBinding && !arrow.toBinding) return null;

  const updates: Partial<ArrowElement> = {};

  // A loaded or remote arrow may name a target that cannot be bound: drop it, keep the point.
  if (arrow.fromBinding) {
    const el = getElement(arrow.fromBinding.elementId);
    if (el && !isBindable(el)) {
      updates.fromBinding = undefined;
    } else if (el) {
      const center = getElementCenter(el);
      updates.from = center;
      updates.position = center;
    }
  }

  if (arrow.toBinding) {
    const el = getElement(arrow.toBinding.elementId);
    if (el && !isBindable(el)) updates.toBinding = undefined;
    else if (el) updates.to = getElementCenter(el);
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

export function clearStaleBindings(
  arrow: ArrowElement,
  store: ElementStore,
): Partial<ArrowElement> | null {
  const updates: Partial<ArrowElement> = {};
  let hasUpdates = false;

  const unusable = (id: string): boolean => {
    const el = store.getById(id);
    return !el || !isBindable(el);
  };

  if (arrow.fromBinding && unusable(arrow.fromBinding.elementId)) {
    updates.fromBinding = undefined;
    hasUpdates = true;
  }

  if (arrow.toBinding && unusable(arrow.toBinding.elementId)) {
    updates.toBinding = undefined;
    hasUpdates = true;
  }

  return hasUpdates ? updates : null;
}

/** Detaches arrows bound to a removed element, leaving each endpoint on the element's former edge. */
export function unbindArrowsFrom(
  store: ElementStore,
  removed: CanvasElement,
  meta: ElementChangeMeta | undefined,
  registry: ElementRegistry,
): void {
  const boundArrows = findBoundArrows(removed.id, store);

  for (const arrow of boundArrows) {
    const updates: Partial<ArrowElement> = {};
    const curve = getArrowCurve(arrow, (id) => {
      if (id === removed.id) return getArrowEndBounds(removed, registry);
      const element = store.getById(id);
      return element ? getArrowEndBounds(element, registry) : null;
    });
    const removedBounds = getArrowEndBounds(removed, registry);
    const route = getElbowRoute(store, arrow, {
      fromBounds: arrow.fromBinding?.elementId === removed.id ? removedBounds : undefined,
      toBounds: arrow.toBinding?.elementId === removed.id ? removedBounds : undefined,
    });

    if (arrow.fromBinding?.elementId === removed.id) {
      updates.fromBinding = undefined;
      updates.from = route?.points[0] ?? curve.from;
      updates.position = route?.points[0] ?? curve.from;
    }

    if (arrow.toBinding?.elementId === removed.id) {
      updates.toBinding = undefined;
      updates.to = route?.points.at(-1) ?? curve.to;
    }

    if (Object.keys(updates).length > 0) {
      store.update(arrow.id, updates, meta);
    }
  }
}
