// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  SelectTool,
  Viewport,
  buildElements,
  getArrowMidpoint,
  getBoundText,
  isBoundTextContainer,
  setTextMeasurer,
} from '@fieldnotes/core';
import type { CanvasElement, Point } from '@fieldnotes/core';
import { importMermaid, parseMermaid } from './import';

// Every character is 8 px wide, so sizes below are worked out by hand.
beforeAll(() => setTextMeasurer((text) => text.length * 8));
afterAll(() => setTextMeasurer(null));

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const build = (body: string) => {
  const diagram = parseMermaid(`sequenceDiagram\n${body}`);
  return { ...diagram, elements: buildElements(diagram.skeletons) };
};
const ofType = <T extends CanvasElement['type']>(elements: CanvasElement[], type: T) =>
  elements.filter((el): el is Extract<CanvasElement, { type: T }> => el.type === type);
const boxOf = (el: CanvasElement): Box =>
  'size' in el && el.size
    ? { ...el.position, w: el.size.w, h: el.size.h }
    : { ...el.position, w: 0, h: 0 };
const shapes = (elements: CanvasElement[]) => ofType(elements, 'shape');
const arrows = (elements: CanvasElement[]) => ofType(elements, 'arrow');
const labelOf = (elements: CanvasElement[], id: string) =>
  ofType(elements, 'text').find((el) => el.containerId === id);
/** Participant boxes left to right, with their label text. */
const boxes = (elements: CanvasElement[]) =>
  shapes(elements)
    .filter((s) => s.shape === 'rectangle' && labelOf(elements, s.id))
    .map((s) => ({ ...boxOf(s), text: labelOf(elements, s.id)?.text }))
    .sort((a, b) => a.x - b.x);
const lifelines = (elements: CanvasElement[]) =>
  shapes(elements)
    .filter((s) => s.shape === 'line' && s.size.w === 0)
    .map(boxOf)
    .sort((a, b) => a.x - b.x);
const blockRects = (elements: CanvasElement[]) =>
  shapes(elements)
    .filter((s) => s.shape === 'rectangle' && !labelOf(elements, s.id))
    .map(boxOf);
const freeTexts = (elements: CanvasElement[]) =>
  ofType(elements, 'text').filter((t) => t.containerId === undefined);
const textBox = (elements: CanvasElement[], text: string): Box => {
  const found = ofType(elements, 'text').find((t) => t.text === text);
  if (!found) throw new Error(`no text "${text}"`);
  return boxOf(found);
};

const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (inner: Box, outer: Box) =>
  inner.x > outer.x &&
  inner.y > outer.y &&
  inner.x + inner.w < outer.x + outer.w &&
  inner.y + inner.h < outer.y + outer.h;
/** A horizontal or vertical segment as a box of zero width or height. */
const segment = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});
const crosses = (line: Box, box: Box) =>
  line.x <= box.x + box.w &&
  box.x <= line.x + line.w &&
  line.y <= box.y + box.h &&
  box.y <= line.y + line.h;
const edges = (r: Box): Box[] => [
  { ...r, h: 0 },
  { ...r, y: r.y + r.h, h: 0 },
  { ...r, w: 0 },
  { ...r, x: r.x + r.w, w: 0 },
];

const RICH = [
  'participant A as Alice<br>Smith',
  'actor B as Bob',
  'participant C',
  'participant D',
  'A->>B: one<br>two<br>three',
  'B-->>A: four<br>and a fifth line that is long',
  'Note over A,B: a long note<br>on two lines',
  'loop every minute with a long title',
  '  B->>C: ping<br>again',
  '  alt is ok',
  '    C->>C: check<br>twice<br>more',
  '  else is not ok',
  '    C--xB: fail',
  '    Note right of C: right<br>side',
  '  end',
  'end',
  'Note left of B: left',
  'A->>D: across everything',
  'D->>D: last',
  'A->>A: first',
].join('\n');

