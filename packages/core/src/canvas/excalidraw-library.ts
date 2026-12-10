import type { Point } from '../core/types';
import type {
  ArrowSkeleton,
  ElementSkeleton,
  FrameSkeleton,
  ShapeSkeleton,
  SkeletonLabel,
  TextSkeleton,
} from '../elements/skeleton';
import type { CanvasElement } from '../elements/types';
import type { LibraryItem } from './library-file';
import { MAX_NAME_LENGTH, withinBounds } from './library-file';
import { buildElements } from '../elements/skeleton';
import { createId } from '../elements/create-id';
import { normalizeLink } from '../elements/link';
import { lineFromEndpoints } from '../elements/shape-geometry';

/** Library items converted from an Excalidraw library, and how many elements of each type were left out. */
export interface ExcalidrawConversion {
  readonly items: LibraryItem[];
  readonly skipped: Record<string, number>;
}

type Raw = Record<string, unknown>;

interface Draft {
  readonly raw: Raw;
  readonly type: string;
  /** The skeleton's local name. */
  readonly name: string;
  readonly skeleton: ElementSkeleton;
}

const LABEL_CONTAINERS = new Set(['rectangle', 'ellipse', 'diamond', 'arrow']);
const MAX_CHARS = 16 * 1024 * 1024;
const MAX_ITEMS = 1000;
const MAX_ITEM_ELEMENTS = 2000;
const MAX_STROKE_POINTS = 100_000;
const MAX_MAGNITUDE = 1e9;
const MAX_STYLE = 1000;
const MAX_COLOUR_LENGTH = 256;
const MAX_KEY_LENGTH = 64;

