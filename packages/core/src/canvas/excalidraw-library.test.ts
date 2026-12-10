import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { convertExcalidrawLibrary } from './excalidraw-library';
import { parseLibrary, serializeLibrary } from './library-file';
import type { ExcalidrawConversion } from './excalidraw-library';
import { getArrowMidpoint } from '../elements/arrow-geometry';
import { setTextMeasurer } from '../elements/text-measure';
import flowchart from './__fixtures__/excalidraw/flowchart.excalidrawlib?raw';
import skippedFixture from './__fixtures__/excalidraw/skipped.excalidrawlib?raw';
import v1 from './__fixtures__/excalidraw/v1.excalidrawlib?raw';
import v2EachType from './__fixtures__/excalidraw/v2-each-type.excalidrawlib?raw';
import type {
  ArrowElement,
  CanvasElement,
  ShapeElement,
  StrokeElement,
  TextElement,
} from '../elements/types';

const FIXTURES = new Map([
  ['v2-each-type.excalidrawlib', v2EachType],
  ['v1.excalidrawlib', v1],
  ['flowchart.excalidrawlib', flowchart],
  ['skipped.excalidrawlib', skippedFixture],
]);

function convert(name: string): ExcalidrawConversion {
  const text = FIXTURES.get(name);
  if (text === undefined) throw new Error(`no fixture ${name}`);
  const result = convertExcalidrawLibrary(text);
  if (!result) throw new Error(`${name} did not convert`);
  return result;
}

function elementsOf(result: ExcalidrawConversion, index: number): CanvasElement[] {
  return result.items[index]?.elements ?? [];
}

const shapes = (elements: CanvasElement[]) =>
  elements.filter((e): e is ShapeElement => e.type === 'shape');
const arrows = (elements: CanvasElement[]) =>
  elements.filter((e): e is ArrowElement => e.type === 'arrow');
const texts = (elements: CanvasElement[]) =>
  elements.filter((e): e is TextElement => e.type === 'text');
const libWith = (elements: unknown[]) => ({
  type: 'excalidrawlib',
  version: 2,
  libraryItems: [{ id: 'i', elements }],
});
const ownCount = (skipped: Record<string, number> | undefined, key: string): unknown =>
  skipped && Object.getOwnPropertyDescriptor(skipped, key)?.value;
const strokeOf = (elements: CanvasElement[]) =>
  elements.find((e): e is StrokeElement => e.type === 'stroke');

beforeEach(() => {
  setTextMeasurer((text) => text.length * 10);
});

afterEach(() => {
  setTextMeasurer(null);
});

