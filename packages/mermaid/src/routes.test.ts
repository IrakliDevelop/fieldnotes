// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ElementStore,
  SelectTool,
  Viewport,
  buildElements,
  exportSvg,
  setTextMeasurer,
} from '@fieldnotes/core';
import type { ArrowElement, CanvasElement, ElementSkeleton } from '@fieldnotes/core';
import { crosses, curveLabel, labelAt, plainPath, trim } from './core-arrows';
import type { EndBox } from './core-arrows';
import { importMermaid, parseMermaid } from './import';
import { routeLinks } from './routes';
import type { RouteLink } from './routes';
import type { FlowDirection } from './types';

beforeAll(() => setTextMeasurer((text) => text.length * 8));
afterAll(() => setTextMeasurer(null));

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Pt {
  x: number;
  y: number;
}

const DIRECTIONS: FlowDirection[] = ['TB', 'BT', 'LR', 'RL'];

function rectOf(el: CanvasElement): Rect | undefined {
  if (el.type === 'arrow' || el.type === 'stroke' || !('size' in el) || !el.size) return undefined;
  return { x: el.position.x, y: el.position.y, w: el.size.w, h: el.size.h };
}

// Strict: touching a border is not an overlap.
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

/** A straight part inside or on the border of a box for more than 2 px. */
function touches(p: Pt, q: Pt, b: Rect): boolean {
  if (Math.abs(p.y - q.y) < 0.01) {
    const run = Math.min(Math.max(p.x, q.x), b.x + b.w) - Math.max(Math.min(p.x, q.x), b.x);
    return p.y >= b.y - 0.01 && p.y <= b.y + b.h + 0.01 && run > 2;
  }
  const run = Math.min(Math.max(p.y, q.y), b.y + b.h) - Math.max(Math.min(p.y, q.y), b.y);
  return p.x >= b.x - 0.01 && p.x <= b.x + b.w + 0.01 && run > 2;
}

/** A straight part through the inside of a box. */
const inside = (p: Pt, q: Pt, b: Rect) =>
  Math.abs(p.y - q.y) < 0.01
    ? p.y > b.y &&
      p.y < b.y + b.h &&
      Math.min(Math.max(p.x, q.x), b.x + b.w) > Math.max(Math.min(p.x, q.x), b.x)
    : p.x > b.x &&
      p.x < b.x + b.w &&
      Math.min(Math.max(p.y, q.y), b.y + b.h) > Math.max(Math.min(p.y, q.y), b.y);

const parts = (route: readonly Pt[]) =>
  route.slice(1).map((q, i) => ({
    p: route[i] ?? q,
    q,
    first: i === 0,
    last: i === route.length - 2,
  }));

/** Length two parallel parts run on top of each other, within 1 px. */
function onTop(a: { p: Pt; q: Pt }, b: { p: Pt; q: Pt }): number {
  const flat = (s: { p: Pt; q: Pt }) => Math.abs(s.p.y - s.q.y) < 0.01;
  if (flat(a) !== flat(b)) return 0;
  const [u, v] = flat(a) ? (['y', 'x'] as const) : (['x', 'y'] as const);
  if (Math.abs(a.p[u] - b.p[u]) > 1) return 0;
  const lo = Math.max(Math.min(a.p[v], a.q[v]), Math.min(b.p[v], b.q[v]));
  return Math.min(Math.max(a.p[v], a.q[v]), Math.max(b.p[v], b.q[v])) - lo;
}

function distanceToPath(p: Pt, points: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
  }
  return best;
}

interface Link {
  arrow: ArrowElement;
  route: Pt[];
  routed: boolean;
  label?: Rect;
  crossesNode: boolean;
  labelOnNode: boolean;
  labelOffLine: boolean;
}

/** The polyline core draws for each arrow, read from its SVG export, in paint order. */
async function drawnPaths(elements: CanvasElement[]): Promise<Pt[][]> {
  const store = new ElementStore();
  for (const el of elements) store.add(el);
  const svg = new DOMParser().parseFromString(await exportSvg(store), 'image/svg+xml');
  return [...svg.querySelectorAll('path[stroke-linecap="round"]')].map((path) =>
    (path.getAttribute('d') ?? '')
      .split(/[ML]/)
      .filter((part) => part.trim() !== '')
      .map((part) => {
        const [x = NaN, y = NaN] = part.trim().split(' ').map(Number);
        return { x, y };
      }),
  );
}

