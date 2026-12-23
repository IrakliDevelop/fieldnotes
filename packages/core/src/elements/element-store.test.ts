// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { ElementStore, forkStore } from './element-store';
import * as strokeCache from './stroke-cache';
import { getElementBounds } from './element-bounds';
import { ElementRegistry } from './element-registry';
import { HistoryRecorder } from '../history/history-recorder';
import { HistoryStack } from '../history/history-stack';
import { createStroke, createArrow, createShape, createText, createImage } from './element-factory';
import { createBoundText } from './bound-text';
import { getArrowLabelAnchor } from './arrow-geometry';
import { setTextMeasurer } from './text-measure';
import { createFrame } from './frame-element';
import type {
  CanvasElement,
  ExtensionElementEnvelope,
  BaseElement,
  ElementTypeDefinition,
  NoteElement,
  ShapeElement,
  StrokeElement,
  TextElement,
} from './types';

function shapeOf(store: ElementStore, id: string): ShapeElement {
  const element = store.getById(id);
  if (!element || element.type !== 'shape') throw new Error('expected shape element');
  return element;
}

function textOf(store: ElementStore, id: string): TextElement {
  const element = store.getById(id);
  if (!element || element.type !== 'text') throw new Error('expected text element');
  return element;
}

function extensionOf(store: ElementStore, id: string): ExtensionElementEnvelope {
  const element = store.getById(id);
  if (!element || element.type !== 'extension') throw new Error('expected extension element');
  return element;
}

function fullCanvasDefinition(): ElementTypeDefinition<BaseElement> {
  return {
    type: 'test:full',
    legacyTypes: [],
    fullCanvas: true,
    decodeLegacy: (raw) => raw as unknown as BaseElement,
    validateData: () => true,
    unwrap: (element) => element,
    wrap: (element) => ({ ...element, type: 'extension', extensionType: 'test:full', data: {} }),
    bounds: () => null,
  };
}

function fullCanvas(id: string, parentId?: string): ExtensionElementEnvelope {
  return {
    id,
    type: 'extension',
    extensionType: 'test:full',
    position: { x: 0, y: 0 },
    index: 'a1',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
    ...(parentId === undefined ? {} : { parentId }),
  };
}

function makeNote(overrides: Partial<NoteElement> = {}): NoteElement {
  return {
    id: 'note-1',
    type: 'note',
    position: { x: 0, y: 0 },
    size: { w: 200, h: 100 },
    text: 'Hello',
    backgroundColor: '#ffeb3b',
    textColor: '#000000',
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    ...overrides,
  };
}

