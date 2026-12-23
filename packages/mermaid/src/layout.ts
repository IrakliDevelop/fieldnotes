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

export interface Size {
  w: number;
  h: number;
}

/** A subgraph, laid out first and placed as one box in its parent; `nodeIds` are its direct nodes. */
export interface Cluster {
  id: string;
  parentId?: string;
  nodeIds: readonly string[];
  header: Size;
  padding: number;
}

export interface LayoutInput {
  direction: FlowDirection;
  nodes: readonly ({ id: string } & Size)[];
  /** `from` and `to` name a node or a cluster; `line` is where the edge was written. */
  edges: readonly { from: string; to: string; line: number; label?: Size }[];
  clusters: readonly Cluster[];
}

export interface Layout {
  /** Top-left boxes of nodes and clusters. */
  boxes: Map<string, Box>;
  /** Per input edge, the centres of its dummy nodes from source to target. */
  bends: Point[][];
}

const RANK_GAP = 60;
const NODE_GAP = 40;
const COMPONENT_GAP = 80;
const LOOP_SPACE = 60;
const SWEEPS = 6;
const ROW_ROOM = 12;
const MAX_EXTRA_ROWS = 10;

/** Sizes and positions along the direction (`a`) and across it (`c`). */
interface AC {
  a: number;
  c: number;
}

interface Link {
  from: number;
  to: number;
  edge: number;
  line: number;
  label?: AC;
}

