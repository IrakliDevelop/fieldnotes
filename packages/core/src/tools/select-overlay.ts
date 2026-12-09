import type { Bounds, Point } from '../core/types';
import type { CanvasElement, ArrowElement } from '../elements/types';
import type { ElementStore } from '../elements/element-store';
import type { SnapGuide } from '../elements/snap-guides';
import { getElementBounds } from '../elements/element-bounds';
import { hasSize } from '../elements/element-size';
import { rotatePoint } from '../core/geometry';
import { lineEndpoints } from '../elements/shape-geometry';
import { renderArrowHandles } from './arrow-handles';
import { DEFAULT_SELECTION_COLOR } from './selection-color';
import { DEFAULT_THEME } from '../canvas/theme';
import type { ResolvedTheme } from '../canvas/theme';
import type { ElementRegistry } from '../elements/element-registry';

export type HandlePosition = 'nw' | 'ne' | 'sw' | 'se';

export const HANDLE_SIZE = 8;
export const HANDLE_HIT_PADDING = 4;
export const SELECTION_PAD = 4;
export const ROTATE_HANDLE_OFFSET = 24;
export const ROTATABLE_TYPES = new Set(['note', 'text', 'image', 'html', 'shape', 'stroke']);

export const HANDLE_CURSORS: Record<HandlePosition, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
};

export interface OverlayLayout {
  center: Point;
  corners: [HandlePosition, Point][];
  rotateHandle: Point;
  angle: number;
}

export function getOverlayLayout(
  el: CanvasElement,
  zoom: number,
  registry?: ElementRegistry,
): OverlayLayout | null {
  const bounds = getElementBounds(el, registry);
  if (!bounds) return null;
  const angle = el.rotation ?? 0;
  const pad = SELECTION_PAD / zoom;
  const center = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
  const raw: [HandlePosition, Point][] = [
    ['nw', { x: bounds.x - pad, y: bounds.y - pad }],
    ['ne', { x: bounds.x + bounds.w + pad, y: bounds.y - pad }],
    ['sw', { x: bounds.x - pad, y: bounds.y + bounds.h + pad }],
    ['se', { x: bounds.x + bounds.w + pad, y: bounds.y + bounds.h + pad }],
  ];
  const corners = raw.map(
    ([h, p]) => [h, rotatePoint(p, center, angle)] as [HandlePosition, Point],
  );
  const topMid = { x: center.x, y: bounds.y - pad - ROTATE_HANDLE_OFFSET / zoom };
  const rotateHandle = rotatePoint(topMid, center, angle);
  return { center, corners, rotateHandle, angle };
}

export function getHandlePositions(bounds: Bounds): [HandlePosition, Point][] {
  return [
    ['nw', { x: bounds.x, y: bounds.y }],
    ['ne', { x: bounds.x + bounds.w, y: bounds.y }],
    ['sw', { x: bounds.x, y: bounds.y + bounds.h }],
    ['se', { x: bounds.x + bounds.w, y: bounds.y + bounds.h }],
  ];
}

export function topMidpoint(layout: { corners: [HandlePosition, Point][] }): Point {
  const nw = layout.corners.find(([h]) => h === 'nw')?.[1] ?? { x: 0, y: 0 };
  const ne = layout.corners.find(([h]) => h === 'ne')?.[1] ?? { x: 0, y: 0 };
  return { x: (nw.x + ne.x) / 2, y: (nw.y + ne.y) / 2 };
}

export function drawLockBadge(
  ctx: CanvasRenderingContext2D,
  at: Point,
  zoom: number,
  color = DEFAULT_SELECTION_COLOR,
  theme = DEFAULT_THEME,
): void {
  const r = 9 / zoom;
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
  ctx.fillStyle = theme.tokens.handleFill;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 / zoom;
  ctx.stroke();
  const bw = 8 / zoom;
  const bh = 6 / zoom;
  ctx.fillStyle = color;
  ctx.fillRect(at.x - bw / 2, at.y - bh / 2 + 1 / zoom, bw, bh);
  ctx.beginPath();
  ctx.arc(at.x, at.y - bh / 2 + 1 / zoom, 2.5 / zoom, Math.PI, 0);
  ctx.lineWidth = 1.4 / zoom;
  ctx.stroke();
  ctx.restore();
}

