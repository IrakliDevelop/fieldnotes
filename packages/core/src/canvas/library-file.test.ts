/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createLibraryItem, parseLibrary, serializeLibrary } from './library-file';
import type { LibraryItem } from './library-file';
import { Viewport } from './viewport';
import { SelectTool } from '../tools/select-tool';
import {
  createArrow,
  createHtmlElement,
  createImage,
  createNote,
  createShape,
  createStroke,
  createText,
} from '../elements/element-factory';
import { createFrame } from '../elements/frame-element';
import { createBoundText } from '../elements/bound-text';
import { ElementStore } from '../elements/element-store';
import { getElementsBoundingBox } from '../elements/bounds';
import { setTextMeasurer } from '../elements/text-measure';
import { generateNKeysBetween } from '../core/fractional-index';
import type { CanvasElement } from '../elements/types';

const raw = (value: unknown) => value as never;

/** Gives each element a distinct order key, as a saved file has. */
function keyed(...elements: object[]): object[] {
  const keys = generateNKeysBetween(null, null, elements.length);
  return elements.map((el, i) => ({ ...el, index: keys[i] ?? '' }));
}

const file = (items: unknown[], stateVersion = 6) => ({
  type: 'fieldnotes/library',
  version: 1,
  stateVersion,
  items,
});

const rect = (x = 0, y = 0) => createShape({ position: { x, y }, size: { w: 100, h: 100 } });

function only(items: LibraryItem[] | null): CanvasElement[] {
  expect(items).toHaveLength(1);
  return items?.[0]?.elements ?? [];
}

let container: HTMLDivElement;
const viewports: Viewport[] = [];

function setup(): Viewport {
  const viewport = new Viewport(container);
  viewports.push(viewport);
  viewport.toolManager.register(new SelectTool());
  viewport.setTool('select');
  return viewport;
}

beforeEach(() => {
  setTextMeasurer((t) => t.length * 10);
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  container.remove();
  setTextMeasurer(null);
});