/** Every elbow arrow, with the route core draws for it and where its label is. */
async function inspect(elements: CanvasElement[]): Promise<Link[]> {
  const nodes = elements.filter((el) => el.type === 'shape');
  const arrows = elements
    .filter((el): el is ArrowElement => el.type === 'arrow')
    .sort((a, b) => (a.index < b.index ? -1 : 1));
  const paths = await drawnPaths(elements);
  expect(paths).toHaveLength(arrows.length);
  return arrows.flatMap((el, i): Link[] => {
    const route = paths[i] ?? [];
    if (el.routing !== 'elbow') return [];
    const text = elements.find((t) => t.type === 'text' && t.containerId === el.id);
    const label = text ? rectOf(text) : undefined;
    const boxes = nodes.flatMap((n) => rectOf(n) ?? []);
    const crossesNode = route.some((p, j) => {
      const q = route[j + 1];
      return q !== undefined && boxes.some((n) => touches(p, q, n));
    });
    return [
      {
        arrow: el,
        route,
        routed: (el.fixedSegments?.length ?? 0) > 0,
        ...(label ? { label } : {}),
        crossesNode,
        labelOnNode: label !== undefined && nodes.some((n) => overlaps(label, rectOf(n) ?? label)),
        labelOffLine:
          label !== undefined &&
          distanceToPath({ x: label.x + label.w / 2, y: label.y + label.h / 2 }, route) > 1,
      },
    ];
  });
}

const bad = (l: Link) => l.crossesNode || l.labelOnNode || l.labelOffLine;

/** The same diagram drawn as before routing: no fixed segments. */
const unrouted = (skeletons: readonly ElementSkeleton[]) =>
  skeletons.map((s) => (s.type === 'arrow' ? { ...s, fixedSegments: undefined } : s));

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomDiagram(seed: number, direction: FlowDirection): string {
  const random = mulberry32(seed);
  const pick = (n: number) => Math.floor(random() * n);
  const word = () => 'abcdefghij'.slice(0, 2 + pick(9));
  const n = 4 + pick(15);
  const shapes = [(t: string) => `[${t}]`, (t: string) => `{${t}}`, (t: string) => `((${t}))`];
  const node = (i: number) => `N${i}${shapes[pick(3)]?.(`${word()} ${word()}`) ?? ''}`;
  const lines = [`flowchart ${direction}`];
  const grouped = random() < 0.4 ? Math.min(n - 1, 2 + pick(4)) : 0;
  if (grouped) {
    lines.push('subgraph G [Group]');
    for (let i = 0; i < grouped; i++) lines.push(node(i));
    lines.push('end');
  }
  for (let i = grouped; i < n; i++) lines.push(node(i));
  const pairs = new Set<string>();
  for (let k = 0; k < n + pick(n); k++) {
    const a = pick(n);
    const b = pick(n);
    if (a === b || pairs.has(`${Math.min(a, b)} ${Math.max(a, b)}`)) continue;
    pairs.add(`${Math.min(a, b)} ${Math.max(a, b)}`);
    lines.push(random() < 0.4 ? `N${a} -->|${word()}| N${b}` : `N${a} --> N${b}`);
  }
  return lines.join('\n');
}

