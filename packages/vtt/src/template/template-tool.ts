import type {
  BoardStrings,
  ElementStyle,
  Point,
  Tool,
  ToolContext,
  PointerState,
} from '@fieldnotes/core';
import { getDefaultElementRegistry } from '@fieldnotes/core';
import type { TemplateShape, HexOrientation, TemplateRenderStyle } from '../elements/types';
import { createTemplate } from '../elements/element-factory';
import {
  getHexCellsInRadius,
  getHexCellsInCone,
  getHexCellsInLine,
  getHexCellsInSquare,
  getHexCellsInRectangle,
  getHexCellCenter,
  drawHexPath,
} from '../grid/hex-fill';
import { renderTemplateFeetLabel } from './template-measure';

/** Default cell size (world units) when the constraint service reports no grid. Matches the demo's default grid size. */
const FALLBACK_CELL_SIZE = 24;

const MIN_RECT_WIDTH = 20;

export function defaultRectWidth(radius: number, scaleUnit: number): number {
  if (scaleUnit > 0) return scaleUnit; // one grid cell
  return Math.max(MIN_RECT_WIDTH, radius * 0.25);
}

export interface TemplateToolOptions {
  templateShape?: TemplateShape;
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  opacity?: number;
  feetPerCell?: number;
  renderStyle?: TemplateRenderStyle;
}

export class TemplateTool implements Tool {
  readonly name = 'template';
  readonly label = 'Template tool';
  readonly icon = 'template';
  private drawing = false;
  private origin: Point = { x: 0, y: 0 };
  private current: Point = { x: 0, y: 0 };
  private gridSize = 1;
  private gridType: 'square' | 'hex' | undefined;
  private hexOrientation: HexOrientation | undefined;
  private snapEnabled = false;
  private feetScaleUnit = 0;
  private templateShape: TemplateShape;
  private fillColor: string;
  private strokeColor: string;
  private strokeWidth: number;
  private opacity: number;
  private feetPerCell: number;
  private renderStyle: TemplateRenderStyle;
  private optionListeners = new Set<() => void>();
  private getStrings: (() => BoardStrings) | undefined;

  constructor(options: TemplateToolOptions = {}) {
    this.templateShape = options.templateShape ?? 'circle';
    this.fillColor = options.fillColor ?? 'rgba(255, 87, 34, 0.2)';
    this.strokeColor = options.strokeColor ?? '#FF5722';
    this.strokeWidth = options.strokeWidth ?? 2;
    this.opacity = options.opacity ?? 0.6;
    this.feetPerCell = options.feetPerCell ?? 5;
    this.renderStyle = options.renderStyle ?? 'cells';
  }

  getOptions(): TemplateToolOptions {
    return {
      templateShape: this.templateShape,
      fillColor: this.fillColor,
      strokeColor: this.strokeColor,
      strokeWidth: this.strokeWidth,
      opacity: this.opacity,
      feetPerCell: this.feetPerCell,
      renderStyle: this.renderStyle,
    };
  }

  setOptions(options: TemplateToolOptions): void {
    if (options.templateShape !== undefined) this.templateShape = options.templateShape;
    if (options.fillColor !== undefined) this.fillColor = options.fillColor;
    if (options.strokeColor !== undefined) this.strokeColor = options.strokeColor;
    if (options.strokeWidth !== undefined) this.strokeWidth = options.strokeWidth;
    if (options.opacity !== undefined) this.opacity = options.opacity;
    if (options.feetPerCell !== undefined) this.feetPerCell = options.feetPerCell;
    if (options.renderStyle !== undefined) this.renderStyle = options.renderStyle;
    this.notifyOptionsChange();
  }

  getStyle(): Partial<ElementStyle> {
    return { color: this.strokeColor, strokeWidth: this.strokeWidth, opacity: this.opacity };
  }

  // fillColor stays unmapped: a template fill of 'none' would be ignored by the canvas.
  setStyle(patch: Partial<ElementStyle>): void {
    const options: TemplateToolOptions = {};
    if (patch.color !== undefined) options.strokeColor = patch.color;
    if (patch.strokeWidth !== undefined) options.strokeWidth = patch.strokeWidth;
    if (patch.opacity !== undefined) options.opacity = patch.opacity;
    if (Object.keys(options).length > 0) this.setOptions(options);
  }

  onOptionsChange(listener: () => void): () => void {
    this.optionListeners.add(listener);
    return () => this.optionListeners.delete(listener);
  }

