import type { ArrowFixedSegment } from '@fieldnotes/core';
import { crosses, labelAt, overlaps, plainPath, segmentBox, trim } from './core-arrows';
import type { EndBox, Segment } from './core-arrows';
import type { Box, Point, Size } from './layout';
import type { FlowDirection } from './types';

const CLEARANCE = 12;
// Half the layout's 60 px rank gap; shorter offsets are tried when something sits there.
const ROW_OFFSETS = [30, 16, 8];
const OUTSIDE = 24;

/**
 * A box on the board. Core reroutes free parts of an elbow arrow around nodes, frames, titles and
 * labels; `header` is the top of a frame, which a lane crosses only when there is no other.
 */
export interface Obstacle {
  readonly box: Box;
  readonly owner: string;
  readonly kind: 'node' | 'frame' | 'header' | 'title' | 'label';
}

/** A link drawn as an elbow arrow; `fromBox` and `toBox` are its ends' node or group boxes. */
export interface RouteLink {
  readonly from: Point;
  readonly to: Point;
  readonly fromBox: EndBox;
  readonly toBox: EndBox;
  /** Whether each end is bound to a node, so core trims the path at its box. */
  readonly bound: readonly [boolean, boolean];
  /** The node or group ids at its ends. */
  readonly ends: readonly [string, string];
  /** Its ends and the groups around them, whose nodes and frames it may touch. */
  readonly owners: ReadonlySet<string>;
  readonly label?: Size;
  readonly width: number;
  /** The layout's dummy centres, source to target. */
  readonly bends: readonly Point[];
}

/**
 * Gives each long link whose plain path or label would meet a box three fixed segments: a row
 * past its source, a lane, and a row before its target. `undefined` keeps core's own path.
 */
