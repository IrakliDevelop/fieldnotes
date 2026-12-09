import type { Bounds, Point } from '../core/types';
import type { CanvasElement } from '../elements/types';
import type { SelectTool } from '../tools/select-tool';
import type { ToolManager } from '../tools/tool-manager';
import type { ToolContext } from '../tools/types';
import type { Camera } from './camera';
import type { CameraView } from './camera-view';
import { getElementVisualBounds } from '../elements/element-bounds';
import { isSelectable, selectableIds } from '../tools/select-hit';
import { CameraAnimator } from './camera-animator';
import { revealView } from './palette-model';

export const REVEAL_MARGIN_PX = 24;

const centreY = (b: Bounds): number => b.y + b.h / 2;

/** An item joins a row when its centre is within half the smaller height of the row's first item; rows run top to bottom, by x inside a row; ties keep input order. */
export function readingOrder<T>(items: readonly T[], boundsOf: (item: T) => Bounds): T[] {
  const keyed = items
    .map((item) => ({ item, bounds: boundsOf(item) }))
    .sort((p, q) => centreY(p.bounds) - centreY(q.bounds));
  const rows: (typeof keyed)[] = [];
  for (const entry of keyed) {
    const row = rows[rows.length - 1];
    const anchor = row?.[0];
    if (
      row &&
      anchor &&
      Math.abs(centreY(entry.bounds) - centreY(anchor.bounds)) <=
        Math.min(anchor.bounds.h, entry.bounds.h) / 2
    ) {
      row.push(entry);
    } else {
      rows.push([entry]);
    }
  }
  return rows.flatMap((row) =>
    row.sort((p, q) => p.bounds.x - q.bounds.x).map((entry) => entry.item),
  );
}

function shift(start: number, size: number, viewStart: number, viewSize: number): number {
  if (start < viewStart) return start - viewStart;
  if (start + size > viewStart + viewSize) return start + size - (viewStart + viewSize);
  return 0;
}

/** null when `bounds` is fully inside `visible`; else the least shift showing bounds + margin; revealView(bounds, visible) when that cannot fit. */
export function minimalRevealView(
  bounds: Bounds,
  visible: Bounds,
  margin: number,
): CameraView | null {
  if (
    bounds.x >= visible.x &&
    bounds.y >= visible.y &&
    bounds.x + bounds.w <= visible.x + visible.w &&
    bounds.y + bounds.h <= visible.y + visible.h
  ) {
    return null;
  }
  const w = bounds.w + margin * 2;
  const h = bounds.h + margin * 2;
  if (w > visible.w || h > visible.h) return revealView(bounds, visible);
  return {
    x: visible.x + shift(bounds.x - margin, w, visible.x, visible.w),
    y: visible.y + shift(bounds.y - margin, h, visible.y, visible.h),
    w: visible.w,
    h: visible.h,
  };
}