  onPointerDown(state: PointerState, ctx: ToolContext): void {
    this.drawing = true;
    this.getStrings = ctx.getStrings;
    const cs = ctx.constraintService;
    // Grid info is read even when snapping is off so the preview matches the committed hex cells.
    const info = cs?.getConstraintInfo();
    this.gridSize = (info?.cellSize as number) ?? FALLBACK_CELL_SIZE;
    this.gridType = (info?.gridType as 'square' | 'hex') ?? undefined;
    this.hexOrientation = info?.hexOrientation as HexOrientation | undefined;
    this.snapEnabled =
      cs?.isActive === true &&
      (this.gridType === 'square' || this.gridType === 'hex') &&
      Number.isFinite(this.gridSize) &&
      this.gridSize > 0;
    this.feetScaleUnit =
      this.gridSize > 0
        ? this.gridType === 'hex'
          ? Math.sqrt(3) * this.gridSize
          : this.gridSize
        : 0;
    const world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    this.origin = cs?.isActive ? cs.constrainPoint(world) : world;
    this.current = { ...this.origin };
  }

  onPointerMove(state: PointerState, ctx: ToolContext): void {
    if (!this.drawing) return;
    this.current = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    ctx.requestRender();
  }

  onPointerUp(_state: PointerState, ctx: ToolContext): void {
    if (!this.drawing) return;
    this.drawing = false;

    const radius = this.computeRadius();
    if (radius <= 0) return;

    const angle = this.computeAngle();
    const snapUnit =
      this.gridSize > 0
        ? this.gridType === 'hex'
          ? Math.sqrt(3) * this.gridSize
          : this.gridSize
        : 0;
    const cells = snapUnit > 0 ? radius / snapUnit : 0;
    const radiusFeet = cells * this.feetPerCell;
    const width =
      this.templateShape === 'rectangle' ? defaultRectWidth(radius, this.feetScaleUnit) : undefined;

    const element = createTemplate({
      position: { ...this.origin },
      templateShape: this.templateShape,
      radius,
      angle,
      width,
      fillColor: this.fillColor,
      strokeColor: this.strokeColor,
      strokeWidth: this.strokeWidth,
      opacity: this.opacity,
      feetPerCell: this.feetPerCell,
      radiusFeet: radiusFeet > 0 ? radiusFeet : undefined,
      renderStyle: this.renderStyle,
      layerId: ctx.activeLayerId ?? '',
    });
    const registry = ctx.elementRegistry ?? getDefaultElementRegistry();
    const adapter = registry.getAdapter('vtt:template');
    if (!adapter) {
      throw new Error(
        'TemplateTool requires registerVttElementTypes() on the viewport element registry',
      );
    }
    ctx.store.add(adapter.wrap(element));
    ctx.requestRender();
    ctx.switchTool?.('select');
  }

  // A pinch or platform cancel abandons the drag without placing anything.
  onPointerCancel(_state: PointerState, ctx: ToolContext): void {
    this.drawing = false;
    ctx.requestRender();
  }

  onDeactivate(_ctx: ToolContext): void {
    this.drawing = false;
    this.origin = { x: 0, y: 0 };
    this.current = { x: 0, y: 0 };
  }

  renderOverlay(ctx: CanvasRenderingContext2D): void {
    if (!this.drawing) return;

    const radius = this.computeRadius();
    if (radius <= 0) return;

    if (
      this.gridType === 'hex' &&
      this.hexOrientation &&
      this.renderStyle !== 'geometric' &&
      Number.isFinite(this.gridSize) &&
      this.gridSize > 0
    ) {
      this.renderHexOverlay(ctx, radius);
      return;
    }

    this.renderGeometricOverlay(ctx, radius);
  }

