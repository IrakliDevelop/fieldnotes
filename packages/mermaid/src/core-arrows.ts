// Copies of core's unexported arrow geometry: elbow-routing.ts (plain buildAuthoredElbowPath,
// trimRoute, cutStart, trimEndpoint, containsPoint, crossesObstacle) and arrow-geometry.ts
// (getArrowLabelAnchor, getArrowControlPoint, getExitT); routes.test.ts checks them through exportSvg.
// Core's box rule for diamonds without a size is left out: imported nodes always have one.
import type { Box, Point, Size } from './layout';

/** An arrow end's box; a diamond is cut on its outline, as core does. */
export interface EndBox extends Box {
  readonly diamond?: boolean;
}

export interface Segment {
  readonly p: Point;
  readonly q: Point;
  readonly inflate: number;
}

const DIAMOND_SIDES = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

export const overlaps = (a: Box, b: Box, margin = 0) =>
  a.x < b.x + b.w + margin &&
  b.x - margin < a.x + a.w &&
  a.y < b.y + b.h + margin &&
  b.y - margin < a.y + a.h;

export const segmentBox = (p: Point, q: Point): Box => ({
  x: Math.min(p.x, q.x),
  y: Math.min(p.y, q.y),
  w: Math.abs(p.x - q.x),
  h: Math.abs(p.y - q.y),
});

/** Whether a free part of an elbow route runs through `b` inflated, after which core reroutes it. */
export const crosses = ({ p, q, inflate }: Segment, b: Box) =>
  overlaps(segmentBox(p, q), b, inflate) &&
  (p.y === q.y
    ? p.y > b.y - inflate && p.y < b.y + b.h + inflate
    : p.x > b.x - inflate && p.x < b.x + b.w + inflate);

const local = (p: Point, b: Box) => ({
  x: (p.x - b.x - b.w / 2) / (b.w / 2),
  y: (p.y - b.y - b.h / 2) / (b.h / 2),
});

