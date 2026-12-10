import type { Bounds, Point } from '../core/types';
import type { Tool, ToolContext, PointerState } from './types';
import type { StrokeElement } from '../elements/types';
import { hitTestStroke } from '../elements/stroke-hit';
import { createStroke } from '../elements/element-factory';
import { erasePoints } from '../elements/stroke-erase';
import { getElementBounds } from '../elements/element-bounds';
import { rotatePoint } from '../core/geometry';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';

export interface EraserToolOptions {
  /** Eraser radius in SCREEN pixels (matches the cursor circle; converted to world units per zoom). */
  radius?: number;
  mode?: 'partial' | 'stroke';
}

const DEFAULT_RADIUS = 20;

function makeEraserCursor(radius: number): string {
  const size = radius * 2;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}'><circle cx='${radius}' cy='${radius}' r='${radius - 1}' fill='none' stroke='%23666' stroke-width='1.5'/></svg>`;
  return `url("data:image/svg+xml,${svg}") ${radius} ${radius}, crosshair`;
}

export class EraserTool implements Tool {
  readonly name = 'eraser';
  readonly label = DEFAULT_BOARD_STRINGS.tools.eraser;
  readonly icon = 'eraser';
  private erasing = false;
  private radius: number;
  private cursor: string;
  private mode: 'partial' | 'stroke';
  private optionListeners = new Set<() => void>();

  constructor(options: EraserToolOptions = {}) {
    this.radius = options.radius ?? DEFAULT_RADIUS;
    this.cursor = makeEraserCursor(this.radius);
    this.mode = options.mode ?? 'partial';
  }

  getOptions(): EraserToolOptions {
    return { radius: this.radius, mode: this.mode };
  }

  setOptions(options: EraserToolOptions): void {
    if (options.mode !== undefined) this.mode = options.mode;
    if (options.radius !== undefined) {
      this.radius = options.radius;
      this.cursor = makeEraserCursor(this.radius); // applied on next activate
    }
    for (const listener of this.optionListeners) listener();
  }

  onOptionsChange(listener: () => void): () => void {
    this.optionListeners.add(listener);
    return () => this.optionListeners.delete(listener);
  }

  onActivate(ctx: ToolContext): void {
    ctx.setCursor?.(this.cursor);
  }

  onDeactivate(ctx: ToolContext): void {
    ctx.setCursor?.('default');
  }

  onPointerDown(state: PointerState, ctx: ToolContext): void {
    this.erasing = true;
    this.eraseAt(state, ctx);
  }

  onPointerMove(state: PointerState, ctx: ToolContext): void {
    if (!this.erasing) return;
    this.eraseAt(state, ctx);
  }

  onPointerUp(_state: PointerState, _ctx: ToolContext): void {
    this.erasing = false;
  }

  private eraseAt(state: PointerState, ctx: ToolContext): void {
    const world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    const worldRadius = this.radius / ctx.camera.zoom;
    const queryBounds: Bounds = {
      x: world.x - worldRadius,
      y: world.y - worldRadius,
      w: worldRadius * 2,
      h: worldRadius * 2,
    };
    const candidates = ctx.store.queryRect(queryBounds);
    let erased = false;

    for (const el of candidates) {
      if (el.type !== 'stroke') continue;
      if (el.locked) continue;
      if (ctx.isLayerVisible && !ctx.isLayerVisible(el.layerId)) continue;
      if (ctx.isLayerLocked && ctx.isLayerLocked(el.layerId)) continue;
      // Strokes rotate about their bounds center; bring the eraser into the
      // stroke's unrotated frame so it erases where the stroke is drawn.
      const angle = el.rotation ?? 0;
      const bounds = angle !== 0 ? getElementBounds(el) : null;
      const center = bounds ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } : null;
      const unrotated = center ? rotatePoint(world, center, -angle) : world;
      if (!this.strokeIntersects(el, unrotated, worldRadius)) continue;
      if (this.mode === 'stroke') {
        ctx.store.remove(el.id);
        erased = true;
        continue;
      }
      const localEraser = { x: unrotated.x - el.position.x, y: unrotated.y - el.position.y };
      const runs = erasePoints(el.points, localEraser, worldRadius);
      if (runs === null) continue;
      ctx.store.remove(el.id);
      for (const run of runs) {
        const fragment: StrokeElement = {
          ...createStroke({
            points: run,
            color: el.color,
            width: el.width,
            opacity: el.opacity,
            blendMode: el.blendMode,
            layerId: el.layerId,
            index: el.index,
            position: el.position,
          }),
        };
        if (el.groupId !== undefined) fragment.groupId = el.groupId;
        if (angle !== 0 && center) {
          // A fragment rotates about its OWN center, so shift its position by
          // (I - R)(c - c') to keep it exactly where the parent drew it.
          fragment.rotation = angle;
          const fb = getElementBounds(fragment);
          if (fb) {
            const fc = { x: fb.x + fb.w / 2, y: fb.y + fb.h / 2 };
            const d = { x: center.x - fc.x, y: center.y - fc.y };
            const rd = rotatePoint(d, { x: 0, y: 0 }, angle);
            fragment.position = {
              x: fragment.position.x + d.x - rd.x,
              y: fragment.position.y + d.y - rd.y,
            };
          }
        }
        ctx.store.add(fragment);
      }
      erased = true;
    }

    if (erased) ctx.requestRender();
  }

  private strokeIntersects(stroke: StrokeElement, point: Point, worldRadius: number): boolean {
    return hitTestStroke(stroke, point, worldRadius);
  }
}
