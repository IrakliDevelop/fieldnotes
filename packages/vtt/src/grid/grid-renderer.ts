import type { HexOrientation } from '../elements/types';

export interface VisibleBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SquareGridLines {
  verticals: number[];
  horizontals: number[];
}

// A grid from a hostile or broken file can have any finite cellSize; past these caps it draws nothing.
const MAX_GRID_LINES = 10_000;
const MAX_GRID_CELLS = 1_000_000;

// Negative counts pass a bare product check and would leave one loop unbounded.
const fitsCellCap = (rows: number, cols: number): boolean =>
  rows > 0 && cols > 0 && rows * cols <= MAX_GRID_CELLS;

export function getSquareGridLines(bounds: VisibleBounds, cellSize: number): SquareGridLines {
  const verticals: number[] = [];
  const horizontals: number[] = [];
  if (cellSize <= 0) return { verticals, horizontals };

  const startX = Math.floor(bounds.minX / cellSize);
  const countX = Math.ceil(bounds.maxX / cellSize) - startX + 1;
  const startY = Math.floor(bounds.minY / cellSize);
  const countY = Math.ceil(bounds.maxY / cellSize) - startY + 1;
  if (!(countX <= MAX_GRID_LINES && countY <= MAX_GRID_LINES)) return { verticals, horizontals };

  // Counting from 0 ends even where `start + i` no longer advances in floating point.
  for (let i = 0; i < countX; i++) verticals.push((startX + i) * cellSize);
  for (let i = 0; i < countY; i++) horizontals.push((startY + i) * cellSize);
  return { verticals, horizontals };
}

export interface HexVertex {
  x: number;
  y: number;
}

export function getHexVertices(
  cx: number,
  cy: number,
  circumradius: number,
  orientation: HexOrientation,
): HexVertex[] {
  const vertices: HexVertex[] = [];
  const angleOffset = orientation === 'pointy' ? -Math.PI / 2 : 0;
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i + angleOffset;
    vertices.push({
      x: cx + circumradius * Math.cos(angle),
      y: cy + circumradius * Math.sin(angle),
    });
  }
  return vertices;
}

export function getHexCenters(
  bounds: VisibleBounds,
  circumradius: number,
  orientation: HexOrientation,
): HexVertex[] {
  if (circumradius <= 0) return [];

  const centers: HexVertex[] = [];

  if (orientation === 'pointy') {
    const hexW = Math.sqrt(3) * circumradius;
    const hexH = 2 * circumradius;
    const rowH = hexH * 0.75;

    const startRow = Math.floor((bounds.minY - circumradius) / rowH);
    const rows = Math.ceil((bounds.maxY + circumradius) / rowH) - startRow + 1;
    const startCol = Math.floor((bounds.minX - hexW) / hexW);
    const cols = Math.ceil((bounds.maxX + hexW) / hexW) - startCol + 1;
    if (!fitsCellCap(rows, cols)) return centers;

    for (let i = 0; i < rows; i++) {
      const row = startRow + i;
      const offsetX = row % 2 !== 0 ? hexW / 2 : 0;
      for (let j = 0; j < cols; j++) {
        const col = startCol + j;
        centers.push({
          x: col * hexW + offsetX,
          y: row * rowH,
        });
      }
    }
  } else {
    const hexW = 2 * circumradius;
    const hexH = Math.sqrt(3) * circumradius;
    const colW = hexW * 0.75;

    const startCol = Math.floor((bounds.minX - circumradius) / colW);
    const cols = Math.ceil((bounds.maxX + circumradius) / colW) - startCol + 1;
    const startRow = Math.floor((bounds.minY - hexH) / hexH);
    const rows = Math.ceil((bounds.maxY + hexH) / hexH) - startRow + 1;
    if (!fitsCellCap(rows, cols)) return centers;

    for (let i = 0; i < cols; i++) {
      const col = startCol + i;
      const offsetY = col % 2 !== 0 ? hexH / 2 : 0;
      for (let j = 0; j < rows; j++) {
        const row = startRow + j;
        centers.push({
          x: col * colW,
          y: row * hexH + offsetY,
        });
      }
    }
  }

  return centers;
}