/** The inside of one cluster, or the whole drawing. */
interface Scene {
  items: ({ id: string } & Size)[];
  edges: { from: string; to: string; edge: number }[];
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
  const labelled = new Array<number>(ranks).fill(0);
  const join = (u: number, v: number) => {
    get(down, u).push(v);
    get(up, v).push(u);
  };
  const chains = ends.map(([u = 0, v = 0], i) => {
    const { label, line } = get(links, i);
    const [ru, rv] = [get(rank, u), get(rank, v)];
    if (rv - ru === 1 && label) labelGap[ru] = Math.max(get(labelGap, ru), label.a);
    if (label) {
      labelled[ru] = get(labelled, ru) + 1;
      if (rv - 1 > ru) labelled[rv - 1] = get(labelled, rv - 1) + 1;
    }
    budget.dummies += rv - ru - 1;
    if (budget.dummies > MAX_DUMMY_NODES) {
      const message = `The flowchart needs more than ${MAX_DUMMY_NODES} bends to draw its long links; shorten or remove some links.`;
      throw new MermaidError(message, line, 1, '');
    }
    const middle = ru + Math.floor((rv - ru) / 2);
    const chain: number[] = [];
    let prev = u;
    for (let r = ru + 1; r < rv; r++) {
      const d = size.length;
      size.push(label && r === middle ? label : { a: 0, c: 0 });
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
    // Each labelled link after the first that leaves or enters a gap gets its own row there.
    const rows = Math.min(MAX_EXTRA_ROWS, Math.max(0, get(labelled, r) - 1));
    a += get(thick, r) + RANK_GAP + get(labelGap, r) + ROW_ROOM * rows;
  });
  return {
    pos: pos.slice(0, n),
    size: { a: a - RANK_GAP, c: width },
    chains: chains.map((chain) =>
      chain.map((d) => {
        const [p, s] = [get(pos, d), get(size, d)];
        return { a: p.a + s.a / 2, c: p.c + s.c / 2 };
      }),
    ),
  };
}

/** Lays out each component alone, then packs them left to right in rows. */
function arrange(scene: Scene, input: LayoutInput, budget: { dummies: number }): Arranged {
  const { direction } = input;
  const isVertical = vertical(direction);
  const flip = direction === 'BT' || direction === 'RL';
  const index = new Map(scene.items.map((item, i) => [item.id, i]));
  const indexOf = (id: string) => {
    const i = index.get(id);
    if (i === undefined) throw new Error(`Layout has no node or cluster "${id}".`);
    return i;
  };
  const loops = new Set<number>();
  const links: Link[] = [];
  for (const { from, to, edge } of scene.edges) {
    const [f, t] = [indexOf(from), indexOf(to)];
    const { line, label } = get(input.edges, edge);
    if (f === t) loops.add(f);
    else {
      const along = label && (isVertical ? { a: label.h, c: label.w } : { a: label.w, c: label.h });
      links.push({ from: f, to: t, edge, line, ...(along ? { label: along } : {}) });
    }
  }
  const parent = scene.items.map((_, i) => i);
  const find = (i: number) => {
    while (get(parent, i) !== i) i = get(parent, i);
    return i;
  };
  for (const l of links) parent[find(l.from)] = find(l.to);
  const members = new Map<number, number[]>();
  scene.items.forEach((_, i) => {
    const list = members.get(find(i));
    if (list) list.push(i);
    else members.set(find(i), [i]);
  });

  const parts = [...members.values()].map((ids) => {
    const local = new Map(ids.map((id, i) => [id, i]));
    const own = links.filter((l) => local.has(l.from));
    const sizes = ids.map((i) => {
      const { w, h } = get(scene.items, i);
      const loop = loops.has(i) ? LOOP_SPACE : 0;
      return isVertical ? { a: h, c: w + loop } : { a: w, c: h + loop };
    });
    const at = (i: number) => local.get(i) ?? 0;
    const placed = layer(
      sizes,
      own.map((l) => ({ ...l, from: at(l.from), to: at(l.to) })),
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
    const bends = own.map((l, k) => ({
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

/** Places nodes and clusters as top-left boxes, with the drawing starting at 0,0. */
export function layoutGraph(input: LayoutInput): Layout {
  const { nodes, edges, clusters } = input;
  const sized = (...values: number[]) => values.every((v) => Number.isFinite(v) && v >= 0);
  const ids = new Set<string>();
  const unique = (id: string, ...size: number[]) => {
    if (!sized(...size)) throw new Error(`"${id}" has a size that is negative or not finite.`);
    if (ids.has(id)) throw new Error(`"${id}" is used by two nodes or clusters.`);
    ids.add(id);
  };
  for (const { id, w, h } of nodes) unique(id, w, h);
  const parentOf = new Map<string, string>();
  const kids = new Map<string | undefined, Cluster[]>();
  for (const c of clusters) {
    unique(c.id, c.header.w, c.header.h, c.padding);
    if (c.parentId !== undefined) parentOf.set(c.id, c.parentId);
    kids.set(c.parentId, [...(kids.get(c.parentId) ?? []), c]);
    for (const id of c.nodeIds) {
      if (parentOf.has(id)) throw new Error(`Node "${id}" is in two clusters.`);
      parentOf.set(id, c.id);
    }
  }
  for (const { line, label } of edges) {
    if (label && !sized(label.w, label.h)) {
      throw new Error(`The label of the edge on line ${line} has a negative or infinite size.`);
    }
  }

  const scenes = new Map<string | undefined, Scene>(
    [undefined, ...clusters.map((c) => c.id)].map((id) => [id, { items: [], edges: [] }]),
  );
  const sceneOf = (id: string | undefined) => {
    const scene = scenes.get(id);
    if (!scene) throw new Error(`Layout has no cluster "${id}".`);
    return scene;
  };
  // Each scene around `id`, innermost first, with the item that stands for `id` in it.
  const around = (id: string) => {
    const out: [string | undefined, string][] = [];
    for (let item: string | undefined = id; item !== undefined; item = parentOf.get(item)) {
      if (out.length > clusters.length) throw new Error(`Clusters around "${id}" form a cycle.`);
      out.push([parentOf.get(item), item]);
    }
    return out;
  };
  for (const c of clusters) {
    if (c.parentId !== undefined) sceneOf(c.parentId);
    around(c.id);
  }
  for (const { id, w, h } of nodes) sceneOf(parentOf.get(id)).items.push({ id, w, h });
  edges.forEach((e, edge) => {
    const to = around(e.to);
    for (const [scene, from] of around(e.from)) {
      const match = to.find(([s]) => s === scene);
      if (match) return sceneOf(scene).edges.push({ from, to: match[1], edge });
    }
  });

  const budget = { dummies: 0 };
  const laid = new Map<string | undefined, Arranged>();
  const build = (id: string | undefined) => {
    const scene = sceneOf(id);
    for (const c of kids.get(id) ?? []) {
      const inner = build(c.id);
      const w = Math.max(inner.w, c.header.w) + 2 * c.padding;
      scene.items.push({ id: c.id, w, h: inner.h + c.header.h + 2 * c.padding });
    }
    const arranged = arrange(scene, input, budget);
    laid.set(id, arranged);
    return arranged;
  };
  build(undefined);

  const boxes = new Map<string, Box>();
  const bends: Point[][] = edges.map(() => []);
  const place = (id: string | undefined, dx: number, dy: number) => {
    const arranged = laid.get(id);
    if (!arranged) return;
    for (const [item, b] of arranged.boxes) boxes.set(item, { ...b, x: b.x + dx, y: b.y + dy });
    for (const [edge, points] of arranged.bends) {
      bends[edge] = points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    }
    for (const c of kids.get(id) ?? []) {
      const [box, inner] = [boxes.get(c.id), laid.get(c.id)];
      if (box && inner) place(c.id, box.x + (box.w - inner.w) / 2, box.y + c.header.h + c.padding);
    }
  };
  place(undefined, 0, 0);

  // A dummy can lead the widest rank; only boxes count as the drawing.
  const all = [...boxes.values()];
  const [dx, dy] = [Math.min(...all.map((b) => b.x)), Math.min(...all.map((b) => b.y))];
  if (all.length === 0 || (dx === 0 && dy === 0)) return { boxes, bends };
  const move = <T extends Point>(p: T): T => ({ ...p, x: p.x - dx, y: p.y - dy });
  return {
    boxes: new Map([...boxes].map(([id, b]) => [id, move(b)])),
    bends: bends.map((points) => points.map(move)),
  };
}