describe('convertExcalidrawLibrary', () => {
  it('maps each type', () => {
    const result = convert('v2-each-type.excalidrawlib');
    expect(result.skipped).toEqual({});
    expect(result.items.map((item) => item.name)).toEqual([
      'Grouped boxes',
      'Ellipse',
      'Diamond',
      'Line',
      'Polyline',
      'Scribble',
      'Dot',
      'Text',
      'Elbow',
      'Curve',
      'Turned',
      'Box',
    ]);
    expect(result.items[0]?.id).toBe('item-rect');
    expect(result.items[2]?.id).toBe('shared');
    expect(result.items[3]?.id).toMatch(/\S/);
    expect(result.items[3]?.id).not.toBe('shared');

    const [rect, outer, inner] = shapes(elementsOf(result, 0));
    expect(rect).toMatchObject({
      shape: 'rectangle',
      position: { x: 10, y: 20 },
      size: { w: 100, h: 60 },
      rotation: 0.5,
      strokeColor: '#1e1e1e',
      strokeWidth: 2,
      fillColor: '#a5d8ff',
      link: 'https://example.test',
      locked: true,
    });
    expect(rect?.groupId).toMatch(/\S/);
    expect(outer?.groupId).toBe(rect?.groupId);
    expect(inner?.groupId).toMatch(/\S/);
    expect(inner?.groupId).not.toBe(rect?.groupId);
    expect(outer).toMatchObject({ fillColor: 'none', locked: false });
    expect(outer).not.toHaveProperty('link');

    expect(elementsOf(result, 1)).toEqual([
      expect.objectContaining({
        shape: 'ellipse',
        fillColor: 'none',
        strokeColor: '#e03131',
        strokeWidth: 1,
      }),
    ]);
    const [diamond] = elementsOf(result, 2);
    expect(diamond).toMatchObject({
      shape: 'diamond',
      size: { w: 120, h: 80 },
      fillColor: '#ffc9c9',
    });
    expect(diamond).not.toHaveProperty('strokeStyle');

    expect(elementsOf(result, 3)).toEqual([
      expect.objectContaining({
        shape: 'line',
        position: { x: 10, y: 10 },
        size: { w: 100, h: 40 },
        flip: true,
      }),
    ]);
    expect(strokeOf(elementsOf(result, 4))).toMatchObject({
      position: { x: 5, y: 5 },
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 10, y: 0, pressure: 0.5 },
        { x: 10, y: 10, pressure: 0.5 },
        { x: 0, y: 10, pressure: 0.5 },
      ],
      color: '#2f9e44',
      width: 4,
      opacity: 0.5,
    });
    expect(strokeOf(elementsOf(result, 5))).toMatchObject({
      position: { x: 30, y: 40 },
      points: [
        { x: 0, y: 0, pressure: 0.2 },
        { x: 4, y: 2, pressure: 0.6 },
        { x: 8, y: 6, pressure: 0.9 },
      ],
      width: 1,
      opacity: 0.8,
    });
    expect(strokeOf(elementsOf(result, 6))).toMatchObject({
      position: { x: 7, y: 8 },
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 0, y: 0, pressure: 0.5 },
      ],
      opacity: 1,
    });

    expect(elementsOf(result, 7)).toEqual([
      expect.objectContaining({
        type: 'text',
        position: { x: 0, y: 0 },
        text: 'Hello',
        fontSize: 20,
        color: '#1971c2',
        textAlign: 'center',
      }),
    ]);

    expect(arrows(elementsOf(result, 8))).toEqual([
      expect.objectContaining({
        from: { x: 0, y: 0 },
        to: { x: 100, y: 80 },
        strokeStyle: 'dotted',
        routing: 'elbow',
        bend: 0,
      }),
    ]);
    const [curve] = arrows(elementsOf(result, 9));
    expect(curve).toMatchObject({ from: { x: 10, y: 10 }, to: { x: 110, y: 10 }, bend: -50 });
    expect(curve).not.toHaveProperty('routing');
    const mid = curve ? getArrowMidpoint(curve.from, curve.to, curve.bend) : { x: NaN, y: NaN };
    expect(Math.hypot(mid.x - 60, mid.y + 15)).toBeLessThan(0.5);
    // Points (0,0) and (100,0) turned a quarter clockwise about their box centre (50,0).
    const [turned] = arrows(elementsOf(result, 10));
    expect(turned?.from.x).toBeCloseTo(50);
    expect(turned?.from.y).toBeCloseTo(-50);
    expect(turned?.to.x).toBeCloseTo(50);
    expect(turned?.to.y).toBeCloseTo(50);

    const [frame, framed] = elementsOf(result, 11);
    expect(frame).toMatchObject({
      type: 'extension',
      extensionType: 'core:frame',
      position: { x: 0, y: 0 },
      size: { w: 240, h: 160 },
      data: { title: 'Box' },
    });
    expect(framed).toMatchObject({ shape: 'rectangle', parentId: frame?.id });
  });

  it('reads version 1', () => {
    const { items, skipped } = convert('v1.excalidrawlib');
    expect(skipped).toEqual({});
    expect(items).toHaveLength(2);
    const [first, second] = items;
    expect(first?.name).toBeUndefined();
    expect(second?.name).toBeUndefined();
    expect(first?.id).toMatch(/\S/);
    expect(second?.id).toMatch(/\S/);
    expect(first?.id).not.toBe(second?.id);
    expect(first?.elements).toEqual([expect.objectContaining({ shape: 'rectangle' })]);
    const [ellipse, text] = second?.elements ?? [];
    expect(ellipse).toMatchObject({ shape: 'ellipse' });
    expect(text).toMatchObject({ type: 'text', text: 'Box', position: { x: 10, y: 50 } });
    expect(text).not.toHaveProperty('containerId');
    expect(text).not.toHaveProperty('parentId');
  });

  it('converts an angled arrow with 200,000 points', () => {
    const points = Array.from({ length: 200_000 }, (_, i) => [i, 0]);
    const result = convertExcalidrawLibrary({
      type: 'excalidrawlib',
      version: 2,
      libraryItems: [
        { id: 'long', elements: [{ type: 'arrow', x: 0, y: 0, angle: Math.PI / 2, points }] },
      ],
    });
    // (0,0) and (199999,0) turned a quarter about their box centre (99999.5, 0).
    const [arrow] = arrows(result?.items[0]?.elements ?? []);
    expect(arrow?.from.x).toBeCloseTo(99999.5);
    expect(arrow?.from.y).toBeCloseTo(-99999.5);
    expect(arrow?.to.x).toBeCloseTo(99999.5);
    expect(arrow?.to.y).toBeCloseTo(99999.5);
  });

  it('keeps a bound flowchart bound', () => {
    const result = convert('flowchart.excalidrawlib');
    expect(result.skipped).toEqual({});
    const elements = elementsOf(result, 0);
    const frame = elements.find((e) => e.type === 'extension');
    expect(frame).toMatchObject({ data: { title: 'Flow' }, size: { w: 600, h: 240 } });
    const [start, ok, done, rule] = shapes(elements);
    expect([start?.shape, ok?.shape, done?.shape]).toEqual(['rectangle', 'diamond', 'ellipse']);

    const labelOf = (container: CanvasElement | undefined) =>
      texts(elements).find((t) => t.containerId !== undefined && t.containerId === container?.id);
    expect(labelOf(start)).toMatchObject({ text: 'Start', parentId: start?.id });
    expect(labelOf(ok)).toMatchObject({ text: 'OK?', parentId: ok?.id });
    expect(labelOf(done)).toMatchObject({ text: 'Done', parentId: done?.id });
    expect(texts(elements)).toHaveLength(5);
    const later = texts(elements).find((t) => t.text === 'later');
    expect(later).toMatchObject({ position: { x: 430, y: 130 } });
    expect(later).not.toHaveProperty('containerId');
    expect(later).not.toHaveProperty('parentId');

    const [first, second, third, toRule, toZig] = arrows(elements);
    expect(labelOf(second)).toMatchObject({ text: 'yes', parentId: second?.id });
    expect(first).toMatchObject({
      from: { x: 80, y: 90 },
      to: { x: 280, y: 90 },
      fromBinding: { elementId: start?.id },
      toBinding: { elementId: ok?.id },
    });
    expect(second).toMatchObject({
      from: { x: 280, y: 90 },
      to: { x: 480, y: 90 },
      fromBinding: { elementId: ok?.id },
      toBinding: { elementId: done?.id },
    });
    expect(third).toMatchObject({
      from: { x: 280, y: 90 },
      to: { x: 280, y: 200 },
      fromBinding: { elementId: ok?.id },
    });
    expect(third).not.toHaveProperty('toBinding');
    expect(rule).toMatchObject({ shape: 'line', position: { x: 20, y: 300 } });
    expect(toRule).toMatchObject({
      from: { x: 70, y: 300 },
      to: { x: 70, y: 330 },
      fromBinding: { elementId: rule?.id },
    });
    // A three-point line becomes a stroke, which arrows cannot bind to.
    expect(toZig).toMatchObject({ from: { x: 150, y: 365 }, to: { x: 200, y: 365 } });
    expect(toZig).not.toHaveProperty('toBinding');

    const children = elements.filter((e) => frame && e.parentId === frame.id).map((e) => e.id);
    expect(children.sort()).toEqual(
      [start, ok, done, first, second, third].map((e) => e?.id).sort(),
    );
  });
  it('counts what it skips', () => {
    const result = convert('skipped.excalidrawlib');
    expect(result.skipped).toEqual({
      image: 1,
      embeddable: 1,
      iframe: 1,
      magicframe: 1,
      deleted: 1,
      frame: 1,
      arrow: 2,
    });
    const elements = elementsOf(result, 0);
    expect(elements.some((e) => e.type === 'extension')).toBe(false);
    const [child, box] = shapes(elements);
    expect(child).toMatchObject({ shape: 'ellipse', position: { x: 305, y: 5 } });
    expect(child).not.toHaveProperty('parentId');
    const pic = texts(elements).find((t) => t.text === 'Pic');
    expect(pic).toMatchObject({ position: { x: 0, y: 60 } });
    expect(pic).not.toHaveProperty('containerId');
    expect(pic).not.toHaveProperty('parentId');
    const [toImage] = arrows(elements);
    expect(toImage).toMatchObject({ from: { x: 100, y: 100 }, to: { x: 40, y: 30 } });
    expect(toImage).not.toHaveProperty('toBinding');
    expect(box).toMatchObject({ shape: 'rectangle', position: { x: 200, y: 200 } });
  });

  it('self-loops and coincident ends', () => {
    const elements = elementsOf(convert('skipped.excalidrawlib'), 0);
    const [toImage, loop, textToText, textToBox, ...rest] = arrows(elements);
    expect(toImage).toMatchObject({ from: { x: 100, y: 100 } });
    expect(rest).toEqual([]);
    expect(loop).toMatchObject({ from: { x: 300, y: 220 }, to: { x: 300, y: 240 } });
    expect(textToText).toMatchObject({ from: { x: 400, y: 300 }, to: { x: 450, y: 300 } });
    expect(textToBox).toMatchObject({ from: { x: 400, y: 350 }, to: { x: 450, y: 350 } });
    for (const arrow of [loop, textToText, textToBox]) {
      expect(arrow).not.toHaveProperty('fromBinding');
      expect(arrow).not.toHaveProperty('toBinding');
    }
    const dropped = convertExcalidrawLibrary(
      libWith([
        {
          id: 'a',
          type: 'arrow',
          x: 0,
          y: 0,
          points: [
            [0, 0],
            [0, 0],
          ],
        },
        { id: 't', type: 'text', x: 5, y: 5, text: 'kept', containerId: 'a' },
      ]),
    );
    expect(dropped?.skipped).toEqual({ arrow: 1 });
    expect(dropped?.items[0]?.elements).toEqual([
      expect.objectContaining({ type: 'text', text: 'kept', position: { x: 5, y: 5 } }),
    ]);
  });

  it('malformed elements are skipped, never thrown', () => {
    const result = convertExcalidrawLibrary(
      libWith([
        null,
        7,
        {},
        { type: 'rectangle' },
        { type: 'rectangle', x: 'a', y: 0 },
        { type: 'rectangle', x: 0, y: 0, width: 1e10, height: 5 },
        { type: 'rectangle', x: 0, y: 0, width: -5, height: 5 },
        { type: 'arrow', x: 0, y: 0, points: 'no' },
        { type: 'text', x: 0, y: 0, fontSize: -3 },
        { type: 'freedraw', x: 0, y: 0, points: [[0, 0]], opacity: 400 },
        {
          type: 'line',
          x: 0,
          y: 0,
          points: [
            [0, 0],
            ['a', 1],
          ],
        },
        { type: 'rectangle', x: 0, y: 0, width: 5, height: 5, strokeColor: 'x'.repeat(300) },
        { type: 'rectangle', id: 'r', x: 0, y: 0, width: 10, height: 10 },
        { type: 'rectangle', id: 'r', x: 5, y: 5, width: 10, height: 10 },
        { type: 'text', x: 0, y: 0, text: 'big', fontSize: 1e10, strokeColor: '#e03131' },
        { type: 'ellipse', x: 0, y: 0, width: 5, height: 5, strokeWidth: 2e9 },
        { type: 'x'.repeat(100), x: 0, y: 0 },
      ]),
    );
    expect(result?.skipped).toEqual({
      unknown: 3,
      rectangle: 5,
      arrow: 1,
      line: 1,
      ['x'.repeat(64)]: 1,
    });
    expect(result?.items).toHaveLength(1);
    const elements = result?.items[0]?.elements ?? [];
    const [empty, big] = texts(elements);
    expect(empty).toMatchObject({ fontSize: 16 });
    expect(big).toMatchObject({ text: 'big', fontSize: 16, color: '#e03131' });
    expect(strokeOf(elements)).toMatchObject({ opacity: 1 });
    const [long, r, ellipse] = shapes(elements);
    expect(long).toMatchObject({ size: { w: 5, h: 5 }, strokeColor: '#000000' });
    expect(r).toMatchObject({ position: { x: 0, y: 0 } });
    expect(ellipse).toMatchObject({ shape: 'ellipse', strokeWidth: 2 });
  });

  it('counts proto-named types correctly', () => {
    const skipped = convertExcalidrawLibrary(
      libWith([
        { type: '__proto__', x: 0, y: 0 },
        { type: 'constructor', x: 0, y: 0 },
        { type: 'constructor', x: 0, y: 0 },
      ]),
    )?.skipped;
    expect(ownCount(skipped, '__proto__')).toBe(1);
    expect(ownCount(skipped, 'constructor')).toBe(2);
  });

  it('round-trips through the library file', () => {
    for (const name of [
      'v2-each-type.excalidrawlib',
      'flowchart.excalidrawlib',
      'skipped.excalidrawlib',
    ]) {
      const { items } = convert(name);
      expect(parseLibrary(serializeLibrary(items))).toEqual(
        items.map((item) => ({
          ...item,
          elements: item.elements.map((e) => ({ ...e, layerId: 'default-layer' })),
        })),
      );
    }
  });

  const box = { type: 'rectangle', x: 0, y: 0, width: 10, height: 10 };
  it.each([
    ['a huge font size', [{ type: 'text', x: 0, y: 0, text: 'big', fontSize: 1e9 }, box], {}, 2],
    [
      'an arrow whose offset end passes 1e9',
      [
        {
          type: 'arrow',
          x: 9e8,
          y: 0,
          points: [
            [0, 0],
            [9e8, 0],
          ],
        },
        box,
      ],
      { arrow: 1 },
      1,
    ],
    [
      'a curve whose bend passes 1e9',
      [
        {
          type: 'arrow',
          x: 0,
          y: 0,
          points: [
            [-1e9, 0],
            [0, 1e9],
            [1e9, 0],
          ],
        },
        box,
      ],
      { error: 2 },
      0,
    ],
    [
      'a turned arrow whose rotated end passes 1e9',
      [
        {
          type: 'arrow',
          x: 0,
          y: 0,
          angle: Math.PI / 4,
          points: [
            [0, 0],
            [1e9, 1e9],
          ],
        },
        box,
      ],
      { arrow: 1 },
      1,
    ],
  ])('keeps every item through the library file with %s', (_, elements, skipped, count) => {
    const result = convertExcalidrawLibrary(libWith(elements));
    expect(result?.skipped).toEqual(skipped);
    const items = result?.items ?? [];
    expect(items.flatMap((item) => item.elements)).toHaveLength(count);
    expect(parseLibrary(serializeLibrary(items))).toEqual(
      items.map((item) => ({
        ...item,
        elements: item.elements.map((e) => ({ ...e, layerId: 'default-layer' })),
      })),
    );
  });

  it('cuts a long item name as the library file does', () => {
    const result = convertExcalidrawLibrary({
      type: 'excalidrawlib',
      version: 2,
      libraryItems: [{ id: 'long', name: 'n'.repeat(300), elements: [box] }],
    });
    const items = result?.items ?? [];
    expect(items[0]?.name).toBe('n'.repeat(200));
    expect(parseLibrary(serializeLibrary(items))?.[0]?.name).toBe('n'.repeat(200));
  });

  it('returns null for anything that is not an Excalidraw library', () => {
    for (const input of [
      '',
      'not json',
      '{}',
      '[]',
      null,
      3,
      { type: 'excalidraw', elements: [] },
      { type: 'excalidrawlib', version: 2 },
      { type: 'fieldnotes/library', version: 1, stateVersion: 6, items: [] },
    ])
      expect(convertExcalidrawLibrary(input)).toBeNull();
  });

  it('caps', () => {
    const items = (count: number) => ({
      type: 'excalidrawlib',
      version: 2,
      libraryItems: Array.from({ length: count }, () => ({ elements: [] })),
    });
    expect(convertExcalidrawLibrary(items(1000))).toEqual({ items: [], skipped: {} });
    expect(convertExcalidrawLibrary(items(1001))).toBeNull();
    const v1 = {
      type: 'excalidrawlib',
      version: 1,
      library: Array.from({ length: 1001 }, () => []),
    };
    expect(convertExcalidrawLibrary(v1)).toBeNull();

    expect(convertExcalidrawLibrary(libWith(Array(2000).fill(null)))?.skipped).toEqual({
      unknown: 2000,
    });
    expect(convertExcalidrawLibrary(libWith(Array(2001).fill(null)))).toBeNull();

    const pointed = (type: string, count: number) =>
      libWith([{ type, x: 0, y: 0, points: Array.from({ length: count }, (_, i) => [i, i % 2]) }]);
    for (const type of ['freedraw', 'line']) {
      expect(convertExcalidrawLibrary(pointed(type, 100_000))?.items).toHaveLength(1);
      expect(convertExcalidrawLibrary(pointed(type, 100_001))).toBeNull();
    }

    const file = '{"type":"excalidrawlib","version":2,"libraryItems":[]}';
    expect(convertExcalidrawLibrary(file.padEnd(16 * 1024 * 1024))).toEqual({
      items: [],
      skipped: {},
    });
    expect(convertExcalidrawLibrary(file.padEnd(16 * 1024 * 1024 + 1))).toBeNull();
  });

  it('never fetches', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      for (const name of FIXTURES.keys()) convert(name);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});