/** Converts an untrusted Excalidraw library (text or parsed JSON, version 1 or 2); `null` when it is not one. */
export function convertExcalidrawLibrary(input: unknown): ExcalidrawConversion | null {
  let data: unknown = input;
  if (typeof input === 'string') {
    if (input.length > MAX_CHARS) return null;
    try {
      data = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!isRecord(data) || data.type !== 'excalidrawlib') return null;
  const { libraryItems, library } = data;
  let entries: { id?: unknown; name?: unknown; elements: unknown[] }[];
  if (Array.isArray(libraryItems)) {
    if (libraryItems.length > MAX_ITEMS) return null;
    entries = libraryItems.flatMap((item: unknown) =>
      isRecord(item) && Array.isArray(item.elements)
        ? [{ id: item.id, name: item.name, elements: item.elements }]
        : [],
    );
  } else if (Array.isArray(library)) {
    if (library.length > MAX_ITEMS) return null;
    entries = library.flatMap((elements: unknown) =>
      Array.isArray(elements) ? [{ elements }] : [],
    );
  } else {
    return null;
  }
  if (entries.some(({ elements }) => elements.length > MAX_ITEM_ELEMENTS || elements.some(isHuge)))
    return null;
  // A Map, not an object: keys are type strings from the file.
  const skipped = new Map<string, number>();
  const skip = (type: string, count = 1) => {
    const key = type.slice(0, MAX_KEY_LENGTH);
    skipped.set(key, (skipped.get(key) ?? 0) + count);
  };
  const seen = new Set<string>();
  const items: LibraryItem[] = [];
  for (const entry of entries) {
    const elements = convertElements(entry.elements, skip);
    if (elements.length === 0) continue;
    const id =
      typeof entry.id === 'string' && entry.id !== '' && !seen.has(entry.id)
        ? entry.id
        : createId('library');
    seen.add(id);
    items.push(
      typeof entry.name === 'string'
        ? { id, name: entry.name.slice(0, MAX_NAME_LENGTH), elements }
        : { id, elements },
    );
  }
  return { items, skipped: Object.fromEntries(skipped) };
}

function convertElements(
  rawElements: readonly unknown[],
  skip: (key: string, count?: number) => void,
): CanvasElement[] {
  // Keyed by Excalidraw id; skeletons are named by array index so file ids never collide.
  const drafts = new Map<string, Draft>();
  const order: Draft[] = [];
  rawElements.forEach((raw: unknown, index) => {
    if (!isRecord(raw) || typeof raw.type !== 'string') return skip('unknown');
    if (raw.isDeleted === true) return skip('deleted');
    const id = typeof raw.id === 'string' ? raw.id : undefined;
    const name = String(index);
    const skeleton = id !== undefined && drafts.has(id) ? null : draft(raw, raw.type, name);
    if (!skeleton) return skip(raw.type);
    const entry = { raw, type: raw.type, name, skeleton };
    if (id !== undefined) drafts.set(id, entry);
    order.push(entry);
  });

  const labels = new Map<Draft, SkeletonLabel>();
  const labelContainers = new Map<string, string>();
  for (const { raw, skeleton } of order) {
    const { id, containerId, originalText } = raw;
    if (skeleton.type !== 'text' || typeof id !== 'string' || typeof containerId !== 'string')
      continue;
    const container = drafts.get(containerId);
    if (!container || !LABEL_CONTAINERS.has(container.type) || labels.has(container)) continue;
    labels.set(container, {
      // `text` carries Excalidraw's soft wraps as newlines.
      text: typeof originalText === 'string' ? originalText : skeleton.text,
      fontSize: skeleton.fontSize,
      color: skeleton.color,
    });
    labelContainers.set(id, containerId);
  }

  const bound = (binding: unknown) => {
    if (!isRecord(binding) || typeof binding.elementId !== 'string') return undefined;
    const target = drafts.get(labelContainers.get(binding.elementId) ?? binding.elementId);
    if (!target) return undefined;
    const { skeleton, raw } = target;
    // Shapes (two-point lines included) and free text; multi-point lines became strokes.
    if (skeleton.type !== 'shape' && skeleton.type !== 'text') return undefined;
    // Text is measured when built; the file's size stands in for it.
    const width = skeleton.type === 'shape' ? skeleton.width : raw.width;
    const height = skeleton.type === 'shape' ? skeleton.height : raw.height;
    const centre = {
      x: skeleton.x + (isSize(width) ? width : 0) / 2,
      y: skeleton.y + (isSize(height) ? height : 0) / 2,
    };
    return { end: { id: target.name }, centre };
  };
  const ends = new Map<Draft, Pick<ArrowSkeleton, 'from' | 'to'>>();
  const kept = order.filter((entry) => {
    const { skeleton, raw } = entry;
    if (skeleton.type !== 'arrow' || 'id' in skeleton.from || 'id' in skeleton.to) return true;
    const { from, to } = skeleton;
    const start = bound(raw.startBinding);
    const finish = bound(raw.endBinding);
    // Ends on one centre would build a zero-length arrow, so it falls back to its drawn points.
    if (!samePoint(start?.centre ?? from, finish?.centre ?? to)) {
      ends.set(entry, { from: start?.end ?? from, to: finish?.end ?? to });
      return true;
    }
    if (!samePoint(from, to)) return true;
    skip('arrow');
    for (const [text, container] of labelContainers)
      if (container === raw.id) labelContainers.delete(text);
    return false;
  });
  const isLabel = (entry: Draft) =>
    typeof entry.raw.id === 'string' && labelContainers.has(entry.raw.id);

  const children = new Map<string, string[]>();
  for (const entry of kept) {
    const { frameId } = entry.raw;
    if (typeof frameId !== 'string' || entry.type === 'frame' || isLabel(entry)) continue;
    if (drafts.get(frameId)?.type !== 'frame') continue;
    const list = children.get(frameId) ?? [];
    list.push(entry.name);
    children.set(frameId, list);
  }

  const skeletons = kept.flatMap((entry): ElementSkeleton[] => {
    if (isLabel(entry)) return [];
    const { skeleton, raw } = entry;
    const label = labels.get(entry);
    if (skeleton.type === 'arrow') return [{ ...skeleton, ...ends.get(entry), label }];
    if (skeleton.type === 'shape') return [{ ...skeleton, label }];
    if (skeleton.type === 'frame' && typeof raw.id === 'string')
      return [{ ...skeleton, children: children.get(raw.id) ?? [] }];
    return [skeleton];
  });

  try {
    const built = buildElements(skeletons);
    // The library file would refuse the item on reload, so it is counted now instead.
    if (built.every(withinBounds)) return built;
  } catch {
    // One element the converter missed must not fail the file, only its item.
  }
  skip('error', order.length);
  return [];
}

function draft(raw: Raw, type: string, name: string): ElementSkeleton | null {
  const { x, y } = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
  const geometry: unknown[] = [x, y, raw.width, raw.height];
  if (geometry.some((v) => isFiniteNumber(v) && Math.abs(v) > MAX_MAGNITUDE)) return null;
  const groupIds: unknown[] = Array.isArray(raw.groupIds) ? raw.groupIds : [];
  // Excalidraw lists groups innermost first; only the outermost is kept.
  const group = groupIds.at(-1);
  const link = typeof raw.link === 'string' ? normalizeLink(raw.link) : null;
  const common = {
    id: name,
    group: typeof group === 'string' ? group : undefined,
    link: link ?? undefined,
    locked: raw.locked === true ? true : undefined,
  };
  const angle = isFiniteNumber(raw.angle) ? raw.angle : 0;
  const rotation = angle === 0 ? undefined : angle;
  const color = colour(raw.strokeColor);
  const strokeWidth = positive(raw.strokeWidth);
  switch (type) {
    case 'rectangle':
    case 'ellipse':
    case 'diamond': {
      const { width, height } = raw;
      if (!isSize(width) || !isSize(height)) return null;
      const background = colour(raw.backgroundColor);
      return {
        type: 'shape',
        shape: type,
        x,
        y,
        width,
        height,
        rotation,
        ...common,
        strokeColor: color,
        strokeWidth,
        fillColor: background === 'transparent' ? 'none' : background,
      } satisfies ShapeSkeleton;
    }
    case 'line':
    case 'freedraw': {
      const points = readPoints(raw.points);
      if (!points || points.length === 0 || (type === 'line' && points.length < 2)) return null;
      if (isFar(points, x, y)) return null;
      const [a, b] = points;
      if (type === 'line' && points.length === 2 && a && b) {
        const line = lineFromEndpoints({ x: x + a.x, y: y + a.y }, { x: x + b.x, y: y + b.y });
        return {
          type: 'shape',
          shape: 'line',
          x: line.position.x,
          y: line.position.y,
          width: line.size.w,
          height: line.size.h,
          flip: line.flip,
          rotation,
          ...common,
          strokeColor: color,
          strokeWidth,
        };
      }
      const pressures: unknown[] = Array.isArray(raw.pressures) ? raw.pressures : [];
      const stroke = points.map((point, i) => ({ ...point, pressure: unit(pressures[i]) ?? 0.5 }));
      return {
        type: 'stroke',
        x,
        y,
        // A one-point freedraw is a dot; a stroke needs two points.
        points: stroke.length === 1 ? [...stroke, ...stroke] : stroke,
        rotation,
        ...common,
        color,
        width: strokeWidth,
        opacity: isFiniteNumber(raw.opacity) ? unit(raw.opacity / 100) : undefined,
      };
    }
    case 'text': {
      const { textAlign } = raw;
      return {
        type: 'text',
        x,
        y,
        text: typeof raw.text === 'string' ? raw.text : '',
        rotation,
        ...common,
        fontSize: positive(raw.fontSize),
        color,
        textAlign:
          textAlign === 'left' || textAlign === 'center' || textAlign === 'right'
            ? textAlign
            : undefined,
      } satisfies TextSkeleton;
    }
    case 'arrow':
      return arrow(raw, x, y, angle, common, color, strokeWidth);
    case 'frame': {
      const { width, height } = raw;
      if (!isSize(width) || !isSize(height) || width < 80 || height < 48) return null;
      return {
        type: 'frame',
        x,
        y,
        width,
        height,
        title: typeof raw.name === 'string' ? raw.name : undefined,
        ...common,
      } satisfies FrameSkeleton;
    }
    default:
      return null;
  }
}

function arrow(
  raw: Raw,
  x: number,
  y: number,
  angle: number,
  common: Pick<ArrowSkeleton, 'id' | 'group' | 'link' | 'locked'>,
  color: string | undefined,
  width: number | undefined,
): ArrowSkeleton | null {
  const points = readPoints(raw.points);
  if (!points || points.length < 2) return null;
  const turned = rotatePoints(points, angle).map((p) => ({ x: x + p.x, y: y + p.y }));
  if (isFar(turned, 0, 0)) return null;
  const from = turned[0];
  const to = turned[turned.length - 1];
  const middle = turned[Math.floor(turned.length / 2)];
  if (!from || !to || !middle) return null;
  const elbow = raw.elbowed === true;
  const { strokeStyle } = raw;
  return {
    type: 'arrow',
    from,
    to,
    ...common,
    color,
    width,
    strokeStyle: strokeStyle === 'dashed' || strokeStyle === 'dotted' ? strokeStyle : undefined,
    routing: elbow ? 'elbow' : undefined,
    bend: elbow || turned.length < 3 ? 0 : bendThrough(from, to, middle),
  };
}

/** The bend whose curve passes through `middle` when it lies on the chord's perpendicular bisector. */
function bendThrough(from: Point, to: Point, middle: Point): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return 0;
  const mx = middle.x - (from.x + to.x) / 2;
  const my = middle.y - (from.y + to.y) / 2;
  // Same perpendicular as getArrowControlPoint; the curve's midpoint is half the bend out.
  const bend = (2 * (-mx * dy + my * dx)) / len;
  return Number.isFinite(bend) ? bend : 0;
}