describe('long links', () => {
  it.each(DIRECTIONS)(
    'in %s, routed links are clear and far fewer links misplace labels than before',
    async (direction) => {
      let before = 0;
      let after = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const { skeletons } = parseMermaid(randomDiagram(seed, direction));
        const links = await inspect(buildElements(skeletons));
        for (const link of links.filter((l) => l.routed)) expect(bad(link)).toBe(false);
        after += links.filter(bad).length;
        before += (await inspect(buildElements(unrouted(skeletons)))).filter(bad).length;
      }
      expect(before).toBeGreaterThan(10);
      expect(after).toBeLessThanOrEqual(Math.floor(before * 0.05));
    },
  );

  const DIAGRAMS: [string, string][] = [
    [
      'decision',
      `start([Order received]) --> check{In stock?}
  check -->|yes| pick[Pick items]
  check -->|no| supplier[Ask supplier]
  supplier --> wait{Arrives in 3 days?}
  wait -->|yes| pick
  wait -->|no| refund[Refund customer]
  pick --> pack[Pack box]
  pack --> qa{Quality ok?}
  qa -->|no| pick
  qa -->|yes| label[Print label]
  label --> ship[Ship]
  ship --> track{Delivered?}
  track -->|no| retry[Retry delivery]
  retry --> track
  track -->|yes| done((Done))
  refund --> notify[Email customer]
  notify --> done
  done --> archive[(Archive)]`,
    ],
    [
      'services',
      `subgraph api [API service]
    subgraph http [HTTP layer]
      router[Router] --> auth[Auth check]
    end
    subgraph core [Domain]
      orders[Orders] --> stock[Stock]
    end
    auth --> orders
  end
  subgraph worker [Worker service]
    queue[(Queue)] --> mailer[Mailer]
    queue --> billing[Billing]
  end
  client([Browser]) -->|HTTPS| router
  orders -.->|enqueue| queue
  billing ==> stock`,
    ],
    // The link to the diamond turns inside its box but outside its outline, so the cut differs.
    [
      'diamond',
      'T1[first source node] -->|yes| D{abcdefghijklmnopqrstuvwxyzabcd}\nT2[second source node] --> D\nT3[third source node] --> D',
    ],
    [
      'groups',
      `subgraph G1 [First group]
  a1[Alpha] --> a2[Beta]
end
subgraph G2 [Second group]
  b1[Gamma] --> b2[Delta]
end
subgraph G3 [Third]
  c1[Eps]
end
S[Start] -->|to group| G1
G1 -->|from group| G2
G2 --> G3
S -->|long to group three| G3
a2 --> c1`,
    ],
    [
      'fan',
      `A[Hub] -->|first| B1[One]
A -->|second| B2[Two]
A -->|third| B3[Three]
A -->|fourth| B4[Four]
A -->|fifth| B5[Five]
B1 --> C[Sink]
B2 --> C
B3 --> C
B4 --> C
B5 --> C
A -->|sixth label| C`,
    ],
    [
      'back',
      `A[a] --> B[b] --> C[c] --> D[d] --> E[e] --> F[f]
E -->|again| B
D -->|redo| A`,
    ],
    ['cycle', 'A[Plan] --> B[Build]\nB --> C[Measure]\nC -->|learn| D[Review]\nD --> A'],
    [
      'loops',
      'A[Retry] --> A\nA -->|one| B[Send]\nB -->|two| A\nA -->|three| B\nA --> S\nsubgraph S [Store]\nC[(Disk)]\nend',
    ],
  ];

  it.each(DIRECTIONS.flatMap((d) => DIAGRAMS.map(([name, body]) => [name, d, body])))(
    'draws the %s diagram in %s with every label on its line and clear of nodes and labels',
    async (_, direction, body) => {
      const { skeletons } = parseMermaid(`flowchart ${direction}\n${body}`);
      const elements = buildElements(skeletons);
      const links = await inspect(elements);
      expect(links.filter(bad).map((l) => l.arrow.id)).toEqual([]);
      const before = await inspect(buildElements(unrouted(skeletons)));
      before.forEach((l, i) => {
        if (bad(l)) expect(links[i]?.routed).toBe(true);
      });
      const labels = elements
        .filter((el) => el.type === 'text' && byType(elements, el.containerId) === 'arrow')
        .flatMap((el) => rectOf(el) ?? []);
      labels.forEach((a, i) =>
        labels.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false)),
      );
      // Links share only the stub at a node, or a trunk when neither has a label.
      const stacked: string[] = [];
      links.forEach((a, i) =>
        links.slice(i + 1).forEach((b) => {
          const ends = (l: Link) => [l.arrow.fromBinding?.elementId, l.arrow.toBinding?.elementId];
          const [ea, eb] = [ends(a), ends(b)];
          const trunk = !a.label && !b.label && (ea[0] === eb[0] || ea[1] === eb[1]);
          for (const s of parts(a.route))
            for (const t of parts(b.route)) {
              const stub =
                (s.first && t.first && ea[0] === eb[0]) || (s.last && t.last && ea[1] === eb[1]);
              if (!trunk && !stub && onTop(s, t) > 2) stacked.push(`${i}/${links.indexOf(b)}`);
            }
        }),
      );
      expect(stacked).toEqual([]);
      // No label where another link runs.
      const covered = links.flatMap((l) =>
        links
          .filter((o) => o !== l && l.label)
          .filter((o) => parts(o.route).some(({ p, q }) => l.label && inside(p, q, l.label)))
          .map(() => l.arrow.id),
      );
      expect(covered).toEqual([]);
    },
  );
});

const byType = (elements: CanvasElement[], id: string | undefined) =>
  elements.find((el) => el.id === id)?.type;