/** Screen-pixel distance of the link badge centre outward from the `ne` corner along each axis. */
export const LINK_BADGE_OFFSET = 18;
/** Screen-pixel radius of the drawn link badge. */
export const LINK_BADGE_RADIUS = 9;

/** World-space centre of an element's link badge, outside its rotated `ne` corner. */
export function linkBadgeCenter(layout: OverlayLayout, zoom: number): Point {
  const ne = layout.corners.find(([h]) => h === 'ne')?.[1] ?? layout.center;
  const o = LINK_BADGE_OFFSET / zoom;
  return rotatePoint({ x: ne.x + o, y: ne.y - o }, ne, layout.angle);
}

/** Draws the link badge with a handle-fill chain glyph. */
export function drawLinkBadge(
  ctx: CanvasRenderingContext2D,
  at: Point,
  zoom: number,
  color = DEFAULT_SELECTION_COLOR,
  theme = DEFAULT_THEME,
): void {
  const offset = 2.5 / zoom;
  const half = 1.5 / zoom;
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(at.x, at.y, LINK_BADGE_RADIUS / zoom, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = theme.tokens.handleFill;
  ctx.lineWidth = 1.5 / zoom;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const sign of [-1, 1]) {
    const cx = at.x + sign * offset;
    const cy = at.y - sign * offset;
    ctx.moveTo(cx - half, cy + half);
    ctx.lineTo(cx + half, cy - half);
  }
  ctx.stroke();
  ctx.restore();
}

export function renderMarquee(
  ctx: CanvasRenderingContext2D,
  rect: Bounds,
  color = DEFAULT_SELECTION_COLOR,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  ctx.globalAlpha = 0.08;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}

/** Draws a closed lasso path like the marquee: dashed outline and a faint fill. */
export function renderLasso(
  ctx: CanvasRenderingContext2D,
  path: readonly Point[],
  color = DEFAULT_SELECTION_COLOR,
): void {
  const [first, ...rest] = path;
  if (!first) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (const p of rest) ctx.lineTo(p.x, p.y);
  ctx.closePath();
  ctx.stroke();
  ctx.globalAlpha = 0.08;
  ctx.fill();
  ctx.restore();
}

export function renderBindingHighlights(
  ctx: CanvasRenderingContext2D,
  arrow: ArrowElement,
  zoom: number,
  store: ElementStore,
  color = DEFAULT_SELECTION_COLOR,
): void {
  if (!arrow.fromBinding && !arrow.toBinding) return;

  const pad = SELECTION_PAD / zoom;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 / zoom;
  ctx.setLineDash([]);

  const drawn = new Set<string>();
  for (const binding of [arrow.fromBinding, arrow.toBinding]) {
    if (!binding || drawn.has(binding.elementId)) continue;
    drawn.add(binding.elementId);

    const target = store.getById(binding.elementId);
    if (!target) continue;

    const bounds = getElementBounds(target);
    if (!bounds) continue;

    ctx.strokeRect(bounds.x - pad, bounds.y - pad, bounds.w + pad * 2, bounds.h + pad * 2);
  }

  ctx.restore();
}

