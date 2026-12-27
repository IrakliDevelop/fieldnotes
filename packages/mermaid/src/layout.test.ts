import { describe, expect, it } from 'vitest';
import { MermaidError } from './errors';
import { layoutGraph, type Box, type Cluster, type Layout, type LayoutInput } from './layout';
import type { FlowDirection } from './types';

const DIRECTIONS: FlowDirection[] = ['TB', 'BT', 'LR', 'RL'];
const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

// mulberry32, so every run sees the same graphs
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Edge = LayoutInput['edges'][number];

/**
 * Clusters cover runs of node indices, nested up to depth 3, so with `acyclic` every edge also
 * runs forward between clusters at every level.
 */
function randomGraph(seed: number, direction: FlowDirection, acyclic: boolean): LayoutInput {
  const next = random(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const n = int(1, 24);
  const ids = Array.from({ length: n }, (_, i) => `n${i}`);
  const clusters: (Cluster & { nodeIds: string[] })[] = [];
  const range = new Map<string, [number, number]>();
  const cluster = (parentId: string | undefined, lo: number, hi: number) => {
    const c = {
      id: `c${clusters.length}`,
      ...(parentId === undefined ? {} : { parentId }),
      nodeIds: [] as string[],
      header: { w: int(0, 300), h: int(14, 40) },
      padding: int(0, 30),
    };
    clusters.push(c);
    range.set(c.id, [lo, hi]);
    return c;
  };
  const fill = (lo: number, hi: number, parentId: string | undefined, depth: number): string[] => {
    const direct: string[] = [];
    for (let i = lo; i < hi;) {
      const len = int(1, Math.min(hi - i, 6));
      if (depth < 3 && next() < 0.35) {
        const c = cluster(parentId, i, i + len);
        c.nodeIds = fill(i, i + len, c.id, depth + 1);
      } else direct.push(...ids.slice(i, i + len));
      i += len;
    }
    if (next() < 0.1) cluster(parentId, -1, -1);
    return direct;
  };
  fill(0, n, undefined, 0);
  const edges: Edge[] = [];
  for (let m = int(0, 2 * n); m > 0; m--) {
    let a = int(0, n - 1);
    let b = int(0, n - 1);
    if (acyclic && a > b) [a, b] = [b, a];
    // an edge may end on any cluster around its node that does not hold the other end
    const end = (i: number, other: number) => {
      const around = [...range].filter(
        ([, [lo, hi]]) => lo <= i && i < hi && !(lo <= other && other < hi),
      );
      const pick = around[int(0, around.length)];
      return pick && next() < 0.5 ? pick[0] : `n${i}`;
    };
    const label = next() < 0.3 ? { label: { w: int(40, 200), h: int(20, 90) } } : {};
    edges.push({ from: end(a, b), to: end(b, a), line: edges.length + 2, ...label });
  }
  const shuffle = <T>(list: T[]) =>
    list
      .map((item) => ({ key: next(), item }))
      .sort((p, q) => p.key - q.key)
      .map((p) => p.item);
  const nodes = shuffle(ids.map((id) => ({ id, w: int(30, 200), h: int(20, 120) })));
  return { direction, nodes, edges, clusters: shuffle(clusters) };
}

function boxOf(layout: Layout, id: string): Box {
  const box = layout.boxes.get(id);
  if (!box) throw new Error(`no box for ${id}`);
  return box;
}

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const inside = (a: Box, b: Box) =>
  a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

/** Whether `b` starts strictly after `a` ends along the direction. */
function ahead(direction: FlowDirection, a: Box, b: Box): boolean {
  if (direction === 'TB') return b.y > a.y + a.h;
  if (direction === 'BT') return b.y + b.h < a.y;
  if (direction === 'LR') return b.x > a.x + a.w;
  return b.x + b.w < a.x;
}

/** Breaks of the rules every layout keeps, as readable strings. */
function violations(input: LayoutInput, layout: Layout): string[] {
  const found: string[] = [];
  const vertical = input.direction === 'TB' || input.direction === 'BT';
  const loops = new Set(input.edges.filter((e) => e.from === e.to).map((e) => e.from));
  const parentOf = new Map<string, string>();
  for (const c of input.clusters) {
    if (c.parentId !== undefined) parentOf.set(c.id, c.parentId);
    for (const id of c.nodeIds) parentOf.set(id, c.id);
  }
  const holds = (outer: string, id: string) => {
    for (let p = parentOf.get(id); p !== undefined; p = parentOf.get(p))
      if (p === outer) return true;
    return false;
  };
  const solid = (id: string) => {
    const box = boxOf(layout, id);
    if (!loops.has(id)) return box;
    return vertical ? { ...box, w: box.w + 60 } : { ...box, h: box.h + 60 };
  };
  for (const node of input.nodes) {
    const box = boxOf(layout, node.id);
    if (box.w !== node.w || box.h !== node.h) found.push(`${node.id} resized`);
  }
  const ids = [...input.nodes.map((n) => n.id), ...input.clusters.map((c) => c.id)];
  for (const [i, a] of ids.entries()) {
    for (const b of ids.slice(i + 1)) {
      const nested = holds(a, b) || holds(b, a);
      if (!nested && overlaps(solid(a), solid(b))) found.push(`${a} overlaps ${b}`);
    }
  }
  for (const c of input.clusters) {
    const box = boxOf(layout, c.id);
    if (box.w < c.header.w + 2 * c.padding) found.push(`${c.id} narrower than its header`);
    const header = { ...box, h: c.header.h };
    for (const id of ids.filter((id) => holds(c.id, id))) {
      if (!inside(solid(id), box)) found.push(`${id} outside ${c.id}`);
      if (overlaps(solid(id), header)) found.push(`${id} in the header of ${c.id}`);
    }
  }
  const nodeBoxes = input.nodes.map((n) => boxOf(layout, n.id));
  input.edges.forEach((e, i) => {
    const points = layout.bends[i] ?? [];
    for (const p of points) {
      const inNode = nodeBoxes.some(
        (b) => b.x < p.x && p.x < b.x + b.w && b.y < p.y && p.y < b.y + b.h,
      );
      if (inNode) found.push(`a dummy of edge ${i} is inside a node`);
    }
    const label = e.label;
    if (!label || points.length === 0) return;
    const free = points.some((p) => {
      const box = { x: p.x - label.w / 2, y: p.y - label.h / 2, ...label };
      return !nodeBoxes.some((b) => overlaps(b, box));
    });
    if (!free) found.push(`the label of edge ${i} has no free box`);
  });
  if (layout.boxes.size !== ids.length) found.push('extra boxes');
  const all = [...layout.boxes.values()];
  if (all.length && Math.min(...all.map((b) => b.x)) !== 0) found.push('does not start at x 0');
  if (all.length && Math.min(...all.map((b) => b.y)) !== 0) found.push('does not start at y 0');
  return found;
}

/** Breaks of the forward rule, for graphs without cycles. */
function backwards(input: LayoutInput, layout: Layout): string[] {
  const found: string[] = [];
  input.edges.forEach((e, i) => {
    if (e.from === e.to) return;
    const points = (layout.bends[i] ?? []).map((p) => ({ ...p, w: 0, h: 0 }));
    const path = [boxOf(layout, e.from), ...points, boxOf(layout, e.to)];
    for (let k = 1; k < path.length; k++) {
      const [a, b] = [path[k - 1], path[k]];
      if (a && b && !ahead(input.direction, a, b)) found.push(`${e.from}->${e.to} step ${k}`);
    }
  });
  return found;
}

const node = (id: string, w = 100, h = 40) => ({ id, w, h });
const FRAME = { header: { w: 0, h: 24 }, padding: 24 };
type Draft = Omit<Partial<LayoutInput>, 'edges'> & { edges?: Omit<Edge, 'line'>[] };
const graph = (direction: FlowDirection, more: Draft): LayoutInput => ({
  direction,
  nodes: [],
  clusters: [],
  ...more,
  edges: (more.edges ?? []).map((e) => ({ line: 1, ...e })),
});
const boxes = (layout: Layout) => Object.fromEntries(layout.boxes);

describe('layoutGraph properties over seeded random graphs', () => {
  it.each(DIRECTIONS)(
    '%s: boxes never overlap, clusters hold exactly their members, labels and dummies stay clear',
    (direction) => {
      for (const seed of SEEDS) {
        const input = randomGraph(seed, direction, false);
        expect(violations(input, layoutGraph(input)), `seed ${seed}`).toEqual([]);
      }
    },
  );

  it.each(DIRECTIONS)('%s: without cycles every edge and dummy chain runs forward', (direction) => {
    for (const seed of SEEDS) {
      const input = randomGraph(seed, direction, true);
      const layout = layoutGraph(input);
      expect(violations(input, layout), `seed ${seed}`).toEqual([]);
      expect(backwards(input, layout), `seed ${seed}`).toEqual([]);
    }
  });
});

describe('layoutGraph named cases', () => {
  it.each(DIRECTIONS)('%s: one node sits at the origin', (direction) => {
    const layout = layoutGraph(graph(direction, { nodes: [node('A', 100, 40)] }));
    expect(boxes(layout)).toEqual({ A: { x: 0, y: 0, w: 100, h: 40 } });
  });

  it.each([
    ['TB', { x: 0, y: 0 }, { x: 20, y: 100 }],
    ['BT', { x: 0, y: 90 }, { x: 20, y: 0 }],
    ['LR', { x: 0, y: 0 }, { x: 160, y: 5 }],
    ['RL', { x: 120, y: 0 }, { x: 0, y: 5 }],
  ] as const)(
    '%s: an edge puts its target one rank gap ahead, sizes unswapped',
    (direction, a, b) => {
      const input = graph(direction, {
        nodes: [node('A', 100, 40), node('B', 60, 30)],
        edges: [{ from: 'A', to: 'B' }],
      });
      expect(boxes(layoutGraph(input))).toEqual({
        A: { ...a, w: 100, h: 40 },
        B: { ...b, w: 60, h: 30 },
      });
    },
  );

  it.each([
    ['TB', 'y', 120],
    ['LR', 'x', 210],
  ] as const)('%s: a labelled edge widens the rank gap by its label', (direction, axis, at) => {
    const input = graph(direction, {
      nodes: [node('A', 100, 40), node('B', 100, 40)],
      edges: [{ from: 'A', to: 'B', label: { w: 50, h: 20 } }],
    });
    expect(boxOf(layoutGraph(input), 'B')[axis]).toBe(at);
  });

  it.each([
    [1, 120],
    [3, 144],
    [12, 240],
  ])(
    'TB: %i labelled edges from one node widen the gap 12 px for each after the first, up to 10',
    (n, at) => {
      const targets = Array.from({ length: n }, (_, k) => `B${k}`);
      const input = graph('TB', {
        nodes: [node('A', 100, 40), ...targets.map((id) => node(id, 100, 40))],
        edges: targets.map((to) => ({ from: 'A', to, label: { w: 50, h: 20 } })),
      });
      expect(boxOf(layoutGraph(input), 'B0').y).toBe(at);
    },
  );

  it('TB: a cycle still gets one rank per node', () => {
    const input = graph('TB', {
      nodes: [node('A'), node('B'), node('C')],
      edges: [
        { from: 'A', to: 'B' },
        { from: 'B', to: 'C' },
        { from: 'C', to: 'A' },
      ],
    });
    const layout = layoutGraph(input);
    expect(boxes(layout)).toEqual({
      A: { x: 20, y: 0, w: 100, h: 40 },
      B: { x: 0, y: 100, w: 100, h: 40 },
      C: { x: 20, y: 200, w: 100, h: 40 },
    });
    expect(layout.bends).toEqual([[], [], [{ x: 140, y: 120 }]]);
  });

  it('TB: the bends of a reversed edge run from its source to its target', () => {
    const input = graph('TB', {
      nodes: [node('A'), node('B'), node('C'), node('D')],
      edges: [
        { from: 'A', to: 'B' },
        { from: 'B', to: 'C' },
        { from: 'C', to: 'D' },
        { from: 'D', to: 'A' },
      ],
    });
    expect(layoutGraph(input).bends[3]?.map((p) => p.y)).toEqual([220, 120]);
  });

  it('TB: disconnected parts sit side by side, 80 apart, top-aligned', () => {
    const input = graph('TB', { nodes: [node('A', 100, 40), node('B', 60, 30)] });
    expect(boxes(layoutGraph(input))).toEqual({
      A: { x: 0, y: 0, w: 100, h: 40 },
      B: { x: 180, y: 0, w: 60, h: 30 },
    });
  });

  it('TB: many parts wrap into rows', () => {
    const nodes = Array.from({ length: 16 }, (_, i) => node(`n${i}`, 20, 20));
    const layout = layoutGraph(graph('TB', { nodes }));
    nodes.forEach(({ id }, i) => {
      expect(boxOf(layout, id)).toEqual({
        x: (i % 8) * 100,
        y: Math.floor(i / 8) * 100,
        w: 20,
        h: 20,
      });
    });
  });

  it.each([
    ['TB', { A: { x: 100, y: 0 }, B: { x: 0, y: 100 }, C: { x: 200, y: 100 } }],
    ['LR', { A: { x: 0, y: 70 }, B: { x: 160, y: 0 }, C: { x: 160, y: 140 } }],
  ] as const)('%s: a self-loop reserves 60 beside its node', (direction, at) => {
    const input = graph(direction, {
      nodes: [node('A'), node('B'), node('C')],
      edges: [
        { from: 'A', to: 'B' },
        { from: 'A', to: 'C' },
        { from: 'B', to: 'B' },
      ],
    });
    const layout = layoutGraph(input);
    for (const [id, p] of Object.entries(at))
      expect(boxOf(layout, id)).toEqual({ ...p, w: 100, h: 40 });
  });

  it.each([
    ['TB', { x: 0, y: 90 }, { x: 44, y: 0 }],
    ['BT', { x: 0, y: 0 }, { x: 44, y: 172 }],
    ['LR', { x: 120, y: 0 }, { x: 0, y: 41 }],
    ['RL', { x: 0, y: 0 }, { x: 208, y: 41 }],
  ] as const)(
    '%s: a frame cluster has a 24 header and 24 padding, and edges can end on it',
    (direction, g, b) => {
      const input = graph(direction, {
        nodes: [node('A', 100, 40), node('B', 60, 30)],
        edges: [{ from: 'B', to: 'G' }],
        clusters: [{ id: 'G', nodeIds: ['A'], ...FRAME }],
      });
      expect(boxes(layoutGraph(input))).toEqual({
        B: { ...b, w: 60, h: 30 },
        G: { ...g, w: 148, h: 112 },
        A: { x: g.x + 24, y: g.y + 48, w: 100, h: 40 },
      });
    },
  );

  it('TB: an obvious crossing is untangled', () => {
    const input = graph('TB', {
      nodes: [node('A'), node('B'), node('C'), node('D')],
      edges: [
        { from: 'A', to: 'C' },
        { from: 'A', to: 'D' },
        { from: 'B', to: 'C' },
      ],
    });
    expect(boxes(layoutGraph(input))).toEqual({
      A: { x: 0, y: 0, w: 100, h: 40 },
      B: { x: 140, y: 0, w: 100, h: 40 },
      C: { x: 140, y: 100, w: 100, h: 40 },
      D: { x: 0, y: 100, w: 100, h: 40 },
    });
  });

  it('TB: a cluster is at least as wide as its header plus padding, content centred', () => {
    const input = graph('TB', {
      nodes: [node('A')],
      clusters: [{ id: 'C', nodeIds: ['A'], header: { w: 200, h: 20 }, padding: 10 }],
    });
    expect(boxes(layoutGraph(input))).toEqual({
      C: { x: 0, y: 0, w: 220, h: 80 },
      A: { x: 60, y: 30, w: 100, h: 40 },
    });
  });

  it('TB: a nested cluster is laid out first and stands as one box in its parent', () => {
    const input = graph('TB', {
      nodes: [node('A', 100, 40), node('B', 60, 30)],
      edges: [{ from: 'B', to: 'A' }],
      clusters: [
        { id: 'G', parentId: 'O', nodeIds: ['A'], ...FRAME },
        { id: 'O', nodeIds: ['B'], header: { w: 50, h: 20 }, padding: 10 },
      ],
    });
    expect(boxes(layoutGraph(input))).toEqual({
      O: { x: 0, y: 0, w: 168, h: 242 },
      B: { x: 54, y: 30, w: 60, h: 30 },
      G: { x: 10, y: 120, w: 148, h: 112 },
      A: { x: 34, y: 168, w: 100, h: 40 },
    });
  });

  it('TB: a labelled edge over two ranks reserves its label at its middle dummy', () => {
    const input = graph('TB', {
      nodes: [node('A'), node('B'), node('C')],
      edges: [
        { from: 'A', to: 'B' },
        { from: 'B', to: 'C' },
        { from: 'A', to: 'C', label: { w: 50, h: 20 } },
      ],
    });
    const layout = layoutGraph(input);
    expect(layout.bends[2]).toEqual([{ x: 165, y: 120 }]);
    expect(boxes(layout)).toEqual({
      A: { x: 45, y: 0, w: 100, h: 40 },
      B: { x: 0, y: 100, w: 100, h: 40 },
      C: { x: 45, y: 200, w: 100, h: 40 },
    });
  });

  const chainOf500 = () => {
    const nodes = Array.from({ length: 500 }, (_, i) => node(`n${i}`));
    const chain = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id }));
    // 40 edges over 498 dummies each: 19,920
    const long = Array.from({ length: 40 }, () => ({ from: 'n0', to: 'n499' }));
    return { nodes, edges: [...chain, ...long] };
  };

  it('accepts exactly 20,000 dummy nodes', () => {
    const { nodes, edges } = chainOf500();
    const input = graph('TB', { nodes, edges: [...edges, { from: 'n0', to: 'n81' }] });
    expect(layoutGraph(input).bends.flat()).toHaveLength(20_000);
  });

  it('throws MermaidError at the line of the edge that passes 20,000 dummy nodes', () => {
    const { nodes, edges } = chainOf500();
    const input = graph('TB', { nodes, edges });
    const last = { from: 'n0', to: 'n82', line: 777 };
    const error = (() => {
      try {
        layoutGraph({ ...input, edges: [...input.edges, last] });
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(MermaidError);
    expect(error).toMatchObject({ line: 777 });
  });

  it.each<[string, Draft]>([
    ['a NaN node width', { nodes: [node('A', Number.NaN)] }],
    ['a negative node height', { nodes: [node('A', 10, -1)] }],
    [
      'an infinite label',
      {
        nodes: [node('A'), node('B')],
        edges: [{ from: 'A', to: 'B', label: { w: Infinity, h: 1 } }],
      },
    ],
    [
      'a negative header',
      { clusters: [{ id: 'C', nodeIds: [], header: { w: -1, h: 0 }, padding: 0 }] },
    ],
    [
      'a NaN padding',
      { clusters: [{ id: 'C', nodeIds: [], header: { w: 0, h: 0 }, padding: Number.NaN }] },
    ],
    ['two nodes with one id', { nodes: [node('A'), node('A')] }],
    [
      'a node and a cluster with one id',
      { nodes: [node('A')], clusters: [{ id: 'A', nodeIds: [], ...FRAME }] },
    ],
    [
      'two clusters with one id',
      {
        clusters: [
          { id: 'C', nodeIds: [], ...FRAME },
          { id: 'C', nodeIds: [], ...FRAME },
        ],
      },
    ],
    [
      'a node in two clusters',
      {
        nodes: [node('A')],
        clusters: [
          { id: 'C', nodeIds: ['A'], ...FRAME },
          { id: 'D', nodeIds: ['A'], ...FRAME },
        ],
      },
    ],
  ])('throws a plain Error for %s', (_, more) => {
    const input = graph('TB', more);
    expect(() => layoutGraph(input)).toThrow(Error);
    expect(() => layoutGraph(input)).not.toThrow(MermaidError);
  });

  it.each([
    [
      '500-node chain',
      () => {
        const nodes = Array.from({ length: 500 }, (_, i) => node(`n${i}`));
        return { nodes, edges: nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id })) };
      },
    ],
    [
      '500-node star',
      () => {
        const nodes = Array.from({ length: 500 }, (_, i) => node(`n${i}`));
        return { nodes, edges: nodes.slice(1).map((n) => ({ from: 'n0', to: n.id })) };
      },
    ],
    [
      'dense 40x40 bipartite graph',
      () => {
        const left = Array.from({ length: 40 }, (_, i) => node(`l${i}`));
        const right = Array.from({ length: 40 }, (_, i) => node(`r${i}`));
        const edges = left.flatMap((l) => right.map((r) => ({ from: l.id, to: r.id })));
        return { nodes: [...left, ...right], edges };
      },
    ],
  ])('lays out a %s in under 1 s', (_, build) => {
    const input = graph('TB', build());
    const start = performance.now();
    const layout = layoutGraph(input);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(backwards(input, layout)).toEqual([]);
  });
});