function clipExtension(id: string): ExtensionElementEnvelope {
  return {
    id,
    type: 'extension',
    extensionType: 'test:clip',
    position: { x: 0, y: 0 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
  };
}

function clipRegistry(): ElementRegistry {
  const registry = new ElementRegistry();
  registry.register<ExtensionElementEnvelope>({
    type: 'test:clip',
    legacyTypes: [],
    renderMode: 'canvas',
    decodeLegacy: () => {
      throw new Error('no legacy');
    },
    validateData: () => true,
    unwrap: (element) => element,
    wrap: (element) => element,
    bounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
    clipBounds: () => ({ x: 10, y: 10, w: 20, h: 20 }),
  });
  return registry;
}

function boundExtensionRegistry(
  grow: boolean,
  shrink = false,
  onGrow?: () => void,
): ElementRegistry {
  const registry = new ElementRegistry();
  registry.register<ExtensionElementEnvelope>({
    type: 'test:bound-extension',
    legacyTypes: [],
    renderMode: 'canvas',
    decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
    validateData: () => true,
    unwrap: (element) => element,
    wrap: (element) => element,
    bounds: (element) => ({
      x: element.position.x,
      y: element.position.y,
      w: element.data['width'] === 60 ? 60 : 40,
      h: element.data['grown'] === true ? (shrink ? 5 : 30) : 10,
    }),
    boundTextLayout: (element) => ({
      box: {
        x: element.position.x,
        y: element.position.y,
        w: element.data['width'] === 60 ? 60 : 40,
        h: element.data['grown'] === true ? (shrink ? 5 : 30) : 10,
      },
      ...(grow
        ? {
            grow: (current) => {
              onGrow?.();
              return { ...current, data: { ...current.data, grown: true, width: 60 } };
            },
          }
        : {}),
    }),
  });
  return registry;
}

function boundExtension(id: string): ExtensionElementEnvelope {
  return {
    id,
    type: 'extension',
    extensionType: 'test:bound-extension',
    position: { x: 0, y: 0 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
  };
}

function makeStroke(overrides: Partial<StrokeElement> = {}): StrokeElement {
  return {
    id: 'stroke-1',
    type: 'stroke',
    position: { x: 0, y: 0 },
    points: [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 10, y: 10, pressure: 0.5 },
    ],
    color: '#000',
    width: 2,
    opacity: 1,
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    ...overrides,
  };
}

function makeText(overrides: Partial<TextElement> = {}): TextElement {
  return {
    id: 'text-1',
    type: 'text',
    position: { x: 0, y: 0 },
    size: { w: 200, h: 28 },
    text: 'Hello',
    fontSize: 16,
    color: '#000000',
    textAlign: 'left',
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    ...overrides,
  };
}

describe('ElementStore', () => {
  it('prepares bound-text add growth and its arrow label before emitting', () => {
    const store = new ElementStore();
    const shape = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 30 } }),
      id: 'shape',
    };
    const arrow = {
      ...createArrow({ from: { x: 50, y: 15 }, to: { x: 200, y: 15 } }),
      id: 'arrow',
      fromBinding: { elementId: shape.id, focus: 0, gap: 0 },
    };
    const label = {
      ...createBoundText(arrow, { text: 'label' }),
      id: 'label',
      size: { w: 50, h: 20 },
    };
    const text = {
      ...createBoundText(shape, { text: 'large' }),
      id: 'text',
      size: { w: 84, h: 116 },
    };
    store.add(shape);
    store.add(arrow);
    store.add(label, { origin: 'remote' });
    const events: string[] = [];
    store.on('add', ({ id }) => {
      expect(shapeOf(store, shape.id).size).toEqual({ w: 100, h: 132 });
      const currentArrow = store.getById(arrow.id);
      expect(currentArrow?.type === 'arrow' ? currentArrow.from : undefined).toEqual({
        x: 50,
        y: 66,
      });
      expect(textOf(store, label.id).position.x).toBeCloseTo(125, 3);
      expect(textOf(store, label.id).position.y).toBeCloseTo(22, 3);
      events.push(`add:${id}`);
    });
    store.on('update', ({ current }) => {
      expect(shapeOf(store, shape.id).size).toEqual({ w: 100, h: 132 });
      const currentArrow = store.getById(arrow.id);
      expect(currentArrow?.type === 'arrow' ? currentArrow.from : undefined).toEqual({
        x: 50,
        y: 66,
      });
      events.push(`update:${current.id}`);
    });

    store.add(text);

    expect(events).toEqual(['add:text', 'update:shape', 'update:arrow', 'update:label']);
    expect(textOf(store, label.id).position.x).toBeCloseTo(125, 3);
    expect(textOf(store, label.id).position.y).toBeCloseTo(22, 3);
  });

  it('measures and grows the first local bound text child immediately', () => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const rectangle = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 50, h: 28 } }),
        id: 'rectangle',
      };
      const text = {
        ...createBoundText(rectangle, { text: 'one two three four' }),
        id: 'text',
      };
      store.add(rectangle);
      const updates = vi.fn();
      store.on('update', updates);

      store.add(text);

      const measuredText = textOf(store, text.id);
      const grownRectangle = shapeOf(store, rectangle.id);
      expect(measure).toHaveBeenCalled();
      expect(measuredText.size.h).toBeGreaterThan(28);
      expect(grownRectangle.size.h).toBe(measuredText.size.h + 16);
      expect(measuredText.position.x + measuredText.size.w / 2).toBe(
        grownRectangle.position.x + grownRectangle.size.w / 2,
      );
      expect(measuredText.position.y + measuredText.size.h / 2).toBe(
        grownRectangle.position.y + grownRectangle.size.h / 2,
      );
      expect(updates).toHaveBeenCalledTimes(1);
      expect(store.getVersion(text.id)).toBe(0);

      const arrow = { ...createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }), id: 'a' };
      const geometry = { from: arrow.from, to: arrow.to, bend: arrow.bend };
      const label = { ...createBoundText(arrow, { text: 'label' }), id: 'label' };
      store.add(arrow);
      store.add(label);

      const measuredLabel = textOf(store, label.id);
      expect(measuredLabel.size.w).toBe(104);
      expect(measuredLabel.size.h).toBeCloseTo(23.6);
      expect(measuredLabel.position.x).toBe(-2);
      expect(measuredLabel.position.y).toBeCloseTo(-11.8);
      expect(store.getById(arrow.id)).toMatchObject(geometry);
    } finally {
      setTextMeasurer(null);
    }
  });

  it('centres an explicit arrow-label size patch using its supplied width', () => {
    const store = new ElementStore();
    const arrow = {
      ...createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }),
      id: 'arrow',
    };
    const label = { ...createBoundText(arrow, { text: 'label' }), id: 'label' };
    store.add(arrow);
    store.add(label, { origin: 'remote' });

    store.update(label.id, { size: { w: 13, h: 26.4 } });

    const laidOut = textOf(store, label.id);
    const anchor = getArrowLabelAnchor(arrow, () => null);
    expect(laidOut.size).toEqual({ w: 13, h: 26.4 });
    expect({
      x: laidOut.position.x + laidOut.size.w / 2,
      y: laidOut.position.y + laidOut.size.h / 2,
    }).toEqual(anchor);
  });

  describe('a diamond-bound arrow label', () => {
    const labelled = () => {
      const store = new ElementStore();
      const diamond = {
        ...createShape({ shape: 'diamond', position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }),
        id: 'd',
      };
      const arrow = {
        ...createArrow({
          from: { x: -50, y: -50 },
          to: { x: 50, y: 50 },
          toBinding: { elementId: 'd' },
        }),
        id: 'arrow',
      };
      const label = { ...createBoundText(arrow, { text: 'label' }), id: 'label' };
      store.add(diamond);
      store.add(arrow);
      store.add(label);
      return store;
    };
    const centre = (store: ElementStore) => {
      const { position, size } = textOf(store, 'label');
      return { x: position.x + size.w / 2, y: position.y + size.h / 2 };
    };

    it('sits at the clipped midpoint', () => {
      const store = labelled();
      expect(centre(store).x).toBeCloseTo(-12.5, 1);
      expect(centre(store).y).toBeCloseTo(-12.5, 1);
    });

    it('follows the clipped midpoint when the arrow moves', () => {
      const store = labelled();
      store.update('arrow', { from: { x: -30, y: -30 } });
      expect(centre(store).x).toBeCloseTo(-2.5, 1);
      expect(centre(store).y).toBeCloseTo(-2.5, 1);
    });
  });

  it('replaces an explicit rectangle-text width with the content width', () => {
    const store = new ElementStore();
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 200, h: 60 } }),
      id: 'rectangle',
    };
    const text = { ...createBoundText(rectangle, { text: 'label' }), id: 'text' };
    store.add(rectangle);
    store.add(text, { origin: 'remote' });

    store.update(text.id, { size: { w: 50, h: 26.4 } });

    const laidOut = textOf(store, text.id);
    expect(laidOut.size).toEqual({ w: 184, h: 26.4 });
    expect(laidOut.position.x + laidOut.size.w / 2).toBe(100);
  });

  it('uses the content width when adding canonical rectangle text', () => {
    const store = new ElementStore();
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
      id: 'rectangle',
    };
    const text = createText({
      position: { x: 0, y: 0 },
      parentId: rectangle.id,
      containerId: rectangle.id,
      text: 'label',
      size: { w: 20, h: 26.4 },
    });

    store.add(rectangle);
    store.add(text);

    expect(textOf(store, text.id).size).toEqual({ w: 84, h: 26.4 });
    expect(textOf(store, text.id).position).toEqual({ x: 8, y: 16.8 });
  });

  it('does not traverse the element map for an unlabelled arrow update', () => {
    const store = new ElementStore();
    const arrow = {
      ...createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }),
      id: 'arrow',
    };
    store.add(arrow);
    store.getAll();
    const elements = (store as unknown as { elements: Map<string, CanvasElement> }).elements;
    const iterate = vi.spyOn(elements, Symbol.iterator);
    const values = vi.spyOn(elements, 'values');

    try {
      store.update(arrow.id, { to: { x: 120, y: 0 } });

      expect(iterate).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
    } finally {
      iterate.mockRestore();
      values.mockRestore();
    }
  });

  it('does not traverse the element map when adding bound text that grows its container', () => {
    const store = new ElementStore();
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 30 } }),
      id: 'rectangle',
    };
    const text = {
      ...createBoundText(rectangle, { text: 'large', index: 'a1' }),
      id: 'text',
      size: { w: 84, h: 116 },
    };
    store.add(rectangle);
    store.getAll();
    const elements = (store as unknown as { elements: Map<string, CanvasElement> }).elements;
    const iterate = vi.spyOn(elements, Symbol.iterator);
    const values = vi.spyOn(elements, 'values');

    try {
      store.add(text);

      expect(shapeOf(store, rectangle.id).size).toEqual({ w: 100, h: 132 });
      expect(iterate).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
    } finally {
      iterate.mockRestore();
      values.mockRestore();
    }
  });

  it('preserves fitted text and skips a no-op derived layout for same geometry', () => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const rectangle = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'rectangle',
      };
      const text = {
        ...createBoundText(rectangle, { text: 'fitted' }),
        id: 'text',
        position: { x: 8, y: 9 },
        size: { w: 84, h: 42 },
      };
      measure.mockClear();
      store.add(rectangle);
      store.add(text, { origin: 'remote' });
      const updates: string[] = [];
      store.on('update', ({ current }) => updates.push(current.id));

      store.update(rectangle.id, { position: { x: 0, y: 0 } });

      expect(measure).not.toHaveBeenCalled();
      expect(textOf(store, text.id).size.h).toBe(42);
      expect(store.getVersion(text.id)).toBe(0);
      expect(updates).toEqual([rectangle.id]);
    } finally {
      setTextMeasurer(null);
    }
  });

  it('lays out and grows the first local bound text update atomically', () => {
    setTextMeasurer(() => 100);
    try {
      const store = new ElementStore();
      const rectangle = {
        ...createShape({ position: { x: 10, y: 20 }, size: { w: 100, h: 60 } }),
        id: 'rectangle',
        rotation: Math.PI / 2,
      };
      const text = { ...createBoundText(rectangle), id: 'text' };
      store.add(rectangle);
      store.add(text, { origin: 'remote' });
      const update = vi.fn();
      store.on('update', update);

      store.update(text.id, { text: 'a a a a a' });

      const laidOutText = store.getById(text.id);
      expect(laidOutText).toMatchObject({ size: { w: 84, h: 116 }, rotation: Math.PI / 2 });
      expect(laidOutText?.position).toMatchObject({ x: -18 });
      expect(laidOutText?.position.y).toBeCloseTo(-8);
      const grownRectangle = store.getById(rectangle.id);
      expect(grownRectangle).toMatchObject({ size: { w: 100, h: 132 } });
      expect(grownRectangle?.position.x).toBeCloseTo(-26);
      expect(grownRectangle?.position.y).toBeCloseTo(-16);
      expect(update).toHaveBeenCalledTimes(2);
    } finally {
      setTextMeasurer(null);
    }
  });

  it.each([
    ['move', { position: { x: 40, y: 30 } }],
    ['rotate', { rotation: Math.PI / 2 }],
    ['height-only resize', { size: { w: 100, h: 90 } }],
  ] as const)('repositions fitted bound text without measuring on %s', (_name, partial) => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const shape = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'shape',
      };
      const text = {
        ...createBoundText(shape, { text: 'fitted' }),
        id: 'text',
        size: { w: 84, h: 42 },
      };
      store.add(shape);
      store.add(text, { origin: 'remote' });
      measure.mockClear();

      store.update(shape.id, partial);

      expect(measure).not.toHaveBeenCalled();
      expect(store.getById(text.id)).toMatchObject({ size: { w: 84, h: 42 } });
    } finally {
      setTextMeasurer(null);
    }
  });

  it('lays out bound text when a line becomes a rectangle', () => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const line = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 }, shape: 'line' }),
        id: 'line',
      };
      const text = {
        ...createText({
          position: { x: 999, y: 999 },
          size: { w: 20, h: 42 },
          parentId: line.id,
          containerId: line.id,
          text: 'label',
        }),
        id: 'text',
      };
      store.add(line);
      store.add(text);
      measure.mockClear();

      store.update(line.id, { shape: 'rectangle' });

      expect(measure).toHaveBeenCalled();
      expect(textOf(store, text.id)).toMatchObject({
        position: { x: 8, y: 16.8 },
        size: { w: 84, h: 26.4 },
      });
    } finally {
      setTextMeasurer(null);
    }
  });

  it('measures once for a width change and snaps a direct bound-text move back to center', () => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const shape = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'shape',
      };
      const text = {
        ...createBoundText(shape, { text: 'fitted' }),
        id: 'text',
        size: { w: 84, h: 42 },
      };
      store.add(shape);
      store.add(text);
      measure.mockClear();

      store.update(shape.id, { size: { w: 160, h: 60 } });

      expect(measure).toHaveBeenCalledTimes(1);
      expect(store.getById(text.id)).toMatchObject({ size: { w: 144, h: 26.4 } });
      store.update(text.id, { position: { x: 700, y: 800 } });
      expect(store.getById(text.id)?.position).toEqual({ x: 8, y: 16.8 });
    } finally {
      setTextMeasurer(null);
    }
  });

  it('installs grown shape, arrow, and label before one event each', () => {
    setTextMeasurer(() => 100);
    try {
      const store = new ElementStore();
      const shape = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'shape',
      };
      const text = {
        ...createBoundText(shape, { text: 'small' }),
        id: 'text',
        size: { w: 84, h: 42 },
      };
      const arrow = {
        ...createArrow({ from: { x: 50, y: 30 }, to: { x: 200, y: 30 } }),
        id: 'arrow',
        fromBinding: { elementId: shape.id, focus: 0, gap: 0 },
      };
      const label = {
        ...createBoundText(arrow, { text: 'label' }),
        id: 'label',
        size: { w: 50, h: 20 },
      };
      store.add(shape);
      store.add(text, { origin: 'remote' });
      store.add(arrow);
      store.add(label, { origin: 'remote' });
      const versions = new Map(
        [shape, text, arrow, label].map((element) => [element.id, store.getVersion(element.id)]),
      );
      const events: string[] = [];
      store.on('update', ({ current }) => {
        const finalArrow = store.getById(arrow.id);
        const finalLabel = store.getById(label.id);
        expect(shapeOf(store, shape.id).size.h).toBe(132);
        expect(textOf(store, text.id).size.h).toBe(116);
        expect(finalArrow?.type === 'arrow' && finalArrow.from).toEqual({ x: 50, y: 66 });
        expect(finalLabel?.position.x).toBeCloseTo(125, 3);
        expect(finalLabel?.position.y).toBeCloseTo(32, 3);
        events.push(current.id);
      });

      store.update(text.id, { text: 'a a a a a' });

      expect(events).toHaveLength(4);
      for (const id of [shape.id, text.id, arrow.id, label.id]) {
        expect(store.getVersion(id)).toBe((versions.get(id) ?? -1) + 1);
      }
    } finally {
      setTextMeasurer(null);
    }
  });

  it('replays supplied container and text geometry without a derived measurement or event', () => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const shape = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'shape',
      };
      const text = {
        ...createBoundText(shape, { text: 'fitted' }),
        id: 'text',
        size: { w: 84, h: 42 },
      };
      store.add(shape);
      store.add(text, { origin: 'remote' });
      measure.mockClear();
      const events: string[] = [];
      store.on('update', ({ current }) => events.push(current.id));

      store.updateMany([
        { id: shape.id, partial: { position: { x: 20, y: 30 }, size: { w: 140, h: 90 } } },
        { id: text.id, partial: { position: { x: 24, y: 34 }, size: { w: 70, h: 50 } } },
      ]);

      expect(measure).not.toHaveBeenCalled();
      expect(events).toEqual([shape.id, text.id]);
      expect(store.getById(shape.id)).toMatchObject({
        position: { x: 20, y: 30 },
        size: { w: 140, h: 90 },
      });
      expect(store.getById(text.id)).toMatchObject({
        position: { x: 24, y: 34 },
        size: { w: 70, h: 50 },
      });
    } finally {
      setTextMeasurer(null);
    }
  });

  it('lays out the final first bound text child after a batch detaches its predecessor', () => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const shape = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'shape',
      };
      const first = {
        ...createBoundText(shape, { text: 'first' }),
        id: 'first',
        index: 'a1',
      };
      const second = {
        ...createBoundText(shape, { text: 'second' }),
        id: 'second',
        index: 'a2',
        position: { x: 999, y: 999 },
      };
      store.add(shape);
      store.add(first, { origin: 'remote' });
      store.add(second, { origin: 'remote' });
      measure.mockClear();

      store.updateMany([
        { id: shape.id, partial: { size: { w: 200, h: 60 } } },
        { id: first.id, partial: { parentId: undefined, containerId: undefined } },
      ]);

      expect(textOf(store, first.id)).toMatchObject({
        parentId: undefined,
        containerId: undefined,
      });
      expect(measure).toHaveBeenCalled();
      expect(textOf(store, second.id)).toMatchObject({
        position: { x: 8, y: 16.8 },
        size: { w: 184, h: 26.4 },
      });
    } finally {
      setTextMeasurer(null);
    }
  });

  it.each(['remote', 'host'] as const)('does not derive bound text for %s metadata', (origin) => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const shape = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'shape',
      };
      const text = {
        ...createBoundText(shape, { text: 'fitted' }),
        id: 'text',
        size: { w: 84, h: 42 },
      };
      store.add(shape);
      store.add(text, { origin: 'remote' });
      measure.mockClear();

      store.update(shape.id, { size: { w: 160, h: 60 } }, { origin });

      expect(measure).not.toHaveBeenCalled();
      expect(textOf(store, text.id).size).toEqual({ w: 84, h: 42 });
    } finally {
      setTextMeasurer(null);
    }
  });

  it('does not emit or bump derived text for an equal geometry update', () => {
    const store = new ElementStore();
    const shape = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
      id: 'shape',
    };
    const text = {
      ...createBoundText(shape, { text: 'fitted' }),
      id: 'text',
      size: { w: 84, h: 42 },
    };
    store.add(shape);
    store.add(text);
    const version = store.getVersion(text.id);
    const events: string[] = [];
    store.on('update', ({ current }) => events.push(current.id));

    store.update(shape.id, { size: { w: 100, h: 60 } });

    expect(events).toEqual([shape.id]);
    expect(store.getVersion(text.id)).toBe(version);
  });

  it('positions added text in an extension’s grown box', () => {
    const registry = new ElementRegistry();
    registry.register<ExtensionElementEnvelope>({
      type: 'test:growing-extension',
      legacyTypes: [],
      renderMode: 'canvas',
      decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
      validateData: () => true,
      unwrap: (element) => element,
      wrap: (element) => element,
      bounds: (element) => {
        const height = element.data['height'];
        return {
          x: element.position.x,
          y: element.position.y,
          w: 100,
          h: typeof height === 'number' ? height : 10,
        };
      },
      boundTextLayout: (element) => {
        const height = element.data['height'];
        return {
          box: {
            x: element.position.x,
            y: element.position.y,
            w: 100,
            h: typeof height === 'number' ? height : 10,
          },
          grow: (current, nextHeight) => ({
            ...current,
            data: { ...current.data, height: nextHeight },
          }),
        };
      },
    });
    const store = new ElementStore(registry);
    const extension: ExtensionElementEnvelope = {
      id: 'extension',
      type: 'extension',
      extensionType: 'test:growing-extension',
      position: { x: 20, y: 10 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: { height: 10 },
    };
    const text = createText({
      position: { x: 0, y: 0 },
      parentId: extension.id,
      containerId: extension.id,
      text: 'fitted',
      size: { w: 20, h: 26.4 },
    });

    store.add(extension);
    store.add(text);

    expect(extensionOf(store, extension.id).data['height']).toBe(26.4);
    expect(textOf(store, text.id).size).toEqual({ w: 100, h: 26.4 });
    expect(textOf(store, text.id).position).toEqual({ x: 20, y: 10 });
  });

  it.each([
    ['without grow', false, false, false],
    ['with accepted grow', true, false, true],
    ['with shrinking grow', true, true, false],
  ] as const)(
    'keeps extension overflow unless the registered adapter accepts growth %s',
    (_name, grow, shrink, grows) => {
      const store = new ElementStore(boundExtensionRegistry(grow, shrink));
      const extension = boundExtension('extension');
      const text = {
        ...createBoundText(extension, { text: 'fitted' }),
        id: 'text',
        size: { w: 40, h: 20 },
      };
      store.add(extension);
      store.add(text);

      store.update(text.id, { position: { x: 1, y: 1 } });

      expect(extensionOf(store, extension.id).data['grown']).toBe(grows ? true : undefined);
      expect(textOf(store, text.id).size.w).toBe(grows ? 60 : 40);
    },
  );

  it('remeasures exactly once at an extension adapter’s returned width', () => {
    const measure = vi.fn(() => 10);
    const grow = vi.fn();
    setTextMeasurer(measure);
    try {
      const store = new ElementStore(boundExtensionRegistry(true, false, grow));
      const extension = boundExtension('extension');
      const text = {
        ...createBoundText(extension, { text: 'fitted' }),
        id: 'text',
        size: { w: 40, h: 20 },
      };
      store.add(extension);
      store.add(text);
      measure.mockClear();
      grow.mockClear();

      store.update(text.id, { text: 'a a a a a' });

      expect(grow).toHaveBeenCalledTimes(1);
      expect(textOf(store, text.id).size).toEqual({ w: 60, h: 48.8 });
    } finally {
      setTextMeasurer(null);
    }
  });

  it('lays out each first text once in a multi-container geometry batch with arrow labels', () => {
    const measure = vi.fn(() => 100);
    setTextMeasurer(measure);
    try {
      const store = new ElementStore();
      const first = {
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'first',
      };
      const second = {
        ...createShape({ position: { x: 200, y: 0 }, size: { w: 100, h: 60 } }),
        id: 'second',
      };
      const firstText = {
        ...createBoundText(first, { text: 'fitted' }),
        id: 'first-text',
        size: { w: 84, h: 42 },
      };
      const secondText = {
        ...createBoundText(second, { text: 'fitted' }),
        id: 'second-text',
        size: { w: 84, h: 42 },
      };
      const arrow = {
        ...createArrow({ from: { x: 50, y: 30 }, to: { x: 250, y: 30 } }),
        id: 'arrow',
      };
      const label = {
        ...createBoundText(arrow, { text: 'label' }),
        id: 'label',
        size: { w: 50, h: 20 },
      };
      for (const element of [first, second, firstText, secondText, arrow, label])
        store.add(element);
      measure.mockClear();

      store.updateMany([
        { id: first.id, partial: { size: { w: 160, h: 60 } } },
        { id: second.id, partial: { size: { w: 160, h: 60 } } },
      ]);

      expect(measure).toHaveBeenCalledTimes(1);
      expect(textOf(store, firstText.id).size.w).toBe(144);
      expect(textOf(store, secondText.id).size.w).toBe(144);
    } finally {
      setTextMeasurer(null);
    }
  });

  it('does not rescan prepared batches for each unbound geometry update', () => {
    const store = new ElementStore();
    const batchSize = 64;
    const shapes = Array.from({ length: batchSize }, (_, index) => ({
      ...createShape({ position: { x: index, y: 0 }, size: { w: 100, h: 60 } }),
      id: `shape-${index}`,
    }));
    for (const shape of shapes) store.add(shape);
    const find = vi.spyOn(Array.prototype, 'find');
    const some = vi.spyOn(Array.prototype, 'some');
    try {
      find.mockClear();
      some.mockClear();

      store.updateMany(
        shapes.map((shape) => ({
          id: shape.id,
          partial: { position: { x: shape.position.x + 1, y: shape.position.y + 1 } },
        })),
      );

      expect(find).toHaveBeenCalledTimes(batchSize);
      expect(some.mock.calls.length).toBeLessThanOrEqual(2 * batchSize + 2);
    } finally {
      find.mockRestore();
      some.mockRestore();
    }
  });

  it('rebuilds clip projection after local and inherited registry registration changes', () => {
    const parentRegistry = new ElementRegistry();
    const registry = new ElementRegistry(parentRegistry);
    const store = new ElementStore(registry);
    const root = clipExtension('root');
    const child = makeNote({ id: 'child', parentId: root.id, position: { x: 12, y: 12 } });
    store.add(root);
    store.add(child);
    expect(store.getEffectiveClip(child.id)).toBeUndefined();
    expect(store.getAll().map((element) => element.id)).toEqual([root.id, child.id]);
    parentRegistry.register({
      type: 'test:clip',
      legacyTypes: [],
      renderMode: 'canvas',
      decodeLegacy: (raw) => raw as never,
      validateData: () => true,
      unwrap: (element) => element,
      wrap: (element) => element,
      bounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
      clipBounds: () => ({ x: 10, y: 10, w: 20, h: 20 }),
    });
    expect(store.getEffectiveClip(child.id)).toEqual({ x: 10, y: 10, w: 20, h: 20 });
    expect(store.queryPoint({ x: 15, y: 15 }).map((element) => element.id)).toContain(child.id);
    parentRegistry.unregister('test:clip');
    expect(store.getEffectiveClip(child.id)).toBeUndefined();
    expect(store.queryPoint({ x: 15, y: 15 }).map((element) => element.id)).not.toContain(child.id);
  });

  it('queries only the positive-area visible intersection of a clipped descendant', () => {
    const store = new ElementStore(clipRegistry());
    const root = clipExtension('root');
    const child = makeNote({
      id: 'child',
      parentId: root.id,
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
      index: 'a1',
    });
    store.add(root);
    store.add(child);
    expect(store.queryPoint({ x: 15, y: 15 }).map((element) => element.id)).toContain(child.id);
    expect(store.queryPoint({ x: 50, y: 50 }).map((element) => element.id)).not.toContain(child.id);
    expect(store.getById(child.id)).toBe(child);
  });
  it('elementRegistry returns the constructor registry, then the one set later', () => {
    const initial = new ElementRegistry();
    const next = new ElementRegistry();
    const store = new ElementStore(initial);
    expect(store.elementRegistry).toBe(initial);
    store.setElementRegistry(next);
    expect(store.elementRegistry).toBe(next);
  });

  describe('CRUD', () => {
    it.each([
      ['undersized size', { size: { w: 79, h: 48 } }],
      ['rotation', { rotation: 1 }],
    ])('rejects a remote frame update with %s before changing warmed state', (_name, partial) => {
      const store = new ElementStore();
      const frame = createFrame({
        position: { x: 0, y: 0 },
        size: { w: 120, h: 90 },
        index: 'a0',
      });
      const child = makeNote({ id: 'child', parentId: frame.id, index: 'a1' });
      store.add(frame);
      store.add(child);
      const scene = store.getAll();
      const query = store.queryPoint({ x: 1, y: 30 });
      const clip = store.getEffectiveClip(child.id);
      const version = store.getVersion(frame.id);
      const add = vi.fn();
      const update = vi.fn();
      const change = vi.fn();
      store.on('add', add);
      store.on('update', update);
      store.onChange(change);

      expect(() => store.update(frame.id, partial, { origin: 'remote' })).toThrow(
        `Invalid extension envelope "${frame.id}" of type "core:frame"`,
      );
      expect(store.getById(frame.id)).toBe(frame);
      expect(store.count).toBe(2);
      expect(store.getVersion(frame.id)).toBe(version);
      expect(store.getAll()).toBe(scene);
      expect(store.queryPoint({ x: 1, y: 30 })).toEqual(query);
      expect(store.getEffectiveClip(child.id)).toEqual(clip);
      expect(add).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(change).not.toHaveBeenCalled();
    });

    it.each([undefined, 'remote'] as const)(
      'rejects malformed frame adds before mutating for %s origin',
      (origin) => {
        const store = new ElementStore();
        const add = vi.fn();
        const change = vi.fn();
        store.on('add', add);
        store.onChange(change);
        const invalid = {
          ...createFrame({ position: { x: 200, y: 200 }, size: { w: 80, h: 48 } }),
          rotation: 1,
        };

        expect(() => store.add(invalid, origin === undefined ? undefined : { origin })).toThrow(
          `Invalid extension envelope "${invalid.id}" of type "core:frame"`,
        );
        expect(store.count).toBe(0);
        expect(store.getById(invalid.id)).toBeUndefined();
        expect(store.getVersion(invalid.id)).toBe(-1);
        expect(store.queryPoint({ x: 200, y: 200 })).toEqual([]);
        expect(add).not.toHaveBeenCalled();
        expect(change).not.toHaveBeenCalled();
      },
    );

    it.each([undefined, 'remote'] as const)(
      'rejects a malformed frame updateMany atomically for %s origin',
      (origin) => {
        const store = new ElementStore();
        const note = makeNote({ id: 'valid', position: { x: 300, y: 0 } });
        const frame = createFrame({
          position: { x: 0, y: 0 },
          size: { w: 120, h: 90 },
          index: 'a1',
        });
        store.add(note);
        store.add(frame);
        const noteVersion = store.getVersion(note.id);
        const frameVersion = store.getVersion(frame.id);
        const update = vi.fn();
        const change = vi.fn();
        store.on('update', update);
        store.onChange(change);

        expect(() =>
          store.updateMany(
            [
              { id: note.id, partial: { text: 'would change' } },
              { id: frame.id, partial: { size: { w: 79, h: 48 } } },
            ],
            origin === undefined ? undefined : { origin },
          ),
        ).toThrow(`Invalid extension envelope "${frame.id}" of type "core:frame"`);
        expect(store.getById(note.id)).toBe(note);
        expect(store.getById(frame.id)).toBe(frame);
        expect(store.getVersion(note.id)).toBe(noteVersion);
        expect(store.getVersion(frame.id)).toBe(frameVersion);
        expect(update).not.toHaveBeenCalled();
        expect(change).not.toHaveBeenCalled();
      },
    );

    it.each([undefined, 'remote'] as const)(
      'rejects malformed snapshot entries before replacing warmed state for %s origin',
      (origin) => {
        const store = new ElementStore();
        const kept = makeNote({ id: 'kept', position: { x: 500, y: 0 } });
        store.add(kept);
        const scene = store.getAll();
        const query = store.queryPoint({ x: 501, y: 1 });
        const version = store.getVersion(kept.id);
        const clear = vi.fn();
        const add = vi.fn();
        const change = vi.fn();
        store.on('clear', clear);
        store.on('add', add);
        store.onChange(change);
        const id = 'duplicate-frame';
        const malformed = {
          ...createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 } }),
          id,
          size: { w: 79, h: 48 },
        };
        const valid = { ...createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 } }), id };

        expect(() =>
          store.loadSnapshot([malformed, valid], origin === undefined ? undefined : { origin }),
        ).toThrow(`Invalid extension envelope "${id}" of type "core:frame"`);
        expect(store.getById(kept.id)).toBe(kept);
        expect(store.count).toBe(1);
        expect(store.getVersion(kept.id)).toBe(version);
        expect(store.getAll()).toBe(scene);
        expect(store.queryPoint({ x: 501, y: 1 })).toEqual(query);
        expect(clear).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalled();
        expect(change).not.toHaveBeenCalled();
      },
    );

    it('does not add a history command for a rejected local frame mutation', () => {
      const store = new ElementStore();
      const stack = new HistoryStack();
      const recorder = new HistoryRecorder(store, stack);
      const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 }, index: 'a0' });
      store.add(frame);
      stack.clear();
      recorder.begin();
      expect(() => store.update(frame.id, { size: { w: 79, h: 48 } })).toThrow(
        'Invalid extension envelope',
      );
      recorder.commit();
      expect(stack.undoCount).toBe(0);
    });

    it('preserves valid frames and unknown extensions through every store entry path', () => {
      const store = new ElementStore();
      const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 }, index: 'a0' });
      const unknown = {
        id: 'unknown',
        type: 'extension' as const,
        extensionType: 'example:unknown',
        position: { x: 300, y: 0 },
        index: 'a1',
        version: 1,
        locked: false,
        layerId: '',
        data: { preserved: true },
      };
      store.add(frame);
      store.add(unknown);
      store.update(unknown.id, { data: { preserved: 'after update' } });
      store.update(frame.id, { data: { title: 'Renamed', color: '#123456' } });
      store.updateMany([{ id: frame.id, partial: { position: { x: 20, y: 0 } } }]);
      const updatedFrame = store.getById(frame.id);
      const updatedUnknown = store.getById(unknown.id);
      if (!updatedFrame) throw new Error('expected frame');
      if (!updatedUnknown) throw new Error('expected unknown extension');
      store.loadSnapshot([updatedFrame, updatedUnknown]);

      expect(store.getById(frame.id)).toMatchObject({
        data: { title: 'Renamed', color: '#123456' },
      });
      expect(store.getById(unknown.id)).toMatchObject({
        extensionType: unknown.extensionType,
        data: { preserved: 'after update' },
      });
    });

    it('keeps invalid remote descendants raw but out of scene and queries until repaired', () => {
      const store = new ElementStore();
      const child = makeNote({ id: 'child', parentId: 'parent' });
      store.add(child, { origin: 'remote' });

      expect(store.getById('child')).toBe(child);
      expect(store.getAll()).toEqual([]);
      expect(store.queryPoint({ x: 1, y: 1 })).toEqual([]);

      store.add(makeNote({ id: 'parent', index: 'a0' }), { origin: 'remote' });
      expect(store.getAll().map((element) => element.id)).toEqual(['parent', 'child']);
    });

    it.each(['add', 'update', 'updateMany', 'snapshot'] as const)(
      'keeps a remote parented frame subtree raw but restores every projection after %s repair',
      (path) => {
        const store = new ElementStore();
        const ancestor = makeNote({ id: 'ancestor', position: { x: 0, y: 0 }, index: 'a0' });
        const frame = createFrame({
          position: { x: 300, y: 100 },
          size: { w: 120, h: 90 },
          index: 'a1',
        });
        const child = makeNote({
          id: 'frame-child',
          parentId: frame.id,
          position: { x: 310, y: 130 },
          size: { w: 20, h: 20 },
          index: 'a2',
        });
        const unrelated = makeNote({ id: 'unrelated', position: { x: 600, y: 0 }, index: 'a3' });
        store.add(ancestor, { origin: 'remote' });
        store.add(unrelated, { origin: 'remote' });
        const unrelatedVersion = store.getVersion(unrelated.id);
        if (path === 'add') {
          store.add({ ...frame, parentId: ancestor.id }, { origin: 'remote' });
          store.add(child, { origin: 'remote' });
        } else if (path === 'update') {
          store.add(frame, { origin: 'remote' });
          store.add(child, { origin: 'remote' });
          store.update(frame.id, { parentId: ancestor.id }, { origin: 'remote' });
        } else if (path === 'updateMany') {
          store.add(frame, { origin: 'remote' });
          store.add(child, { origin: 'remote' });
          store.updateMany(
            [
              { id: frame.id, partial: { parentId: ancestor.id } },
              { id: unrelated.id, partial: { text: 'changed atomically' } },
            ],
            { origin: 'remote' },
          );
        } else {
          store.loadSnapshot([ancestor, { ...frame, parentId: ancestor.id }, child, unrelated], {
            origin: 'remote',
          });
        }

        expect(store.count).toBe(4);
        expect(store.getById(frame.id)?.parentId).toBe(ancestor.id);
        expect(store.getAll().map((element) => element.id)).toEqual([ancestor.id, unrelated.id]);
        expect(store.getElementsByType('note').map((element) => element.id)).toEqual([
          ancestor.id,
          unrelated.id,
        ]);
        expect(store.getElementsByType('extension')).toEqual([]);
        expect(store.getChildren(ancestor.id)).toEqual([]);
        expect(store.getDescendants(ancestor.id)).toEqual([]);
        expect(store.queryRect({ x: 300, y: 100, w: 120, h: 90 })).toEqual([]);
        expect(store.queryPoint({ x: 315, y: 135 })).toEqual([]);
        expect(store.getEffectiveClip(frame.id)).toBeUndefined();
        expect(store.getEffectiveClip(child.id)).toBeUndefined();

        store.update(frame.id, { parentId: undefined }, { origin: 'remote' });
        expect(store.getAll().map((element) => element.id)).toEqual([
          ancestor.id,
          frame.id,
          child.id,
          unrelated.id,
        ]);
        expect(store.getChildren(frame.id).map((element) => element.id)).toEqual([child.id]);
        expect(store.getDescendants(frame.id).map((element) => element.id)).toEqual([child.id]);
        expect(store.queryPoint({ x: 315, y: 135 }).map((element) => element.id)).toEqual([
          frame.id,
          child.id,
        ]);
        expect(store.getEffectiveClip(frame.id)).toBeNull();
        expect(store.getEffectiveClip(child.id)).toEqual({ x: 300, y: 124, w: 120, h: 66 });
        expect(store.getElementsByType('extension').map((element) => element.id)).toEqual([
          frame.id,
        ]);
        if (path === 'updateMany') {
          expect(store.getById(unrelated.id)).toMatchObject({ text: 'changed atomically' });
          expect(store.getVersion(unrelated.id)).toBe(unrelatedVersion + 1);
        }
      },
    );

    it.each([undefined, 'host', 'storage'] as const)(
      'rejects direct parented frame writes for %s origin',
      (origin) => {
        const store = new ElementStore();
        const parent = makeNote({ id: 'parent' });
        const frame = createFrame({ position: { x: 100, y: 0 }, size: { w: 120, h: 90 } });
        store.add(parent);
        store.add(frame);
        expect(() =>
          store.update(
            frame.id,
            { parentId: parent.id },
            origin === undefined ? undefined : { origin },
          ),
        ).toThrow(/Invalid hierarchy/);
        expect(store.getById(frame.id)?.parentId).toBeUndefined();
      },
    );

    it('rejects strict operations that retain an existing remote parented frame subtree', () => {
      const store = new ElementStore();
      const parent = makeNote({ id: 'parent', index: 'a0' });
      const frame = createFrame({
        position: { x: 100, y: 0 },
        size: { w: 120, h: 90 },
        index: 'a1',
      });
      const child = makeNote({ id: 'child', parentId: frame.id, index: 'a2' });
      store.add(parent, { origin: 'remote' });
      store.add({ ...frame, parentId: parent.id }, { origin: 'remote' });
      store.add(child, { origin: 'remote' });

      expect(() => store.update(parent.id, { text: 'does not repair' })).toThrow(
        /Invalid hierarchy/,
      );
      expect(() =>
        store.updateMany([
          { id: frame.id, partial: { parentId: parent.id } },
          { id: child.id, partial: { parentId: frame.id } },
        ]),
      ).toThrow(/Invalid hierarchy/);
      expect(store.getById(parent.id)).toBe(parent);
      expect(store.getById(frame.id)?.parentId).toBe(parent.id);
      expect(store.getById(child.id)).toBe(child);
    });

    it('rejects a strict batch that parents a root frame without changing any member', () => {
      const store = new ElementStore();
      const parent = makeNote({ id: 'parent', index: 'a0', text: 'before' });
      const frame = createFrame({
        position: { x: 100, y: 0 },
        size: { w: 120, h: 90 },
        index: 'a1',
      });
      const child = makeNote({ id: 'child', parentId: frame.id, index: 'a2' });
      store.add(parent);
      store.add(frame);
      store.add(child);
      const parentVersion = store.getVersion(parent.id);
      const frameVersion = store.getVersion(frame.id);
      const childVersion = store.getVersion(child.id);

      expect(() =>
        store.updateMany([
          { id: frame.id, partial: { parentId: parent.id } },
          { id: parent.id, partial: { text: 'changed' } },
        ]),
      ).toThrow(/Invalid hierarchy/);

      expect(store.getById(parent.id)).toBe(parent);
      expect(store.getById(frame.id)).toBe(frame);
      expect(store.getById(child.id)).toBe(child);
      expect(store.getVersion(parent.id)).toBe(parentVersion);
      expect(store.getVersion(frame.id)).toBe(frameVersion);
      expect(store.getVersion(child.id)).toBe(childVersion);
    });

    it('rejects local orphaning without emitting or mutating', () => {
      const store = new ElementStore();
      const parent = makeNote({ id: 'parent' });
      store.add(parent);
      const changes = vi.fn();
      store.on('update', changes);

      expect(() => store.update('parent', { parentId: 'missing' })).toThrow(/Invalid hierarchy/);
      expect(store.getById('parent')).toBe(parent);
      expect(changes).not.toHaveBeenCalled();
    });

    it('installs updateMany values before emitting the first update', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'parent' }));
      store.add(makeNote({ id: 'child', parentId: 'parent' }));
      const seen: string[] = [];
      store.on('update', () => seen.push(store.getById('child')?.layerId ?? 'missing'));

      store.updateMany([
        { id: 'parent', partial: { layerId: 'next' } },
        { id: 'child', partial: { layerId: 'next' } },
      ]);

      expect(seen).toEqual(['next', 'next']);
      expect(store.getAll().map((element) => element.layerId)).toEqual(['next', 'next']);
    });
    it('starts empty', () => {
      const store = new ElementStore();
      expect(store.getAll()).toEqual([]);
    });

    it('adds an element', () => {
      const store = new ElementStore();
      const note = makeNote();
      store.add(note);
      expect(store.getAll()).toEqual([note]);
    });

    it('gets element by id', () => {
      const store = new ElementStore();
      const note = makeNote();
      store.add(note);
      expect(store.getById('note-1')).toBe(note);
    });

    it('returns undefined for unknown id', () => {
      const store = new ElementStore();
      expect(store.getById('nope')).toBeUndefined();
    });

    it('updates an element partially', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.update('note-1', { text: 'Updated' });
      const updated = store.getById('note-1');
      expect(updated?.type === 'note' && updated.text).toBe('Updated');
    });

    it('preserves other fields on update', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.update('note-1', { text: 'Updated' });
      const el = store.getById('note-1') as NoteElement;
      expect(el.backgroundColor).toBe('#ffeb3b');
      expect(el.position).toEqual({ x: 0, y: 0 });
    });

    it('removes an element', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.remove('note-1');
      expect(store.getAll()).toEqual([]);
    });

    it('ignores remove for unknown id', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.remove('nope');
      expect(store.getAll()).toHaveLength(1);
    });

    it('clears all elements', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.add(makeStroke());
      store.clear();
      expect(store.getAll()).toEqual([]);
    });
  });

  describe('rich-text sanitization boundary', () => {
    const unsafe = '<img src="x" onerror="alert(1)"><b onclick="alert(2)">safe</b>';

    it('sanitizes direct text and note additions before storing or emitting them', () => {
      const store = new ElementStore();
      const added: CanvasElement[] = [];
      store.on('add', (element) => added.push(element));

      store.add(makeText({ text: unsafe }));
      store.add(makeNote({ id: 'note-unsafe', text: unsafe }));

      const text = store.getById('text-1');
      const note = store.getById('note-unsafe');
      expect(text?.type === 'text' && text.text).toBe('<b>safe</b>');
      expect(note?.type === 'note' && note.text).toBe('<b>safe</b>');
      expect(added.map((element) => ('text' in element ? element.text : undefined))).toEqual([
        '<b>safe</b>',
        '<b>safe</b>',
      ]);
    });

    it('sanitizes text updates', () => {
      const store = new ElementStore();
      store.add(makeText());

      store.update('text-1', { text: unsafe });

      const updated = store.getById('text-1');
      expect(updated?.type === 'text' && updated.text).toBe('<b>safe</b>');
    });

    it('sanitizes rich text loaded from remote snapshots', () => {
      const store = new ElementStore();

      store.loadSnapshot([makeText({ text: unsafe })], { origin: 'remote' });

      const loaded = store.getById('text-1');
      expect(loaded?.type === 'text' && loaded.text).toBe('<b>safe</b>');
    });
  });

  describe('link sanitization', () => {
    const shape = (id: string, link?: unknown): CanvasElement => ({
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
      id,
      ...(link === undefined ? {} : { link: link as string }),
    });

    it('add keeps an allowed link', () => {
      const store = new ElementStore();
      store.add(shape('s1', 'https://example.com'));
      expect(store.getById('s1')?.link).toBe('https://example.com');
    });

    it('add strips a javascript link', () => {
      const store = new ElementStore();
      store.add(shape('s1', 'javascript:alert(1)'));
      const stored = store.getById('s1');
      expect(stored && 'link' in stored).toBe(false);
    });

    it('add strips a non-string link', () => {
      const store = new ElementStore();
      store.add(shape('s1', 5));
      const stored = store.getById('s1');
      expect(stored && 'link' in stored).toBe(false);
    });

    it('update rejects a disallowed link, sets an allowed one, and clears on undefined', () => {
      const store = new ElementStore();
      store.add(shape('s1'));

      store.update('s1', { link: 'javascript:x' });
      const rejected = store.getById('s1');
      expect(rejected && 'link' in rejected).toBe(false);

      store.update('s1', { link: 'https://a.b' });
      expect(store.getById('s1')?.link).toBe('https://a.b');

      store.update('s1', { link: undefined });
      const cleared = store.getById('s1');
      expect(cleared && 'link' in cleared).toBe(false);
    });

    it('update without link in the partial keeps the existing link', () => {
      const store = new ElementStore();
      store.add(shape('s1', 'https://example.com'));
      store.update('s1', { position: { x: 1, y: 1 } });
      expect(store.getById('s1')?.link).toBe('https://example.com');
    });

    it('loadSnapshot keeps allowed links and strips disallowed ones', () => {
      const store = new ElementStore();
      store.loadSnapshot([shape('good', 'mailto:a@b.com'), shape('bad', 'data:text/html,x')]);
      expect(store.getById('good')?.link).toBe('mailto:a@b.com');
      const bad = store.getById('bad');
      expect(bad && 'link' in bad).toBe(false);
    });
  });

  describe('image alt', () => {
    const image = (alt?: unknown): CanvasElement => ({
      ...createImage({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, src: 'a.png' }),
      id: 'i1',
      ...(alt === undefined ? {} : { alt: alt as string }),
    });
    const altOf = (store: ElementStore): unknown => {
      const stored = store.getById('i1');
      return stored && 'alt' in stored ? stored.alt : 'absent';
    };

    it('add cuts an alt longer than 2,000 characters to its first 2,000', () => {
      const store = new ElementStore();
      store.add(image('x'.repeat(1999) + 'yz'));
      expect(altOf(store)).toBe('x'.repeat(1999) + 'y');
    });

    it('add drops a non-string alt', () => {
      const store = new ElementStore();
      store.add(image(3));
      expect(altOf(store)).toBe('absent');
    });

    it('update cuts a long alt and stores a short one as is', () => {
      const store = new ElementStore();
      store.add(image());

      store.update('i1', { alt: 'y'.repeat(2500) });
      expect(altOf(store)).toBe('y'.repeat(2000));

      store.update('i1', { alt: 'A barn' });
      expect(altOf(store)).toBe('A barn');
    });

    it('leaves an alt field on a non-image untouched', () => {
      const store = new ElementStore();
      const long = 'x'.repeat(2001);
      store.add({
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
        id: 's1',
        alt: long,
      } as CanvasElement);
      expect((store.getById('s1') as { alt?: unknown } | undefined)?.alt).toBe(long);
    });
  });

  describe('ordering', () => {
    it('returns elements sorted by index', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a', index: 'a2' }));
      store.add(makeStroke({ id: 'b', index: 'a0' }));
      store.add(makeNote({ id: 'c', index: 'a1' }));

      const ids = store.getAll().map((el) => el.id);
      expect(ids).toEqual(['b', 'c', 'a']);
    });
  });

  describe('layer-aware sorting', () => {
    it('sorts by layer order then index', () => {
      const store = new ElementStore();
      store.setLayerOrder(
        new Map([
          ['bg', 0],
          ['fg', 1],
        ]),
      );

      store.add(makeNote({ id: 'fg-z0', index: 'a0', layerId: 'fg' }));
      store.add(makeNote({ id: 'bg-z1', index: 'a1', layerId: 'bg' }));
      store.add(makeNote({ id: 'bg-z0', index: 'a0', layerId: 'bg' }));

      const ids = store.getAll().map((e) => e.id);
      expect(ids).toEqual(['bg-z0', 'bg-z1', 'fg-z0']);
    });

    it('falls back to index-only when no layer order set', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a', index: 'a2', layerId: 'x' }));
      store.add(makeNote({ id: 'b', index: 'a1', layerId: 'y' }));
      const ids = store.getAll().map((e) => e.id);
      expect(ids).toEqual(['b', 'a']);
    });
  });

  describe('querying', () => {
    it('gets elements by type', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1' }));
      store.add(makeStroke({ id: 's1' }));
      store.add(makeNote({ id: 'n2' }));

      const notes = store.getElementsByType('note');
      expect(notes).toHaveLength(2);
      expect(notes.every((el) => el.type === 'note')).toBe(true);
    });

    it('returns element count', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a' }));
      store.add(makeStroke({ id: 'b' }));
      expect(store.count).toBe(2);
    });
  });

  describe('events', () => {
    it('emits add event', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('add', listener);

      const note = makeNote();
      store.add(note);
      expect(listener).toHaveBeenCalledWith(note, expect.anything());
    });

    it('emits remove event', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('remove', listener);

      const note = makeNote();
      store.add(note);
      store.remove('note-1');
      expect(listener).toHaveBeenCalledWith(note, expect.anything());
    });

    it('emits update event with previous and current element', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('update', listener);

      store.add(makeNote());
      store.update('note-1', { text: 'Changed' });

      expect(listener).toHaveBeenCalledOnce();
      const event = listener.mock.calls[0]?.[0] as {
        previous: CanvasElement;
        current: CanvasElement;
      };
      expect((event.previous as NoteElement).text).toBe('Hello');
      expect((event.current as NoteElement).text).toBe('Changed');
    });

    it('emits clear event', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('clear', listener);

      store.add(makeNote());
      store.clear();
      expect(listener).toHaveBeenCalledOnce();
    });
  });

  describe('onChange', () => {
    it('fires on add', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.onChange(listener);
      store.add(makeStroke());
      expect(listener).toHaveBeenCalledOnce();
    });

    it('fires on remove', () => {
      const store = new ElementStore();
      const el = makeStroke();
      store.add(el);
      const listener = vi.fn();
      store.onChange(listener);
      store.remove(el.id);
      expect(listener).toHaveBeenCalledOnce();
    });

    it('fires on update', () => {
      const store = new ElementStore();
      const el = makeStroke();
      store.add(el);
      const listener = vi.fn();
      store.onChange(listener);
      store.update(el.id, { position: { x: 10, y: 10 } });
      expect(listener).toHaveBeenCalledOnce();
    });

    it('fires on clear', () => {
      const store = new ElementStore();
      store.add(makeStroke());
      const listener = vi.fn();
      store.onChange(listener);
      store.clear();
      expect(listener).toHaveBeenCalledOnce();
    });

    it('returns unsubscribe function', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      const unsub = store.onChange(listener);
      unsub();
      store.add(makeStroke());
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('queryPoint', () => {
    it('returns elements whose bounds contain the point', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1', position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }));
      store.add(makeNote({ id: 'n2', position: { x: 200, y: 200 }, size: { w: 100, h: 100 } }));
      const results = store.queryPoint({ x: 50, y: 50 });
      expect(results.map((e) => e.id)).toEqual(['n1']);
    });

    it('returns elements beyond the initial spatial-index bounds', () => {
      const store = new ElementStore();
      store.add(
        makeNote({
          id: 'far-away',
          position: { x: 1_000_000, y: -1_000_000 },
          size: { w: 100, h: 100 },
        }),
      );

      expect(store.queryPoint({ x: 1_000_050, y: -999_950 }).map((element) => element.id)).toEqual([
        'far-away',
      ]);
    });

    describe.each([
      ['horizontal', { x: 40, y: 80 }, { x: 160, y: 80 }, { x: 100, y: 80 }],
      ['vertical', { x: 100, y: 40 }, { x: 100, y: 140 }, { x: 100, y: 90 }],
    ])('a %s flat element inside a frame', (_axis, from, to, probe) => {
      it.each([
        [
          'stroke',
          (parentId: string) =>
            createStroke({
              points: [
                { ...from, pressure: 1 },
                { ...to, pressure: 1 },
              ],
              parentId,
            }),
        ],
        ['arrow', (parentId: string) => createArrow({ from, to, parentId })],
        [
          'line shape',
          (parentId: string) =>
            createShape({
              shape: 'line',
              position: from,
              size: { w: to.x - from.x, h: to.y - from.y },
              parentId,
            }),
        ],
      ])('is returned for a point on the %s', (_kind, make) => {
        const store = new ElementStore();
        const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 200, h: 150 } });
        store.add(frame);
        const element = make(frame.id);
        store.add(element);

        expect(store.queryPoint(probe).map((el) => el.id)).toContain(element.id);
      });
    });

    it('omits a flat stroke in a frame that lies wholly outside the frame clip', () => {
      const store = new ElementStore();
      const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 200, h: 150 } });
      store.add(frame);
      const stroke = createStroke({
        points: [
          { x: 40, y: 200, pressure: 1 },
          { x: 160, y: 200, pressure: 1 },
        ],
        parentId: frame.id,
      });
      store.add(stroke);

      expect(store.queryPoint({ x: 100, y: 200 })).toEqual([]);
    });
  });

  describe('queryRect', () => {
    it('returns elements whose bounds intersect the rect', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1', position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
      store.add(makeNote({ id: 'n2', position: { x: 500, y: 500 }, size: { w: 50, h: 50 } }));
      const results = store.queryRect({ x: 0, y: 0, w: 100, h: 100 });
      expect(results.map((e) => e.id)).toEqual(['n1']);
    });

    it('returns results sorted by z-order', () => {
      const store = new ElementStore();
      store.add(
        makeNote({ id: 'low', position: { x: 0, y: 0 }, size: { w: 50, h: 50 }, index: 'a1' }),
      );
      store.add(
        makeNote({ id: 'high', position: { x: 0, y: 0 }, size: { w: 50, h: 50 }, index: 'aA' }),
      );
      const results = store.queryRect({ x: 0, y: 0, w: 100, h: 100 });
      expect(results.map((e) => e.id)).toEqual(['low', 'high']);
    });

    it('reflects element removal', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1', position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
      store.remove('n1');
      expect(store.queryPoint({ x: 25, y: 25 })).toEqual([]);
    });

    it('reflects element update (moved position)', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1', position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
      store.update('n1', { position: { x: 500, y: 500 } });
      expect(store.queryPoint({ x: 25, y: 25 })).toEqual([]);
      expect(store.queryPoint({ x: 525, y: 525 }).map((e) => e.id)).toEqual(['n1']);
    });

    it('rebuilds index on loadSnapshot', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1', position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
      store.loadSnapshot([
        makeNote({ id: 'n2', position: { x: 200, y: 200 }, size: { w: 50, h: 50 } }),
      ]);
      expect(store.queryPoint({ x: 25, y: 25 })).toEqual([]);
      expect(store.queryPoint({ x: 225, y: 225 }).map((e) => e.id)).toEqual(['n2']);
    });

    it('does not index grid elements', () => {
      const store = new ElementStore();
      store.add({
        id: 'g',
        // @ts-expect-error 'grid' is not a core element type: the store must ignore
        // elements it cannot measure instead of indexing them.
        type: 'grid',
        position: { x: 0, y: 0 },
        gridType: 'square',
        hexOrientation: 'pointy',
        cellSize: 50,
        strokeColor: '#ccc',
        strokeWidth: 1,
        opacity: 0.5,
        index: 'a0',
        version: 1,
        locked: false,
        layerId: 'default',
      });
      expect(store.queryPoint({ x: 0, y: 0 })).toEqual([]);
    });
  });

  describe('snapshot', () => {
    it('exports a serializable snapshot', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.add(makeStroke());

      const snapshot = store.snapshot();
      expect(snapshot).toHaveLength(2);
      expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    });

    it('loads from a snapshot', () => {
      const store = new ElementStore();
      const note = makeNote();
      const stroke = makeStroke();

      store.loadSnapshot([note, stroke]);
      expect(store.count).toBe(2);
      expect(store.getById('note-1')).toEqual(note);
    });

    it('clears existing elements when loading snapshot', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'old' }));
      store.loadSnapshot([makeStroke()]);

      expect(store.count).toBe(1);
      expect(store.getById('old')).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('update on non-existent ID is a no-op and does not emit event', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('update', listener);

      store.update('nonexistent', { text: 'Hello' } as Partial<CanvasElement>);

      expect(listener).not.toHaveBeenCalled();
      expect(store.count).toBe(0);
    });

    it('remove on non-existent ID is a no-op and does not emit event', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('remove', listener);

      store.remove('nonexistent');

      expect(listener).not.toHaveBeenCalled();
      expect(store.count).toBe(0);
    });

    it('getById returns undefined for missing ID', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'exists' }));
      expect(store.getById('missing')).toBeUndefined();
    });

    it('queryPoint returns empty array for point with no elements', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1', position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
      const results = store.queryPoint({ x: 9999, y: 9999 });
      expect(results).toEqual([]);
    });
  });

  describe('getAll caching', () => {
    it('returns same array reference on consecutive calls', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a', index: 'a1' }));
      store.add(makeStroke({ id: 'b', index: 'a0' }));

      const first = store.getAll();
      const second = store.getAll();
      expect(first).toBe(second);
    });

    it('invalidates cache after add', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a' }));
      const before = store.getAll();
      store.add(makeStroke({ id: 'b' }));
      const after = store.getAll();
      expect(before).not.toBe(after);
    });

    it('invalidates cache after remove', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a' }));
      const before = store.getAll();
      store.remove('a');
      const after = store.getAll();
      expect(before).not.toBe(after);
    });

    it('invalidates cache after update', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a' }));
      const before = store.getAll();
      store.update('a', { index: 'a5' });
      const after = store.getAll();
      expect(before).not.toBe(after);
    });

    it('swaps a position-only update into the warmed array without re-sorting', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a', index: 'a2' }));
      store.add(makeNote({ id: 'b', index: 'a0' }));
      store.add(makeNote({ id: 'c', index: 'a1' }));
      const before = store.getAll();
      const sort = vi.spyOn(Array.prototype, 'sort');

      store.update('c', { position: { x: 40, y: 50 } }, { origin: 'remote' });
      const after = store.getAll();
      const sorts = sort.mock.calls.length;
      sort.mockRestore();

      expect(after).toBe(before);
      expect(sorts).toBe(0);
      expect(after.map((el) => el.id)).toEqual(['b', 'c', 'a']);
      expect(after[1]).toBe(store.getById('c'));
      expect(before[1]?.position).toEqual({ x: 40, y: 50 });
    });

    it.each([{ index: 'a5' }, { layerId: 'L0' }])('re-sorts after an update with %o', (patch) => {
      const store = new ElementStore();
      store.setLayerOrder(
        new Map([
          ['L0', 0],
          ['L1', 1],
        ]),
      );
      store.add(makeNote({ id: 'a', index: 'a1', layerId: 'L1' }));
      store.add(makeNote({ id: 'b', index: 'a2', layerId: 'L1' }));
      store.getAll();

      store.update('a', patch);

      expect(store.getAll().map((el) => el.id)).toEqual('index' in patch ? ['b', 'a'] : ['a', 'b']);
    });

    it('invalidates cache after clear', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a' }));
      const before = store.getAll();
      store.clear();
      const after = store.getAll();
      expect(before).not.toBe(after);
    });

    it('invalidates cache after loadSnapshot', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a' }));
      const before = store.getAll();
      store.loadSnapshot([makeStroke({ id: 'b' })]);
      const after = store.getAll();
      expect(before).not.toBe(after);
    });

    it('invalidates cache after setLayerOrder', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'a', layerId: 'L1' }));
      const before = store.getAll();
      store.setLayerOrder(new Map([['L1', 1]]));
      const after = store.getAll();
      expect(before).not.toBe(after);
    });
  });

  describe('loadSnapshot events', () => {
    it('emits clear event', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'old' }));
      const listener = vi.fn();
      store.on('clear', listener);

      store.loadSnapshot([makeStroke({ id: 'new' })]);
      expect(listener).toHaveBeenCalledOnce();
    });

    it('emits add event for each loaded element', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('add', listener);

      const note = makeNote({ id: 'n1' });
      const stroke = makeStroke({ id: 's1' });
      store.loadSnapshot([note, stroke]);

      expect(listener).toHaveBeenCalledTimes(2);
      expect(listener).toHaveBeenCalledWith(note, expect.anything());
      expect(listener).toHaveBeenCalledWith(stroke, expect.anything());
    });

    it('fires onChange during loadSnapshot', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.onChange(listener);

      store.loadSnapshot([makeNote({ id: 'n1' })]);
      expect(listener).toHaveBeenCalled();
    });

    it('emits clear before add events', () => {
      const store = new ElementStore();
      const order: string[] = [];
      store.on('clear', () => order.push('clear'));
      store.on('add', () => order.push('add'));

      store.loadSnapshot([makeNote({ id: 'n1' }), makeStroke({ id: 's1' })]);
      expect(order).toEqual(['clear', 'add', 'add']);
    });

    it('listeners see new elements when responding to events', () => {
      const store = new ElementStore();
      let countDuringClear = -1;
      store.on('clear', () => {
        countDuringClear = store.count;
      });

      store.loadSnapshot([makeNote({ id: 'n1' }), makeStroke({ id: 's1' })]);
      expect(countDuringClear).toBe(2);
    });
  });

  describe('change origin meta', () => {
    it('forwards origin to add listeners', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('add', listener);
      store.add(makeNote(), { origin: 'remote' });
      const meta = listener.mock.calls[0]?.[1] as { origin?: string };
      expect(meta.origin).toBe('remote');
    });

    it('add with no meta has undefined origin', () => {
      const store = new ElementStore();
      const listener = vi.fn();
      store.on('add', listener);
      store.add(makeNote());
      const meta = listener.mock.calls[0]?.[1] as { origin?: string };
      expect(meta.origin).toBeUndefined();
    });

    it('forwards origin to update listeners', () => {
      const store = new ElementStore();
      store.add(makeNote());
      const listener = vi.fn();
      store.on('update', listener);
      store.update('note-1', { text: 'X' }, { origin: 'remote' });
      const meta = listener.mock.calls[0]?.[1] as { origin?: string };
      expect(meta.origin).toBe('remote');
    });

    it('update with no meta has undefined origin', () => {
      const store = new ElementStore();
      store.add(makeNote());
      const listener = vi.fn();
      store.on('update', listener);
      store.update('note-1', { text: 'X' });
      const meta = listener.mock.calls[0]?.[1] as { origin?: string };
      expect(meta.origin).toBeUndefined();
    });

    it('forwards origin to remove listeners', () => {
      const store = new ElementStore();
      store.add(makeNote());
      const listener = vi.fn();
      store.on('remove', listener);
      store.remove('note-1', { origin: 'remote' });
      const meta = listener.mock.calls[0]?.[1] as { origin?: string };
      expect(meta.origin).toBe('remote');
    });

    it('forwards origin to clear listeners', () => {
      const store = new ElementStore();
      store.add(makeNote());
      const listener = vi.fn();
      store.on('clear', listener);
      store.clear({ origin: 'remote' });
      const meta = listener.mock.calls[0]?.[1] as { origin?: string };
      expect(meta.origin).toBe('remote');
    });

    it('still calls a single-arg listener after a tagged mutation', () => {
      const store = new ElementStore();
      let calls = 0;
      store.on('add', (_data) => {
        calls += 1;
      });
      store.add(makeNote(), { origin: 'remote' });
      expect(calls).toBe(1);
    });

    it('forwards origin to both clear and add during loadSnapshot', () => {
      const store = new ElementStore();
      const clearListener = vi.fn();
      const addListener = vi.fn();
      store.on('clear', clearListener);
      store.on('add', addListener);

      store.loadSnapshot([makeNote({ id: 'n1' })], { origin: 'remote' });

      const clearMeta = clearListener.mock.calls[0]?.[1] as { origin?: string };
      const addMeta = addListener.mock.calls[0]?.[1] as { origin?: string };
      expect(clearMeta.origin).toBe('remote');
      expect(addMeta.origin).toBe('remote');
    });
  });

  describe('note sanitization on update', () => {
    it('sanitizes HTML in note text on update', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.update('note-1', { text: '<script>alert(1)</script>Safe' });
      expect((store.getById('note-1') as NoteElement).text).toBe('Safe');
    });

    it('does not sanitize text on non-note elements', () => {
      const store = new ElementStore();
      store.add(makeStroke());
      store.update('stroke-1', { color: '#ff0000' } as Partial<CanvasElement>);
      const updated = store.getById('stroke-1');
      expect(updated?.type === 'stroke' && updated.color).toBe('#ff0000');
    });

    it('preserves allowed HTML on note update', () => {
      const store = new ElementStore();
      store.add(makeNote());
      store.update('note-1', { text: '<b>bold</b>' });
      expect((store.getById('note-1') as NoteElement).text).toBe('<b>bold</b>');
    });
  });

  describe('version tracking', () => {
    it('returns 0 for a newly added element', () => {
      const store = new ElementStore();
      const note = makeNote({ id: 'n1' });
      store.add(note);
      expect(store.getVersion('n1')).toBe(0);
    });

    it('increments version on update', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1' }));
      store.update('n1', { text: 'Changed' });
      expect(store.getVersion('n1')).toBe(1);
    });

    it('increments version on each update', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1' }));
      store.update('n1', { text: 'A' });
      store.update('n1', { text: 'B' });
      expect(store.getVersion('n1')).toBe(2);
    });

    it('returns -1 for unknown id', () => {
      const store = new ElementStore();
      expect(store.getVersion('nonexistent')).toBe(-1);
    });

    it('removes version on element removal', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1' }));
      store.remove('n1');
      expect(store.getVersion('n1')).toBe(-1);
    });

    it('resets versions on clear', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1' }));
      store.update('n1', { text: 'X' });
      store.clear();
      expect(store.getVersion('n1')).toBe(-1);
    });

    it('resets versions on loadSnapshot', () => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'n1' }));
      store.update('n1', { text: 'X' });
      store.loadSnapshot([makeNote({ id: 'n2' })]);
      expect(store.getVersion('n1')).toBe(-1);
      expect(store.getVersion('n2')).toBe(0);
    });
  });

  describe('z-order', () => {
    const order = (store: ElementStore) => store.getAll().map((el) => el.id);

    describe('bringToFront', () => {
      it('moves the element above every sibling in its layer', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a5', layerId: 'L1' }));
        store.add(makeNote({ id: 'c', index: 'a2', layerId: 'L1' }));
        store.bringToFront('a');
        expect(order(store)).toEqual(['c', 'b', 'a']);
      });

      it('no-ops when element is already at front', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'aA', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a5', layerId: 'L1' }));
        store.bringToFront('a');
        expect(store.getById('a')?.index).toBe('aA');
      });

      it('no-ops for unknown id', () => {
        const store = new ElementStore();
        store.bringToFront('nonexistent');
        expect(store.count).toBe(0);
      });

      it('no-ops for only element in layer', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.bringToFront('a');
        expect(store.getById('a')?.index).toBe('a0');
      });

      it('only considers elements in same layer', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'b10', layerId: 'L2' }));
        store.bringToFront('a');
        expect(store.getById('a')?.index).toBe('a0');
      });
    });

    describe('sendToBack', () => {
      it('moves the element below every sibling in its layer', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a5', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'c', index: 'a2', layerId: 'L1' }));
        store.sendToBack('a');
        expect(order(store)).toEqual(['a', 'b', 'c']);
      });

      it('no-ops when element is already at back', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a5', layerId: 'L1' }));
        store.sendToBack('a');
        expect(store.getById('a')?.index).toBe('a0');
      });

      it('no-ops for unknown id', () => {
        const store = new ElementStore();
        store.sendToBack('nonexistent');
        expect(store.count).toBe(0);
      });
    });

    describe('bringForward', () => {
      it('moves above the next higher element in the same layer', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a1', layerId: 'L1' }));
        store.add(makeNote({ id: 'c', index: 'a2', layerId: 'L1' }));
        store.bringForward('a');
        expect(order(store)).toEqual(['b', 'a', 'c']);
      });

      it('no-ops when element is already at front', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a5', layerId: 'L1' }));
        store.bringForward('b');
        expect(store.getById('b')?.index).toBe('a5');
      });

      it('no-ops for unknown id', () => {
        const store = new ElementStore();
        store.bringForward('nonexistent');
        expect(store.count).toBe(0);
      });

      it('only considers elements in same layer', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a1', layerId: 'L2' }));
        store.bringForward('a');
        expect(store.getById('a')?.index).toBe('a0');
      });
    });

    describe('sendBackward', () => {
      it('moves below the next lower element in the same layer', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a1', layerId: 'L1' }));
        store.add(makeNote({ id: 'c', index: 'a2', layerId: 'L1' }));
        store.sendBackward('c');
        expect(order(store)).toEqual(['a', 'c', 'b']);
      });

      it('no-ops when element is already at back', () => {
        const store = new ElementStore();
        store.add(makeNote({ id: 'a', index: 'a0', layerId: 'L1' }));
        store.add(makeNote({ id: 'b', index: 'a5', layerId: 'L1' }));
        store.sendBackward('a');
        expect(store.getById('a')?.index).toBe('a0');
      });

      it('no-ops for unknown id', () => {
        const store = new ElementStore();
        store.sendBackward('nonexistent');
        expect(store.count).toBe(0);
      });
    });
  });

  describe('cache warming and transfer', () => {
    it('loadSnapshot warms stroke segments', () => {
      const spy = vi.spyOn(strokeCache, 'computeStrokeSegments');
      const store = new ElementStore();
      const s1 = createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 10, y: 0, pressure: 0.5 },
        ],
      });
      store.loadSnapshot([s1]);
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    });

    it('loadSnapshot restores cachedControlPoint for bent arrows', () => {
      const store = new ElementStore();
      const arrow = createArrow({
        position: { x: 0, y: 0 },
        from: { x: 0, y: 0 },
        to: { x: 100, y: 0 },
        bend: 0.5,
      });
      delete (arrow as { cachedControlPoint?: unknown }).cachedControlPoint;
      store.loadSnapshot([arrow]);
      const loaded = store.getById(arrow.id);
      expect(loaded && loaded.type === 'arrow' && loaded.cachedControlPoint).toBeTruthy();
    });

    it('loadSnapshot does NOT set cachedControlPoint for straight arrows', () => {
      const store = new ElementStore();
      const arrow = createArrow({
        position: { x: 0, y: 0 },
        from: { x: 0, y: 0 },
        to: { x: 100, y: 0 },
        bend: 0,
      });
      delete (arrow as { cachedControlPoint?: unknown }).cachedControlPoint;
      store.loadSnapshot([arrow]);
      const loaded = store.getById(arrow.id);
      expect(loaded && loaded.type === 'arrow' && loaded.cachedControlPoint).toBeFalsy();
    });

    it('color-only update keeps the stroke render-data cache', () => {
      const store = new ElementStore();
      const s = createStroke({
        index: 'a0',
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 10, y: 0, pressure: 0.5 },
        ],
      });
      store.add(s);
      const before = strokeCache.getStrokeRenderData(s);
      store.update(s.id, { color: '#ff0000' });
      const after = store.getById(s.id);
      expect(after).not.toBe(s);
      if (after && after.type === 'stroke') {
        expect(strokeCache.getStrokeRenderData(after)).toBe(before);
      }
    });

    it('position-only update keeps segments but recomputes bounds', () => {
      const store = new ElementStore();
      const s = createStroke({
        index: 'a0',
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 10, y: 0, pressure: 0.5 },
        ],
      });
      store.add(s);
      const segsBefore = strokeCache.getStrokeRenderData(s);
      const boundsBefore = getElementBounds(s);
      store.update(s.id, { position: { x: 50, y: 50 } });
      const after = store.getById(s.id);
      if (after && after.type === 'stroke') {
        expect(strokeCache.getStrokeRenderData(after)).toBe(segsBefore);
        const boundsAfter = getElementBounds(after);
        expect(boundsAfter).not.toEqual(boundsBefore);
      }
    });

    it('points update drops both caches', () => {
      const store = new ElementStore();
      const s = createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 10, y: 0, pressure: 0.5 },
        ],
      });
      store.add(s);
      const segsBefore = strokeCache.getStrokeRenderData(s);
      store.update(s.id, {
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 20, y: 20, pressure: 0.5 },
          { x: 40, y: 0, pressure: 0.5 },
        ],
      });
      const after = store.getById(s.id);
      if (after && after.type === 'stroke') {
        expect(strokeCache.getStrokeRenderData(after)).not.toBe(segsBefore);
      }
    });
  });

  it.each(['update', 'loadSnapshot'] as const)(
    'rejects strict invalid %s before changing state',
    (operation) => {
      const store = new ElementStore();
      const parent = makeNote({ id: 'parent' });
      const child = makeNote({ id: 'child', parentId: 'parent' });
      store.add(parent);
      store.add(child);
      const scene = store.getAll();
      const events = vi.fn();
      store.on('update', events);
      expect(() => {
        if (operation === 'update') store.update('child', { parentId: 'missing' });
        else store.loadSnapshot([makeNote({ id: 'child', parentId: 'missing' })]);
      }).toThrow(/Invalid hierarchy/);
      expect(store.getById('parent')).toBe(parent);
      expect(store.getById('child')).toBe(child);
      expect(store.getAll()).toBe(scene);
      expect(store.queryPoint({ x: 1, y: 1 }).map((element) => element.id)).toEqual([
        'parent',
        'child',
      ]);
      expect(events).not.toHaveBeenCalled();
    },
  );

  it('rejects strict non-structural updates while remote invalid data remains raw', () => {
    const store = new ElementStore();
    const orphan = makeNote({ id: 'orphan', parentId: 'missing' });
    store.add(orphan, { origin: 'remote' });
    const events = vi.fn();
    store.on('update', events);
    expect(() => store.update('orphan', { text: 'still invalid' })).toThrow(/Invalid hierarchy/);
    expect(store.getById('orphan')).toBe(orphan);
    expect(events).not.toHaveBeenCalled();
  });

  it('retains warmed hierarchy and scene slots for strict local position updates', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));
    const scene = store.getAll();
    const hierarchy = (store as unknown as { hierarchy: unknown }).hierarchy;

    store.update('child', { position: { x: 20, y: 0 } });

    const child = store.getById('child');
    expect((store as unknown as { hierarchy: unknown }).hierarchy).toBe(hierarchy);
    expect(store.getAll()).toBe(scene);
    expect(scene[1]).toBe(child);
    expect(child?.position).toEqual({ x: 20, y: 0 });
  });

  it('adds to a known-valid store without enumerating the existing map', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'first', index: 'a0' }));
    const iterate = vi.spyOn(Map.prototype, Symbol.iterator);
    const values = vi.spyOn(Map.prototype, 'values');

    store.add(makeNote({ id: 'second', index: 'a1' }));

    iterate.mockRestore();
    values.mockRestore();
    expect(iterate).not.toHaveBeenCalled();
    expect(values).not.toHaveBeenCalled();
    expect(store.getById('second')?.id).toBe('second');
    expect(store.getAll().map((element) => element.id)).toEqual(['first', 'second']);
  });

  it.each([
    ['cycle', [makeNote({ id: 'a', parentId: 'b' }), makeNote({ id: 'b', parentId: 'a' })], []],
    [
      'cross-layer',
      [makeNote({ id: 'a' }), makeNote({ id: 'b', layerId: 'other', parentId: 'a' })],
      ['a'],
    ],
    [
      'depth 33',
      Array.from({ length: 34 }, (_, index) =>
        makeNote({ id: `d${index}`, parentId: index === 0 ? undefined : `d${index - 1}` }),
      ),
      Array.from({ length: 33 }, (_, index) => `d${index}`),
    ],
  ])('keeps remote %s graph raw while filtering invalid members', (_name, elements, visible) => {
    const store = new ElementStore();
    for (const element of elements) store.add(element, { origin: 'remote' });
    expect(store.count).toBe(elements.length);
    expect(store.getAll().map((element) => element.id)).toEqual(visible);
    expect(store.getElementsByType('note').map((element) => element.id)).toEqual(visible);
    expect(store.queryPoint({ x: 1, y: 1 }).map((element) => element.id)).toEqual(visible);
  });

  it('reclassifies extension relationships when the registry changes', () => {
    const plain = new ElementRegistry();
    const full = new ElementRegistry();
    full.register(fullCanvasDefinition());
    const store = new ElementStore(plain);
    store.add(fullCanvas('extension'), { origin: 'remote' });
    store.add(makeNote({ id: 'child', parentId: 'extension' }), { origin: 'remote' });
    expect(store.getAll().map((element) => element.id)).toEqual(['extension', 'child']);
    store.setElementRegistry(full);
    expect(store.getAll().map((element) => element.id)).toEqual(['extension']);
    store.setElementRegistry(plain);
    expect(store.getAll().map((element) => element.id)).toEqual(['extension', 'child']);
  });

  it('filters and restores a remote relation when extensionType becomes full-canvas', () => {
    const registry = new ElementRegistry();
    registry.register(fullCanvasDefinition());
    const store = new ElementStore(registry);
    store.add({ ...fullCanvas('extension'), extensionType: 'unknown' }, { origin: 'remote' });
    store.add(makeNote({ id: 'child', parentId: 'extension' }), { origin: 'remote' });
    store.update('extension', { extensionType: 'test:full' }, { origin: 'remote' });
    expect(store.getAll().map((element) => element.id)).toEqual(['extension']);
    store.update('extension', { extensionType: 'unknown' }, { origin: 'remote' });
    expect(store.getAll().map((element) => element.id)).toEqual(['extension', 'child']);
  });

  it('prepares note, arrow, and stroke patches in updateMany as update does', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'note' }));
    const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 10, y: 10 } });
    store.add(arrow);
    store.add(makeStroke({ id: 'stroke' }));
    store.updateMany([
      { id: 'note', partial: { text: '<img src=x onerror=alert(1)>safe' } },
      { id: arrow.id, partial: { bend: 20 } },
      { id: 'stroke', partial: { position: { x: 3, y: 4 } } },
    ]);
    expect(store.getById('note')).toMatchObject({ text: 'safe', version: 2 });
    expect(store.getById(arrow.id)).toMatchObject({ bend: 20, version: 2 });
    const updatedArrow = store.getById(arrow.id);
    expect(updatedArrow?.type === 'arrow' && updatedArrow.cachedControlPoint).toBeDefined();
    expect(store.getById('stroke')?.version).toBe(2);
  });

  it('exposes final scene and spatial values before the first updateMany event', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'a', position: { x: 0, y: 0 } }));
    store.add(makeNote({ id: 'b', position: { x: 30, y: 0 } }));
    store.on('update', () => {
      expect(store.getAll().map((element) => element.position.x)).toEqual([10, 40]);
      expect(store.queryPoint({ x: 40, y: 1 }).map((element) => element.id)).toEqual(['b']);
    });
    store.updateMany([
      { id: 'a', partial: { position: { x: 10, y: 0 } } },
      { id: 'b', partial: { position: { x: 40, y: 0 } } },
    ]);
  });

  it('retains non-structural and replaces structural warmed hierarchy in updateMany', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));
    store.getAll();
    const warmed = (store as unknown as { hierarchy: unknown }).hierarchy;
    store.updateMany([{ id: 'child', partial: { position: { x: 2, y: 0 } } }], {
      origin: 'remote',
    });
    expect((store as unknown as { hierarchy: unknown }).hierarchy).toBe(warmed);
    store.updateMany([
      { id: 'parent', partial: { layerId: 'next' } },
      { id: 'child', partial: { layerId: 'next' } },
    ]);
    expect((store as unknown as { hierarchy: unknown }).hierarchy).not.toBe(warmed);
  });

  it('updates mixed batches only for existing ids and rolls back invalid final graphs', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));
    const updates: string[] = [];
    store.on('update', ({ current }) => updates.push(current.id));
    store.updateMany([
      { id: 'missing', partial: { text: 'no' } },
      { id: 'child', partial: { text: 'yes' } },
    ]);
    expect(updates).toEqual(['child']);
    const child = store.getById('child');
    expect(() => store.updateMany([{ id: 'parent', partial: { layerId: 'next' } }])).toThrow(
      /Invalid hierarchy/,
    );
    expect(store.getById('child')).toBe(child);
    expect(store.getById('parent')?.layerId).toBe('');
  });
});

