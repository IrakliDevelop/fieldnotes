import { afterEach, describe, expect, it, vi } from 'vitest';
import { createArrow, createNote, createShape, createText } from './element-factory';
import { ElementStore } from './element-store';
import {
  createBoundText,
  findBoundText,
  getBoundText,
  getBoundTextContainerId,
  getBoundTextBox,
  getBoundTextMinHeight,
  isBoundTextContainer,
  layoutBoundText,
  writeBoundText,
} from './bound-text';
import { getDefaultElementRegistry } from './default-registry';
import { ElementRegistry } from './element-registry';
import { setTextMeasurer } from './text-measure';
import type { ExtensionElementEnvelope, ElementTypeDefinition } from './types';

function extension(id: string): ExtensionElementEnvelope {
  return {
    id,
    type: 'extension',
    extensionType: 'test:bound',
    position: { x: 0, y: 0 },
    index: 'a',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
  };
}

function boundRegistry(
  boundTextLayout: ElementTypeDefinition<ExtensionElementEnvelope>['boundTextLayout'],
): ElementRegistry {
  const registry = new ElementRegistry();
  registry.register({
    type: 'test:bound',
    legacyTypes: [],
    decodeLegacy: () => extension('legacy'),
    validateData: () => true,
    unwrap: (element) => element,
    wrap: (element) => element,
    bounds: () => null,
    boundTextLayout,
  });
  return registry;
}