export function routeLinks(
  direction: FlowDirection,
  obstacles: readonly Obstacle[],
  links: readonly RouteLink[],
): (ArrowFixedSegment[] | undefined)[] {
  const vertical = direction === 'TB' || direction === 'BT';
  const flip = direction === 'BT' || direction === 'RL' ? -1 : 1;
  // Across (c) and along (a) the direction, as if it were TB.
  const ca = (p: Point) => (vertical ? { c: p.x, a: flip * p.y } : { c: p.y, a: flip * p.x });
  const point = (c: number, a: number): Point =>
    vertical ? { x: c, y: flip * a } : { x: flip * a, y: c };
  const span = (b: Box) => {
    const [p, q] = [ca(b), ca({ x: b.x + b.w, y: b.y + b.h })];
    return {
      c0: Math.min(p.c, q.c),
      c1: Math.max(p.c, q.c),
      a0: Math.min(p.a, q.a),
      a1: Math.max(p.a, q.a),
    };
  };
  const all = obstacles.map((o) => ({ ...o, s: span(o.box) }));
  type Placed = (typeof all)[number];
  const cMin = Math.min(...all.map((o) => o.s.c0));
  const cMax = Math.max(...all.map((o) => o.s.c1));
  const labels: Box[] = [];
  const freeParts: Segment[] = [];
  const lanes: { c: number; a0: number; a1: number }[] = [];
  const isFree = (seg: Segment, kept: readonly Placed[]) =>
    !kept.some((o) => o.kind !== 'header' && crosses(seg, o.box)) &&
    !labels.some((b) => crosses(seg, b));
  const placeable = (label: Box, link: RouteLink, solid: readonly Placed[], margin: number) =>
    ![link.fromBox, link.toBox].some((b, i) => link.bound[i] && overlaps(label, b, margin)) &&
    !solid.some((o) => o.kind !== 'label' && overlaps(label, o.box, margin)) &&
    !solid.some((o) => o.kind === 'label' && overlaps(label, o.box)) &&
    !labels.some((b) => overlaps(label, b)) &&
    !freeParts.some((seg) => crosses(seg, label));
  const trimmed = (link: RouteLink, points: Point[]) =>
    trim(points, link.bound[0] ? link.fromBox : null, link.bound[1] ? link.toBox : null);

  // How many links touch each end on its upper (-1) or lower (1) side, keyed "id side".
  const touching = new Map<string, number>();
  for (const link of links) {
    const [p, q] = [ca(link.from), ca(link.to)];
    if (p.a === q.a) continue;
    const down = q.a > p.a ? 1 : -1;
    for (const key of [`${link.ends[0]} ${down}`, `${link.ends[1]} ${-down}`])
      touching.set(key, (touching.get(key) ?? 0) + 1);
  }

  const route = (link: RouteLink, kept: readonly Placed[], solid: readonly Placed[]) => {
    const inflate = CLEARANCE + link.width / 2;
    const row = (end: Point, b: Box, side: number) => {
      const s = span(b);
      const edge = side > 0 ? s.a1 : s.a0;
      let gap = 2 * (ROW_OFFSETS[0] ?? 0);
      for (const { s: o } of solid) {
        const d = side > 0 ? o.a0 - edge : edge - o.a1;
        if (o.c1 > s.c0 && o.c0 < s.c1 && d >= 0) gap = Math.min(gap, d);
      }
      const e = ca(end);
      return [gap / 2, ...ROW_OFFSETS.filter((o) => o < gap / 2)]
        .map((o) => edge + side * o)
        .filter((r) => isFree({ p: end, q: point(e.c, r), inflate }, kept));
    };
    // A forward link leaves below its source and enters above its target; a back link uses, at
    // each end, the side fewer other links touch.
    const [p, q] = [ca(link.from), ca(link.to)];
    const side = (id: string, toward: number) => {
      if (q.a > p.a) return toward;
      // This back link itself touches its source's upper side and its target's lower side.
      const up = (touching.get(`${id} -1`) ?? 0) - (toward > 0 ? 1 : 0);
      const down = (touching.get(`${id} 1`) ?? 0) - (toward > 0 ? 0 : 1);
      // On a tie it leaves and enters on the sides that face each other.
      if (up === down) return toward > 0 ? -1 : 1;
      return up < down ? -1 : 1;
    };
    const rows3 = row(link.to, link.toBox, side(link.ends[1], -1));
    for (const row1 of row(link.from, link.fromBox, side(link.ends[0], 1))) {
      for (const row3 of rows3) {
        const fixed = through(link, solid, row1, row3);
        if (fixed) return fixed;
      }
    }
    return undefined;
  };

  const through = (link: RouteLink, solid: readonly Placed[], row1: number, row3: number) => {
    const inflate = CLEARANCE + link.width / 2;
    const [p, q] = [ca(link.from), ca(link.to)];
    const [a0, a1] = [Math.min(row1, row3), Math.max(row1, row3)];
    const half = link.label ? (vertical ? link.label.w : link.label.h) / 2 : 0;
    const ref = (p.c + q.c) / 2;
    const byRef = (x: number, y: number) => Math.abs(x - ref) - Math.abs(y - ref);
    const across = ({ s }: Placed) => s.a0 < a1 && a0 < s.a1;
    const lane = (margin: number) => {
      const blocked = [
        ...[...solid, ...labels.map((b) => ({ s: span(b) }))]
          .filter(({ s }) => s.a0 < a1 && a0 < s.a1)
          .map(({ s }) => [s.c0 - margin, s.c1 + margin]),
        ...lanes
          .filter((l) => l.a0 < a1 && a0 < l.a1)
          .map((l) => [l.c - CLEARANCE, l.c + CLEARANCE]),
      ].sort((x, y) => (x[0] ?? 0) - (y[0] ?? 0));
      // Overlapping intervals merge, so the edges of the one holding `ref` are free.
      let [lo, hi] = [-Infinity, -Infinity];
      for (const [from = 0, to = 0] of blocked) {
        if (from < hi) hi = Math.max(hi, to);
        else if (lo < ref && ref < hi) break;
        else [lo, hi] = [from, to];
      }
      return lo < ref && ref < hi ? [lo, hi].sort(byRef) : [ref];
    };
    const middle = Math.floor(link.bends.length / 2);
    const candidates = [
      ...link.bends
        .map((b, i) => ({ c: ca(b).c, d: Math.abs(i - middle) }))
        .sort((x, y) => x.d - y.d)
        .map((b) => b.c),
      ...lane(CLEARANCE),
      ...lane(half + CLEARANCE),
      ...[cMin - OUTSIDE - half, cMax + OUTSIDE + half].sort(byRef),
    ];
    const ends = [link.fromBox, link.toBox].filter((_, i) => link.bound[i]);
    for (const c of candidates) {
      // Lanes keep their distance from boxes and from each other.
      const near = ({ s }: Placed) => s.c0 - CLEARANCE < c && c < s.c1 + CLEARANCE;
      if (solid.some((o) => across(o) && near(o))) continue;
      if (lanes.some((l) => l.a0 < a1 && a0 < l.a1 && Math.abs(l.c - c) < CLEARANCE)) continue;
      const corners = [point(p.c, row1), point(c, row1), point(c, row3), point(q.c, row3)];
      const [r0, r1, r2, r3] = corners;
      if (!r0 || !r1 || !r2 || !r3) continue;
      // Rows keep their distance from other boxes and stay off their own ends.
      const rows = [segmentBox(r0, r1), segmentBox(r2, r3)];
      if (rows.some((r) => solid.some((o) => overlaps(r, o.box, CLEARANCE)))) continue;
      if (rows.some((r) => ends.some((b) => overlaps(r, b)))) continue;
      const label =
        link.label && labelAt(trimmed(link, [link.from, ...corners, link.to]), link.label);
      if (label && !placeable(label, link, solid, CLEARANCE)) continue;
      lanes.push({ c, a0, a1 });
      freeParts.push({ p: link.from, q: r0, inflate }, { p: r3, q: link.to, inflate });
      if (label) labels.push(label);
      const [along, side] = vertical ? (['y', 'x'] as const) : (['x', 'y'] as const);
      return [
        { axis: along, value: flip * row1 },
        { axis: side, value: c },
        { axis: along, value: flip * row3 },
      ];
    }
    return undefined;
  };

  const attempt = (link: RouteLink) => {
    // A title is its own element, so core avoids it unless the link ends on its group.
    const kept = all.filter((o) =>
      o.kind === 'title' ? !link.ends.includes(o.owner) : !link.owners.has(o.owner),
    );
    // Fixed parts and labels stay off these, the headers of frames around the ends too; frames
    // themselves may be crossed.
    const solid = all.filter(
      (o) => o.kind === 'header' || (o.kind !== 'frame' && kept.includes(o)),
    );
    const inflate = CLEARANCE + link.width / 2;
    const plain = plainPath(link.from, link.to);
    const label = link.label && labelAt(trimmed(link, plain), link.label);
    const parts = plain.slice(1).map((q, i) => ({ p: plain[i] ?? q, q, inflate }));
    const fits = () =>
      parts.every((seg) => isFree(seg, kept)) && (!label || placeable(label, link, solid, 0));
    const keep = () => {
      freeParts.push(...parts);
      if (label) labels.push(label);
    };
    return { kept, solid, parts, label, fits, keep };
  };
  const fixedFor = (link: RouteLink, kept: readonly Placed[], solid: readonly Placed[]) =>
    route(link, kept, solid) ??
    route(
      link,
      kept,
      solid.filter((o) => o.kind !== 'header'),
    );

  const plains = new Map<number, ReturnType<typeof attempt>>();
  const result = links.map((link, i) => {
    const plain = attempt(link);
    if (plain.fits()) {
      plain.keep();
      plains.set(i, plain);
      return undefined;
    }
    const fixed = fixedFor(link, plain.kept, plain.solid);
    if (!fixed && plain.label) labels.push(plain.label);
    return fixed;
  });
  // A later label can land on an earlier plain path; core would then reroute it, so route it now.
  for (const [i, plain] of plains) {
    const link = links[i];
    if (!link) continue;
    const without = <T>(list: T[], items: readonly (T | undefined)[]) =>
      list.splice(0, list.length, ...list.filter((x) => !items.includes(x)));
    without(freeParts, plain.parts);
    without(labels, [plain.label]);
    const fixed = plain.fits() ? undefined : fixedFor(link, plain.kept, plain.solid);
    if (fixed) result[i] = fixed;
    else plain.keep();
  }
  return result;
}