describe('ElementStore extension dataVersion stamping', () => {
  function makeRegistry(): ElementRegistry {
    const registry = new ElementRegistry();
    for (const [type, dataVersion] of [
      ['test:versioned', 3],
      ['test:plain', undefined],
    ] as const) {
      registry.register<ExtensionElementEnvelope>({
        type,
        legacyTypes: [],
        decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
        validateData: () => true,
        unwrap: (element) => element,
        wrap: (element) => element,
        bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 10, h: 10 }),
        dataVersion,
        migrate: (data) => data,
      });
    }
    return registry;
  }

  function envelope(
    extensionType: string,
    overrides: Partial<ExtensionElementEnvelope> = {},
  ): ExtensionElementEnvelope {
    return {
      id: `${extensionType}-1`,
      type: 'extension',
      extensionType,
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: { value: 1 },
      ...overrides,
    };
  }

  it('add stamps the registered dataVersion on an envelope without one', () => {
    const store = new ElementStore(makeRegistry());
    store.add(envelope('test:versioned'));
    expect(store.getById('test:versioned-1')).toMatchObject({ dataVersion: 3, data: { value: 1 } });
  });

  it('add keeps an existing dataVersion unchanged', () => {
    const store = new ElementStore(makeRegistry());
    store.add(envelope('test:versioned', { dataVersion: 1 }));
    expect(store.getById('test:versioned-1')).toMatchObject({ dataVersion: 1 });
  });

  it('loadSnapshot stamps the registered dataVersion on an envelope without one', () => {
    const store = new ElementStore(makeRegistry());
    store.loadSnapshot([envelope('test:versioned')]);
    expect(store.getById('test:versioned-1')).toMatchObject({ dataVersion: 3 });
  });

  it.each([
    ['an unversioned type', envelope('test:plain')],
    ['an unregistered type', envelope('test:unknown')],
    ['a core element', makeNote()],
  ])('add leaves %s without a dataVersion', (_label, element: CanvasElement) => {
    const store = new ElementStore(makeRegistry());
    store.add(element);
    expect(store.getById(element.id)).not.toHaveProperty('dataVersion');
  });
});