const NESTED = [
  'participant A',
  'participant B',
  'participant C',
  'participant D',
  'A->>B: before',
  'loop every minute',
  '  B->>C: ping',
  '  alt ok',
  '    C->>C: check',
  '  else not ok',
  '    C-->>B: fail',
  '    Note over B: n',
  '  end',
  'end',
  'A->>D: after',
].join('\n');

describe('sequence messages', () => {
  it.each([
    ['->>', undefined],
    ['-->>', 'dashed'],
    ['->', undefined],
    ['-->', 'dashed'],
    ['-x', undefined],
    ['--x', 'dashed'],
    ['-)', undefined],
    ['--)', 'dashed'],
    ['<<->>', undefined],
    ['<<-->>', 'dashed'],
  ])('draws %s as a straight arrow between the lifelines, each way', (arrow, strokeStyle) => {
    const { elements } = build(`participant A\nparticipant B\nA${arrow}B: hi\nB${arrow}A: back`);
    const [a, b] = lifelines(elements);
    expect(boxes(elements).map((box) => [box.text, box.x + box.w / 2])).toEqual([
      ['A', a?.x],
      ['B', b?.x],
    ]);
    const drawn = arrows(elements);
    expect(drawn.map((el) => [el.from.x, el.to.x, el.bend, el.routing, el.strokeStyle])).toEqual([
      [a?.x, b?.x, 0, undefined, strokeStyle],
      [b?.x, a?.x, 0, undefined, strokeStyle],
    ]);
    expect(drawn.map((el) => labelOf(elements, el.id)?.text)).toEqual(['hi', 'back']);
    const [hi, back] = drawn;
    expect(hi?.from.y).toBe(hi?.to.y);
    expect(back?.from.y).toBeGreaterThan(hi?.from.y ?? Infinity);
  });

  it('draws a message to itself as a curve that bows about 40 px from the lifeline', () => {
    const { elements, approximated } = build(
      'A->>B: a long message between A and B\nB->>C: x\nA->>A: a\nB->>B: b\nC->>C: c',
    );
    const xs = lifelines(elements).map((line) => line.x);
    const loops = arrows(elements).filter((el) => el.from.x === el.to.x);
    expect(loops.map((el) => el.from.x)).toEqual(xs);
    const offsets = loops.map((el) => getArrowMidpoint(el.from, el.to, el.bend).x - el.from.x);
    // A has no left neighbour, B's nearer neighbour is C, C has no right neighbour.
    expect(offsets.map((dx) => Math.round(dx))).toEqual([-40, -40, 40]);
    expect(loops.map((el) => el.to.y - el.from.y > 0)).toEqual([true, true, true]);
    expect(approximated).toContainEqual({
      line: 5,
      what: 'message from "B" to itself',
      drawnAs: 'curved arrow beside its lifeline',
    });
  });
});

