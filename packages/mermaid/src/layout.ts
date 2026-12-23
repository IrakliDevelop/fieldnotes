import { MermaidError } from './errors';
import { MAX_DUMMY_NODES } from './limits';
import type { FlowDirection } from './types';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface LayoutInput {
  direction: FlowDirection;
  nodes: readonly { id: string; w: number; h: number }[];
  /** `from` and `to` name a node or a group. */
  edges: readonly { from: string; to: string; label?: { w: number; h: number } }[];
  groups: readonly { id: string; nodeIds: readonly string[] }[];
  titles: readonly { w: number; h: number; nodeIds: readonly string[] }[];
}

export interface Layout {
  /** Top-left boxes of nodes and group frames. */
  boxes: Map<string, Box>;
  /** One box per input title, in input order. */
  titles: Box[];
  /** Per input edge, the dummy points of a long edge from source to target. */
  bends: Point[][];
}

const RANK_GAP = 60;
const NODE_GAP = 40;
const COMPONENT_GAP = 80;
const LOOP_SPACE = 60;
const SWEEPS = 6;
const PADDING = 24;
const HEADER = 24;
const TITLE_GAP = 8;

/** Sizes and positions along the direction (`a`) and across it (`c`). */
interface AC {
  a: number;
  c: number;
}

interface Link {
  from: number;
  to: number;
  /** Along-size of the label, 0 without one. */
  label: number;
  edge: number;
}

interface Scene {
  items: { id: string; w: number; h: number }[];
  index: Map<string, number>;
  loops: Set<number>;
  links: Link[];
}

interface Arranged {
  boxes: Map<string, Box>;
  w: number;
  h: number;
  bends: Map<number, Point[]>;
}

function get<T>(list: readonly T[], i: number): T {
  const value = list[i];
  if (value === undefined) throw new Error(`Layout index ${i} is out of range.`);
  return value;
}

const vertical = (direction: FlowDirection) => direction === 'TB' || direction === 'BT';

/** Lays out one connected component in (along, cross) coordinates. */
function layer(sizes: readonly AC[], links: readonly Link[], budget: { dummies: number }) {
  const n = sizes.length;
  const out: number[][] = sizes.map(() => []);
  links.forEach((l, i) => get(out, l.from).push(i));
  // Iterative, so a 500-node chain cannot overflow the call stack.
  const state = new Array<number>(n).fill(0);
  const cursor = new Array<number>(n).fill(0);
  const reversed = links.map(() => false);
  for (let root = 0; root < n; root++) {
    if (state[root] !== 0) continue;
    state[root] = 1;
    const stack = [root];
    while (stack.length > 0) {
      const v = get(stack, stack.length - 1);
      const k = get(cursor, v);
      const li = get(out, v)[k];
      if (li === undefined) {
        state[v] = 2;
        stack.pop();
        continue;
      }
      cursor[v] = k + 1;
      const w = get(links, li).to;
      if (state[w] === 1) reversed[li] = true;
      else if (state[w] === 0) {
        state[w] = 1;
        stack.push(w);
      }
    }
  }
  const ends = links.map((l, i) => (reversed[i] ? [l.to, l.from] : [l.from, l.to]));

  const next: number[][] = sizes.map(() => []);
  const indegree = new Array<number>(n).fill(0);
  for (const [u = 0, v = 0] of ends) {
    get(next, u).push(v);
    indegree[v] = get(indegree, v) + 1;
  }
  const rank = new Array<number>(n).fill(0);
  const queue = rank.flatMap((_, v) => (indegree[v] === 0 ? [v] : []));
  for (let q = 0; q < queue.length; q++) {
    const u = get(queue, q);
    for (const v of get(next, u)) {
      rank[v] = Math.max(get(rank, v), get(rank, u) + 1);
      indegree[v] = get(indegree, v) - 1;
      if (indegree[v] === 0) queue.push(v);
    }
  }

  const ranks = Math.max(...rank) + 1;
  const size = [...sizes];
  const vRank = [...rank];
  const up: number[][] = sizes.map(() => []);
  const down: number[][] = sizes.map(() => []);
  const labelGap = new Array<number>(ranks).fill(0);
  const join = (u: number, v: number) => {
    get(down, u).push(v);
    get(up, v).push(u);
  };
  const chains = ends.map(([u = 0, v = 0], i) => {
    const [ru, rv] = [get(rank, u), get(rank, v)];
    if (rv - ru === 1) labelGap[ru] = Math.max(get(labelGap, ru), get(links, i).label);
    budget.dummies += rv - ru - 1;
    if (budget.dummies > MAX_DUMMY_NODES) {
      const message = `The flowchart needs more than ${MAX_DUMMY_NODES} bends to draw its long links; shorten or remove some links.`;
      throw new MermaidError(message, 1, 1, '');
    }
    const chain: number[] = [];
    let prev = u;
    for (let r = ru + 1; r < rv; r++) {
      const d = size.length;
      size.push({ a: 0, c: 0 });
      vRank.push(r);
      up.push([]);
      down.push([]);
      join(prev, d);
      chain.push(d);
      prev = d;
    }
    join(prev, v);
    return reversed[i] ? chain.reverse() : chain;
  });

  const layers: number[][] = labelGap.map(() => []);
  vRank.forEach((r, v) => get(layers, r).push(v));
  const order = new Array<number>(size.length).fill(0);
  for (const l of layers) l.forEach((v, i) => (order[v] = i));
  for (let s = 0; s < SWEEPS; s++) {
    const downward = s % 2 === 0;
    for (let i = 1; i < ranks; i++) {
      const r = downward ? i : ranks - 1 - i;
      const keys = get(layers, r).map((v) => {
        const near = get(downward ? up : down, v);
        const at = get(order, v);
        const sum = near.reduce((t, w) => t + get(order, w), 0);
        return { v, at, bary: near.length === 0 ? at : sum / near.length };
      });
      keys.sort((p, q) => p.bary - q.bary || p.at - q.at);
      layers[r] = keys.map((k, j) => ((order[k.v] = j), k.v));
    }
  }

  const thick = layers.map((l) => l.reduce((t, v) => Math.max(t, get(size, v).a), 0));
  const widths = layers.map(
    (l) => l.reduce((t, v) => t + get(size, v).c, 0) + NODE_GAP * (l.length - 1),
  );
  const width = Math.max(...widths);
  const pos: AC[] = size.map(() => ({ a: 0, c: 0 }));
  let a = 0;
  layers.forEach((l, r) => {
    let c = (width - get(widths, r)) / 2;
    for (const v of l) {
      const s = get(size, v);
      pos[v] = { a: a + (get(thick, r) - s.a) / 2, c };
      c += s.c + NODE_GAP;
    }
    a += get(thick, r) + RANK_GAP + get(labelGap, r);
  });
  return {
    pos: pos.slice(0, n),
    size: { a: a - RANK_GAP, c: width },
    chains: chains.map((chain) => chain.map((d) => get(pos, d))),
  };
}