describe('parseLibrary', () => {
  it('round trip', () => {
    const items = parseLibrary(
      file([
        {
          id: 'one',
          name: 'Flow',
          elements: keyed(rect(), createNote({ position: { x: 5, y: 5 } })),
        },
        { id: 'two', elements: keyed(rect(40, 40)) },
      ]),
    );
    if (!items) throw new Error('expected items');
    const text = serializeLibrary(items);
    expect(JSON.parse(text)).toEqual({
      type: 'fieldnotes/library',
      version: 1,
      stateVersion: 6,
      items,
    });
    expect(parseLibrary(text)).toEqual(items);
  });

  it('takes a string or a parsed value', () => {
    const orphan = createShape({
      position: { x: 0, y: 0 },
      size: { w: 9, h: 9 },
      parentId: 'gone',
    });
    const value = file([{ id: 'one', elements: keyed(orphan, { ...rect(), ownerId: 'u' }) }]);
    const before = structuredClone(value);
    const parsed = parseLibrary(value);
    expect(parsed).toHaveLength(1);
    expect(parseLibrary(JSON.stringify(value))).toEqual(parsed);
    expect(value).toEqual(before);
  });

  it('orders parents before children', async () => {
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 400, h: 300 } });
    const shape = createShape({
      position: { x: 50, y: 50 },
      size: { w: 100, h: 100 },
      parentId: frame.id,
    });
    const label = createBoundText(shape, { text: 'go' });
    const elements = only(
      parseLibrary(file([{ id: 'one', elements: keyed(label, shape, frame) }])),
    );
    expect(elements.map((el) => el.id)).toEqual([frame.id, shape.id, label.id]);

    const viewport = setup();
    const ids = await viewport.insertElements(elements);
    expect(ids).toHaveLength(1);
    expect(viewport.store.getAll()).toHaveLength(3);
  });

  it('removes html elements and unsafe links', () => {
    const html = createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } });
    const child = createText({ position: { x: 5, y: 5 }, text: 'hi', parentId: html.id });
    const elements = only(
      parseLibrary(
        file([
          {
            id: 'one',
            elements: keyed(
              html,
              child,
              { ...createNote({ position: { x: 0, y: 0 } }), link: 'javascript:alert(1)' },
              { ...rect(), link: 'data:text/html,x' },
              { ...rect(), link: 'https://ok.test' },
            ),
          },
        ]),
      ),
    );
    expect(elements.map((el) => el.type)).toEqual(['text', 'note', 'shape', 'shape']);
    expect(elements[0]).not.toHaveProperty('parentId');
    expect(elements.flatMap((el) => (el.link === undefined ? [] : [el.link]))).toEqual([
      'https://ok.test',
    ]);
  });

  it('removes images with unsafe sources', () => {
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 400, h: 400 } });
    const image = (src: string, parentId?: string) =>
      createImage({ position: { x: 10, y: 10 }, size: { w: 20, h: 20 }, src, parentId });
    const bad = image('javascript:alert(1)', frame.id);
    const arrow = createArrow({
      from: { x: 300, y: 300 },
      to: { x: 20, y: 20 },
      toBinding: { elementId: bad.id },
    });
    const kept = image('https://ok.test/a.png');
    const elements = only(
      parseLibrary(
        file([{ id: 'one', elements: keyed(frame, bad, image('file:///x'), kept, arrow) }]),
      ),
    );
    expect(elements.filter((el) => el.type === 'image').map((el) => el.id)).toEqual([kept.id]);
    const parsedArrow = elements.find((el) => el.id === arrow.id);
    expect(parsedArrow).toBeDefined();
    expect(parsedArrow).not.toHaveProperty('toBinding');
  });

  it('strips host fields', () => {
    const elements = only(
      parseLibrary(
        file([
          { id: 'one', elements: keyed({ ...rect(), ownerId: 'u', audience: 'gm', editor: 'p' }) },
        ]),
      ),
    );
    for (const key of ['ownerId', 'audience', 'editor']) {
      expect(elements[0]).not.toHaveProperty(key);
    }
  });

  it('unregistered extension types are removed', () => {
    const extension = {
      id: 'ext',
      type: 'extension',
      extensionType: 'test:unknown',
      position: { x: 0, y: 0 },
      version: 1,
      locked: false,
      layerId: '',
      dataVersion: 1,
      data: {},
    };
    const label = { ...createText({ position: { x: 0, y: 0 }, text: 'l' }), containerId: 'ext' };
    const framed = createNote({ position: { x: 0, y: 0 }, parentId: 'ext' });
    const items = parseLibrary(
      file([
        { id: 'one', elements: keyed(extension, label, framed) },
        { id: 'empty', elements: keyed(extension) },
      ]),
    );
    const elements = only(items);
    expect(elements.map((el) => el.id)).toEqual([label.id, framed.id]);
    for (const el of elements) {
      expect(el).not.toHaveProperty('parentId');
      expect(el).not.toHaveProperty('containerId');
    }
    const store = new ElementStore();
    expect(() => {
      for (const el of elements) store.add(el);
    }).not.toThrow();
    expect(store.count).toBe(2);
  });

  it('a file from an older stateVersion migrates', () => {
    const stroke = {
      id: 'stroke_1',
      type: 'stroke',
      position: { x: 0, y: 0 },
      zIndex: 0,
      locked: false,
      points: [
        { x: 1, y: 2 },
        { x: 3, y: 4 },
      ],
      color: '#000',
      width: 2,
      opacity: 1,
    };
    const [el] = only(parseLibrary(file([{ id: 'one', elements: [stroke] }], 1)));
    expect(el?.index).toMatch(/^[a-zA-Z][0-9a-zA-Z]*$/);
    expect(el?.type === 'stroke' && el.points.map((p) => p.pressure)).toEqual([0.5, 0.5]);
  });

  it('rejects a newer stateVersion', () => {
    expect(parseLibrary(file([{ id: 'one', elements: keyed(rect()) }], 7))).toBeNull();
  });

  it('skips items with huge coordinates', () => {
    const items = parseLibrary(
      file([
        { id: 'far', elements: keyed(rect(2e9, 0)) },
        {
          id: 'long',
          elements: keyed(createArrow({ from: { x: 0, y: 0 }, to: { x: 0, y: -1e10 } })),
        },
        { id: 'ok', elements: keyed(rect(1e9, -1e9)) },
      ]),
    );
    expect(items?.map((item) => item.id)).toEqual(['ok']);
  });

  it.each([
    ['size', createShape({ position: { x: 0, y: 0 }, size: { w: 2e9, h: 10 } })],
    ['arrow from', createArrow({ from: { x: -2e9, y: 0 }, to: { x: 0, y: 0 } })],
    [
      'fixedSegments',
      createArrow({
        from: { x: 0, y: 0 },
        to: { x: 100, y: 100 },
        routing: 'elbow',
        fixedSegments: [{ axis: 'x', value: 2e9 }],
      }),
    ],
    [
      'stroke points',
      createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 0, y: 2e9, pressure: 0.5 },
        ],
      }),
    ],
    ['arrow bend', { ...createArrow({ from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }), bend: -2e9 }],
  ])('skips an item with a huge %s', (_field, element) => {
    const items = parseLibrary(
      file([
        { id: 'huge', elements: keyed(element) },
        { id: 'ok', elements: keyed(rect()) },
      ]),
    );
    expect(items?.map((item) => item.id)).toEqual(['ok']);
  });

  it.each([[42], [{}]])('removes a non-string link %j', (link) => {
    const [el] = only(parseLibrary(file([{ id: 'one', elements: keyed({ ...rect(), link }) }])));
    expect(el).toBeDefined();
    expect(el).not.toHaveProperty('link');
  });

  it('skips an item with repeated element ids', () => {
    const shape = rect();
    const items = parseLibrary(
      file([
        { id: 'twice', elements: keyed(shape, { ...shape, position: { x: 50, y: 50 } }) },
        { id: 'ok', elements: keyed(rect()) },
      ]),
    );
    expect(items?.map((item) => item.id)).toEqual(['ok']);
  });

  it('each cap', () => {
    const item = { id: 'one', elements: keyed(rect()) };
    const padded = (length: number) => {
      const json = JSON.stringify(file([item]));
      return json + ' '.repeat(length - json.length);
    };
    expect(parseLibrary(padded(16 * 1024 * 1024))).toHaveLength(1);
    expect(parseLibrary(padded(16 * 1024 * 1024 + 1))).toBeNull();

    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...item, id: `i${i}` }));
    expect(parseLibrary(file(many(1000)))).toHaveLength(1000);
    expect(parseLibrary(file(many(1001)))).toBeNull();

    const big = (n: number) =>
      file([{ id: 'big', elements: keyed(...Array.from({ length: n }, () => rect())) }]);
    expect(only(parseLibrary(big(2000)))).toHaveLength(2000);
    expect(parseLibrary(big(2001))).toBeNull();
  });

  it('skips bad items, keeps good ones', () => {
    const good = { id: 'good', elements: keyed(rect()) };
    const items = parseLibrary(
      file([
        42,
        { id: '', elements: keyed(rect()) },
        { id: 'a', elements: 'x' },
        { id: 'b', elements: [{ id: 's', type: 'shape' }] },
        good,
      ]),
    );
    expect(items?.map((item) => item.id)).toEqual(['good']);
  });

  it('a repeated id gets a new id', () => {
    const items = parseLibrary(
      file([
        { id: 'x', elements: keyed(rect()) },
        { id: 'x', elements: keyed(rect()) },
      ]),
    );
    expect(items).toHaveLength(2);
    expect(items?.[0]?.id).toBe('x');
    expect(items?.[1]?.id).toMatch(/^library_/);
  });

  it('names', () => {
    const items = parseLibrary(
      file([
        { id: 'a', name: 42, elements: keyed(rect()) },
        { id: 'b', name: 'n'.repeat(300), elements: keyed(rect()) },
      ]),
    );
    expect(items?.[0]).not.toHaveProperty('name');
    expect(items?.[1]?.name).toBe('n'.repeat(200));
  });

  it.each([
    ['nope'],
    ['{}'],
    [null],
    [[]],
    [{ ...file([]), version: 2 }],
    [{ ...file([]), version: '1' }],
    [{ ...file([]), stateVersion: 0 }],
    [{ ...file([]), stateVersion: 1.5 }],
    [{ ...file([]), type: 'fieldnotes/clipboard' }],
    [{ ...file([]), items: {} }],
  ])('junk is null: %j', (input) => {
    expect(parseLibrary(raw(input))).toBeNull();
  });
});