describe('sequence layout', () => {
  it('keeps labels, notes, texts and boxes apart, and texts off the lines', () => {
    const { elements } = build(RICH);
    const labels = arrows(elements).flatMap((el) => {
      const label = labelOf(elements, el.id);
      return label ? [{ arrow: el, box: boxOf(label) }] : [];
    });
    const solid = [
      ...boxes(elements),
      ...ofType(elements, 'note').map(boxOf),
      ...freeTexts(elements).map(boxOf),
      ...labels.map((l) => l.box),
    ];
    solid.forEach((a, i) =>
      solid
        .slice(i + 1)
        .forEach((b) => expect(intersects(a, b), JSON.stringify([a, b])).toBe(false)),
    );
    const straight = arrows(elements).filter((el) => el.bend === 0);
    for (const text of freeTexts(elements).map(boxOf)) {
      for (const line of lifelines(elements)) expect(crosses(line, text)).toBe(false);
      for (const el of straight) expect(crosses(segment(el.from, el.to), text)).toBe(false);
    }
    for (const note of ofType(elements, 'note').map(boxOf)) {
      for (const el of straight) expect(crosses(segment(el.from, el.to), note)).toBe(false);
    }
    for (const rect of blockRects(elements)) {
      for (const box of solid)
        for (const edge of edges(rect)) expect(crosses(edge, box)).toBe(false);
    }
    // A label between neighbours stays between their lifelines.
    const xs = lifelines(elements).map((line) => line.x);
    for (const { arrow, box } of labels) {
      const [left, right] = [
        Math.min(arrow.from.x, arrow.to.x),
        Math.max(arrow.from.x, arrow.to.x),
      ];
      if (left === right || xs.some((x) => x > left && x < right)) continue;
      expect(box.x).toBeGreaterThan(left);
      expect(box.x + box.w).toBeLessThan(right);
    }
  });

  it('starts every lifeline under its box and ends them all past the last row', () => {
    const { elements } = build(RICH);
    const lines = lifelines(elements);
    expect(lines.map((line) => line.y)).toEqual(boxes(elements).map((box) => box.y + box.h));
    const bottom = Math.max(
      ...elements
        .filter((el) => !(el.type === 'shape' && el.shape === 'line' && el.size.w === 0))
        .map((el) =>
          el.type === 'arrow' ? Math.max(el.from.y, el.to.y) : boxOf(el).y + boxOf(el).h,
        ),
    );
    for (const line of lines) expect(line.y + line.h).toBeGreaterThanOrEqual(bottom);
  });

  it('sizes notes from their text and places them by their placement', () => {
    const { elements } = build(
      'participant A\nparticipant B\nNote left of A: hello\nNote right of A: hi<br>there\nNote over B: x\nNote over A,B: y',
    );
    const [a, b] = lifelines(elements).map((line) => line.x);
    const notes = ofType(elements, 'note').map(boxOf);
    // 8 px per character plus 2 px text padding and 8 px note padding on each side; 22.4 px lines.
    expect(notes.map((n) => [n.w, n.h])).toEqual([
      [60, 43],
      [60, 65],
      [28, 43],
      [expect.any(Number), 43],
    ]);
    const [left, right, overB, overBoth] = notes;
    expect((left?.x ?? 0) + (left?.w ?? 0)).toBeLessThan(a ?? 0);
    expect(right?.x).toBeGreaterThan(a ?? 0);
    expect((right?.x ?? 0) + (right?.w ?? 0)).toBeLessThan(b ?? 0);
    expect((overB?.x ?? 0) + (overB?.w ?? 0) / 2).toBe(b);
    expect(overBoth?.x).toBeLessThan(a ?? 0);
    expect((overBoth?.x ?? 0) + (overBoth?.w ?? 0)).toBeGreaterThan(b ?? 0);
  });

  it('encloses exactly the rows and columns of each block, nested ones too', () => {
    const { elements } = build(NESTED);
    const xs = lifelines(elements).map((line) => line.x);
    const [a = 0, b = 0, c = 0, d = 0] = xs;
    const rects = blockRects(elements).sort((p, q) => p.y - q.y);
    const [loop, alt] = rects;
    if (!loop || !alt) throw new Error('two blocks expected');
    expect(rects).toHaveLength(2);
    const label = (text: string) => {
      const arrow = arrows(elements).find((el) => labelOf(elements, el.id)?.text === text);
      if (!arrow) throw new Error(`no message "${text}"`);
      return { ...boxOf(labelOf(elements, arrow.id) ?? arrow), arrow };
    };
    for (const text of ['before', 'after']) expect(intersects(label(text), loop)).toBe(false);
    expect(label('before').y + label('before').h).toBeLessThan(loop.y);
    expect(label('after').y).toBeGreaterThan(loop.y + loop.h);
    expect([loop.x > a, loop.x < b, loop.x + loop.w > c, loop.x + loop.w < d]).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(inside(alt, loop)).toBe(true);
    expect(inside(label('ping'), loop)).toBe(true);
    expect(intersects(label('ping'), alt)).toBe(false);
    expect(label('ping').y + label('ping').h).toBeLessThan(alt.y);
    expect(inside(label('fail'), alt)).toBe(true);
    const check = textBox(elements, 'check');
    expect(inside(check, alt)).toBe(true);
    const bow = arrows(elements).find((el) => el.from.x === el.to.x);
    if (!bow) throw new Error('no message to itself');
    expect(inside(boxOf(bow), alt)).toBe(true);
    const middle = getArrowMidpoint(bow.from, bow.to, bow.bend);
    expect(inside({ ...middle, w: 0, h: 0 }, alt)).toBe(true);
    expect(inside(textBox(elements, 'loop: every minute'), loop)).toBe(true);
    expect(inside(textBox(elements, 'alt: ok'), alt)).toBe(true);
    const elseText = textBox(elements, 'else: not ok');
    expect(inside(elseText, alt)).toBe(true);
    const separators = shapes(elements).filter((s) => s.shape === 'line' && s.size.h === 0);
    expect(separators.map((s) => [s.position.x, s.size.w])).toEqual([[alt.x, alt.w]]);
    const y = separators[0]?.position.y ?? 0;
    expect(y).toBeGreaterThan(Math.max(check.y + check.h, bow.to.y));
    expect(y).toBeLessThanOrEqual(elseText.y);
  });

  it('draws blocks after the lifelines and before their rows, outer blocks first', () => {
    const { elements } = build(NESTED);
    const roots = elements.filter((el) => !('containerId' in el && el.containerId));
    const at = (pick: (el: CanvasElement) => boolean) =>
      roots.flatMap((el, i) => (pick(el) ? [i] : []));
    const isShape = (el: CanvasElement, shape: string) => el.type === 'shape' && el.shape === shape;
    const lifelineAt = at((el) => isShape(el, 'line') && boxOf(el).w === 0);
    const blockAt = at((el) => isShape(el, 'rectangle') && !labelOf(elements, el.id));
    const separatorAt = at((el) => isShape(el, 'line') && boxOf(el).h === 0);
    const rowAt = at((el) => el.type === 'text' || el.type === 'note' || el.type === 'arrow');
    const [outer, inner] = blockAt.flatMap((i) => {
      const el = roots[i];
      return el ? [boxOf(el)] : [];
    });
    if (!outer || !inner) throw new Error('two blocks expected');
    expect(blockAt).toHaveLength(2);
    expect(inside(inner, outer)).toBe(true);
    const blockParts = [...blockAt, ...separatorAt];
    expect(Math.max(...lifelineAt)).toBeLessThan(Math.min(...blockParts));
    expect(Math.max(...blockParts)).toBeLessThan(Math.min(...rowAt));
  });

  it('puts every element in one group', () => {
    const { elements } = build(RICH);
    const roots = elements.filter((el) => !('containerId' in el && el.containerId));
    expect(new Set(roots.map((el) => el.groupId)).size).toBe(1);
    expect(roots[0]?.groupId).toBeTruthy();
  });

  it('returns the kind and what was ignored or approximated', () => {
    const diagram = parseMermaid('sequenceDiagram\nactor U\nautonumber\nU-xU: me');
    expect(diagram.kind).toBe('sequence');
    expect(diagram.ignored).toEqual([{ line: 3, what: 'autonumber' }]);
    expect(diagram.approximated).toEqual([
      { line: 2, what: 'actor "U"', drawnAs: 'rectangle' },
      { line: 4, what: 'message with a cross end', drawnAs: 'arrow' },
      { line: 4, what: 'message from "U" to itself', drawnAs: 'curved arrow beside its lifeline' },
    ]);
  });
});

