import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { convertExcalidrawLibrary } from './excalidraw-library';
import type { ExcalidrawConversion } from './excalidraw-library';
import { getArrowMidpoint } from '../elements/arrow-geometry';
import { setTextMeasurer } from '../elements/text-measure';
import flowchart from './__fixtures__/excalidraw/flowchart.excalidrawlib?raw';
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
});