describe('serializeLibrary', () => {
  it('serializeLibrary strips html and host fields', () => {
    const html = createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } });
    const shape = rect();
    const hosted = { ...shape, ownerId: 'u', audience: 'gm', editor: 'p' };
    const text = serializeLibrary([{ id: 'i', elements: [html, hosted] }]);
    const elements: unknown = JSON.parse(text).items[0].elements;
    expect(elements).toEqual([shape]);
    expect(hosted.ownerId).toBe('u');
  });
});

describe('createLibraryItem', () => {
  it('item closure and origin', () => {
    const viewport = setup();
    const frame = createFrame({ position: { x: 100, y: 100 }, size: { w: 400, h: 300 } });
    const note = createNote({ position: { x: 120, y: 140 }, parentId: frame.id });
    const shape = createShape({
      position: { x: 250, y: 150 },
      size: { w: 100, h: 100 },
      parentId: frame.id,
    });
    const label = createBoundText(shape, { text: 'go' });
    const outside = createNote({ position: { x: 700, y: 100 } });
    const arrow = createArrow({
      from: { x: 300, y: 200 },
      to: { x: 800, y: 150 },
      fromBinding: { elementId: shape.id },
      toBinding: { elementId: outside.id },
    });
    for (const el of [frame, note, shape, label, outside, arrow]) viewport.store.add(el);
    viewport.setSelection([frame.id]);

    const item = createLibraryItem(viewport);
    if (!item) throw new Error('expected an item');
    expect(item.id).toMatch(/^library_/);
    expect(new Set(item.elements.map((el) => el.id))).toEqual(
      new Set([frame.id, note.id, shape.id, label.id]),
    );
    const at = (id: string) => item.elements.find((el) => el.id === id)?.position;
    expect(at(frame.id)).toEqual({ x: 0, y: 0 });
    expect(at(note.id)).toEqual({ x: 20, y: 40 });
    expect(at(shape.id)).toEqual({ x: 150, y: 50 });
    expect(getElementsBoundingBox(item.elements)).toMatchObject({ x: 0, y: 0 });
    expect(viewport.store.getById(frame.id)?.position).toEqual({ x: 100, y: 100 });

    const arrowItem = createLibraryItem(viewport, [arrow.id]);
    if (!arrowItem) throw new Error('expected an arrow item');
    expect(arrowItem.elements.map((el) => el.id)).toEqual([arrow.id]);
    expect(arrowItem.elements[0]).not.toHaveProperty('fromBinding');
    expect(arrowItem.elements[0]).not.toHaveProperty('toBinding');
    expect(getElementsBoundingBox(arrowItem.elements)).toMatchObject({ x: 0, y: 0 });
  });

  it('createLibraryItem leaves html out and returns null when nothing remains', () => {
    const viewport = setup();
    const html = createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } });
    const shape = rect(60, 60);
    viewport.store.add(html);
    viewport.store.add(shape);
    expect(createLibraryItem(viewport, [html.id])).toBeNull();
    expect(createLibraryItem(viewport, [html.id, shape.id])?.elements.map((el) => el.id)).toEqual([
      shape.id,
    ]);
  });

  it('createLibraryItem names', () => {
    const viewport = setup();
    const shape = rect();
    viewport.store.add(shape);
    expect(createLibraryItem(viewport, [shape.id], '  Flow  ')?.name).toBe('Flow');
    expect(createLibraryItem(viewport, [shape.id], '   ')).not.toHaveProperty('name');
  });
});
