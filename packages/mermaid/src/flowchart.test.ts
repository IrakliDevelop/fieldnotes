// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildElements, isFrameElement, setTextMeasurer } from '@fieldnotes/core';
import type { CanvasElement, ElementSkeleton } from '@fieldnotes/core';
import { MermaidError } from './errors';
import { parseMermaid } from './import';

// Every character is 8 px wide, so sizes below are worked out by hand.
beforeAll(() => setTextMeasurer((text) => text.length * 8));
afterAll(() => setTextMeasurer(null));

const build = (body: string, fontSize?: number) => {
  const diagram = parseMermaid(`flowchart TD\n${body}`, fontSize === undefined ? {} : { fontSize });
  return { ...diagram, elements: buildElements(diagram.skeletons) };
};
const ofType = <T extends CanvasElement['type']>(elements: CanvasElement[], type: T) =>
  elements.filter((el): el is Extract<CanvasElement, { type: T }> => el.type === type);
const framesOf = (elements: CanvasElement[]) => elements.filter(isFrameElement);
const shapes = (elements: CanvasElement[]) => ofType(elements, 'shape');
const arrows = (elements: CanvasElement[]) => ofType(elements, 'arrow');
const labelOf = (elements: CanvasElement[], id: string) =>
  ofType(elements, 'text').find((el) => el.containerId === id);
const sized = (skeletons: readonly ElementSkeleton[]) =>
  skeletons.flatMap((s) => (s.type === 'shape' ? [{ w: s.width, h: s.height }] : []));

describe('flowchart nodes', () => {
  it.each([
    ['A[Hello]', 'rectangle', 80, 43],
    ['A(Hello)', 'rectangle', 80, 43],
    ['A([Hello])', 'rectangle', 80, 43],
    ['A[[Hello]]', 'rectangle', 80, 43],
    ['A[(Hello)]', 'rectangle', 80, 43],
    ['A{{Hello}}', 'rectangle', 80, 43],
    ['A[/Hello/]', 'rectangle', 80, 43],
    ['A[\\Hello\\]', 'rectangle', 80, 43],
    ['A[/Hello\\]', 'rectangle', 80, 43],
    ['A[\\Hello/]', 'rectangle', 80, 43],
    ['A>Hello]', 'rectangle', 80, 43],
    ['A((Hello))', 'ellipse', 91, 91],
    ['A(((Hello)))', 'ellipse', 91, 91],
    ['A{Hello}', 'diamond', 128, 69],
    ['A[#lt;b#gt;x#lt;/b#gt; & #quot;q#quot;]', 'rectangle', 132, 43],
    ["A[it's 'a' < 'b']", 'rectangle', 132, 43],
    ['A["a<br>b"]', 'rectangle', 80, 65],
    ['A{"a<br>b"}', 'diamond', 128, 114],
  ])('draws %j as a %s of %i x %i that building keeps', (text, kind, w, h) => {
    const { skeletons, elements } = build(text);
    const [shape] = shapes(elements);
    expect(shape?.shape).toBe(kind);
    expect(shape?.size).toEqual({ w, h });
    expect(sized(skeletons)).toEqual([{ w, h }]);
  });

  it.each([
    ['rectangle', 'A[aaaaaaaa bbbbbbbb cccccccc dddddddd eeeeeeee ffffffff]'],
    ['ellipse', 'A((aaaaaaaa bbbbbbbb cccccccc dddddddd eeeeeeee ffffffff))'],
    ['diamond', 'A{aaaaaaaa bbbbbbbb cccccccc dddddddd eeeeeeee ffffffff}'],
  ])('wraps a long %s label at the width limit without growing on build', (_, text) => {
    const { skeletons, elements } = build(text);
    const one = build(text.replace(/aaaa.*ffff/, 'Hello'));
    const [shape] = shapes(elements);
    expect(sized(skeletons)).toEqual([shape?.size]);
    expect(shape?.size.w).toBeGreaterThan(sized(one.skeletons)[0]?.w ?? Infinity);
    expect(labelOf(elements, shape?.id ?? '')?.size.h).toBeGreaterThan(30);
  });

  it('measures labels at the given font size', () => {
    const { elements } = build('A[Hello]', 24);
    const [shape] = shapes(elements);
    expect(shape?.size).toEqual({ w: 80, h: 54 });
    expect(labelOf(elements, shape?.id ?? '')?.fontSize).toBe(24);
  });

  it('keeps labels as plain text, even markup', () => {
    const { skeletons, elements } = build(
      'A[<img src=x onerror=alert(1)>] -->|<img src=y onerror=alert(2)>| B\nsubgraph S [<img src=z>]\nsubgraph T\nB\nend\nend',
    );
    expect(JSON.stringify(skeletons)).not.toContain('"html"');
    const texts = ofType(elements, 'text').map((el) => el.text);
    expect(texts).toEqual(
      expect.arrayContaining([
        '&lt;img src=x onerror=alert(1)&gt;',
        '&lt;img src=y onerror=alert(2)&gt;',
        '&lt;img src=z&gt;',
      ]),
    );
    for (const text of texts) expect(text).not.toContain('<img');
  });

  it('builds nodes named __proto__ and constructor', () => {
    const { elements } = build('__proto__ --> constructor');
    const [a, b] = shapes(elements);
    expect([labelOf(elements, a?.id ?? '')?.text, labelOf(elements, b?.id ?? '')?.text]).toEqual([
      '__proto__',
      'constructor',
    ]);
    expect(arrows(elements)[0]?.toBinding?.elementId).toBe(b?.id);
    expect(Object.prototype).not.toHaveProperty('label');
  });

  it.each([
    ['click A "https://example.com"', 'https://example.com'],
    ['click A "javascript:alert(1)"', undefined],
  ])('links a node only through the checked link: %s', (click, link) => {
    const { elements } = build(`A[x]\n${click}`);
    expect(shapes(elements)[0]?.link).toBe(link);
  });
});

