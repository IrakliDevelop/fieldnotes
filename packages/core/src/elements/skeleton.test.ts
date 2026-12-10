import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildElements } from './skeleton';
import { writeBoundText } from './bound-text';
import { getDefaultElementRegistry } from './default-registry';
import { createShape } from './element-factory';
import { ElementStore } from './element-store';
import { setTextMeasurer } from './text-measure';
import type { CanvasElement, ShapeElement, TextElement } from './types';
import { CANVAS_STATE_VERSION, parseElements } from '../core/state-serializer';
import { isValidIndexKey } from '../core/fractional-index';

const raw = (value: unknown) => value as never;

beforeEach(() => {
  setTextMeasurer((text) => text.length * 10);
});

afterEach(() => {
  setTextMeasurer(null);
});

function textOf(elements: CanvasElement[], containerId: string): TextElement | undefined {
  return elements.find((e): e is TextElement => e.type === 'text' && e.containerId === containerId);
}

describe('buildElements', () => {
  it('builds a note with plain text escaped', () => {
    const [note] = buildElements([{ type: 'note', x: 5, y: 6, text: 'a < b\nc' }]);
    expect(note).toMatchObject({
      type: 'note',
      position: { x: 5, y: 6 },
      size: { w: 200, h: 100 },
      text: 'a &lt; b<br>c',
    });
  });

  it('passes html through the sanitiser', () => {
    const [note, text] = buildElements([
      { type: 'note', x: 0, y: 0, html: true, text: '<b onclick="a()">x</b><img src="z">' },
      { type: 'text', x: 0, y: 0, html: true, text: '<b onclick="a()">x</b><img src="z">' },
    ]);
    expect(note).toMatchObject({ text: '<b>x</b>' });
    expect(text).toMatchObject({ text: '<b>x</b>' });
  });

  it('sizes text to its longest line, or wraps at width', () => {
    const [free, wrapped] = buildElements([
      { type: 'text', x: 1, y: 2, text: 'hello' },
      { type: 'text', x: 0, y: 0, text: 'aaaa bbbb cccc', width: 120 },
    ]);
    // 'hello' is 50 px wide plus 2 px padding each side; one 16 px line is 22.4 px tall plus padding.
    expect(free).toMatchObject({
      type: 'text',
      position: { x: 1, y: 2 },
      size: { w: 54, h: 26.4 },
      fontSize: 16,
      color: '#1a1a1a',
      wrap: false,
      autoResize: true,
    });
    // 116 px of content width fits 'aaaa bbbb' (90 px) but not the third word: two lines.
    expect(wrapped).toMatchObject({ size: { w: 120, h: 48.8 }, wrap: true, autoResize: true });
  });

  it('labels grow shapes as typing does', () => {
    const kinds = ['rectangle', 'ellipse', 'diamond'] as const;
    const built = buildElements(
      kinds.map((shape) => ({
        type: 'shape',
        shape,
        x: 10,
        y: 20,
        width: 100,
        height: 10,
        label: 'Go',
      })),
    );
    const store = new ElementStore();
    const deps = {
      store,
      registry: getDefaultElementRegistry(),
      isLayerLocked: () => false,
      transaction: (run: () => void) => run(),
      requestRender: () => undefined,
    };
    const builtShapes = built.filter((e): e is ShapeElement => e.type === 'shape');
    expect(builtShapes.map((s) => s.shape)).toEqual(kinds);
    expect(builtShapes[0]?.size).toEqual({ w: 100, h: 42.4 });
    for (const shape of builtShapes) {
      const bare = createShape({
        shape: shape.shape,
        position: { x: 10, y: 20 },
        size: { w: 100, h: 10 },
      });
      store.add(bare);
      const labelId = writeBoundText(bare.id, 'Go', deps);
      const typed = store.getById(bare.id);
      const typedLabel = labelId === undefined ? undefined : store.getById(labelId);
      const label = textOf(built, shape.id);
      expect(typed).toMatchObject({ position: shape.position, size: shape.size });
      expect(typedLabel).toMatchObject({
        position: label?.position,
        size: label?.size,
        text: 'Go',
      });
    }
  });

  it('adding the built elements to a store moves nothing', () => {
    const built = buildElements([
      {
        type: 'shape',
        shape: 'diamond',
        x: 0,
        y: 0,
        width: 100,
        height: 10,
        label: 'Go',
        rotation: 0.3,
      },
      { type: 'shape', x: 200, y: 0, label: { text: 'Big', fontSize: 30, color: '#ff0000' } },
      { type: 'note', x: 0, y: 300, text: 'n' },
    ]);
    const store = new ElementStore();
    for (const element of built) store.add(element);
    for (const element of built) expect(store.getById(element.id)).toEqual(element);
  });

  it('builds images and strokes', () => {
    const [image, stroke] = buildElements([
      { type: 'image', x: 1, y: 2, src: 'https://x.test/a.png', alt: 'A' },
      {
        type: 'stroke',
        x: 100,
        y: 100,
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 5, pressure: 1 },
        ],
      },
    ]);
    expect(image).toMatchObject({
      type: 'image',
      position: { x: 1, y: 2 },
      size: { w: 300, h: 200 },
      src: 'https://x.test/a.png',
      alt: 'A',
    });
    expect(stroke).toMatchObject({
      type: 'stroke',
      position: { x: 100, y: 100 },
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 10, y: 5, pressure: 1 },
      ],
    });
  });

  it('applies rotation, locked, link and groups', () => {
    const [a, b, c] = buildElements([
      {
        type: 'shape',
        x: 0,
        y: 0,
        group: 'g',
        rotation: 0.3,
        locked: true,
        link: 'https://a.test',
      },
      { type: 'note', x: 0, y: 0, group: 'g' },
      { type: 'note', x: 0, y: 0, group: 'h' },
    ]);
    expect(a).toMatchObject({ rotation: 0.3, locked: true, link: 'https://a.test' });
    expect(a?.groupId).toEqual(expect.any(String));
    expect(b?.groupId).toBe(a?.groupId);
    expect(c?.groupId).toEqual(expect.any(String));
    expect(c?.groupId).not.toBe(a?.groupId);
    expect(b?.locked).toBe(false);
  });

  it.each([
    ['', false],
    ['', true],
    ['<br>', true],
  ])('builds no bound text for the empty label %j (html %s)', (text, html) => {
    const built = buildElements([
      { type: 'shape', x: 0, y: 0, width: 100, height: 10, label: { text, html } },
    ]);
    expect(built).toHaveLength(1);
    expect(built[0]).toMatchObject({ size: { w: 100, h: 10 } });
  });

  it('keeps flip on lines only', () => {
    const [line, rectangle] = buildElements([
      { type: 'shape', shape: 'line', x: 0, y: 0, flip: true },
      { type: 'shape', x: 0, y: 0, flip: true },
    ]);
    expect(line).toMatchObject({ flip: true });
    expect(rectangle).not.toHaveProperty('flip');
  });

  it('keeps a labelled shape group on the shape only', () => {
    const [shape, label] = buildElements([{ type: 'shape', x: 0, y: 0, group: 'g', label: 'x' }]);
    expect(shape?.groupId).toEqual(expect.any(String));
    expect(label).toMatchObject({ type: 'text', containerId: shape?.id, parentId: shape?.id });
    expect(label?.groupId).toBeUndefined();
  });

  it('treats ids and groups named like Object members as plain names', () => {
    const built = buildElements([
      { type: 'note', x: 0, y: 0, id: '__proto__', group: 'constructor' },
      { type: 'note', x: 0, y: 0, id: 'toString', group: '__proto__' },
    ]);
    expect(built).toHaveLength(2);
    expect(built[0]?.groupId).toEqual(expect.any(String));
    expect(built[1]?.groupId).toEqual(expect.any(String));
    expect(built[0]?.groupId).not.toBe(built[1]?.groupId);
  });

  it('assigns increasing valid index keys and empty layer ids', () => {
    const built = buildElements([
      { type: 'shape', x: 0, y: 0, label: 'a' },
      { type: 'note', x: 0, y: 0 },
      { type: 'text', x: 0, y: 0, text: 't' },
    ]);
    expect(built).toHaveLength(4);
    const indexes = built.map((e) => e.index);
    for (const index of indexes) expect(isValidIndexKey(index)).toBe(true);
    expect([...indexes].sort()).toEqual(indexes);
    expect(new Set(indexes).size).toBe(4);
    for (const element of built) expect(element.layerId).toBe('');
  });

  it('output passes parseElements', () => {
    const built = buildElements([
      { type: 'shape', shape: 'diamond', x: 0, y: 0, label: 'a', group: 'g' },
      { type: 'shape', shape: 'line', x: 0, y: 0, flip: true },
      { type: 'note', x: 0, y: 0, text: 'n' },
      { type: 'text', x: 0, y: 0, text: 't', width: 80 },
      { type: 'image', x: 0, y: 0, src: 'https://x.test/a.png' },
      {
        type: 'stroke',
        x: 0,
        y: 0,
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
      },
    ]);
    expect(parseElements(built, CANVAS_STATE_VERSION, getDefaultElementRegistry())).toHaveLength(7);
  });

  it.each([
    [[{ type: 'circle', x: 0, y: 0 }], 'Skeleton 0: unknown type "circle"'],
    [
      [
        { type: 'note', x: 0, y: 0, id: 'a' },
        { type: 'note', x: 0, y: 0, id: 'a' },
      ],
      'Skeleton 1: duplicate id "a"',
    ],
    [
      [{ type: 'shape', shape: 'line', x: 0, y: 0, label: 'x' }],
      'Skeleton 0: a line cannot have a label',
    ],
    [[{ type: 'note', x: Number.NaN, y: 0 }], 'Skeleton 0: x must be a finite number'],
    [
      [{ type: 'note', x: 0, y: 0, rotation: Infinity }],
      'Skeleton 0: rotation must be a finite number',
    ],
    [[{ type: 'shape', x: 0, y: 0, width: -1 }], 'Skeleton 0: width must be a non-negative number'],
    [
      [{ type: 'image', x: 0, y: 0, src: 'a', height: Infinity }],
      'Skeleton 0: height must be a non-negative number',
    ],
    [
      [{ type: 'text', x: 0, y: 0, text: 'a', width: -5 }],
      'Skeleton 0: width must be a non-negative number',
    ],
    [
      [{ type: 'text', x: 0, y: 0, text: 'a', fontSize: 0 }],
      'Skeleton 0: fontSize must be positive',
    ],
    [
      [{ type: 'shape', x: 0, y: 0, label: { text: 'a', fontSize: -1 } }],
      'Skeleton 0: fontSize must be positive',
    ],
    [
      [{ type: 'shape', x: 0, y: 0, strokeWidth: -2 }],
      'Skeleton 0: strokeWidth must be a non-negative number',
    ],
    [
      [
        {
          type: 'stroke',
          x: 0,
          y: 0,
          width: -1,
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
      ],
      'Skeleton 0: width must be a non-negative number',
    ],
    [
      [
        {
          type: 'stroke',
          x: 0,
          y: 0,
          opacity: 2,
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
      ],
      'Skeleton 0: opacity must be between 0 and 1',
    ],
    [
      [
        {
          type: 'stroke',
          x: 0,
          y: 0,
          points: [
            { x: 0, y: 0, pressure: 3 },
            { x: 1, y: 1 },
          ],
        },
      ],
      'Skeleton 0: pressure must be between 0 and 1',
    ],
    [
      [
        {
          type: 'stroke',
          x: 0,
          y: 0,
          points: [
            { x: 0, y: Number.NaN },
            { x: 1, y: 1 },
          ],
        },
      ],
      'Skeleton 0: y must be a finite number',
    ],
    [
      [{ type: 'stroke', x: 0, y: 0, points: [{ x: 0, y: 0 }] }],
      'Skeleton 0: a stroke needs at least two points',
    ],
    [
      [
        { type: 'note', x: 0, y: 0 },
        { type: 'note', x: 0, y: 0, fontSize: 0 },
      ],
      'Skeleton 1: fontSize must be positive',
    ],
  ])('throws %#', (skeletons, message) => {
    expect(() => buildElements(raw(skeletons))).toThrow(message);
  });
});