describe('ElementStore order keys and versions', () => {
  function ids(store: ElementStore): string[] {
    return store.getAll().map((el) => el.id);
  }

  it("add places an unplaced element above the layer's top", () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'first', index: '' }));
    store.add(makeNote({ id: 'second', index: '' }));
    const first = store.getById('first')?.index ?? '';
    const second = store.getById('second')?.index ?? '';
    expect(first).not.toBe('');
    expect(second > first).toBe(true);
  });

  it('add keeps a placed index and the given version', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'n', index: 'a5', version: 7 }));
    expect(store.getById('n')).toMatchObject({ index: 'a5', version: 7 });
  });

  it('local update bumps version and drops editor', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'n', index: 'a0', version: 3, editor: 'x' }));
    store.update('n', { position: { x: 1, y: 0 } });
    expect(store.getById('n')?.version).toBe(4);
    expect(store.getById('n')).not.toHaveProperty('editor');
    store.update('n', { version: 99, editor: 'y' });
    expect(store.getById('n')?.version).toBe(5);
    expect(store.getById('n')).not.toHaveProperty('editor');
    store.update('n', { version: 99 }, { origin: 'local' });
    expect(store.getById('n')?.version).toBe(6);
  });

  it('history replay advances local versions and clears editor', () => {
    const store = new ElementStore();
    const stack = new HistoryStack();
    const recorder = new HistoryRecorder(store, stack);
    recorder.pause();
    store.add(makeNote({ id: 'n', index: 'a0', version: 1, editor: 'A' }));
    recorder.resume();
    recorder.begin();
    store.update('n', { position: { x: 10, y: 0 } });
    recorder.commit();
    expect(store.getById('n')?.version).toBe(2);
    recorder.pause();
    stack.undo(store);
    expect(store.getById('n')?.version).toBe(3);
    expect(store.getById('n')?.position).toEqual({ x: 0, y: 0 });
    expect(store.getById('n')).not.toHaveProperty('editor');
    stack.redo(store);
    expect(store.getById('n')?.version).toBe(4);
    expect(store.getById('n')?.position).toEqual({ x: 10, y: 0 });
  });

  it('routing and fixedSegments re-layout the bound label in the same undo step', () => {
    const store = new ElementStore();
    const stack = new HistoryStack();
    const recorder = new HistoryRecorder(store, stack);
    const arrow = {
      ...createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 100 } }),
      id: 'arrow',
    };
    const label = {
      ...createBoundText(arrow, { text: 'label' }),
      id: 'label',
      size: { w: 20, h: 10 },
    };
    recorder.pause();
    store.add(arrow);
    store.add(label);
    recorder.resume();

    recorder.run(() => {
      store.update(arrow.id, { routing: 'elbow' });
      expect(textOf(store, label.id).position).toEqual({ x: 40, y: 45 });
      store.update(arrow.id, { fixedSegments: [{ axis: 'x', value: 70 }] });
    });

    expect(textOf(store, label.id).position).toEqual({ x: 60, y: 25 });
    expect(store.getById(arrow.id)).toMatchObject({
      routing: 'elbow',
      fixedSegments: [{ axis: 'x', value: 70 }],
      version: 3,
    });
    expect(textOf(store, label.id).version).toBe(2);
    expect(stack.undoCount).toBe(1);

    recorder.pause();
    expect(stack.undo(store)).toBe(true);
    recorder.resume();
    expect(store.getById(arrow.id)).toMatchObject({ routing: undefined, fixedSegments: undefined });
    expect(textOf(store, label.id).position).toEqual({ x: 40, y: 45 });
    expect(stack.undo(store)).toBe(false);
    expect(store.getById(arrow.id)?.version).toBe(4);
    expect(textOf(store, label.id).version).toBe(3);
  });

  it('remote update takes version verbatim, including lower and equal', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'n', index: 'a0', version: 5, editor: 'a' }));
    store.update('n', { version: 2, editor: 'b' }, { origin: 'remote' });
    expect(store.getById('n')).toMatchObject({ version: 2, editor: 'b' });
    store.update('n', { version: 2 }, { origin: 'host' });
    expect(store.getById('n')?.version).toBe(2);
    expect(store.getById('n')).not.toHaveProperty('editor');
  });

  it('remote update without version keeps version and editor', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'n', index: 'a0', version: 5, editor: 'a' }));
    store.update('n', { position: { x: 3, y: 3 }, editor: 'z' }, { origin: 'remote' });
    expect(store.getById('n')).toMatchObject({ version: 5, editor: 'a', position: { x: 3, y: 3 } });
  });

  it('ties order by id', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'b', index: 'a0' }));
    store.add(makeNote({ id: 'a', index: 'a0' }));
    expect(ids(store)).toEqual(['a', 'b']);
  });

  it('orders by layer, then index, then id in queryRect', () => {
    const store = new ElementStore();
    store.setLayerOrder(
      new Map([
        ['bg', 0],
        ['fg', 1],
      ]),
    );
    store.add(makeNote({ id: 'fg', index: 'a0', layerId: 'fg' }));
    store.add(makeNote({ id: 'bg-top', index: 'a2', layerId: 'bg' }));
    store.add(makeNote({ id: 'bg-b', index: 'a1', layerId: 'bg' }));
    store.add(makeNote({ id: 'bg-a', index: 'a1', layerId: 'bg' }));
    const expected = ['bg-a', 'bg-b', 'bg-top', 'fg'];
    expect(ids(store)).toEqual(expected);
    expect(store.queryPoint({ x: 10, y: 10 }).map((el) => el.id)).toEqual(expected);
  });

  it('a remote index update re-sorts getAll', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'a', index: 'a0' }));
    store.add(makeNote({ id: 'b', index: 'a1' }));
    expect(ids(store)).toEqual(['a', 'b']);
    store.update('a', { index: 'a2' }, { origin: 'remote' });
    expect(ids(store)).toEqual(['b', 'a']);
  });

  function reorderStore(): ElementStore {
    const store = new ElementStore();
    store.add(makeNote({ id: 'a', index: 'a0' }));
    store.add(makeNote({ id: 'b', index: 'a1' }));
    store.add(makeNote({ id: 'c', index: 'a2' }));
    store.add(makeNote({ id: 'other', index: 'Zz', layerId: 'other' }));
    return store;
  }

  it.each([
    ['bringToFront', 'a', ['b', 'c', 'a']],
    ['sendToBack', 'c', ['c', 'a', 'b']],
    ['bringForward', 'a', ['b', 'a', 'c']],
    ['sendBackward', 'c', ['a', 'c', 'b']],
  ] as const)('%s writes exactly one element', (op, id, expected) => {
    const store = reorderStore();
    const updated: string[] = [];
    store.on('update', ({ current }) => updated.push(current.id));
    store[op](id);
    expect(updated).toEqual([id]);
    expect(
      store
        .getAll()
        .filter((el) => el.layerId === '')
        .map((el) => el.id),
    ).toEqual(expected);
  });

  it.each([
    ['bringToFront', 'c'],
    ['bringForward', 'c'],
    ['sendToBack', 'a'],
    ['sendBackward', 'a'],
  ] as const)('%s at the end of the layer is a no-op', (op, id) => {
    const store = reorderStore();
    const updated: string[] = [];
    store.on('update', ({ current }) => updated.push(current.id));
    store[op](id);
    expect(updated).toEqual([]);
  });

  it('bringForward over two siblings with equal keys moves above both', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'x', index: 'a0' }));
    store.add(makeNote({ id: 'y', index: 'a1' }));
    store.add(makeNote({ id: 'z', index: 'a1' }));
    store.add(makeNote({ id: 'w', index: 'a2' }));
    store.bringForward('x');
    expect(ids(store)).toEqual(['y', 'z', 'x', 'w']);
  });

  it('sendBackward under two siblings with equal keys moves below both', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'w', index: 'a0' }));
    store.add(makeNote({ id: 'y', index: 'a1' }));
    store.add(makeNote({ id: 'z', index: 'a1' }));
    store.add(makeNote({ id: 'x', index: 'a2' }));
    store.sendBackward('x');
    expect(ids(store)).toEqual(['w', 'x', 'y', 'z']);
  });

  it('bringToFront is a no-op when no key fits above the layer top', () => {
    const store = new ElementStore();
    const top = 'z'.repeat(27 + 101);
    store.add(makeNote({ id: 'a', index: 'a0' }));
    store.add(makeNote({ id: 'b', index: top }));
    store.bringToFront('a');
    expect(ids(store)).toEqual(['a', 'b']);
  });

  it.each([
    ['one element', ['b']],
    ['two tied elements', ['b', 'c']],
  ])('bringToFront and bringForward below the maximum key change nothing (%s)', (_label, tops) => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'a', index: 'a0', version: 1 }));
    for (const id of tops) store.add(makeNote({ id, index: 'z'.repeat(128) }));
    const updated: string[] = [];
    store.on('update', ({ current }) => updated.push(current.id));
    for (let i = 0; i < 2; i++) {
      store.bringToFront('a');
      store.bringForward('a');
    }
    expect(store.getById('a')).toMatchObject({ index: 'a0', version: 1 });
    expect(updated).toEqual([]);
  });

  it("loadSnapshot places '' elements in array order", () => {
    const store = new ElementStore();
    store.loadSnapshot([
      makeNote({ id: 'c', index: '' }),
      makeNote({ id: 'placed', index: 'a5' }),
      makeNote({ id: 'a', index: '' }),
      makeNote({ id: 'b', index: '', layerId: 'other' }),
    ]);
    expect(ids(store).filter((id) => id !== 'b')).toEqual(['placed', 'c', 'a']);
    expect(store.getById('b')?.index).not.toBe('');
    expect(store.getAll().every((el) => el.index !== '')).toBe(true);
  });

  it.each([undefined, 'local', 'host', 'storage'])('keeps %s hierarchy writes strict', (origin) => {
    const store = new ElementStore();
    expect(() => store.add(makeNote({ parentId: 'missing' }), { origin })).toThrow(
      /Invalid hierarchy/,
    );
    expect(store.count).toBe(0);
  });

  it('allows only exact remote invalid data, filters every query, and repairs it', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'child', parentId: 'parent' }), { origin: 'remote' });
    expect(store.count).toBe(1);
    expect(store.getById('child')).toBeDefined();
    expect(store.getAll()).toEqual([]);
    expect(store.getElementsByType('note')).toEqual([]);
    expect(store.queryPoint({ x: 1, y: 1 })).toEqual([]);
    store.add(makeNote({ id: 'parent' }), { origin: 'remote' });
    expect(ids(store)).toEqual(['parent', 'child']);
  });

  it('does not mutate warmed projections, spatial results, versions, or emit on strict failure', () => {
    const store = new ElementStore();
    const parent = makeNote({ id: 'parent' });
    const child = makeNote({ id: 'child', parentId: 'parent' });
    store.add(parent);
    store.add(child);
    const scene = store.getAll();
    const version = store.getVersion('parent');
    const events = vi.fn();
    store.on('update', events);
    expect(() => store.remove('parent')).toThrow(/Invalid hierarchy/);
    expect(store.getById('parent')).toBe(parent);
    expect(store.getVersion('parent')).toBe(version);
    expect(store.getAll()).toBe(scene);
    expect(store.queryPoint({ x: 1, y: 1 }).map((element) => element.id)).toEqual([
      'parent',
      'child',
    ]);
    expect(events).not.toHaveBeenCalled();
  });

  it('returns copied hierarchy arrays and empty arrays for unknown or invalid nodes', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));
    const children = store.getChildren('parent') as CanvasElement[];
    children.pop();
    expect(store.getChildren('parent').map((element) => element.id)).toEqual(['child']);
    expect(store.getDescendants('unknown')).toEqual([]);
    store.add(makeNote({ id: 'bad', parentId: 'missing' }), { origin: 'remote' });
    expect(store.getChildren('bad')).toEqual([]);
  });

  it('treats duplicate ids as errors and all-missing batches as silent no-ops', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'bad', parentId: 'missing' }), { origin: 'remote' });
    const changes = vi.fn();
    store.on('update', changes);
    expect(() =>
      store.updateMany([
        { id: 'none', partial: {} },
        { id: 'none', partial: {} },
      ]),
    ).toThrow(/Duplicate/);
    store.updateMany([{ id: 'none', partial: { text: 'ignored' } }]);
    expect(store.getVersion('bad')).toBe(0);
    expect(changes).not.toHaveBeenCalled();
  });

  it('updates a parent and child atomically into a new layer and emits input order with meta', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));
    const events: string[] = [];
    store.on('update', ({ current }, meta) => events.push(`${current.id}:${meta.origin}`));
    store.updateMany(
      [
        { id: 'child', partial: { layerId: 'next' } },
        { id: 'parent', partial: { layerId: 'next' } },
      ],
      { origin: 'remote' },
    );
    expect(events).toEqual(['child:remote', 'parent:remote']);
    expect(store.getAll().map((element) => element.layerId)).toEqual(['next', 'next']);
  });

  it('keeps a warmed hierarchy for exact-remote position updates and rebuilds it for relation repair', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));
    store.getAll();
    const before = (store as unknown as { hierarchy: unknown }).hierarchy;
    store.update('child', { position: { x: 20, y: 0 } }, { origin: 'remote' });
    expect((store as unknown as { hierarchy: unknown }).hierarchy).toBe(before);
    store.update('child', { parentId: undefined }, { origin: 'remote' });
    expect((store as unknown as { hierarchy: unknown }).hierarchy).not.toBe(before);
  });

  it('keeps a warmed scene as a pre-batch snapshot for mixed structural updates', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'text', text: 'before' }));
    store.add(makeNote({ id: 'layer', index: 'a1' }));
    const before = store.getAll();

    store.updateMany([
      { id: 'text', partial: { text: 'after' } },
      { id: 'layer', partial: { layerId: 'next' } },
    ]);

    expect(
      before.map((element) => `${element.id}:${element.type === 'note' ? element.text : ''}`),
    ).toEqual(['text:before', 'layer:Hello']);
    expect(
      store
        .getAll()
        .map(
          (element) =>
            `${element.id}:${element.layerId}:${element.type === 'note' ? element.text : ''}`,
        ),
    ).toEqual(['text::after', 'layer:next:Hello']);
  });

  it('keeps a valid remote structural batch known valid for strict updates', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));

    store.updateMany(
      [
        { id: 'child', partial: { parentId: undefined } },
        { id: 'parent', partial: { layerId: 'next' } },
      ],
      { origin: 'remote' },
    );
    const iterate = vi.spyOn(Map.prototype, Symbol.iterator);
    const values = vi.spyOn(Map.prototype, 'values');

    try {
      store.update('child', { text: 'updated locally' });

      expect(store.getById('child')).toMatchObject({
        text: 'updated locally',
        parentId: undefined,
      });
      expect(iterate).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
    } finally {
      iterate.mockRestore();
      values.mockRestore();
    }
  });

  it('filters remote full-canvas relations and rejects their strict equivalent', () => {
    const registry = new ElementRegistry();
    registry.register(fullCanvasDefinition());
    const remote = new ElementStore(registry);
    remote.add(fullCanvas('full'), { origin: 'remote' });
    remote.add(makeNote({ id: 'child', parentId: 'full' }), { origin: 'remote' });
    expect(remote.count).toBe(2);
    expect(ids(remote)).toEqual(['full']);
    const strict = new ElementStore(registry);
    strict.add(fullCanvas('full'));
    expect(() => strict.add(makeNote({ id: 'child', parentId: 'full' }))).toThrow(
      /Invalid hierarchy/,
    );
  });

  it('reorders only roots or siblings, never nested descendants or cousins', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'root-a', index: 'a0' }));
    store.add(makeNote({ id: 'child-a', index: 'a1', parentId: 'root-a' }));
    store.add(makeNote({ id: 'child-b', index: 'a2', parentId: 'root-a' }));
    store.add(makeNote({ id: 'root-b', index: 'a3' }));
    store.bringToFront('root-a');
    expect(ids(store)).toEqual(['root-b', 'root-a', 'child-a', 'child-b']);
    store.bringToFront('child-a');
    expect(store.getChildren('root-a').map((element) => element.id)).toEqual([
      'child-b',
      'child-a',
    ]);
  });

  it.each([
    ['bringToFront', 'root-a', ['root-b', 'root-c', 'root-a', 'child-a', 'grandchild']],
    ['sendToBack', 'root-c', ['root-c', 'root-a', 'child-a', 'grandchild', 'root-b']],
    ['bringForward', 'root-a', ['root-b', 'root-a', 'child-a', 'grandchild', 'root-c']],
    ['sendBackward', 'root-c', ['root-a', 'child-a', 'grandchild', 'root-c', 'root-b']],
  ] as const)(
    '%s keeps a root subtree contiguous without changing descendants',
    (operation, id, order) => {
      const store = new ElementStore();
      store.add(makeNote({ id: 'root-a', index: 'a0' }));
      store.add(makeNote({ id: 'child-a', index: 'a1', parentId: 'root-a' }));
      store.add(makeNote({ id: 'grandchild', index: 'a2', parentId: 'child-a' }));
      store.add(makeNote({ id: 'root-b', index: 'a3' }));
      store.add(makeNote({ id: 'root-c', index: 'a4' }));

      store[operation](id);

      expect(ids(store)).toEqual(order);
      expect(store.getVersion('child-a')).toBe(0);
      expect(store.getVersion('grandchild')).toBe(0);
      expect(store.getById('child-a')?.index).toBe('a1');
      expect(store.getById('grandchild')?.index).toBe('a2');
    },
  );

  it.each([
    [
      'bringToFront',
      'child-a',
      ['child-b', 'child-a'],
      ['root-a', 'child-b', 'child-a', 'grandchild', 'root-b', 'cousin'],
    ],
    [
      'sendToBack',
      'child-b',
      ['child-b', 'child-a'],
      ['root-a', 'child-b', 'child-a', 'grandchild', 'root-b', 'cousin'],
    ],
    [
      'bringForward',
      'child-a',
      ['child-b', 'child-a'],
      ['root-a', 'child-b', 'child-a', 'grandchild', 'root-b', 'cousin'],
    ],
    [
      'sendBackward',
      'child-b',
      ['child-b', 'child-a'],
      ['root-a', 'child-b', 'child-a', 'grandchild', 'root-b', 'cousin'],
    ],
  ] as const)('%s reorders only direct siblings', (operation, id, children, order) => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'root-a', index: 'a0' }));
    store.add(makeNote({ id: 'child-a', index: 'a1', parentId: 'root-a' }));
    store.add(makeNote({ id: 'grandchild', index: 'a2', parentId: 'child-a' }));
    store.add(makeNote({ id: 'child-b', index: 'a3', parentId: 'root-a' }));
    store.add(makeNote({ id: 'root-b', index: 'a4' }));
    store.add(makeNote({ id: 'cousin', index: 'a5', parentId: 'root-b' }));

    store[operation](id);

    expect(store.getChildren('root-a').map((element) => element.id)).toEqual(children);
    expect(ids(store)).toEqual(order);
    expect(store.getVersion('grandchild')).toBe(0);
    expect(store.getVersion('cousin')).toBe(0);
    expect(store.getById('grandchild')?.index).toBe('a2');
    expect(store.getById('cousin')?.index).toBe('a5');
  });
});