/** Lays out each component alone, then packs them left to right in rows. */
function arrange(scene: Scene, direction: FlowDirection, budget: { dummies: number }): Arranged {
  const isVertical = vertical(direction);
  const flip = direction === 'BT' || direction === 'RL';
  const parent = scene.items.map((_, i) => i);
  const find = (i: number) => {
    while (get(parent, i) !== i) i = get(parent, i);
    return i;
  };
  for (const l of scene.links) parent[find(l.from)] = find(l.to);
  const members = new Map<number, number[]>();
  scene.items.forEach((_, i) => {
    const list = members.get(find(i));
    if (list) list.push(i);
    else members.set(find(i), [i]);
  });

  const parts = [...members.values()].map((ids) => {
    const local = new Map(ids.map((id, i) => [id, i]));
    const links = scene.links.filter((l) => local.has(l.from));
    const sizes = ids.map((i) => {
      const { w, h } = get(scene.items, i);
      const loop = scene.loops.has(i) ? LOOP_SPACE : 0;
      return isVertical ? { a: h, c: w + loop } : { a: w, c: h + loop };
    });
    const at = (i: number) => local.get(i) ?? 0;
    const placed = layer(
      sizes,
      links.map((l) => ({ ...l, from: at(l.from), to: at(l.to) })),
      budget,
    );
    const toScreen = (p: AC, along: number): Point => {
      const a = flip ? placed.size.a - p.a - along : p.a;
      return isVertical ? { x: p.c, y: a } : { x: a, y: p.c };
    };
    const boxes = ids.map((i, k) => {
      const { id, w, h } = get(scene.items, i);
      return { id, box: { ...toScreen(get(placed.pos, k), isVertical ? h : w), w, h } };
    });
    const bends = links.map((l, k) => ({
      edge: l.edge,
      points: get(placed.chains, k).map((p) => toScreen(p, 0)),
    }));
    const { a, c } = placed.size;
    return { boxes, bends, w: isVertical ? c : a, h: isVertical ? a : c };
  });

  const area = parts.reduce((t, p) => t + (p.w + COMPONENT_GAP) * (p.h + COMPONENT_GAP), 0);
  const rowLimit = Math.max(...parts.map((p) => p.w), 2 * Math.sqrt(area));
  const result: Arranged = { boxes: new Map(), w: 0, h: 0, bends: new Map() };
  let [x, y, rowHeight] = [0, 0, 0];
  for (const part of parts) {
    if (x > 0 && x + part.w > rowLimit) {
      [x, y, rowHeight] = [0, y + rowHeight + COMPONENT_GAP, 0];
    }
    for (const { id, box } of part.boxes)
      result.boxes.set(id, { ...box, x: box.x + x, y: box.y + y });
    for (const { edge, points } of part.bends) {
      result.bends.set(
        edge,
        points.map((p) => ({ x: p.x + x, y: p.y + y })),
      );
    }
    result.w = Math.max(result.w, x + part.w);
    result.h = Math.max(result.h, y + part.h);
    rowHeight = Math.max(rowHeight, part.h);
    x += part.w + COMPONENT_GAP;
  }
  return result;
}

