import type { ArrowFixedSegment } from '@fieldnotes/core';
import { crosses, labelAt, overlaps, plainPath, segmentBox, trim } from './core-arrows';
import type { EndBox, Segment } from './core-arrows';
import type { Box, Point, Size } from './layout';
import type { FlowDirection } from './types';

const CLEARANCE = 12;
// Rows (parts across the direction) and lanes (parts along it) keep these distances apart.
const ROW_GAP = 8;
const LANE_GAP = 12;
const ROW_TRIES = 10;
const OUTSIDE = 24;
// Where a node's links leave and enter at its centre; labels keep off it.
const STUB = 12;
/** Box tests routing may spend; past it the remaining links keep core's path. */
export const ROUTE_BUDGET = 3_000_000;

/** A box core reroutes free parts of an elbow arrow around; rows also keep off frame headers. */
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
  readonly ends: readonly [string, string];
  /** Its ends and the groups around them, whose nodes and frames it may touch. */
  readonly owners: ReadonlySet<string>;
  readonly label?: Size;
  readonly width: number;
  /** The layout's dummy centres, source to target. */
  readonly bends: readonly Point[];
}

/** One straight part of a placed link; `stub` names the node, end and point it leaves or enters. */
interface Run {
  readonly p: Point;
  readonly q: Point;
  readonly link: number;
  readonly stub?: string;
}

const flat = (r: Run) => r.p.y === r.q.y;
const box = (r: Run) => segmentBox(r.p, r.q);
/** Length the spans [a0, a0 + aw] and [b0, b0 + bw] share. */
const overlap = (a0: number, aw: number, b0: number, bw: number) =>
  Math.min(a0 + aw, b0 + bw) - Math.max(a0, b0);

/** Length two parallel runs closer than `gap` share, or 0. */
function shared(r: Run, s: Run, gap: number): number {
  const [a, b] = [box(r), box(s)];
  if (flat(r) !== flat(s) || Math.abs(flat(r) ? a.y - b.y : a.x - b.x) >= gap) return 0;
  return flat(r) ? overlap(a.x, a.w, b.x, b.w) : overlap(a.y, a.h, b.y, b.h);
}

/** A run inside or on the border of a box for more than 2 px. */
function touches(r: Run, b: Box): boolean {
  const s = box(r);
  if (flat(r)) return s.y >= b.y && s.y <= b.y + b.h && overlap(s.x, s.w, b.x, b.w) > 2;
  return s.x >= b.x && s.x <= b.x + b.w && overlap(s.y, s.h, b.y, b.h) > 2;
}

/** A run passing through the inside of a label. */
const through = (r: Run, b: Box) =>
  overlaps(box(r), b) &&
  (flat(r) ? r.p.y > b.y && r.p.y < b.y + b.h : r.p.x > b.x && r.p.x < b.x + b.w);