/** Rotates clockwise (y down) about the centre of the points' bounding box. */
function rotatePoints(points: readonly Point[], angle: number): Point[] {
  if (angle === 0) return [...points];
  // A loop, not Math.min(...xs): a file's point list can overflow the call stack.
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return points.map((p) => ({
    x: cx + (p.x - cx) * cos - (p.y - cy) * sin,
    y: cy + (p.x - cx) * sin + (p.y - cy) * cos,
  }));
}

function readPoints(value: unknown): Point[] | null {
  if (!Array.isArray(value)) return null;
  const pairs: unknown[] = value;
  const points: Point[] = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair)) return null;
    const [px, py]: unknown[] = pair;
    if (!isFiniteNumber(px) || !isFiniteNumber(py)) return null;
    points.push({ x: px, y: py });
  }
  return points;
}

/** A freedraw or multi-point line becomes a stroke, which keeps every point. */
function isHuge(element: unknown): boolean {
  if (!isRecord(element) || (element.type !== 'freedraw' && element.type !== 'line')) return false;
  return Array.isArray(element.points) && element.points.length > MAX_STROKE_POINTS;
}

function isFar(points: readonly Point[], x: number, y: number): boolean {
  return points.some((p) => Math.abs(x + p.x) > MAX_MAGNITUDE || Math.abs(y + p.y) > MAX_MAGNITUDE);
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isSize(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function positive(value: unknown): number | undefined {
  return isFiniteNumber(value) && value > 0 && value <= MAX_STYLE ? value : undefined;
}

function unit(value: unknown): number | undefined {
  return isFiniteNumber(value) ? Math.min(1, Math.max(0, value)) : undefined;
}

function colour(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_COLOUR_LENGTH ? value : undefined;
}