/** Places nodes, group frames and titles as top-left boxes, with the drawing starting at 0,0. */
export function layoutGraph(input: LayoutInput): Layout {
  const { direction } = input;
  const scene = (): Scene => ({ items: [], index: new Map(), loops: new Set(), links: [] });
  const add = (s: Scene, id: string, w: number, h: number) => {
    s.index.set(id, s.items.length);
    s.items.push({ id, w, h });
  };
  const indexOf = (s: Scene, id: string) => {
    const i = s.index.get(id);
    if (i === undefined) throw new Error(`Layout has no node or group "${id}".`);
    return i;
  };
  const link = (s: Scene, from: string, to: string, edge: number) => {
    const [f, t] = [indexOf(s, from), indexOf(s, to)];
    if (f === t) {
      s.loops.add(f);
      return;
    }
    const label = get(input.edges, edge).label;
    s.links.push({
      from: f,
      to: t,
      edge,
      label: !label ? 0 : vertical(direction) ? label.h : label.w,
    });
  };

  const groupOf = new Map<string, string>();
  for (const g of input.groups) for (const id of g.nodeIds) groupOf.set(id, g.id);
  const top = scene();
  const inner = new Map(input.groups.map((g) => [g.id, scene()]));
  for (const { id, w, h } of input.nodes) add(inner.get(groupOf.get(id) ?? '') ?? top, id, w, h);
  const outer: number[] = [];
  input.edges.forEach((e, edge) => {
    const group = inner.get(groupOf.get(e.from) ?? '');
    if (group && groupOf.get(e.from) === groupOf.get(e.to)) link(group, e.from, e.to, edge);
    else outer.push(edge);
  });

  const budget = { dummies: 0 };
  const laid = new Map<string, Arranged>();
  for (const [id, s] of inner) {
    const arranged = arrange(s, direction, budget);
    laid.set(id, arranged);
    add(top, id, arranged.w + 2 * PADDING, arranged.h + 2 * PADDING + HEADER);
  }
  for (const edge of outer) {
    const { from, to } = get(input.edges, edge);
    link(top, groupOf.get(from) ?? from, groupOf.get(to) ?? to, edge);
  }

  const boxes = new Map<string, Box>();
  const bends: Point[][] = input.edges.map(() => []);
  const collect = (arranged: Arranged, dx: number, dy: number) => {
    for (const [id, b] of arranged.boxes) boxes.set(id, { ...b, x: b.x + dx, y: b.y + dy });
    for (const [edge, points] of arranged.bends) {
      bends[edge] = points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    }
  };
  collect(arrange(top, direction, budget), 0, 0);
  for (const [id, arranged] of laid) {
    const frame = boxes.get(id);
    if (frame) collect(arranged, frame.x + PADDING, frame.y + PADDING + HEADER);
  }

  const loops = new Set(input.edges.filter((e) => e.from === e.to).map((e) => e.from));
  const obstacles = [...boxes].map(([id, b]) => {
    if (!loops.has(id)) return b;
    return vertical(direction) ? { ...b, w: b.w + LOOP_SPACE } : { ...b, h: b.h + LOOP_SPACE };
  });
  const titles: Box[] = input.titles.map(() => ({ x: 0, y: 0, w: 0, h: 0 }));
  // Inner titles first, so an outer title steps above them.
  const byNesting = [...input.titles.keys()].sort(
    (i, j) => get(input.titles, i).nodeIds.length - get(input.titles, j).nodeIds.length,
  );
  for (const i of byNesting) {
    const { w, h, nodeIds } = get(input.titles, i);
    const around = nodeIds.flatMap((id) => {
      const box = boxes.get(groupOf.get(id) ?? id);
      return box ? [box] : [];
    });
    const x = around.length ? Math.min(...around.map((b) => b.x)) : 0;
    const roof = around.length ? Math.min(...around.map((b) => b.y)) : 0;
    const title = { x, y: roof - TITLE_GAP - h, w, h };
    for (let hit = obstacles.find((o) => overlaps(o, title)); hit;) {
      title.y = hit.y - TITLE_GAP - h;
      hit = obstacles.find((o) => overlaps(o, title));
    }
    obstacles.push(title);
    titles[i] = title;
  }

  // Dummies can lead a rank and titles can rise above it; only boxes count as the drawing.
  const all = [...boxes.values(), ...titles];
  const [dx, dy] = [Math.min(...all.map((b) => b.x)), Math.min(...all.map((b) => b.y))];
  if (all.length === 0 || (dx === 0 && dy === 0)) return { boxes, titles, bends };
  const move = <T extends Point>(p: T): T => ({ ...p, x: p.x - dx, y: p.y - dy });
  return {
    boxes: new Map([...boxes].map(([id, b]) => [id, move(b)])),
    titles: titles.map(move),
    bends: bends.map((points) => points.map(move)),
  };
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