/** The border counts as inside. */
export function inside(b: EndBox, p: Point): boolean {
  if (b.diamond) {
    const l = local(p, b);
    return Math.abs(l.x) + Math.abs(l.y) <= 1;
  }
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

function trimEndpoint(end: Point, join: Point, b: EndBox): Point {
  if (!inside(b, end)) return end;
  const [dx, dy] = [join.x - end.x, join.y - end.y];
  if (dx === 0 && dy === 0) return end;
  let t = 1;
  if (b.diamond) {
    const [from, to] = [local(end, b), local(join, b)];
    for (const [sx, sy] of DIAMOND_SIDES) {
      const rate = sx * (to.x - from.x) + sy * (to.y - from.y);
      if (rate > 0) t = Math.min(t, (1 - sx * from.x - sy * from.y) / rate);
    }
  } else {
    const across = dx > 0 ? (b.x + b.w - end.x) / dx : dx < 0 ? (b.x - end.x) / dx : Infinity;
    const down = dy > 0 ? (b.y + b.h - end.y) / dy : dy < 0 ? (b.y - end.y) / dy : Infinity;
    const distance = Math.min(...[across, down].filter((v) => v >= 0));
    if (!Number.isFinite(distance)) return end;
    t = Math.min(1, distance);
  }
  return { x: end.x + dx * t, y: end.y + dy * t };
}

const dedupe = (points: Point[]) =>
  points.filter((p, i) => i === 0 || p.x !== points[i - 1]?.x || p.y !== points[i - 1]?.y);

/** Where the path first leaves `b`; a path wholly inside keeps its first-segment cut. */
function cutStart(points: readonly Point[], b: EndBox | null) {
  const first = points[0] ?? { x: 0, y: 0 };
  if (!b || !inside(b, first)) return { index: 0, point: first, cut: false };
  const exit = points.findIndex((p) => !inside(b, p));
  const [p, q] = [points[exit - 1], points[exit]];
  if (p && q) return { index: exit - 1, point: trimEndpoint(p, q, b), cut: true };
  return { index: 0, point: trimEndpoint(first, points[1] ?? first, b), cut: true };
}

/** The path cut at its bound ends: where it last crosses each border, or for overlapping ends, its end segments. */
export function trim(path: Point[], from: EndBox | null, to: EndBox | null): Point[] {
  const points = dedupe(path);
  const [first, second] = points;
  if (!first || !second) return points;
  const start = cutStart(points, from);
  const reversed = cutStart([...points].reverse(), to);
  const end = points.length - 2 - reversed.index;
  const [p, q] = [points[start.index], points[start.index + 1]];
  const forward =
    p &&
    q &&
    (reversed.point.x - start.point.x) * (q.x - p.x) +
      (reversed.point.y - start.point.y) * (q.y - p.y) >
      0;
  if (
    (!start.cut || !to || !inside(to, start.point)) &&
    (!reversed.cut || !from || !inside(from, reversed.point)) &&
    (end > start.index || (end === start.index && forward))
  ) {
    return dedupe([start.point, ...points.slice(start.index + 1, end + 1), reversed.point]);
  }
  if (from) points[0] = trimEndpoint(first, second, from);
  const [last, penultimate] = [points.at(-1), points.at(-2)];
  if (to && last && penultimate) points[points.length - 1] = trimEndpoint(last, penultimate, to);
  return dedupe(points);
}

const around = (at: Point, size: Size): Box => ({
  x: at.x - size.w / 2,
  y: at.y - size.h / 2,
  w: size.w,
  h: size.h,
});

/** The box of an elbow arrow's label, centred half way along its cut path. */
export function labelAt(points: readonly Point[], size: Size): Box {
  const pairs = points.slice(1).map((q, i) => [points[i] ?? q, q] as const);
  let left = pairs.reduce((t, [p, q]) => t + Math.hypot(q.x - p.x, q.y - p.y), 0) / 2;
  for (const [p, q] of pairs) {
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    if (left <= length && length > 0) {
      const t = left / length;
      return around({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, size);
    }
    left -= length;
  }
  return around(points[0] ?? { x: 0, y: 0 }, size);
}

/** The box of a curved arrow's label: half way between where the curve leaves its ends. */
export function curveLabel(
  from: Point,
  to: Point,
  bend: number,
  ends: readonly [EndBox | null, EndBox | null],
  size: Size,
): Box {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const c =
    bend === 0 || length === 0
      ? mid
      : {
          x: mid.x - ((to.y - from.y) / length) * bend,
          y: mid.y + ((to.x - from.x) / length) * bend,
        };
  const at = (t: number) => ({
    x: (1 - t) ** 2 * from.x + 2 * (1 - t) * t * c.x + t ** 2 * to.x,
    y: (1 - t) ** 2 * from.y + 2 * (1 - t) * t * c.y + t ** 2 * to.y,
  });
  // 32 samples, then 12 halvings at the first one outside.
  const exitT = (b: EndBox | null, fromStart: boolean) => {
    const edge = fromStart ? 0 : 1;
    if (!b || !inside(b, at(edge))) return edge;
    let inner = edge;
    for (let i = 1; i <= 32; i++) {
      const sample = fromStart ? i / 32 : 1 - i / 32;
      if (inside(b, at(sample))) {
        inner = sample;
        continue;
      }
      let outer = sample;
      for (let j = 0; j < 12; j++) {
        const m = (inner + outer) / 2;
        if (inside(b, at(m))) inner = m;
        else outer = m;
      }
      return outer;
    }
    return 1 - edge;
  };
  const [t0, t1] = [exitT(ends[0], true), exitT(ends[1], false)];
  return around(at(t0 < t1 ? (t0 + t1) / 2 : 0.5), size);
}

/** Core's path for an elbow arrow without fixed segments. */
export function plainPath(from: Point, to: Point): Point[] {
  if (from.x === to.x || from.y === to.y) return [from, to];
  if (Math.abs(to.x - from.x) >= Math.abs(to.y - from.y)) {
    const x = (from.x + to.x) / 2;
    return [from, { x, y: from.y }, { x, y: to.y }, to];
  }
  const y = (from.y + to.y) / 2;
  return [from, { x: from.x, y }, { x: to.x, y }, to];
}