describe('importing a sequence diagram', () => {
  const made: { viewport: Viewport; container: HTMLDivElement }[] = [];
  afterEach(() => {
    for (const { viewport, container } of made.splice(0)) {
      viewport.destroy();
      container.remove();
    }
  });

  function board(): { viewport: Viewport; wrapper: HTMLElement } {
    const container = document.createElement('div');
    document.body.append(container);
    const viewport = new Viewport(container);
    made.push({ viewport, container });
    viewport.toolManager.register(new SelectTool());
    viewport.setTool('select');
    const wrapper = container.firstElementChild;
    if (!(wrapper instanceof HTMLElement)) throw new Error('no wrapper');
    return { viewport, wrapper };
  }

  const pointer = (target: HTMLElement, type: string, p: Point) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: p.x,
        clientY: p.y,
      }),
    );

  /** A point on the element, where a click selects it. */
  const pointOn = (el: CanvasElement): Point => {
    if (el.type === 'arrow') return getArrowMidpoint(el.from, el.to, el.bend);
    const box = boxOf(el);
    if (el.type === 'shape' && el.shape === 'rectangle' && el.fillColor === 'none')
      return { x: box.x, y: box.y + box.h / 2 };
    return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  };

  const places = (viewport: Viewport) =>
    viewport.store
      .getAll()
      .map((el) => (el.type === 'arrow' ? [el.from, el.to] : [el.position]))
      .flat();

  const rounded = (points: Point[]) =>
    points.map((p) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]);

  it('finds the arrow, note or text under a point inside a block, not the block', async () => {
    const { viewport } = board();
    await importMermaid(viewport, `sequenceDiagram\n${NESTED}`, { at: { x: 0, y: 0 } });
    const all = viewport.store.getAll();
    const blocks = all.filter(
      (el) => el.type === 'shape' && el.shape === 'rectangle' && !getBoundText(el, viewport.store),
    );
    expect(blocks).toHaveLength(2);
    const editable = (el: CanvasElement) =>
      isBoundTextContainer(el, viewport.store.elementRegistry);
    for (const el of all) {
      if (el.type === 'shape' || ('containerId' in el && el.containerId)) continue;
      const point =
        el.type === 'arrow'
          ? {
              x: el.from.x + (el.from.x === el.to.x ? 0 : Math.sign(el.to.x - el.from.x) * 6),
              y: el.from.y + (el.from.x === el.to.x ? 2 : 0),
            }
          : pointOn(el);
      if (!blocks.some((b) => inside({ ...point, w: 0, h: 0 }, boxOf(b)))) continue;
      expect(viewport.getElementAt(point)?.id, `${el.type} ${el.id}`).toBe(el.id);
      if (el.type === 'arrow') {
        // A double-tap edits the label of the topmost container with bound text there.
        expect(viewport.getElementAt(point, { match: editable })?.id).toBe(el.id);
      }
    }
  });

  it('inserts one undo step, and dragging any part moves the whole diagram', async () => {
    const { viewport, wrapper } = board();
    const undoCount = viewport.history.undoCount;
    const { ids } = await importMermaid(viewport, `sequenceDiagram\n${RICH}`, {
      at: { x: 0, y: 0 },
      select: false,
    });
    expect(viewport.history.undoCount).toBe(undoCount + 1);
    const roots = viewport.store.getAll().filter((el) => ids.includes(el.id));
    expect(roots.length).toBeGreaterThan(20);
    for (const el of roots) {
      const before = places(viewport);
      const start = viewport.camera.worldToScreen(pointOn(el));
      viewport.setSelection([]);
      pointer(wrapper, 'pointerdown', start);
      pointer(wrapper, 'pointermove', { x: start.x + 20, y: start.y + 10 });
      pointer(wrapper, 'pointermove', { x: start.x + 40, y: start.y + 30 });
      pointer(wrapper, 'pointerup', { x: start.x + 40, y: start.y + 30 });
      const zoom = viewport.camera.zoom;
      expect(rounded(places(viewport)), `${el.type} ${el.id}`).toEqual(
        rounded(before.map((p) => ({ x: p.x + 40 / zoom, y: p.y + 30 / zoom }))),
      );
      viewport.undo();
      expect(rounded(places(viewport))).toEqual(rounded(before));
    }
    viewport.undo();
    expect(viewport.store.count).toBe(0);
  });
});
