import { describe, expect, it } from 'vitest';
import { MermaidError } from './errors';
import { layoutGraph, type Box, type Layout, type LayoutInput } from './layout';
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

/** Groups are runs of node indices, so with `acyclic` every edge also runs forward between groups. */
function randomGraph(seed: number, direction: FlowDirection, acyclic: boolean): LayoutInput {
  const next = random(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const n = int(1, 24);
  const ids = Array.from({ length: n }, (_, i) => `n${i}`);
  const groupOf = new Map<string, string>();
  const groups: { id: string; nodeIds: string[] }[] = [];
  for (let i = 0; i < n;) {
    const len = int(1, 5);
    if (next() < 0.4) {
      const nodeIds = ids.slice(i, i + len);
      groups.push({ id: `g${groups.length}`, nodeIds });
      for (const id of nodeIds) groupOf.set(id, `g${groups.length - 1}`);
    }
    i += len;
  }
  if (next() < 0.2) groups.push({ id: 'empty', nodeIds: [] });
  const edges: Edge[] = [];
  for (let m = int(0, 2 * n); m > 0; m--) {
    let a = int(0, n - 1);
    let b = int(0, n - 1);
    if (acyclic && a > b) [a, b] = [b, a];
    const end = (i: number, other: number) => {
      const id = `n${i}`;
      const group = groupOf.get(id);
      const apart = group !== undefined && group !== groupOf.get(`n${other}`);
      return apart && next() < 0.2 ? group : id;
    };
    const label = next() < 0.3 ? { label: { w: int(10, 80), h: int(10, 30) } } : {};
    edges.push({ from: end(a, b), to: end(b, a), ...label });
  }
  const titles: { w: number; h: number; nodeIds: string[] }[] = [];
  for (let t = int(0, 3); t > 0; t--) {
    const a = int(0, n - 1);
    const nodeIds = ids.slice(a, int(a + 1, n));
    // a title holds whole groups, as an outer subgraph does
    const held = new Set(nodeIds.map((id) => groupOf.get(id)));
    const whole = ids.filter((id) => nodeIds.includes(id) || held.has(groupOf.get(id) ?? '-'));
    titles.push({ w: int(30, 160), h: int(14, 50), nodeIds: whole });
  }
  const nodes = ids
    .map((id) => ({ key: next(), node: { id, w: int(30, 200), h: int(20, 120) } }))
    .sort((a, b) => a.key - b.key)
    .map((n) => n.node);
  return { direction, nodes, edges, groups, titles };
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
  const groupOf = new Map<string, string>();
  for (const g of input.groups) for (const id of g.nodeIds) groupOf.set(id, g.id);
  const solids: { name: string; box: Box; group?: string }[] = [];
  const solid = (id: string) => {
    const box = boxOf(layout, id);
    if (!loops.has(id)) return box;
    return vertical ? { ...box, w: box.w + 60 } : { ...box, h: box.h + 60 };
  };
  for (const node of input.nodes) {
    const box = boxOf(layout, node.id);
    if (box.w !== node.w || box.h !== node.h) found.push(`${node.id} resized`);
    solids.push({ name: node.id, box: solid(node.id), group: groupOf.get(node.id) });
  }
  for (const g of input.groups) {
    solids.push({ name: g.id, box: solid(g.id) });
    for (const id of g.nodeIds) {
      if (!inside(solid(id), boxOf(layout, g.id))) found.push(`${id} outside ${g.id}`);
    }
  }
  layout.titles.forEach((box, i) => solids.push({ name: `title${i}`, box }));
  for (const [i, a] of solids.entries()) {
    for (const b of solids.slice(i + 1)) {
      const nested = a.group === b.name || b.group === a.name;
      if (!nested && overlaps(a.box, b.box)) found.push(`${a.name} overlaps ${b.name}`);
    }
  }
  input.titles.forEach((title, i) => {
    const box = layout.titles[i];
    if (!box || box.w !== title.w || box.h !== title.h) return found.push(`title${i} missing`);
    for (const id of title.nodeIds) {
      if (box.y + box.h > boxOf(layout, id).y) found.push(`title${i} not above ${id}`);
    }
  });
  if (layout.boxes.size !== input.nodes.length + input.groups.length) found.push('extra boxes');
  const all = [...layout.boxes.values(), ...layout.titles];
  if (Math.min(...all.map((b) => b.x)) !== 0) found.push('does not start at x 0');
  if (Math.min(...all.map((b) => b.y)) !== 0) found.push('does not start at y 0');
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
const graph = (direction: FlowDirection, more: Partial<LayoutInput>): LayoutInput => ({
  direction,
  nodes: [],
  edges: [],
  groups: [],
  titles: [],
  ...more,
});
const boxes = (layout: Layout) => Object.fromEntries(layout.boxes);

describe('layoutGraph properties over seeded random graphs', () => {
  it.each(DIRECTIONS)(
    '%s: boxes never overlap and groups hold exactly their nodes',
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
    '%s: a group is a frame with a 24 header and 24 padding that edges can end on',
    (direction, g, b) => {
      const input = graph(direction, {
        nodes: [node('A', 100, 40), node('B', 60, 30)],
        edges: [{ from: 'B', to: 'G' }],
        groups: [{ id: 'G', nodeIds: ['A'] }],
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

  it('TB: a title sits above the frame around its nodes', () => {
    const input = graph('TB', {
      nodes: [node('A')],
      groups: [{ id: 'G', nodeIds: ['A'] }],
      titles: [{ w: 80, h: 20, nodeIds: ['A'] }],
    });
    const layout = layoutGraph(input);
    expect(layout.titles).toEqual([{ x: 0, y: 0, w: 80, h: 20 }]);
    expect(boxOf(layout, 'G')).toEqual({ x: 0, y: 28, w: 148, h: 112 });
  });

  it('LR: a title moves above a node it would cover', () => {
    const input = graph('LR', {
      nodes: [node('A'), node('B'), node('C')],
      edges: [
        { from: 'A', to: 'B' },
        { from: 'A', to: 'C' },
      ],
      titles: [{ w: 50, h: 40, nodeIds: ['C'] }],
    });
    const layout = layoutGraph(input);
    expect(layout.titles).toEqual([{ x: 160, y: 0, w: 50, h: 40 }]);
    expect(boxes(layout)).toEqual({
      A: { x: 0, y: 88, w: 100, h: 40 },
      B: { x: 160, y: 48, w: 100, h: 40 },
      C: { x: 160, y: 128, w: 100, h: 40 },
    });
  });

  it('throws MermaidError past 20,000 dummy nodes', () => {
    const nodes = Array.from({ length: 500 }, (_, i) => node(`n${i}`));
    const chain = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id }));
    const long = Array.from({ length: 41 }, () => ({ from: 'n0', to: 'n499' }));
    expect(() => layoutGraph(graph('TB', { nodes, edges: [...chain, ...long] }))).toThrow(
      MermaidError,
    );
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