describe('forkStore', () => {
  it('copies the elements without sharing later changes or listeners', () => {
    const store = new ElementStore();
    const a = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } });
    const b = createShape({ position: { x: 50, y: 0 }, size: { w: 10, h: 10 } });
    store.add(a);
    store.add(b);
    const events: string[] = [];
    store.on('remove', ({ id }) => events.push(id));

    const fork = forkStore(store);
    fork.remove(a.id);
    fork.update(b.id, { position: { x: 70, y: 0 } });

    expect(fork.getById(a.id)).toBeUndefined();
    expect(fork.elementRegistry).toBe(store.elementRegistry);
    expect(store.getById(a.id)).toBeDefined();
    expect(store.getById(b.id)?.position).toEqual({ x: 50, y: 0 });
    expect(events).toEqual([]);
  });
});

describe('ElementStore.remove hierarchy checks', () => {
  it('removes a child leaf and keeps its parent', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));

    store.remove('child');

    expect(store.snapshot().map((el) => el.id)).toEqual(['parent']);
  });

  it('throws on removing a parent whose child is on the same layer and leaves the store as it was', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'parent' }));
    store.add(makeNote({ id: 'child', parentId: 'parent' }));
    const removed = vi.fn();
    store.on('remove', removed);

    expect(() => store.remove('parent')).toThrow(
      'Invalid hierarchy: missing, cyclic, cross-layer, full-canvas, or over-depth parent relationship',
    );

    expect(store.snapshot().map((el) => el.id)).toEqual(['parent', 'child']);
    expect(removed).not.toHaveBeenCalled();
  });

  it('still rejects a local remove while a remote edit left an orphan', () => {
    const store = new ElementStore();
    store.add(makeNote({ id: 'other' }));
    store.add(makeNote({ id: 'orphan', parentId: 'missing' }), { origin: 'remote' });

    expect(() => store.remove('other')).toThrow(/Invalid hierarchy/);

    expect(store.getById('other')).toBeDefined();
  });

  it('removes a frame after its children', () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 200, h: 200 } });
    store.add(frame);
    store.add(makeNote({ id: 'a', parentId: frame.id }));
    store.add(makeNote({ id: 'b', parentId: frame.id }));

    store.remove('a');
    store.remove('b');
    store.remove(frame.id);

    expect(store.count).toBe(0);
  });
});