describe('flowchart edges', () => {
  it.each([
    ['A --> B', 'solid', 2],
    ['A -.-> B', 'dashed', 2],
    ['A ==> B', 'solid', 4],
  ])('draws %j as a bound elbow arrow, %s and %i wide', (text, style, width) => {
    const { elements } = build(text);
    const [a, b] = shapes(elements);
    const [arrow] = arrows(elements);
    expect(arrow?.routing).toBe('elbow');
    expect(arrow?.fromBinding?.elementId).toBe(a?.id);
    expect(arrow?.toBinding?.elementId).toBe(b?.id);
    expect(arrow?.strokeStyle ?? 'solid').toBe(style);
    expect(arrow?.width).toBe(width);
  });

  it('labels an edge with its text at the font size', () => {
    const { elements } = build('A -->|a & b| B');
    const [arrow] = arrows(elements);
    const label = labelOf(elements, arrow?.id ?? '');
    expect(label?.text).toBe('a &amp; b');
    expect(label?.fontSize).toBe(16);
  });

  it('bends parallel edges after the first to alternating sides and lists them', () => {
    const { elements, approximated } = build('A --> B\nB --> A\nA --> B\nA --> B');
    expect(arrows(elements).map((a) => [a.routing, a.bend])).toEqual([
      ['elbow', 0],
      [undefined, -60],
      [undefined, -60],
      [undefined, 120],
    ]);
    expect(approximated).toEqual(
      [3, 4, 5].map((line) => ({
        line,
        what: 'another link between "A" and "B"',
        drawnAs: 'curved arrow',
      })),
    );
  });

  it('stops growing the bends of parallel edges and self-loops after 5 steps', () => {
    const links = Array.from({ length: 14 }, () => 'A --> B\nA --> A').join('\n');
    const bends = arrows(build(links).elements).map((a) => a.bend);
    expect(bends.filter((_, i) => i % 2 === 0)).toEqual([
      0, 60, -60, 120, -120, 180, -180, 240, -240, 300, -300, 300, -300, 300,
    ]);
    expect(bends.filter((_, i) => i % 2 === 1)).toEqual([
      30, 60, 90, 120, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150,
    ]);
  });

  it.each([
    ['TD', 1],
    ['LR', 0],
  ])('draws a self-loop in %s from a free point beside the node', (direction, axis) => {
    const diagram = parseMermaid(`flowchart ${direction}\nA --> A`);
    const elements = buildElements(diagram.skeletons);
    const [shape] = shapes(elements);
    const [arrow] = arrows(elements);
    expect(arrow?.fromBinding).toBeUndefined();
    expect(arrow?.toBinding?.elementId).toBe(shape?.id);
    expect(arrow?.routing).toBeUndefined();
    const side = axis === 1 ? arrow?.from.x : arrow?.from.y;
    const edge = axis === 1 ? 80 : 43;
    expect(side).toBeGreaterThan(edge);
    expect(diagram.approximated).toEqual([
      {
        line: 2,
        what: 'link from "A" to itself',
        drawnAs: 'arrow from a point beside the node; its start does not follow the node',
      },
    ]);
  });
});