export function renderSquareGrid(
  ctx: CanvasRenderingContext2D,
  bounds: VisibleBounds,
  cellSize: number,
  strokeColor: string,
  strokeWidth: number,
  opacity: number,
): void {
  if (cellSize <= 0) return;

  const { verticals, horizontals } = getSquareGridLines(bounds, cellSize);

  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = strokeWidth;
  ctx.globalAlpha *= opacity;
  ctx.beginPath();

  for (const x of verticals) {
    ctx.moveTo(x, bounds.minY);
    ctx.lineTo(x, bounds.maxY);
  }
  for (const y of horizontals) {
    ctx.moveTo(bounds.minX, y);
    ctx.lineTo(bounds.maxX, y);
  }

  ctx.stroke();
  ctx.restore();
}

export function renderHexGrid(
  ctx: CanvasRenderingContext2D,
  bounds: VisibleBounds,
  cellSize: number,
  orientation: HexOrientation,
  strokeColor: string,
  strokeWidth: number,
  opacity: number,
): void {
  if (cellSize <= 0) return;

  const pointy = orientation === 'pointy';
  const colW = pointy ? Math.sqrt(3) * cellSize : 1.5 * cellSize;
  const rowH = pointy ? 1.5 * cellSize : Math.sqrt(3) * cellSize;
  const marginX = pointy ? colW : cellSize;
  const marginY = pointy ? cellSize : rowH;
  const startRow = Math.floor((bounds.minY - marginY) / rowH);
  const rows = Math.ceil((bounds.maxY + marginY) / rowH) - startRow + 1;
  const startCol = Math.floor((bounds.minX - marginX) / colW);
  const cols = Math.ceil((bounds.maxX + marginX) / colW) - startCol + 1;
  if (!fitsCellCap(rows, cols)) return;

  // Vertex offsets, computed once rather than per hex
  const angleOffset = pointy ? -Math.PI / 2 : 0;
  const ox0 = cellSize * Math.cos(angleOffset);
  const oy0 = cellSize * Math.sin(angleOffset);
  const ox1 = cellSize * Math.cos(Math.PI / 3 + angleOffset);
  const oy1 = cellSize * Math.sin(Math.PI / 3 + angleOffset);
  const ox2 = cellSize * Math.cos((2 * Math.PI) / 3 + angleOffset);
  const oy2 = cellSize * Math.sin((2 * Math.PI) / 3 + angleOffset);
  const ox4 = cellSize * Math.cos((4 * Math.PI) / 3 + angleOffset);
  const oy4 = cellSize * Math.sin((4 * Math.PI) / 3 + angleOffset);
  const ox5 = cellSize * Math.cos((5 * Math.PI) / 3 + angleOffset);
  const oy5 = cellSize * Math.sin((5 * Math.PI) / 3 + angleOffset);

  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = strokeWidth;
  ctx.globalAlpha *= opacity;
  ctx.beginPath();

  // Inline center iteration — zero allocations per hex
  if (pointy) {
    for (let i = 0; i < rows; i++) {
      const row = startRow + i;
      const offX = row % 2 !== 0 ? colW / 2 : 0;
      for (let j = 0; j < cols; j++) {
        const cx = (startCol + j) * colW + offX;
        const cy = row * rowH;
        // Upper-left, upper-right and right edges; neighbours draw the other three
        ctx.moveTo(cx + ox5, cy + oy5);
        ctx.lineTo(cx + ox0, cy + oy0);
        ctx.lineTo(cx + ox1, cy + oy1);
        ctx.lineTo(cx + ox2, cy + oy2);
      }
    }
  } else {
    for (let i = 0; i < cols; i++) {
      const col = startCol + i;
      const offY = col % 2 !== 0 ? rowH / 2 : 0;
      for (let j = 0; j < rows; j++) {
        const cx = col * colW;
        const cy = (startRow + j) * rowH + offY;
        // Top, upper-right and lower-right edges; neighbours draw the other three
        ctx.moveTo(cx + ox4, cy + oy4);
        ctx.lineTo(cx + ox5, cy + oy5);
        ctx.lineTo(cx + ox0, cy + oy0);
        ctx.lineTo(cx + ox1, cy + oy1);
      }
    }
  }

  ctx.stroke();
  ctx.restore();
}

export interface HexGridTile {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  tileW: number;
  tileH: number;
}