export function renderSelectionBoxes(
  ctx: CanvasRenderingContext2D,
  p: {
    selectedIds: string[];
    store: ElementStore;
    zoom: number;
    isLayerLocked?: (layerId: string) => boolean;
    elementRegistry?: ElementRegistry;
    color?: string;
    theme?: ResolvedTheme;
  },
): void {
  if (p.selectedIds.length === 0) return;

  const zoom = p.zoom;
  const handleWorldSize = HANDLE_SIZE / zoom;
  const theme = p.theme ?? DEFAULT_THEME;
  const color = p.color ?? theme.tokens.selection;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 / zoom;
  ctx.setLineDash([4 / zoom, 4 / zoom]);

  for (const id of p.selectedIds) {
    const el = p.store.getById(id);
    if (!el) continue;
    const locked = el.locked || (p.isLayerLocked?.(el.layerId) ?? false);

    if (el.type === 'arrow') {
      if (!locked) renderArrowHandles(ctx, el, zoom, color, p.store, theme);
      renderBindingHighlights(ctx, el, zoom, p.store, color);
      continue;
    }

    if (el.type === 'shape' && el.shape === 'line') {
      if (!locked) {
        ctx.setLineDash([]);
        ctx.fillStyle = theme.tokens.handleFill;
        const r = handleWorldSize / 2;
        for (const pt of lineEndpoints(el)) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.setLineDash([4 / zoom, 4 / zoom]);
      }
      continue;
    }

    const bounds = getElementBounds(el, p.elementRegistry);
    if (!bounds) continue;

    const layout = getOverlayLayout(el, zoom, p.elementRegistry);
    if (!layout) continue;

    const pad = SELECTION_PAD / zoom;
    if (layout.angle === 0) {
      ctx.strokeRect(bounds.x - pad, bounds.y - pad, bounds.w + pad * 2, bounds.h + pad * 2);
    } else {
      const ordered = (['nw', 'ne', 'se', 'sw'] as HandlePosition[])
        .map((h) => layout.corners.find(([c]) => c === h)?.[1])
        .filter((pp): pp is Point => !!pp);
      const [p0, ...others] = ordered;
      if (p0) {
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        for (const pp of others) ctx.lineTo(pp.x, pp.y);
        ctx.closePath();
        ctx.stroke();
      }
    }

    if (!locked) {
      if (hasSize(el)) {
        ctx.setLineDash([]);
        ctx.fillStyle = theme.tokens.handleFill;
        const corners = layout.angle === 0 ? getHandlePositions(bounds) : layout.corners;
        for (const [, pos] of corners) {
          ctx.fillRect(
            pos.x - handleWorldSize / 2,
            pos.y - handleWorldSize / 2,
            handleWorldSize,
            handleWorldSize,
          );
          ctx.strokeRect(
            pos.x - handleWorldSize / 2,
            pos.y - handleWorldSize / 2,
            handleWorldSize,
            handleWorldSize,
          );
        }
        ctx.setLineDash([4 / zoom, 4 / zoom]);
      } else if (el.type !== 'extension') {
        continue;
      }
      // Adapter handles win the hit test, so they must be drawn even over core handles.
      if (el.type === 'extension') {
        p.elementRegistry?.getAdapter(el.extensionType)?.renderSelection?.(ctx, el, {
          zoom,
          selectedCount: p.selectedIds.length,
          theme,
        });
      }

      if (p.selectedIds.length === 1 && ROTATABLE_TYPES.has(el.type)) {
        const stemStart = topMidpoint(layout);
        const stemEnd = layout.rotateHandle;
        ctx.beginPath();
        ctx.moveTo(stemStart.x, stemStart.y);
        ctx.lineTo(stemEnd.x, stemEnd.y);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = theme.tokens.handleFill;
        ctx.beginPath();
        ctx.arc(stemEnd.x, stemEnd.y, handleWorldSize / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([4 / zoom, 4 / zoom]);
      }
    }

    if (locked) {
      const ne = layout.corners.find(([h]) => h === 'ne')?.[1];
      if (ne) drawLockBadge(ctx, ne, zoom, color, theme);
    }
  }

  ctx.restore();
}

export function renderGuideLines(
  ctx: CanvasRenderingContext2D,
  p: {
    guides: SnapGuide[];
    rect: Bounds | null;
    currentWorld: Point;
    zoom: number;
    theme?: ResolvedTheme;
  },
): void {
  const zoom = p.zoom;
  const rect = p.rect; // cached at drag start (same source as the candidate query)
  ctx.save();
  ctx.strokeStyle = (p.theme ?? DEFAULT_THEME).tokens.snapGuide;
  ctx.lineWidth = 1 / zoom;
  ctx.setLineDash([]);
  for (const g of p.guides) {
    ctx.beginPath();
    if (g.axis === 'x') {
      const y0 = rect ? rect.y : p.currentWorld.y - 1e5;
      const y1 = rect ? rect.y + rect.h : p.currentWorld.y + 1e5;
      ctx.moveTo(g.position, y0);
      ctx.lineTo(g.position, y1);
    } else {
      const x0 = rect ? rect.x : p.currentWorld.x - 1e5;
      const x1 = rect ? rect.x + rect.w : p.currentWorld.x + 1e5;
      ctx.moveTo(x0, g.position);
      ctx.lineTo(x1, g.position);
    }
    ctx.stroke();
  }
  ctx.restore();
}