describe('flowchart groups', () => {
  it('draws a subgraph as a frame holding its nodes below the header', () => {
    const { skeletons, elements } = build('subgraph S [Team]\nA --> B\nend\nC');
    const [frame] = framesOf(elements);
    expect(frame?.data.title).toBe('Team');
    const frameSkeleton = skeletons.find((s) => s.type === 'frame');
    expect(frame?.size).toEqual({ w: frameSkeleton?.width, h: frameSkeleton?.height });
    const inside = shapes(elements).filter((s) => s.parentId === frame?.id);
    expect(inside).toHaveLength(2);
    for (const s of inside) {
      expect(s.position.y).toBeGreaterThanOrEqual((frame?.position.y ?? 0) + 24);
      expect(s.position.x + s.size.w).toBeLessThanOrEqual(
        (frame?.position.x ?? 0) + (frame?.size.w ?? 0),
      );
      expect(s.position.y + s.size.h).toBeLessThanOrEqual(
        (frame?.position.y ?? 0) + (frame?.size.h ?? 0),
      );
    }
  });

  it('draws an outer subgraph as a title text above its inner frame', () => {
    const { elements } = build('subgraph O [Outer]\nsubgraph I [Inner]\nA\nend\nend');
    const frames = framesOf(elements);
    expect(frames.map((f) => f.data.title)).toEqual(['Inner']);
    const titles = ofType(elements, 'text').filter((t) => t.containerId === undefined);
    expect(titles.map((t) => t.text)).toEqual(['Outer']);
    const [title] = titles;
    expect((title?.position.y ?? 0) + (title?.size.h ?? 0)).toBeLessThanOrEqual(
      frames[0]?.position.y ?? -1,
    );
  });

  it('ends an edge to a subgraph at the frame border nearest the other end', () => {
    const { elements } = build('A\nsubgraph S\nC\nend\nA --> S');
    const [frame] = framesOf(elements);
    const [arrow] = arrows(elements);
    expect(arrow?.toBinding).toBeUndefined();
    expect(arrow?.to.y).toBe(frame?.position.y);
    expect(arrow?.to.x).toBeGreaterThanOrEqual(frame?.position.x ?? Infinity);
  });
});

describe('parseMermaid', () => {
  it.each([0, -1, NaN, Infinity, 1e6, 3.9, 200.1])(
    'rejects font size %d with a RangeError before reading the text',
    (fontSize) => {
      expect(() => parseMermaid('pie', { fontSize })).toThrow(
        new RangeError('fontSize must be a finite number from 4 to 200.'),
      );
    },
  );

  it.each([4, 200])('accepts font size %d', (fontSize) => {
    expect(parseMermaid('flowchart\nA', { fontSize }).kind).toBe('flowchart');
  });

  it('rejects a sequence diagram for now with its position', () => {
    const error = (() => {
      try {
        parseMermaid('%% c\nsequenceDiagram\nA->>B: hi');
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(MermaidError);
    expect(error).toMatchObject({ line: 2, column: 1, found: 'sequenceDiagram' });
    expect(String(error)).toContain('not supported yet');
  });

  it('returns the kind and what was ignored', () => {
    const diagram = parseMermaid('flowchart LR\nA --> B\nstyle A fill:#f00');
    expect(diagram.kind).toBe('flowchart');
    expect(diagram.ignored).toEqual([{ line: 3, what: 'style' }]);
  });

  it('parses, lays out and draws 500 nodes and 500 edges in under 1.5 s', () => {
    const lines = ['flowchart TD'];
    for (let i = 0; i < 500; i++) lines.push(`N${i}[Step ${i}]`);
    for (let i = 0; i < 300; i++) lines.push(`N${i} --> N${i + 1}`);
    for (let i = 0; i < 200; i++) lines.push(`N${i} -->|skip| N${i + 2 + (i % 3)}`);
    const start = performance.now();
    const diagram = parseMermaid(lines.join('\n'));
    const elapsed = performance.now() - start;
    expect(diagram.skeletons.filter((s) => s.type === 'arrow')).toHaveLength(500);
    expect(elapsed).toBeLessThan(1500);
  });
});