/** Core's path for each elbow link, or fixed segments (row, lane, row) so links and labels stay apart. */
export function routeLinks(
  direction: FlowDirection,
  obstacles: readonly Obstacle[],
  links: readonly RouteLink[],
  budget = ROUTE_BUDGET,
): (ArrowFixedSegment[] | undefined)[] {
  const vertical = direction === 'TB' || direction === 'BT';
  const flip = direction === 'BT' || direction === 'RL' ? -1 : 1;
  // Across (c) and along (a) the direction, as if it were TB.
  const ca = (p: Point) => (vertical ? { c: p.x, a: flip * p.y } : { c: p.y, a: flip * p.x });
  const point = (c: number, a: number): Point =>
    vertical ? { x: c, y: flip * a } : { x: flip * a, y: c };
  const span = (b: Box) => {
    const [p, q] = [ca(b), ca({ x: b.x + b.w, y: b.y + b.h })];
    const [c0, a0] = [Math.min(p.c, q.c), Math.min(p.a, q.a)];
    return { c0, a0, c1: Math.max(p.c, q.c), a1: Math.max(p.a, q.a) };
  };
  const isRow = (r: Run) => flat(r) === vertical;
  const all = obstacles.map((o) => ({ ...o, s: span(o.box) }));
  type Placed = (typeof all)[number];
  // One link being placed, with the boxes it must keep clear of.
  interface Job {
    i: number;
    link: RouteLink;
    kept: readonly Placed[];
  }
  const nodes = all.filter((o) => o.kind === 'node');
  const [cMin, cMax] = [Math.min(...all.map((o) => o.s.c0)), Math.max(...all.map((o) => o.s.c1))];
  // Every node's centre column just past its two sides along the direction.
  const stubs: Run[] = nodes.flatMap(({ s }) => {
    const c = (s.c0 + s.c1) / 2;
    const run = (a: number, b: number) => ({ p: point(c, a), q: point(c, b), link: -1 });
    return [run(s.a0 - STUB, s.a0), run(s.a1, s.a1 + STUB)];
  });
  const runs: Run[] = [];
  // Parts core may reroute; a label placed near one later would move it off its own label.
  const loose: Segment[] = [];
  const labels = obstacles.filter((o) => o.kind === 'label').map((o) => ({ box: o.box, link: -1 }));
  const result: (ArrowFixedSegment[] | undefined)[] = links.map(() => undefined);
  let spent = 0;

  // Labelled links leaving or entering each node.
  const touching = new Map<string, number>();
  const add = (key: string) => touching.set(key, (touching.get(key) ?? 0) + 1);
  for (const link of links.filter((l) => l.label))
    [`${link.ends[0]} out`, `${link.ends[1]} in`].forEach(add);

  // The cut path as runs; the first and last are stubs.
  const lay = (i: number, link: RouteLink, path: Point[]) => {
    const cut = trim(path, link.bound[0] ? link.fromBox : null, link.bound[1] ? link.toBox : null);
    const mine: Run[] = cut.slice(1).map((q, j) => {
      const p = cut[j] ?? q;
      const end = j === 0 ? 0 : j === cut.length - 2 ? 1 : undefined;
      const at = end === 0 ? p : q;
      const node = end !== undefined && link.bound[end] ? link.ends[end] : undefined;
      return { p, q, link: i, ...(node ? { stub: `${node} ${end} ${at.x} ${at.y}` } : {}) };
    });
    return { mine, label: link.label && labelAt(cut, link.label) };
  };

  // Whether a run meets a box, a label, or another link it may not share with.
  const blocked = (r: Run, { link, kept }: Job, routed: boolean) => {
    // Its own ends too: a path reaches a node or a group only at its end point.
    const ends = [link.fromBox, link.toBox];
    // A lane keeps 12 px across from other nodes, not along.
    const m = CLEARANCE - 1;
    const aside = (b: Box) =>
      flat(r) ? { ...b, y: b.y - m, h: b.h + 2 * m } : { ...b, x: b.x - m, w: b.w + 2 * m };
    const wall = (o: Placed) =>
      o.kind !== 'frame' && (o.kind !== 'header' || isRow(r)) && touches(r, o.box);
    // Unlabelled links from one source or into one target may share a trunk.
    const kin = (them?: RouteLink) =>
      !link.label &&
      !them?.label &&
      (them?.ends[0] === link.ends[0] || them?.ends[1] === link.ends[1]);
    const other = (s: Run) =>
      !kin(links[s.link]) &&
      !(r.stub && r.stub === s.stub) &&
      shared(r, s, isRow(r) ? ROW_GAP : LANE_GAP) > 2;
    return (
      kept.some(wall) ||
      ends.some((b) => touches(r, b)) ||
      labels.some((l) => through(r, l.box)) ||
      (routed &&
        !isRow(r) &&
        nodes.some((o) => !link.owners.has(o.owner) && overlaps(box(r), aside(o.box)))) ||
      runs.some(other)
    );
  };

  // Checks a path for link `i` against everything placed; returns its runs and label when it fits.
  const fits = (job: Job, path: Point[], free: Segment[], routed: boolean) => {
    const { link, kept } = job;
    const { mine, label } = lay(job.i, link, path);
    spent += (free.length + mine.length) * (kept.length + labels.length + runs.length);
    // Core reroutes a free part around anything near it, which would take it off its label.
    const near = (f: Segment) =>
      kept.some((o) => o.kind !== 'header' && crosses(f, o.box)) ||
      labels.some((l) => crosses(f, l.box));
    if (free.some(near) || mine.some((r) => blocked(r, job, routed))) return undefined;
    if (!label) return { mine, label, free };
    spent += all.length + labels.length + runs.length + stubs.length;
    const margin = (o: Placed) => (routed && o.kind === 'node' ? CLEARANCE : 0);
    const clear =
      !all.some((o) => o.kind !== 'frame' && overlaps(label, o.box, margin(o))) &&
      !labels.some((l) => overlaps(label, l.box)) &&
      ![...runs, ...stubs].some((r) => through(r, label)) &&
      !loose.some((f) => crosses(f, label));
    return clear ? { mine, label, free } : undefined;
  };

  const route = (job: Job, sides: readonly [number, number]) => {
    const { link } = job;
    const inflate = CLEARANCE + link.width / 2;
    const [p, q] = [ca(link.from), ca(link.to)];
    // Rows 8 px apart from half the free space outwards; a labelled link's nearest the node first.
    const rows = (b: Box, side: number) => {
      const s = span(b);
      const edge = side > 0 ? s.a1 : s.a0;
      // The free space past the edge, or a plain rank gap when nothing lies beyond.
      const ahead = nodes
        .filter(({ s: o }) => o.c1 > s.c0 && o.c0 < s.c1)
        .map(({ s: o }) => (side > 0 ? o.a0 - edge : edge - o.a1))
        .filter((d) => d >= 0);
      const gap = ahead.length > 0 ? Math.min(...ahead) : 60;
      const offset = (k: number) =>
        link.label ? ROW_GAP * (k + 1) : gap / 2 + ROW_GAP * Math.ceil(k / 2) * (k % 2 ? 1 : -1);
      return Array.from({ length: ROW_TRIES }, (_, k) => offset(k))
        .filter((o) => o >= ROW_GAP && o <= gap - ROW_GAP)
        .map((o) => ({ at: edge + side * o, o }));
    };
    const half = link.label ? (vertical ? link.label.w : link.label.h) / 2 : 0;
    const ref = (p.c + q.c) / 2;
    const byRef = (x: number, y: number) => Math.abs(x - ref) - Math.abs(y - ref);
    // The free coordinates nearest `ref` between nodes (with room for the label) and other lanes.
    const lanes = (a0: number, a1: number) => {
      const crossing = (m: { a0: number; a1: number }) => m.a0 < a1 && a0 < m.a1;
      const room = half + CLEARANCE;
      const blocks = [
        ...nodes.filter(({ s }) => crossing(s)).map(({ s }) => [s.c0 - room, s.c1 + room]),
        ...runs
          .filter((r) => !isRow(r) && crossing(span(box(r))))
          .map((r) => [ca(r.p).c - LANE_GAP, ca(r.p).c + LANE_GAP]),
      ].sort((x, y) => (x[0] ?? 0) - (y[0] ?? 0));
      // Overlapping intervals merge, so the edges of the one holding `ref` are free.
      let [lo, hi] = [-Infinity, -Infinity];
      for (const [from = 0, to = 0] of blocks) {
        if (from < hi) hi = Math.max(hi, to);
        else if (lo < ref && ref < hi) break;
        else [lo, hi] = [from, to];
      }
      return lo < ref && ref < hi ? [lo, hi].sort(byRef) : [ref];
    };
    // The layout's dummies, from the middle one out.
    const mid = Math.floor(link.bends.length / 2);
    const bends = [...link.bends.slice(mid), ...link.bends.slice(0, mid).reverse()];
    const dummies = bends.map((b) => ca(b).c);
    const forward = q.a > p.a && sides[0] > 0 && sides[1] < 0;
    const [starts, ends] = [rows(link.fromBox, sides[0]), rows(link.toBox, sides[1])];
    const [along, across] = vertical ? (['y', 'x'] as const) : (['x', 'y'] as const);
    const outside = [cMin - OUTSIDE - half, cMax + OUTSIDE + half].sort(byRef);
    // Lanes near the link on every pair of rows first; lanes outside the drawing only after.
    for (const far of [false, true]) {
      for (const { at: row1, o: o1 } of starts) {
        for (const { at: row3, o: o3 } of ends) {
          // A forward link in one gap goes down, never back up.
          if (forward && row3 < row1) continue;
          // The lane where the path is as long before it as after, so the label sits at its middle.
          const balanced = (p.c + q.c + Math.sign(q.c - p.c) * (o3 - o1)) / 2;
          const here = lanes(Math.min(row1, row3), Math.max(row1, row3));
          // A labelled link keeps off its ends' columns, where other links leave and enter.
          const near = link.label
            ? [balanced, ...dummies, ...here]
            : [...dummies, balanced, ...here, q.c, p.c];
          for (const c of new Set(far ? outside : near)) {
            if (spent > budget) return undefined;
            const [c0, c3] = [point(p.c, row1), point(q.c, row3)];
            const ends2 = [
              [link.from, c0],
              [c3, link.to],
            ] as const;
            const free = ends2.map(([m, n]) => ({ p: m, q: n, inflate }));
            const path = [link.from, c0, point(c, row1), point(c, row3), c3, link.to];
            const placed = fits(job, path, free, true);
            if (!placed) continue;
            const fixed = [row1, c, row3].map((value, k) => ({
              axis: k === 1 ? across : along,
              value: k === 1 ? value : flip * value,
            }));
            return { placed, fixed };
          }
        }
      }
    }
    return undefined;
  };

  // Tries core's plain path, then routes on the given sides; registers what fits.
  const place = (i: number, link: RouteLink, others: boolean) => {
    // A title is its own element, so core avoids it unless the link ends on its group.
    const own = (o: Placed) =>
      o.kind === 'title'
        ? link.ends.includes(o.owner)
        : o.kind !== 'header' && link.owners.has(o.owner);
    const kept = all.filter((o) => !own(o));
    const inflate = CLEARANCE + link.width / 2;
    const plain = plainPath(link.from, link.to);
    const free = plain.slice(1).map((q, j) => ({ p: plain[j] ?? q, q, inflate }));
    // A labelled link in a fan nests on its own rows, so it leaves the gap's middle to the others.
    const many = (key: string) => (touching.get(key) ?? 0) > 1;
    const fan = link.label && (many(`${link.ends[0]} out`) || many(`${link.ends[1]} in`));
    const job = { i, link, kept };
    let placed = spent > budget || fan ? undefined : fits(job, plain, free, false);
    // Every link leaves past its source's far side and enters before its target's near side, so a
    // back link keeps off the sides its cycle uses; the three other pairs only in the second pass.
    for (const k of placed ? [] : others ? [1, 2, 3] : [0]) {
      if (spent > budget) break;
      const found = route(job, [k & 1 ? -1 : 1, k & 2 ? 1 : -1]);
      if (!found) continue;
      placed = found.placed;
      result[i] = found.fixed;
      break;
    }
    if (!placed && !others) return false;
    // Unplaced links keep core's path; they still take up room.
    const final = placed ?? { ...lay(i, link, plain), free };
    runs.push(...final.mine);
    loose.push(...final.free);
    if (final.label) labels.push({ box: final.label, link: i });
    return true;
  };

  // Forward links first, the widest first so nearer ones nest inside; misfits retry after.
  const order = links
    .map((link, i) => {
      const [p, q] = [ca(link.from), ca(link.to)];
      return { link, i, back: q.a < p.a ? 1 : 0, d: Math.abs(q.c - p.c) };
    })
    .sort((x, y) => x.back - y.back || y.d - x.d || x.i - y.i);
  const later = order.filter(({ i, link }) => !place(i, link, false));
  for (const { i, link } of later) place(i, link, true);
  return result;
}
