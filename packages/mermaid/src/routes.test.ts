// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ElementStore, buildElements, exportSvg, setTextMeasurer } from '@fieldnotes/core';
import type { ArrowElement, CanvasElement, ElementSkeleton } from '@fieldnotes/core';
import { crosses, curveLabel, labelAt, plainPath, trim } from './core-arrows';
import type { EndBox } from './core-arrows';
import { parseMermaid } from './import';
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

const segmentRect = (p: Pt, q: Pt): Rect => ({
  x: Math.min(p.x, q.x),
  y: Math.min(p.y, q.y),
  w: Math.max(Math.abs(p.x - q.x), 1),
  h: Math.max(Math.abs(p.y - q.y), 1),
});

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
    const ends = [el.fromBinding?.elementId, el.toBinding?.elementId];
    const text = elements.find((t) => t.type === 'text' && t.containerId === el.id);
    const label = text ? rectOf(text) : undefined;
    const others = nodes.filter((n) => !ends.includes(n.id)).flatMap((n) => rectOf(n) ?? []);
    const crossesNode = route.some((p, j) => {
      const q = route[j + 1];
      return q !== undefined && others.some((n) => overlaps(segmentRect(p, q), n));
    });
    return [
      {
        arrow: el,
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
      for (let seed = 1; seed <= 40; seed++) {
        const { skeletons } = parseMermaid(randomDiagram(seed, direction));
        const links = await inspect(buildElements(skeletons));
        for (const link of links.filter((l) => l.routed)) expect(bad(link)).toBe(false);
        after += links.filter(bad).length;
        before += (await inspect(buildElements(unrouted(skeletons)))).filter(bad).length;
      }
      expect(before).toBeGreaterThan(20);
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