describe('bound text', () => {
  it('uses code-unit order for hierarchy and array bound-text lookup', () => {
    const store = new ElementStore();
    const shape = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 30 } }),
      id: 'shape',
    };
    const aZ = {
      ...createText({ position: { x: 0, y: 0 }, index: 'aZ', parentId: shape.id }),
      id: 'aZ',
      containerId: shape.id,
    };
    const aa = {
      ...createText({ position: { x: 900, y: 900 }, index: 'aa', parentId: shape.id }),
      id: 'aa',
      containerId: shape.id,
    };
    store.add(shape);
    store.add(aa, { origin: 'remote' });
    store.add(aZ);

    expect(findBoundText(shape, [aa, aZ])?.id).toBe('aZ');
    expect(getBoundText(shape, store)?.id).toBe('aZ');
    expect(store.getById('aa')?.position).toEqual({ x: 900, y: 900 });
  });

  afterEach(() => setTextMeasurer(null));
  it('finds a text child whose advisory container matches its parent', () => {
    const store = new ElementStore();
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }),
      id: 'rect',
    };
    const text = {
      ...createText({ position: { x: 0, y: 0 }, parentId: rectangle.id }),
      id: 'text',
      containerId: rectangle.id,
    };
    store.add(rectangle);
    store.add(text);

    expect(getBoundText(rectangle, store)?.id).toBe(text.id);
  });

  it('leaves a mismatched advisory relation as ordinary text', () => {
    const store = new ElementStore();
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }),
      id: 'rect',
    };
    const text = {
      ...createText({ position: { x: 0, y: 0 }, parentId: rectangle.id }),
      id: 'text',
      containerId: 'other',
    };
    store.add(rectangle);
    expect(() => store.add(text)).not.toThrow();

    expect(getBoundText(rectangle, store)).toBeUndefined();
    expect(store.getAll().some((element) => element.id === text.id)).toBe(true);
  });

  it('returns a container id only for matching bound text', () => {
    const text = createText({ position: { x: 0, y: 0 }, parentId: 'shape' });

    expect(getBoundTextContainerId({ ...text, containerId: 'shape' })).toBe('shape');
    expect(getBoundTextContainerId(text)).toBeUndefined();
    expect(getBoundTextContainerId({ ...text, containerId: 'other' })).toBeUndefined();
    expect(getBoundTextContainerId(createNote({ position: { x: 0, y: 0 } }))).toBeUndefined();
  });

  it('uses padded rectangle and inscribed ellipse content boxes', () => {
    const registry = new ElementRegistry();
    const rectangle = createShape({ position: { x: 10, y: 20 }, size: { w: 100, h: 60 } });
    const ellipse = createShape({
      position: { x: 10, y: 20 },
      size: { w: 100, h: 60 },
      shape: 'ellipse',
    });

    expect(getBoundTextBox(rectangle, registry, () => null)).toEqual({
      x: 18,
      y: 28,
      w: 84,
      h: 44,
    });
    const box = getBoundTextBox(ellipse, registry, () => null);
    expect(box.x).toBeCloseTo(24.64466094067263);
    expect(box.y).toBeCloseTo(28.786796564403573);
    expect(box.w).toBeCloseTo(70.71067811865476);
    expect(box.h).toBeCloseTo(42.42640687119285);
  });

  it('uses the inscribed half box for a diamond', () => {
    const registry = new ElementRegistry();
    const diamond = createShape({
      shape: 'diamond',
      position: { x: 10, y: 20 },
      size: { w: 100, h: 60 },
    });

    expect(isBoundTextContainer(diamond, registry)).toBe(true);
    expect(getBoundTextBox(diamond, registry, () => null)).toEqual({ x: 35, y: 35, w: 50, h: 30 });
  });

  it('grows a diamond to twice the text height plus padding', () => {
    setTextMeasurer((text) => text.length * 10);
    const registry = new ElementRegistry();
    const diamond = createShape({
      shape: 'diamond',
      position: { x: 0, y: 0 },
      size: { w: 200, h: 20 },
    });

    const { container } = layoutBoundText(
      diamond,
      createBoundText(diamond, { text: 'Yes?' }, registry),
      { registry, resolveBounds: () => null, remeasure: true },
    );

    expect(container).toMatchObject({ size: { w: 200, h: 68.8 } });
  });

  it('grows a rotated diamond with its top vertex fixed, as a rotated rectangle grows', () => {
    setTextMeasurer((text) => text.length * 10);
    const registry = new ElementRegistry();
    const diamond = createShape({
      shape: 'diamond',
      position: { x: 10, y: 20 },
      size: { w: 200, h: 20 },
    });
    diamond.rotation = Math.PI / 2;

    const result = layoutBoundText(diamond, createBoundText(diamond, { text: 'Yes?' }, registry), {
      registry,
      resolveBounds: () => null,
      remeasure: true,
    });

    expect(result.container).toMatchObject({ size: { w: 200, h: 68.8 } });
    expect(result.container?.position?.x).toBeCloseTo(-14.4);
    expect(result.container?.position?.y).toBeCloseTo(-4.4);
    expect(result.text?.position?.x).toBeCloseTo(35.6);
    expect(result.text?.position?.y).toBeCloseTo(16.8);
  });

  it('measures a resize candidate at its padded inner width', () => {
    setTextMeasurer(() => 20);
    const registry = new ElementRegistry();
    const rectangle = createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } });
    const text = createText({
      position: { x: 0, y: 0 },
      text: 'a b c d e f',
      size: { w: 84, h: 40 },
    });

    expect(getBoundTextMinHeight(rectangle, text, registry, 60)).toBeCloseTo(154.4);
  });

  it('grows a shape when its padded text box wraps another line', () => {
    setTextMeasurer((text) => text.length * 10);
    const registry = new ElementRegistry();
    const rectangle = createShape({ position: { x: 0, y: 0 }, size: { w: 116, h: 30 } });
    const text = createText({ position: { x: 0, y: 0 }, text: 'aaaaa bbbb' });

    const result = layoutBoundText(rectangle, text, {
      registry,
      resolveBounds: () => null,
      remeasure: true,
    });

    expect(result.text?.size).toEqual({ w: 100, h: 48.8 });
    expect(result.container).toMatchObject({ size: { w: 116, h: 64.8 } });
  });

  it('keeps a fitted height without measuring when the candidate inner width is unchanged', () => {
    const measure = vi.fn(() => 20);
    setTextMeasurer(measure);
    const registry = new ElementRegistry();
    const rectangle = createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } });
    const text = createText({ position: { x: 0, y: 0 }, size: { w: 84, h: 44 } });

    expect(getBoundTextMinHeight(rectangle, text, registry, 100)).toBe(60);
    expect(measure).not.toHaveBeenCalled();
  });

  it('grows a rotated rectangle without shrinking it', () => {
    const registry = new ElementRegistry();
    const rectangle = createShape({
      position: { x: 10, y: 20 },
      size: { w: 100, h: 30 },
    });
    rectangle.rotation = Math.PI / 2;
    const text = createText({ position: { x: 0, y: 0 }, text: 'text' });

    const result = layoutBoundText(rectangle, text, {
      registry,
      resolveBounds: () => null,
      remeasure: false,
    });

    expect(result.container).toMatchObject({ size: { w: 100, h: 44 } });
    expect(result.container?.position?.x).toBeCloseTo(3);
    expect(result.container?.position?.y).toBeCloseTo(13);
    expect(result.text).toMatchObject({ size: { w: 84, h: 28 }, rotation: Math.PI / 2 });
  });

  it('keeps shorter and empty shape text from growing, and grows ellipse height by sqrt two', () => {
    const registry = new ElementRegistry();
    const rectangle = createShape({ position: { x: 0, y: 0 }, size: { w: 80, h: 60 } });
    const ellipse = createShape({
      position: { x: 0, y: 0 },
      size: { w: 80, h: 20 },
      shape: 'ellipse',
    });
    const short = createText({ position: { x: 0, y: 0 }, text: 'short', size: { w: 64, h: 12 } });
    const empty = createText({ position: { x: 0, y: 0 }, text: '', size: { w: 64, h: 100 } });
    const tall = createText({
      position: { x: 0, y: 0 },
      text: 'tall',
      size: { w: 56.5685424949238, h: 40 },
    });
    const remeasure = false;

    expect(
      layoutBoundText(rectangle, short, { registry, resolveBounds: () => null, remeasure })
        .container,
    ).toBeNull();
    expect(
      layoutBoundText(rectangle, empty, { registry, resolveBounds: () => null, remeasure })
        .container,
    ).toBeNull();
    const layout = layoutBoundText(ellipse, tall, {
      registry,
      resolveBounds: () => null,
      remeasure,
    });
    if (!layout.container || !('size' in layout.container) || !layout.container.size)
      throw new Error('expected shape layout');
    expect(layout.container.size.h).toBeCloseTo(56.5685424949238);
  });

  it('lays out eligible arrows at their visible anchor without wrapping or growth', () => {
    setTextMeasurer(() => 2);
    const registry = new ElementRegistry();
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      fromBinding: { elementId: 'source' },
    });
    const text = createText({
      position: { x: 0, y: 0 },
      text: 'arrow',
      size: { w: 200, h: 10 },
      wrap: true,
    });
    const result = layoutBoundText(arrow, text, {
      registry,
      resolveBounds: () => ({ x: -10, y: -10, w: 20, h: 20 }),
      remeasure: true,
    });

    expect(isBoundTextContainer(arrow, registry)).toBe(true);
    expect(result.container).toBeNull();
    expect(result.text?.size).toEqual({ w: 24, h: 26.4 });
    if (!result.text?.position) throw new Error('expected text position');
    expect(result.text.position.x).toBeCloseTo(43.00030517578125);
    expect(result.text.position.y).toBe(-13.2);
    expect(isBoundTextContainer(createNote({ position: { x: 0, y: 0 } }), registry)).toBe(false);
  });

  it('rejects lines and selects the first matching text child by index', () => {
    const store = new ElementStore();
    const line = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, shape: 'line' });
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
      id: 'rect',
    };
    const second = {
      ...createText({ position: { x: 0, y: 0 }, parentId: 'rect', index: 'b' }),
      id: 'second',
      containerId: 'rect',
    };
    const first = { ...second, id: 'first', index: 'a' };
    store.add(rectangle);
    store.add(second);
    store.add(first);

    expect(isBoundTextContainer(line, store.elementRegistry)).toBe(false);
    expect(getBoundText(rectangle, store)?.id).toBe('first');
    store.add({ ...first, id: 'aaa', index: 'a' });
    expect(getBoundText(rectangle, store)?.id).toBe('aaa');
  });

  it('reads the first direct bound-text child without scanning the scene', () => {
    const store = new ElementStore();
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
      id: 'rect',
    };
    const first = {
      ...createText({ position: { x: 0, y: 0 }, parentId: rectangle.id, index: 'a' }),
      id: 'first',
      containerId: rectangle.id,
    };
    const later = { ...first, id: 'later', index: 'b' };
    store.add(createNote({ position: { x: 200, y: 0 }, index: 'a0' }));
    store.add(rectangle);
    store.add(later);
    store.add(first);
    const getAll = vi.spyOn(store, 'getAll');

    expect(getBoundText(rectangle, store)?.id).toBe(first.id);
    expect(getAll).not.toHaveBeenCalled();
  });

  it('rejects an extension whose layout hook returns null and floors extension box width', () => {
    const nullRegistry = boundRegistry(() => null);
    expect(isBoundTextContainer(extension('null'), nullRegistry)).toBe(false);

    const registry = boundRegistry(() => ({ box: { x: 20, y: 10, w: 8, h: 30 } }));
    expect(getBoundTextBox(extension('small'), registry, () => null)).toEqual({
      x: 16,
      y: 10,
      w: 16,
      h: 30,
    });
    expect(isBoundTextContainer(extension('unknown'), new ElementRegistry())).toBe(false);
    expect(isBoundTextContainer(extension('no-hook'), boundRegistry(undefined))).toBe(false);
  });

  it('uses the supplied registry to create extension bound text before store insertion', () => {
    setTextMeasurer(() => 20);
    const registry = boundRegistry(() => ({ box: { x: 20, y: 10, w: 100, h: 80 } }));
    const container = { ...extension('extension'), index: 'a0' };
    const text = createBoundText(container, { text: 'aa bb' }, registry);
    const store = new ElementStore(registry);
    store.add(container);
    store.add(text);

    expect(text.size.w).toBe(100);
    expect(text.size.h).toBeCloseTo(26.4);
    expect(text.position).toEqual({ x: 20, y: 36.8 });
    expect(store.getById(text.id)).toMatchObject({
      size: { w: 100, h: 26.4 },
      position: { x: 20, y: 36.8 },
    });
  });

  it('lets extension text overflow without grow and relays one layout after width-changing growth', () => {
    const text = createText({ position: { x: 0, y: 0 }, text: 'long', size: { w: 40, h: 20 } });
    const noGrow = boundRegistry(() => ({ box: { x: 0, y: 0, w: 40, h: 10 } }));
    expect(
      layoutBoundText(extension('plain'), text, {
        registry: noGrow,
        resolveBounds: () => null,
        remeasure: false,
      }),
    ).toMatchObject({ container: null, text: { size: { w: 40, h: 20 } } });

    setTextMeasurer(() => 10);
    const registry = boundRegistry((element) => ({
      box: { x: 0, y: 0, w: element.id === 'grown' ? 60 : 40, h: element.id === 'grown' ? 30 : 10 },
      grow: (current) => ({ ...current, id: 'grown' }),
    }));
    const result = layoutBoundText(extension('start'), text, {
      registry,
      resolveBounds: () => null,
      remeasure: false,
    });
    expect(result.container?.id).toBe('grown');
    expect(result.text?.size).toEqual({ w: 60, h: 26.4 });
  });

  it('does not accept a shrinking extension grow result', () => {
    const registry = boundRegistry((element) => ({
      box: { x: 0, y: 0, w: 40, h: element.id === 'shrink' ? 5 : 10 },
      grow: (current) => ({ ...current, id: 'shrink' }),
    }));
    const text = createText({ position: { x: 0, y: 0 }, text: 'text', size: { w: 40, h: 20 } });
    const result = layoutBoundText(extension('full'), text, {
      registry,
      resolveBounds: () => null,
      remeasure: false,
    });

    expect(result.container).toBeNull();
  });

  it('writeBoundText leaves a locked container alone', () => {
    const store = new ElementStore();
    const rectangle = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }),
      locked: true,
    };
    store.add(rectangle);
    const before = store.snapshot();
    const transaction = vi.fn((run: () => void) => run());
    const requestRender = vi.fn();

    const id = writeBoundText(rectangle.id, '<p>hi</p>', {
      store,
      registry: getDefaultElementRegistry(),
      isLayerLocked: () => false,
      transaction,
      requestRender,
    });

    expect(id).toBeUndefined();
    expect(transaction).not.toHaveBeenCalled();
    expect(requestRender).not.toHaveBeenCalled();
    expect(store.snapshot()).toEqual(before);
  });
});