export function createHexGridTile(
  cellSize: number,
  orientation: HexOrientation,
  strokeColor: string,
  strokeWidth: number,
  opacity: number,
  scale: number,
): HexGridTile | null {
  let tileW: number;
  let tileH: number;
  if (orientation === 'pointy') {
    tileW = Math.sqrt(3) * cellSize;
    tileH = 3 * cellSize;
  } else {
    tileW = 3 * cellSize;
    tileH = Math.sqrt(3) * cellSize;
  }

  const pxW = Math.ceil(tileW * scale);
  const pxH = Math.ceil(tileH * scale);
  if (pxW <= 0 || pxH <= 0) return null;

  let canvas: HTMLCanvasElement | OffscreenCanvas;
  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(pxW, pxH);
  } else if (typeof document !== 'undefined') {
    const el = document.createElement('canvas');
    el.width = pxW;
    el.height = pxH;
    canvas = el;
  } else {
    return null;
  }

  const tc = canvas.getContext('2d') as CanvasRenderingContext2D | null;
  if (!tc) return null;

  tc.scale(scale, scale);
  tc.beginPath();
  tc.rect(0, 0, tileW, tileH);
  tc.clip();

  const angleOffset = orientation === 'pointy' ? -Math.PI / 2 : 0;
  const ox0 = cellSize * Math.cos(angleOffset);
  const oy0 = cellSize * Math.sin(angleOffset);
  const ox1 = cellSize * Math.cos(Math.PI / 3 + angleOffset);
  const oy1 = cellSize * Math.sin(Math.PI / 3 + angleOffset);
  const ox2 = cellSize * Math.cos((2 * Math.PI) / 3 + angleOffset);
  const oy2 = cellSize * Math.sin((2 * Math.PI) / 3 + angleOffset);
  const ox3 = cellSize * Math.cos(Math.PI + angleOffset);
  const oy3 = cellSize * Math.sin(Math.PI + angleOffset);
  const ox4 = cellSize * Math.cos((4 * Math.PI) / 3 + angleOffset);
  const oy4 = cellSize * Math.sin((4 * Math.PI) / 3 + angleOffset);
  const ox5 = cellSize * Math.cos((5 * Math.PI) / 3 + angleOffset);
  const oy5 = cellSize * Math.sin((5 * Math.PI) / 3 + angleOffset);

  tc.strokeStyle = strokeColor;
  tc.lineWidth = strokeWidth;
  tc.globalAlpha = opacity;
  tc.beginPath();

  if (orientation === 'pointy') {
    const hexW = tileW;
    const rowH = 1.5 * cellSize;
    for (let row = -1; row <= 3; row++) {
      const offX = row % 2 !== 0 ? hexW / 2 : 0;
      for (let col = -1; col <= 1; col++) {
        const cx = col * hexW + offX;
        const cy = row * rowH;
        tc.moveTo(cx + ox0, cy + oy0);
        tc.lineTo(cx + ox1, cy + oy1);
        tc.lineTo(cx + ox2, cy + oy2);
        tc.lineTo(cx + ox3, cy + oy3);
        tc.lineTo(cx + ox4, cy + oy4);
        tc.lineTo(cx + ox5, cy + oy5);
        tc.closePath();
      }
    }
  } else {
    const hexH = tileH;
    const colW = 1.5 * cellSize;
    for (let col = -1; col <= 3; col++) {
      const offY = col % 2 !== 0 ? hexH / 2 : 0;
      for (let row = -1; row <= 1; row++) {
        const cx = col * colW;
        const cy = row * hexH + offY;
        tc.moveTo(cx + ox0, cy + oy0);
        tc.lineTo(cx + ox1, cy + oy1);
        tc.lineTo(cx + ox2, cy + oy2);
        tc.lineTo(cx + ox3, cy + oy3);
        tc.lineTo(cx + ox4, cy + oy4);
        tc.lineTo(cx + ox5, cy + oy5);
        tc.closePath();
      }
    }
  }

  tc.stroke();
  return { canvas, tileW, tileH };
}

export function renderHexGridTiled(
  ctx: CanvasRenderingContext2D,
  bounds: VisibleBounds,
  _cellSize: number,
  tile: HexGridTile,
): void {
  const { tileW, tileH } = tile;

  const startCol = Math.floor(bounds.minX / tileW) - 1;
  const cols = Math.ceil(bounds.maxX / tileW) + 1 - startCol + 1;
  const startRow = Math.floor(bounds.minY / tileH) - 1;
  const rows = Math.ceil(bounds.maxY / tileH) + 1 - startRow + 1;
  if (!fitsCellCap(rows, cols)) return;

  for (let i = 0; i < rows; i++) {
    const y = (startRow + i) * tileH;
    for (let j = 0; j < cols; j++) {
      ctx.drawImage(tile.canvas as CanvasImageSource, (startCol + j) * tileW, y, tileW, tileH);
    }
  }
}