const centreOf = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Two shapes and one labelled arrow between them, built and drawn by core. */
async function drawnArrow(
  a: Rect & { diamond?: boolean },
  b: Rect & { diamond?: boolean },
  arrow: Partial<Extract<ElementSkeleton, { type: 'arrow' }>>,
  extra: ElementSkeleton[] = [],
) {
  const shape = (id: string, r: Rect & { diamond?: boolean }): ElementSkeleton => ({
    type: 'shape',
    id,
    shape: r.diamond ? 'diamond' : 'rectangle',
    x: r.x,
    y: r.y,
    width: r.w,
    height: r.h,
  });
  const elements = buildElements([
    shape('a', a),
    shape('b', b),
    ...extra,
    { type: 'arrow', from: { id: 'a' }, to: { id: 'b' }, label: 'label', ...arrow },
  ]);
  const [route = []] = (await drawnPaths(elements)).slice(-1);
  const text = elements.find((el) => el.type === 'text' && el.containerId !== undefined);
  const label = text ? rectOf(text) : undefined;
  return { route, label: label ? centreOf(label) : undefined };
}

const near = (actual: readonly Pt[], expected: readonly Pt[]) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((p, i) => {
    expect(p.x).toBeCloseTo(expected[i]?.x ?? NaN, 1);
    expect(p.y).toBeCloseTo(expected[i]?.y ?? NaN, 1);
  });
};

// One case per rule copied from core; a drift in core fails here before it misplaces labels.
describe('core-arrows follows core', () => {
  const size = { w: 44, h: 26.4 };
  it.each<[string, EndBox, EndBox]>([
    ['box ends, across first', { x: 0, y: 0, w: 80, h: 40 }, { x: 300, y: 100, w: 80, h: 40 }],
    ['box ends, down first', { x: 0, y: 0, w: 80, h: 40 }, { x: 100, y: 300, w: 80, h: 40 }],
    [
      'a diamond entered off its centre line',
      { x: 0, y: 0, w: 80, h: 40 },
      { x: 100, y: 150, w: 400, h: 80, diamond: true },
    ],
    [
      'a diamond left off its centre line',
      { x: 100, y: 0, w: 400, h: 80, diamond: true },
      { x: 0, y: 150, w: 80, h: 40 },
    ],
    ['overlapping ends', { x: 0, y: 0, w: 100, h: 100 }, { x: 50, y: 60, w: 100, h: 100 }],
  ])('cuts the plain elbow path and places its label: %s', async (_, a, b) => {
    const { route, label } = await drawnArrow(a, b, { routing: 'elbow' });
    const path = trim(plainPath(centreOf(a), centreOf(b)), a, b);
    near(route, path);
    near([label ?? { x: NaN, y: NaN }], [centreOf(labelAt(path, { w: 44, h: 26.4 }))]);
  });

  it('cuts a path with fixed segments', async () => {
    const a = { x: 0, y: 0, w: 80, h: 40 };
    const b = { x: 300, y: 300, w: 120, h: 60, diamond: true };
    const fixedSegments = [
      { axis: 'y', value: 70 },
      { axis: 'x', value: 200 },
      { axis: 'y', value: 260 },
    ] as const;
    const { route, label } = await drawnArrow(a, b, { routing: 'elbow', fixedSegments });
    const corners = [
      { x: 40, y: 70 },
      { x: 200, y: 70 },
      { x: 200, y: 260 },
      { x: 360, y: 260 },
    ];
    const path = trim([centreOf(a), ...corners, centreOf(b)], a, b);
    near(route, path);
    near([label ?? { x: NaN, y: NaN }], [centreOf(labelAt(path, size))]);
  });

  it.each<[string, EndBox, number]>([
    ['box', { x: 200, y: 150, w: 80, h: 40 }, 60],
    ['diamond', { x: 200, y: 150, w: 160, h: 80, diamond: true }, -90],
  ])('places the label of a curved arrow to a %s', async (_, b, bend) => {
    const a = { x: 0, y: 0, w: 80, h: 40 };
    const { label } = await drawnArrow(a, b, { bend });
    const expected = curveLabel(centreOf(a), centreOf(b), bend, [a, b], size);
    near([label ?? { x: NaN, y: NaN }], [centreOf(expected)]);
  });

  it.each([
    ['10 px', 10, true],
    ['12 px', 12, true],
    ['14 px', 14, false],
  ])(
    'reroutes a free part that passes %s from another box only when crosses says so',
    async (_, gap, rerouted) => {
      const a = { x: 0, y: 0, w: 80, h: 40 };
      const b = { x: 0, y: 300, w: 80, h: 40 };
      // A box beside the straight path, `gap` px from it.
      const side = { x: 40 + gap, y: 150, w: 60, h: 40 };
      const extra: ElementSkeleton[] = [
        { type: 'shape', x: side.x, y: side.y, width: side.w, height: side.h },
      ];
      const { route } = await drawnArrow(a, b, { routing: 'elbow' }, extra);
      const path = plainPath(centreOf(a), centreOf(b));
      const predicted = path
        .slice(1)
        .some((q, i) => crosses({ p: path[i] ?? q, q, inflate: 13 }, side));
      expect(predicted).toBe(rerouted);
      const plain = trim(path, a, b);
      const same =
        route.length === plain.length &&
        route.every(
          (p, i) => Math.hypot(p.x - (plain[i]?.x ?? NaN), p.y - (plain[i]?.y ?? NaN)) < 0.1,
        );
      expect(same).toBe(!rerouted);
    },
  );
});