function unionBounds(all: readonly Bounds[]): Bounds | null {
  const first = all[0];
  if (!first) return null;
  let minX = first.x;
  let minY = first.y;
  let maxX = first.x + first.w;
  let maxY = first.y + first.h;
  for (const b of all) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

const overlaps = (a: Bounds, b: Bounds): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export interface KeyboardNavigationDeps {
  element: HTMLElement;
  camera: Camera;
  getToolManager(): ToolManager | null;
  getToolContext(): ToolContext | null;
  isToolActive(): boolean;
  isMotionReduced(): boolean;
  stopCameraMotion(): void;
  /** A presentation is running or an overlay is open. */
  isBlocked(): boolean;
  /** `select.cycle` has at least one binding. */
  isCycleBound(): boolean;
  /** Client coordinates; returns whether a menu opened. Absent: no context menu. */
  openContextMenu?(clientPos: Point): boolean;
}

interface Stop {
  element: CanvasElement;
  bounds: Bounds;
}

/** Tab, Shift+Tab and Enter move the selection between elements and keep it in view. */
export class KeyboardNavigation {
  private animator: CameraAnimator | null = null;

  constructor(private readonly deps: KeyboardNavigationDeps) {}

  /** False unless something is selected, no gesture is active, !isBlocked(), and (requireFocus only) the wrapper itself is focused. */
  cycle(direction: 1 | -1, requireFocus: boolean): boolean {
    if (this.deps.isToolActive() || this.deps.isBlocked()) return false;
    if (requireFocus && !this.hasFocus()) return false;
    const tool = this.activeSelectTool();
    const ctx = this.deps.getToolContext();
    if (!tool || !ctx || tool.selectedIds.length === 0) return false;
    const selected = new Set(tool.selectedIds);
    const stops = this.stops(ctx);
    const n = stops.length;
    let first = n;
    let last = -1;
    stops.forEach((stop, i) => {
      if (!selected.has(stop.element.id)) return;
      first = Math.min(first, i);
      last = i;
    });
    const from = direction > 0 ? last : first;
    for (let step = 1; step <= n; step++) {
      const stop = stops[(((from + direction * step) % n) + n) % n];
      if (stop && !selected.has(stop.element.id)) return this.select(tool, ctx, stop.element.id);
    }
    return false;
  }

  /** Nothing selected: the first in-view stop in reading order, else the first stop; switches to select. */
  selectFirst(): boolean {
    if (this.deps.isToolActive()) return false;
    const tm = this.deps.getToolManager();
    const ctx = this.deps.getToolContext();
    if (!tm || !ctx || (this.activeSelectTool()?.selectedIds.length ?? 0) > 0) return false;
    const stops = this.stops(ctx);
    const visible = this.visibleRect();
    const target = stops.find((stop) => overlaps(stop.bounds, visible)) ?? stops[0];
    if (!target) return false;
    if (tm.activeTool?.name !== 'select') ctx.switchTool?.('select');
    const tool = this.activeSelectTool();
    return tool ? this.select(tool, ctx, target.element.id) : false;
  }

  /** Opens at the selection's bounds centre, else the view centre; never changes the selection. Returns whether a menu opened. */
  openMenu(): boolean {
    const { camera, element, openContextMenu } = this.deps;
    const ctx = this.deps.getToolContext();
    if (!openContextMenu || !ctx) return false;
    const bounds = this.boundsOf(this.activeSelectTool()?.selectedIds ?? [], ctx);
    const at = bounds
      ? camera.worldToScreen({ x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 })
      : { x: element.clientWidth / 2, y: element.clientHeight / 2 };
    const rect = element.getBoundingClientRect();
    return openContextMenu({ x: rect.left + at.x, y: rect.top + at.y });
  }

  /** Enter (no modifiers, nothing selected, wrapper focused, !isBlocked(), isCycleBound()); Shift+F10 and ContextMenu (wrapper focused, select tool, !isBlocked()). */
  handleKey(e: KeyboardEvent): boolean {
    const plainShift = e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === 'ContextMenu' || (e.key === 'F10' && plainShift)) {
      if (!this.hasFocus() || !this.activeSelectTool() || this.deps.isBlocked()) return false;
      return this.openMenu();
    }
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (!this.hasFocus()) return false;
    if (this.deps.isBlocked() || !this.deps.isCycleBound()) return false;
    return this.selectFirst();
  }

  dispose(): void {
    this.animator?.dispose();
    this.animator = null;
  }

  // The wrapper itself, not a descendant; read from its root so a shadow-root mount works.
  private hasFocus(): boolean {
    const root = this.deps.element.getRootNode();
    return 'activeElement' in root && root.activeElement === this.deps.element;
  }

  private activeSelectTool(): SelectTool | null {
    const tm = this.deps.getToolManager();
    if (tm?.activeTool?.name !== 'select') return null;
    return tm.getTool<SelectTool>('select') ?? null;
  }

  private stops(ctx: ToolContext): Stop[] {
    const stops: Stop[] = [];
    for (const element of ctx.store.getAll()) {
      if (!isSelectable(element, ctx)) continue;
      const bounds = getElementVisualBounds(element, ctx.elementRegistry);
      if (bounds) stops.push({ element, bounds });
    }
    return readingOrder(stops, (stop) => stop.bounds);
  }

  private select(tool: SelectTool, ctx: ToolContext, id: string): boolean {
    const ids = selectableIds([id], ctx);
    tool.setSelection(ids);
    ctx.requestRender();
    this.reveal(ids, ctx);
    return true;
  }

  private visibleRect(): Bounds {
    const { camera, element } = this.deps;
    return camera.getVisibleRect(element.clientWidth, element.clientHeight);
  }

  private boundsOf(ids: readonly string[], ctx: ToolContext): Bounds | null {
    const all: Bounds[] = [];
    for (const id of ids) {
      const el = ctx.store.getById(id);
      const bounds = el && getElementVisualBounds(el, ctx.elementRegistry);
      if (bounds) all.push(bounds);
    }
    return unionBounds(all);
  }

  private reveal(ids: readonly string[], ctx: ToolContext): void {
    const bounds = this.boundsOf(ids, ctx);
    if (!bounds) return;
    this.deps.stopCameraMotion();
    const { camera, element } = this.deps;
    const view = minimalRevealView(bounds, this.visibleRect(), REVEAL_MARGIN_PX / camera.zoom);
    if (!view) return;
    this.animator ??= new CameraAnimator(element, camera, {
      getCanvasSize: () => ({ w: element.clientWidth, h: element.clientHeight }),
      interactive: true,
    });
    if (this.deps.isMotionReduced()) this.animator.jumpTo(view);
    else this.animator.animateTo(view);
  }
}