  private renderGeometricOverlay(ctx: CanvasRenderingContext2D, radius: number): void {
    const cx = this.origin.x;
    const cy = this.origin.y;
    const angle = this.computeAngle();

    ctx.save();
    ctx.globalAlpha = 0.4;
    ctx.fillStyle = this.fillColor;
    ctx.strokeStyle = this.strokeColor;
    ctx.lineWidth = this.strokeWidth;

    switch (this.templateShape) {
      case 'circle':
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        break;

      case 'square':
        ctx.fillRect(cx - radius / 2, cy - radius / 2, radius, radius);
        ctx.strokeRect(cx - radius / 2, cy - radius / 2, radius, radius);
        break;

      case 'cone': {
        const halfAngle = Math.atan(0.5);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, angle - halfAngle, angle + halfAngle);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      }

      case 'line': {
        const halfW = radius / 12;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const perpX = -sin * halfW;
        const perpY = cos * halfW;

        ctx.beginPath();
        ctx.moveTo(cx + perpX, cy + perpY);
        ctx.lineTo(cx + radius * cos + perpX, cy + radius * sin + perpY);
        ctx.lineTo(cx + radius * cos - perpX, cy + radius * sin - perpY);
        ctx.lineTo(cx - perpX, cy - perpY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      }

      case 'rectangle': {
        const halfW = defaultRectWidth(radius, this.feetScaleUnit) / 2;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const perpX = -sin * halfW;
        const perpY = cos * halfW;
        ctx.beginPath();
        ctx.moveTo(cx + perpX, cy + perpY);
        ctx.lineTo(cx + radius * cos + perpX, cy + radius * sin + perpY);
        ctx.lineTo(cx + radius * cos - perpX, cy + radius * sin - perpY);
        ctx.lineTo(cx - perpX, cy - perpY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      }
    }

    this.drawFeetLabel(ctx, radius, this.origin);
    ctx.restore();
  }

  private renderHexOverlay(ctx: CanvasRenderingContext2D, radius: number): void {
    const orientation = this.hexOrientation;
    if (!orientation) return;
    const cellSize = this.gridSize;
    const snapUnit = Math.sqrt(3) * cellSize;
    const radiusCells = radius / snapUnit;
    const angle = this.computeAngle();
    const center = getHexCellCenter(this.origin, cellSize, orientation);

    let hexCells: Point[];
    switch (this.templateShape) {
      case 'circle':
        hexCells = getHexCellsInRadius(center, radiusCells, cellSize, orientation);
        break;
      case 'cone':
        hexCells = getHexCellsInCone(center, angle, radiusCells, cellSize, orientation);
        break;
      case 'line':
        hexCells = getHexCellsInLine(center, angle, radiusCells, cellSize, orientation);
        break;
      case 'square':
        hexCells = getHexCellsInSquare(center, radiusCells, cellSize, orientation);
        break;
      case 'rectangle': {
        const widthCells = defaultRectWidth(radius, this.feetScaleUnit) / snapUnit;
        hexCells = getHexCellsInRectangle(
          center,
          angle,
          radiusCells,
          widthCells,
          cellSize,
          orientation,
        );
        break;
      }
    }

    ctx.save();
    ctx.globalAlpha = 0.4;

    ctx.beginPath();
    for (const cell of hexCells) {
      drawHexPath(ctx, cell.x, cell.y, cellSize, orientation);
    }
    ctx.fillStyle = this.fillColor;
    ctx.fill();

    ctx.beginPath();
    for (const cell of hexCells) {
      drawHexPath(ctx, cell.x, cell.y, cellSize, orientation);
    }
    ctx.strokeStyle = this.strokeColor;
    ctx.lineWidth = this.strokeWidth;
    ctx.stroke();

    if (
      this.templateShape === 'cone' ||
      this.templateShape === 'line' ||
      this.templateShape === 'circle' ||
      this.templateShape === 'square' ||
      this.templateShape === 'rectangle'
    ) {
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      drawHexPath(ctx, center.x, center.y, cellSize, orientation);
      ctx.fillStyle = this.strokeColor;
      ctx.fill();
      ctx.strokeStyle = this.strokeColor;
      ctx.lineWidth = this.strokeWidth;
      ctx.stroke();
    }

    this.drawFeetLabel(ctx, radius, center);
    ctx.restore();
  }

  private computeRadius(): number {
    const dx = this.current.x - this.origin.x;
    const dy = this.current.y - this.origin.y;
    const raw = Math.sqrt(dx * dx + dy * dy);
    if (this.snapEnabled && this.gridSize > 0) {
      const snapUnit = this.gridType === 'hex' ? Math.sqrt(3) * this.gridSize : this.gridSize;
      return Math.max(snapUnit, Math.round(raw / snapUnit) * snapUnit);
    }
    return raw;
  }

  private computeAngle(): number {
    const dx = this.current.x - this.origin.x;
    const dy = this.current.y - this.origin.y;
    return Math.atan2(dy, dx);
  }

  private drawFeetLabel(ctx: CanvasRenderingContext2D, radius: number, position: Point): void {
    const feet = this.feetScaleUnit > 0 ? (radius / this.feetScaleUnit) * this.feetPerCell : 0;
    renderTemplateFeetLabel(ctx, {
      position,
      radius,
      angle: this.computeAngle(),
      templateShape: this.templateShape,
      feet,
      color: this.strokeColor,
      strings: this.getStrings?.(),
    });
  }

  private notifyOptionsChange(): void {
    for (const listener of this.optionListeners) listener();
  }
}