const FAN = `A[Hub] -->|first| B1[One]
A -->|second| B2[Two]
A -->|third| B3[Three]
A -->|fourth| B4[Four]
A -->|fifth| B5[Five]
B1 --> C[Sink]
B2 --> C
A -->|sixth label| C`;

/** The fixed segments of every arrow, with the shapes by Mermaid id. */
function routesOf(text: string) {
  const { skeletons } = parseMermaid(text);
  const shapes = new Map(
    skeletons.flatMap((s) => (s.type === 'shape' && s.id ? [[s.id, s] as const] : [])),
  );
  const arrows = skeletons.flatMap((s) => (s.type === 'arrow' ? [s] : []));
  return { shapes, arrows };
}

// A column of four nodes, and a link from the first to the last past the middle two.
const column = [0, 100, 200, 300].map((y) => ({ x: 0, y, w: 80, h: 40 }));
const obstacles = column.map((box, i) => ({ box, owner: `n${i}`, kind: 'node' as const }));
const skip: RouteLink = {
  from: { x: 40, y: 20 },
  to: { x: 40, y: 320 },
  fromBox: column[0] ?? { x: 0, y: 0, w: 0, h: 0 },
  toBox: column[3] ?? { x: 0, y: 0, w: 0, h: 0 },
  bound: [true, true],
  ends: ['n0', 'n3'],
  owners: new Set(['n0', 'n3']),
  width: 2,
  bends: [
    { x: 150, y: 120 },
    { x: 150, y: 220 },
  ],
};

describe('rows and lanes', () => {
  it.each(DIRECTIONS)('in %s, rows of a labelled fan on one side are 8 px apart', (direction) => {
    const { arrows, shapes } = routesOf(`flowchart ${direction}\n${FAN}`);
    const hub = shapes.get('A');
    const vertical = direction === 'TB' || direction === 'BT';
    const centre = hub
      ? vertical
        ? hub.x + (hub.width ?? 0) / 2
        : hub.y + (hub.height ?? 0) / 2
      : NaN;
    for (const side of [-1, 1]) {
      const rows = arrows
        .filter((a) => 'id' in a.from && a.from.id === 'A' && a.fixedSegments && a.label)
        .filter((a) => Math.sign((a.fixedSegments?.[1]?.value ?? 0) - centre) === side)
        .map((a) => a.fixedSegments?.[0]?.value ?? NaN)
        .sort((x, y) => x - y);
      rows.slice(1).forEach((r, i) => expect(r - (rows[i] ?? NaN)).toBeGreaterThanOrEqual(8));
    }
  });

  it.each(DIRECTIONS)('in %s, lanes whose spans meet are 12 px apart', (direction) => {
    const { arrows } = routesOf(`flowchart ${direction}\n${FAN}\nB3 --> C\nB4 --> C\nB5 --> C`);
    const lanes = arrows.flatMap((a) => {
      const [r1, lane, r3] = a.fixedSegments ?? [];
      if (!r1 || !lane || !r3) return [];
      return [
        { at: lane.value, lo: Math.min(r1.value, r3.value), hi: Math.max(r1.value, r3.value) },
      ];
    });
    expect(lanes.length).toBeGreaterThan(3);
    lanes.forEach((a, i) =>
      lanes.slice(i + 1).forEach((b) => {
        if (a.lo < b.hi && b.lo < a.hi) expect(Math.abs(a.at - b.at)).toBeGreaterThanOrEqual(12);
      }),
    );
  });

  it.each([
    ['', {}],
    [' with a label', { label: { w: 40, h: 26 } }],
  ])("runs a long link%s along the layout's dummies", (_, extra) => {
    const [fixed] = routeLinks('TB', obstacles, [{ ...skip, ...extra }]);
    expect(fixed?.[1]).toEqual({ axis: 'x', value: 150 });
  });

  it('keeps two labelled long links past the same dummies 12 px apart', () => {
    const label = { w: 40, h: 26 };
    const [a, b] = routeLinks('TB', obstacles, [
      { ...skip, label },
      { ...skip, label },
    ]);
    expect(Math.abs((a?.[1]?.value ?? NaN) - (b?.[1]?.value ?? NaN))).toBeGreaterThanOrEqual(12);
  });

  it.each(
    DIRECTIONS.flatMap((d) => [
      [d, '', 1],
      [d, '\nD --> E[e]\nD --> F[f]', 1],
    ]),
  )('in %s, a back link leaves its source past its far side (%j)', (direction, extra, side) => {
    const text = `flowchart ${direction}\nA[a] --> B[b] --> C[c] --> D[d]${extra}\nD -->|back| A`;
    const { arrows, shapes } = routesOf(text);
    const back = arrows.find((a) => 'id' in a.from && a.from.id === 'D' && a.label);
    const d = shapes.get('D');
    const [r1] = back?.fixedSegments ?? [];
    if (!d || !r1) throw new Error('the back link was not routed');
    const vertical = direction === 'TB' || direction === 'BT';
    const [start, size] = vertical ? [d.y, d.height ?? 0] : [d.x, d.width ?? 0];
    // Along the direction, 1 is past D's far edge and -1 before its near edge.
    const forward = direction === 'TB' || direction === 'LR';
    const past = forward ? r1.value > start + size : r1.value < start;
    const before = forward ? r1.value < start : r1.value > start + size;
    expect(side === 1 ? past : before).toBe(true);
  });
});

describe('cost', () => {
  const label = 'lorem ipsum dolor sit amet consecte';
  const id = (k: number) => k.toString(36);
  // 500 nodes and 1,000 links with 35-character labels: two ranks, or 60 groups of 8.
  const twoRanks = (d: FlowDirection) =>
    [
      `flowchart ${d}`,
      ...Array.from({ length: 1000 }, (_, k) => {
        const [i, j] = [Math.floor(k / 4), k % 4];
        return `a${id(i)}-->|${label}|b${id((i * 4 + j * 61) % 250)}`;
      }),
    ].join('\n');
  const groups = (d: FlowDirection) => {
    const random = mulberry32(7);
    const lines = [`flowchart ${d}`];
    for (let g = 0; g < 60; g++) {
      lines.push(
        `subgraph g${g}`,
        Array.from({ length: 8 }, (_, k) => id(g * 8 + k)).join('&'),
        'end',
      );
    }
    for (let k = 480; k < 500; k++) lines.push(id(k));
    for (let n = 0; n < 1000;) {
      const [a, b] = [Math.floor(random() * 500), Math.floor(random() * 500)];
      if (a === b) continue;
      lines.push(`${id(a)}-->|${label}|${id(b)}`);
      n++;
    }
    return lines.join('\n');
  };

  it("keeps core's path for every link once the routing budget is spent", () => {
    expect(routeLinks('TB', obstacles, [skip], 0)).toEqual([undefined]);
    expect(routeLinks('TB', obstacles, [skip])[0]).toBeDefined();
  });

  it.each([
    ['two ranks', twoRanks],
    ['60 groups', groups],
  ])(
    'imports 500 nodes and 1,000 labelled links in %s in under 4 s per direction',
    async (_, make) => {
      for (const direction of DIRECTIONS) {
        const container = document.createElement('div');
        document.body.append(container);
        const viewport = new Viewport(container);
        viewport.toolManager.register(new SelectTool());
        viewport.setTool('select');
        const text = make(direction);
        const start = performance.now();
        const { ids } = await importMermaid(viewport, text);
        expect(performance.now() - start).toBeLessThan(4000);
        expect(ids.length).toBeGreaterThan(1000);
        viewport.destroy();
        container.remove();
      }
    },
    60_000,
  );
});
