// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  exportState,
  CANVAS_STATE_VERSION,
  migrateElementData,
  migrateState,
  parseElements,
  parseState,
  registerLegacyStateMigrator,
  unregisterLegacyStateMigrator,
} from './state-serializer';
import type { CanvasState, ImportableCanvasState, LegacyStateMigrator } from './state-serializer';
import { ElementStore } from '../elements/element-store';
import { pickBaseFields } from '../elements/base-fields';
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
import type { Layer } from '../layers/types';
import { ElementRegistry } from '../elements/element-registry';
import { Viewport } from '../canvas/viewport';
import { SelectTool } from '../tools/select-tool';
import { getDefaultElementRegistry, setDefaultElementRegistry } from '../elements/default-registry';
import type { BaseElement, CanvasElement, ElementTypeDefinition } from '../elements/types';
import { setTextMeasurer } from '../elements/text-measure';

interface LegacyMarker extends BaseElement {
  type: 'marker';
  label: string;
}

const markerDefinition: ElementTypeDefinition<LegacyMarker> = {
  type: 'test:marker',
  legacyTypes: ['marker'],
  decodeLegacy: (raw) => ({
    ...pickBaseFields(raw as unknown as BaseElement),
    type: 'marker',
    label: raw['label'] as string,
  }),
  validateData: (data) => typeof data['label'] === 'string',
  unwrap: (envelope) => ({
    ...pickBaseFields(envelope),
    type: 'marker',
    label: envelope.data['label'] as string,
  }),
  wrap: (element) => ({
    ...pickBaseFields(element),
    type: 'extension',
    extensionType: 'test:marker',
    data: { label: element.label },
  }),
  bounds: () => null,
};

function makeCamera(x = 0, y = 0, zoom = 1) {
  return { position: { x, y }, zoom };
}

describe('exportState', () => {
  it('keeps the persisted canvas format at version 6', () => {
    expect(CANVAS_STATE_VERSION).toBe(6);
  });
  it('exports version, camera, and elements', () => {
    const stroke = createStroke({ points: [{ x: 0, y: 0, pressure: 0.5 }] });
    const note = createNote({ position: { x: 10, y: 20 } });
    const state = exportState([stroke, note], makeCamera(100, 200, 1.5));

    expect(state.version).toBe(6);
    expect(state.camera).toEqual({ position: { x: 100, y: 200 }, zoom: 1.5 });
    expect(state.elements).toHaveLength(2);
    expect(state.elements[0]?.type).toBe('stroke');
    expect(state.elements[1]?.type).toBe('note');
  });

  it('deep-copies elements so mutations do not affect exported state', () => {
    const stroke = createStroke({ points: [{ x: 1, y: 2, pressure: 0.5 }] });
    const state = exportState([stroke], makeCamera());

    stroke.points.push({ x: 5, y: 5, pressure: 0.5 });

    const exported = state.elements[0];
    expect(exported?.type === 'stroke' && exported.points).toHaveLength(1);
  });

  it('exports empty elements array', () => {
    const state = exportState([], makeCamera());
    expect(state.elements).toEqual([]);
  });

  it('exports layers in state', () => {
    const layers: Layer[] = [
      { id: 'L1', name: 'Layer 1', visible: true, locked: false, order: 0, opacity: 1 },
    ];
    const state = exportState([], makeCamera(), layers);
    expect(state.layers).toEqual(layers);
  });

  it('includes activeLayerId when provided', () => {
    const state = exportState([], makeCamera(), [], 'layer-42');
    expect(state.activeLayerId).toBe('layer-42');
  });

  it('omits activeLayerId when not provided', () => {
    const state = exportState([], makeCamera());
    expect(state.activeLayerId).toBeUndefined();
  });

  it('strips cachedControlPoint from arrow elements', () => {
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      layerId: 'default-layer',
    });
    arrow.cachedControlPoint = { x: 50, y: 50 };

    const state = exportState([arrow], makeCamera());
    const exported = state.elements[0];
    expect(exported).toBeDefined();
    if (exported) {
      expect(exported.type).toBe('arrow');
      expect('cachedControlPoint' in exported).toBe(false);
    }
  });

  it('round-trips elbow routing and fixed segments and rejects malformed constraints', () => {
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      index: 'a0',
      layerId: 'default-layer',
      routing: 'elbow',
      fixedSegments: [
        { axis: 'x', value: 20 },
        { axis: 'x', value: 40 },
      ],
    });
    const state = exportState([arrow], makeCamera(), [
      { id: 'default-layer', name: 'Layer', visible: true, locked: false, order: 0, opacity: 1 },
    ]);

    expect(parseState(JSON.stringify(state)).elements[0]).toMatchObject({
      routing: 'elbow',
      fixedSegments: [
        { axis: 'x', value: 20 },
        { axis: 'x', value: 40 },
      ],
    });

    const malformed = JSON.parse(JSON.stringify(state)) as {
      elements: Record<string, unknown>[];
    };
    const rawArrow = malformed.elements[0];
    if (!rawArrow) throw new Error('missing arrow');
    rawArrow.fixedSegments = [{ axis: 'z', value: 20 }];
    expect(() => parseState(JSON.stringify(malformed))).toThrow('malformed arrow data');
  });

  it('accepts exactly 16 parallel constraints and rejects malformed raw arrow fields', () => {
    const fixedSegments = [
      { axis: 'x' as const, value: -80 },
      { axis: 'x' as const, value: -70 },
      { axis: 'x' as const, value: -60 },
      { axis: 'x' as const, value: -50 },
      { axis: 'x' as const, value: -40 },
      { axis: 'x' as const, value: -30 },
      { axis: 'x' as const, value: -20 },
      { axis: 'x' as const, value: -10 },
      { axis: 'x' as const, value: 0 },
      { axis: 'x' as const, value: 10 },
      { axis: 'x' as const, value: 20 },
      { axis: 'x' as const, value: 30 },
      { axis: 'x' as const, value: 40 },
      { axis: 'x' as const, value: 50 },
      { axis: 'x' as const, value: 60 },
      { axis: 'x' as const, value: 70 },
    ];
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      index: 'a0',
      layerId: 'default-layer',
      routing: 'bezier',
      fixedSegments,
    });
    const state = exportState([arrow], makeCamera(), [
      { id: 'default-layer', name: 'Layer', visible: true, locked: false, order: 0, opacity: 1 },
    ]);
    const parsed = parseState(JSON.stringify(state));
    const parsedArrow = parsed.elements[0];
    expect(parsedArrow?.type === 'arrow' && parsedArrow.fixedSegments).toEqual(fixedSegments);

    const malformed = JSON.parse(JSON.stringify(state)) as {
      elements: Record<string, unknown>[];
    };
    const rawArrow = malformed.elements[0];
    if (!rawArrow) throw new Error('missing arrow');
    rawArrow.fixedSegments = [...fixedSegments, { axis: 'x', value: 80 }];
    expect(() => parseState(JSON.stringify(malformed))).toThrow('malformed arrow data');

    rawArrow.fixedSegments = [{ axis: 'z', value: 0 }];
    expect(() => parseState(JSON.stringify(malformed))).toThrow('malformed arrow data');

    rawArrow.fixedSegments = [{ axis: 'x', value: 1 }];
    rawArrow.routing = 'spline';
    expect(() => parseState(JSON.stringify(malformed))).toThrow('malformed arrow data');

    rawArrow.routing = 'elbow';
    expect(() =>
      parseState(JSON.stringify(malformed).replace('"value":1', '"value":1e999')),
    ).toThrow('malformed arrow data');
  });

  it('keeps routing absent on legacy arrows', () => {
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      index: 'a0',
      layerId: 'default-layer',
    });
    const state = exportState([arrow], makeCamera(), [
      { id: 'default-layer', name: 'Layer', visible: true, locked: false, order: 0, opacity: 1 },
    ]);
    const parsed = parseState(JSON.stringify(state)).elements[0];
    expect(parsed?.type === 'arrow' && 'routing' in parsed).toBe(false);
  });

  it('exportState omits transient html elements', () => {
    const normal = createHtmlElement({
      position: { x: 0, y: 0 },
      size: { w: 10, h: 10 },
      layerId: 'default-layer',
    });
    const transient = createHtmlElement({
      position: { x: 20, y: 20 },
      size: { w: 10, h: 10 },
      layerId: 'default-layer',
      transient: true,
    });

    const state = exportState([normal, transient], makeCamera());

    expect(state.elements).toHaveLength(1);
    expect(state.elements[0]?.id).toBe(normal.id);
  });
});

describe('parseState', () => {
  function validState(): CanvasState {
    return {
      version: 6,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [
        createStroke({
          index: 'a0',
          points: [{ x: 0, y: 0, pressure: 0.5 }],
          layerId: 'default-layer',
        }),
      ],
      layers: [
        {
          id: 'default-layer',
          name: 'Layer 1',
          visible: true,
          locked: false,
          order: 0,
          opacity: 1,
        },
      ],
    };
  }

  it('parses valid JSON state', () => {
    const json = JSON.stringify(validState());
    const state = parseState(json);

    expect(state.version).toBe(6);
    expect(state.camera.zoom).toBe(1);
    expect(state.elements).toHaveLength(1);
  });

  it('keeps a non-text element with an unknown containerId field loadable', () => {
    const state = validState();
    const serialized = JSON.stringify({
      ...state,
      elements: [
        {
          ...createShape({
            index: 'a0',
            position: { x: 0, y: 0 },
            size: { w: 20, h: 10 },
            layerId: 'default-layer',
          }),
          containerId: '',
        },
      ],
    });

    expect(parseState(serialized).elements[0]?.type).toBe('shape');
  });

  it('loads a diamond', () => {
    const state = validState();
    state.elements = [
      createShape({
        index: 'a0',
        shape: 'diamond',
        position: { x: 0, y: 0 },
        size: { w: 20, h: 10 },
        layerId: 'default-layer',
      }),
    ];

    expect(parseState(JSON.stringify(state)).elements[0]).toMatchObject({ shape: 'diamond' });
  });

  it('an unknown shape kind rejects the whole state', () => {
    const rect = createShape({
      index: 'a0',
      position: { x: 0, y: 0 },
      size: { w: 20, h: 10 },
      layerId: 'default-layer',
    });
    const state = {
      ...validState(),
      elements: [rect, { ...rect, id: 'h', index: 'a1', shape: 'hexagon' }],
    };

    expect(() => parseState(JSON.stringify(state))).toThrow(
      'Invalid element "h": malformed shape data',
    );
  });

  it('rejects an empty text containerId', () => {
    const state = validState();
    const text = createText({
      index: 'a0',
      position: { x: 0, y: 0 },
      layerId: 'default-layer',
    });
    state.elements = [{ ...text, containerId: '' }];

    expect(() => parseState(JSON.stringify(state))).toThrow('malformed text data');
  });

  it('round-trips a v6 rectangle and its matching bound text relation', () => {
    const rectangle = {
      id: 'rectangle-1',
      type: 'shape' as const,
      position: { x: 10, y: 20 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'default-layer',
      shape: 'rectangle' as const,
      size: { w: 160, h: 80 },
      strokeColor: '#000000',
      strokeWidth: 2,
      fillColor: 'none',
    };
    const text = {
      id: 'text-1',
      type: 'text' as const,
      position: { x: 18, y: 28 },
      index: 'a1',
      version: 1,
      locked: false,
      layerId: 'default-layer',
      parentId: 'rectangle-1',
      containerId: 'rectangle-1',
      size: { w: 144, h: 32 },
      text: 'Bound text',
      fontSize: 16,
      color: '#1a1a1a',
      textAlign: 'center' as const,
      wrap: true,
      autoResize: true,
    };
    const state: CanvasState = {
      version: 6,
      camera: makeCamera(),
      elements: [rectangle, text],
      layers: [
        {
          id: 'default-layer',
          name: 'Layer 1',
          visible: true,
          locked: false,
          order: 0,
          opacity: 1,
        },
      ],
    };

    const parsed = parseState(JSON.stringify(state));
    const restored = parseState(
      JSON.stringify(exportState(parsed.elements, parsed.camera, parsed.layers)),
    );

    expect(restored.version).toBe(6);
    expect(restored.elements).toEqual([rectangle, text]);
  });

  it('preserves a mismatched v6 text containerId as an advisory relation', () => {
    const state: CanvasState = {
      version: 6,
      camera: makeCamera(),
      elements: [
        {
          id: 'rectangle-1',
          type: 'shape',
          position: { x: 10, y: 20 },
          index: 'a0',
          version: 1,
          locked: false,
          layerId: 'default-layer',
          shape: 'rectangle',
          size: { w: 160, h: 80 },
          strokeColor: '#000000',
          strokeWidth: 2,
          fillColor: 'none',
        },
        {
          id: 'text-1',
          type: 'text',
          position: { x: 18, y: 28 },
          index: 'a1',
          version: 1,
          locked: false,
          layerId: 'default-layer',
          parentId: 'rectangle-1',
          containerId: 'another-container',
          size: { w: 144, h: 32 },
          text: 'Ordinary child',
          fontSize: 16,
          color: '#1a1a1a',
          textAlign: 'center',
          wrap: true,
          autoResize: true,
        },
      ],
      layers: [
        {
          id: 'default-layer',
          name: 'Layer 1',
          visible: true,
          locked: false,
          order: 0,
          opacity: 1,
        },
      ],
    };

    const parsed = parseState(JSON.stringify(state));

    expect(parsed.elements[1]).toMatchObject({
      id: 'text-1',
      parentId: 'rectangle-1',
      containerId: 'another-container',
    });
  });

  it('preserves text with an unregistered extension parent', () => {
    const state: CanvasState = {
      version: 6,
      camera: makeCamera(),
      elements: [
        {
          id: 'plugin-container-1',
          type: 'extension',
          extensionType: 'plugin:container',
          position: { x: 10, y: 20 },
          index: 'a0',
          version: 1,
          locked: false,
          layerId: 'default-layer',
          data: { title: 'Plugin container' },
          size: { w: 160, h: 80 },
        },
        {
          id: 'text-1',
          type: 'text',
          position: { x: 18, y: 28 },
          index: 'a1',
          version: 1,
          locked: false,
          layerId: 'default-layer',
          parentId: 'plugin-container-1',
          containerId: 'plugin-container-1',
          size: { w: 144, h: 32 },
          text: 'Plugin child',
          fontSize: 16,
          color: '#1a1a1a',
          textAlign: 'center',
          wrap: true,
          autoResize: true,
        },
      ],
      layers: [
        {
          id: 'default-layer',
          name: 'Layer 1',
          visible: true,
          locked: false,
          order: 0,
          opacity: 1,
        },
      ],
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const parsed = parseState(JSON.stringify(state), new ElementRegistry());

    expect(parsed.elements).toEqual(state.elements);
    warn.mockRestore();
  });

  it('retains a valid v6 parent relationship regardless of element order', () => {
    const state = validState();
    const source = createStroke({
      index: 'a0',
      points: [{ x: 0, y: 0, pressure: 0.5 }],
      layerId: 'default-layer',
    });
    const parent = { ...source, id: 'parent' };
    const child = { ...source, id: 'child', index: 'a1', parentId: 'parent' };
    state.elements = [child, parent];

    expect(parseState(JSON.stringify(state)).elements[0]).toMatchObject({
      id: 'child',
      parentId: 'parent',
    });
  });

  it('parseState accepts an html element carrying transient', () => {
    const data = validState();
    const html = createHtmlElement({
      index: 'a0',
      position: { x: 0, y: 0 },
      size: { w: 10, h: 10 },
      layerId: 'default-layer',
      transient: true,
    });
    data.elements = [html];

    const state = parseState(JSON.stringify(data));

    expect(state.elements).toHaveLength(1);
    const parsed = state.elements[0];
    expect(parsed?.type).toBe('html');
    expect(parsed?.type === 'html' && parsed.transient).toBe(true);
  });

  it('rejects an html element whose transient is not a boolean', () => {
    const data = validState();
    const html = createHtmlElement({
      index: 'a0',
      position: { x: 0, y: 0 },
      size: { w: 10, h: 10 },
      layerId: 'default-layer',
    }) as unknown as Record<string, unknown>;
    html['transient'] = 'yes';
    data.elements = [html as unknown as CanvasState['elements'][number]];

    expect(() => parseState(JSON.stringify(data))).toThrow('malformed html data');
  });

  it('migrates registered legacy element types without domain knowledge in core', () => {
    const registry = new ElementRegistry();
    registry.register(markerDefinition);
    const data = {
      ...validState(),
      version: 4,
      elements: [
        {
          id: 'marker-1',
          type: 'marker',
          position: { x: 10, y: 20 },
          zIndex: 1,
          locked: false,
          layerId: 'default-layer',
          label: 'hello',
        },
      ],
    };

    const state = parseState(JSON.stringify(data), registry);

    expect(state).toMatchObject({
      version: 6,
      elements: [
        {
          id: 'marker-1',
          type: 'extension',
          extensionType: 'test:marker',
          data: { label: 'hello' },
        },
      ],
    });
  });

  it('rejects malformed registered legacy data before migration mutates state', () => {
    const registry = new ElementRegistry();
    registry.register(markerDefinition);
    const data = {
      ...validState(),
      version: 4,
      elements: [
        {
          id: 'marker-1',
          type: 'marker',
          position: { x: 10, y: 20 },
          zIndex: 1,
          locked: false,
          layerId: 'default-layer',
          label: 42,
        },
      ],
    };

    expect(() => parseState(JSON.stringify(data), registry)).toThrow('malformed marker data');
  });

  it('rejects a v4 extension envelope whose registered adapter finds the data malformed', () => {
    const registry = new ElementRegistry();
    registry.register(markerDefinition);
    const data = validState();
    data.elements = [
      {
        id: 'marker-1',
        type: 'extension',
        extensionType: 'test:marker',
        position: { x: 10, y: 20 },
        index: 'a1',
        version: 1,
        locked: false,
        layerId: 'default-layer',
        data: { label: 42 },
      },
    ];

    expect(() => parseState(JSON.stringify(data), registry)).toThrow('malformed test:marker data');
  });

  it('preserves a v4 extension envelope with no registered adapter', () => {
    const data = validState();
    data.elements = [
      {
        id: 'unknown-1',
        type: 'extension',
        extensionType: 'app:unknown',
        position: { x: 10, y: 20 },
        index: 'a1',
        version: 1,
        locked: false,
        layerId: 'default-layer',
        data: { anything: true },
      },
    ];

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(parseState(JSON.stringify(data), new ElementRegistry()).elements).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"app:unknown"'));
    warn.mockRestore();
  });

  it.each([
    ['absent', undefined, true],
    ['{w: 10, h: 5}', { w: 10, h: 5 }, true],
    ["{w: 'a'}", { w: 'a' }, false],
    ['{w: 10} without h', { w: 10 }, false],
    ['null', null, false],
  ])('validates an extension envelope size that is %s', (_, size, valid) => {
    const registry = new ElementRegistry();
    registry.register(markerDefinition);
    const data = {
      ...validState(),
      elements: [
        {
          id: 'marker-1',
          type: 'extension',
          extensionType: 'test:marker',
          position: { x: 10, y: 20 },
          index: 'a1',
          version: 1,
          locked: false,
          layerId: 'default-layer',
          data: { label: 'hi' },
          size,
        },
      ],
    };

    const parse = () => parseState(JSON.stringify(data), registry);
    if (valid) expect(parse().elements).toHaveLength(1);
    else expect(parse).toThrow('malformed extension data');
  });

  it('warns once per unknown extension type per parse and keeps the elements', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unknown = (id: string, extensionType: string) => ({
      id,
      type: 'extension' as const,
      extensionType,
      position: { x: 0, y: 0 },
      index: 'a1',
      version: 1,
      locked: false,
      layerId: 'default-layer',
      data: {},
    });
    const data = validState();
    data.elements = [unknown('a', 'app:one'), unknown('b', 'app:one'), unknown('c', 'app:two')];
    const json = JSON.stringify(data);

    expect(parseState(json, new ElementRegistry()).elements).toHaveLength(3);
    parseState(json, new ElementRegistry());

    expect(warn.mock.calls.map((call) => call[0])).toEqual([
      '[fieldnotes] Unknown extension element type "app:one" kept without validation',
      '[fieldnotes] Unknown extension element type "app:two" kept without validation',
      '[fieldnotes] Unknown extension element type "app:one" kept without validation',
      '[fieldnotes] Unknown extension element type "app:two" kept without validation',
    ]);
    warn.mockRestore();
  });

  it('sanitizes text-element HTML during import', () => {
    const state = validState();
    const text = createText({
      index: 'a0',
      position: { x: 0, y: 0 },
      text: '<b>placeholder</b>',
      layerId: 'default-layer',
    });
    text.text = '<img src="x" onerror="alert(1)"><b onclick="alert(2)">safe</b>';
    state.elements = [text];

    const parsed = parseState(JSON.stringify(state));

    const imported = parsed.elements[0];
    expect(imported?.type === 'text' && imported.text).toBe('<b>safe</b>');
  });

  it('returns activeLayerId when present in state', () => {
    const state = validState();
    state.activeLayerId = 'default-layer';
    const json = JSON.stringify(state);
    const parsed = parseState(json);
    expect(parsed.activeLayerId).toBe('default-layer');
  });

  it('returns undefined activeLayerId for old state format', () => {
    const state = validState();
    const json = JSON.stringify(state);
    const parsed = parseState(json);
    expect(parsed.activeLayerId).toBeUndefined();
  });

  it('round-trips through export and parse', () => {
    const layer = {
      id: 'default-layer',
      name: 'Layer 1',
      visible: true,
      locked: false,
      order: 0,
      opacity: 1,
    };
    const stroke = createStroke({
      index: 'a0',
      points: [
        { x: 1, y: 2, pressure: 0.5 },
        { x: 3, y: 4, pressure: 0.8 },
      ],
      layerId: 'default-layer',
    });
    const note = createNote({
      index: 'a0',
      position: { x: 10, y: 20 },
      text: 'hello',
      layerId: 'default-layer',
    });
    const arrow = createArrow({
      index: 'a0',
      from: { x: 0, y: 0 },
      to: { x: 50, y: 50 },
      layerId: 'default-layer',
    });

    const original = exportState([stroke, note, arrow], makeCamera(100, -50, 2), [layer]);
    const json = JSON.stringify(original);
    const restored = parseState(json);

    expect(restored).toEqual(original);
  });

  it('migrates legacy stroke points without pressure', () => {
    const data = {
      version: 1,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [
        {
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
        },
      ],
    };
    const state = parseState(JSON.stringify(data));
    const stroke = state.elements[0];
    if (stroke?.type === 'stroke') {
      expect(stroke.points[0]?.pressure).toBe(0.5);
      expect(stroke.points[1]?.pressure).toBe(0.5);
    }
  });

  it('throws on invalid JSON', () => {
    expect(() => parseState('not json')).toThrow();
  });

  it('throws on missing version', () => {
    const data = { camera: { position: { x: 0, y: 0 }, zoom: 1 }, elements: [] };
    expect(() => parseState(JSON.stringify(data))).toThrow('version');
  });

  it('rejects unsupported future versions', () => {
    const data = validState();
    (data as { version: number }).version = 7;
    expect(() => parseState(JSON.stringify(data))).toThrow('unsupported version 7');
  });

  it.each([0, -1, 1.5])('rejects invalid version %s', (version) => {
    const data = validState();
    (data as { version: number }).version = version;
    expect(() => parseState(JSON.stringify(data))).toThrow('version');
  });

  it('throws on missing camera', () => {
    const data = { version: 1, elements: [] };
    expect(() => parseState(JSON.stringify(data))).toThrow('camera');
  });

  it('throws on missing camera.position', () => {
    const data = { version: 1, camera: { zoom: 1 }, elements: [] };
    expect(() => parseState(JSON.stringify(data))).toThrow('position');
  });

  it('throws on invalid camera.zoom', () => {
    const data = { version: 1, camera: { position: { x: 0, y: 0 } }, elements: [] };
    expect(() => parseState(JSON.stringify(data))).toThrow('zoom');
  });

  it('throws on non-array elements', () => {
    const data = { version: 1, camera: { position: { x: 0, y: 0 }, zoom: 1 }, elements: 'bad' };
    expect(() => parseState(JSON.stringify(data))).toThrow('array');
  });

  it('throws on an unregistered legacy element type', () => {
    const data = {
      version: 1,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [{ id: '1', type: 'unknown', position: { x: 0, y: 0 }, zIndex: 0, locked: false }],
    };
    expect(() => parseState(JSON.stringify(data))).toThrow('without a registered adapter');
  });

  it('throws on element missing id', () => {
    const data = {
      version: 1,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [{ type: 'stroke', position: { x: 0, y: 0 }, zIndex: 0, locked: false }],
    };
    expect(() => parseState(JSON.stringify(data))).toThrow('id');
  });

  it('throws on element missing zIndex', () => {
    const data = {
      version: 1,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [{ id: '1', type: 'stroke', position: { x: 0, y: 0 }, locked: false }],
    };
    expect(() => parseState(JSON.stringify(data))).toThrow('zIndex');
  });

  it('rejects duplicate element IDs', () => {
    const data = validState();
    const element = data.elements[0];
    if (!element) throw new Error('Test fixture must contain an element');
    data.elements.push(structuredClone(element));
    expect(() => parseState(JSON.stringify(data))).toThrow('duplicate element id');
  });

  it('rejects non-finite camera and element geometry', () => {
    const stateWithBadCamera = JSON.stringify(validState()).replace('"x":0', '"x":1e400');
    expect(() => parseState(stateWithBadCamera)).toThrow('finite');

    const stateWithBadPoint = JSON.stringify(validState()).replace(
      '"pressure":0.5',
      '"pressure":1e400',
    );
    expect(() => parseState(stateWithBadPoint)).toThrow('malformed stroke data');
  });

  it('accepts valid data for every element type', () => {
    const data = validState();
    data.elements = [
      createStroke({
        index: 'a0',
        points: [{ x: 0, y: 0, pressure: 0.5 }],
        layerId: 'default-layer',
      }),
      createNote({ index: 'a0', position: { x: 0, y: 0 }, layerId: 'default-layer' }),
      createArrow({
        index: 'a0',
        from: { x: 0, y: 0 },
        to: { x: 1, y: 1 },
        layerId: 'default-layer',
      }),
      createImage({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        src: 'data:image/png;base64,',
        layerId: 'default-layer',
      }),
      createHtmlElement({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        layerId: 'default-layer',
      }),
      createText({ index: 'a0', position: { x: 0, y: 0 }, layerId: 'default-layer' }),
      createShape({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        layerId: 'default-layer',
      }),
    ];

    expect(parseState(JSON.stringify(data)).elements).toHaveLength(7);
  });

  it('round-trips boolean text wrapping fields and rejects other values', () => {
    const data = validState();
    const text = createText({ index: 'a0', position: { x: 0, y: 0 }, layerId: 'default-layer' });
    data.elements = [{ ...text, wrap: false, autoResize: false }];

    expect(parseState(JSON.stringify(data)).elements[0]).toMatchObject({
      wrap: false,
      autoResize: false,
    });
    expect(() =>
      parseState(JSON.stringify(data).replace('"wrap":false', '"wrap":"false"')),
    ).toThrow('malformed text data');
    expect(() =>
      parseState(JSON.stringify(data).replace('"autoResize":false', '"autoResize":"false"')),
    ).toThrow('malformed text data');
  });

  it.each([
    ['stroke', 'points'],
    ['note', 'size'],
    ['arrow', 'from'],
    ['image', 'src'],
    ['html', 'size'],
    ['text', 'textAlign'],
    ['shape', 'strokeWidth'],
  ])('rejects malformed %s-specific data', (type, field) => {
    const data = validState();
    const elements = {
      stroke: createStroke({
        index: 'a0',
        points: [{ x: 0, y: 0, pressure: 0.5 }],
        layerId: 'default-layer',
      }),
      note: createNote({ index: 'a0', position: { x: 0, y: 0 }, layerId: 'default-layer' }),
      arrow: createArrow({
        index: 'a0',
        from: { x: 0, y: 0 },
        to: { x: 1, y: 1 },
        layerId: 'default-layer',
      }),
      image: createImage({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        src: 'image.png',
        layerId: 'default-layer',
      }),
      html: createHtmlElement({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        layerId: 'default-layer',
      }),
      text: createText({ index: 'a0', position: { x: 0, y: 0 }, layerId: 'default-layer' }),
      shape: createShape({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        layerId: 'default-layer',
      }),
    };
    const element = elements[type as keyof typeof elements] as unknown as Record<string, unknown>;
    element[field] = null;
    data.elements = [element as unknown as CanvasState['elements'][number]];

    expect(() => parseState(JSON.stringify(data))).toThrow(`malformed ${type} data`);
  });

  it('migrates an exported arrow label into bound text', () => {
    const arrow = createArrow({
      index: 'a0',
      from: { x: 0, y: 0 },
      to: { x: 20, y: 5 },
      label: 'flows to',
    });
    const json = JSON.stringify(exportState([arrow], makeCamera()));
    const restored = parseState(json);
    const a = restored.elements.find((e) => e.type === 'arrow');
    expect(a).not.toHaveProperty('label');
    expect(restored.elements.find((element) => element.id === `${arrow.id}_label`)).toMatchObject({
      parentId: arrow.id,
      containerId: arrow.id,
      text: 'flows to',
    });
  });

  it('preserves stroke blendMode across an export → parse round-trip', () => {
    const stroke = createStroke({
      index: 'a0',
      points: [
        { x: 0, y: 0, pressure: 1 },
        { x: 10, y: 0, pressure: 1 },
      ],
      blendMode: 'multiply',
      layerId: 'default-layer',
    });
    const json = JSON.stringify(exportState([stroke], makeCamera()));
    const restored = parseState(json);
    const s = restored.elements.find((e) => e.type === 'stroke');
    expect((s as { blendMode?: string }).blendMode).toBe('multiply');
  });

  it('round-trips groupId on elements', () => {
    const note = createNote({ index: 'a0', position: { x: 10, y: 20 }, layerId: 'default-layer' });
    note.groupId = 'group_abc';
    const json = JSON.stringify(exportState([note], makeCamera()));
    const restored = parseState(json);
    expect(restored.elements[0]?.groupId).toBe('group_abc');
  });

  it('round-trips rotation on elements', () => {
    const note = createNote({ index: 'a0', position: { x: 10, y: 20 }, layerId: 'default-layer' });
    note.rotation = Math.PI / 4;
    const json = JSON.stringify(exportState([note], makeCamera()));
    const restored = parseState(json);
    expect(restored.elements[0]?.rotation).toBeCloseTo(Math.PI / 4);
  });

  it('cleans stale arrow bindings on parse', () => {
    const state = {
      version: 1,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [
        {
          id: 'arrow-1',
          type: 'arrow',
          position: { x: 0, y: 0 },
          zIndex: 0,
          locked: false,
          from: { x: 0, y: 0 },
          to: { x: 100, y: 100 },
          bend: 0,
          color: '#000',
          width: 2,
          fromBinding: { elementId: 'nonexistent' },
          toBinding: { elementId: 'also-nonexistent' },
        },
      ],
    };
    const parsed = parseState(JSON.stringify(state));
    const arrow = parsed.elements[0];
    expect(arrow).toBeDefined();
    if (arrow && arrow.type === 'arrow') {
      expect(arrow.fromBinding).toBeUndefined();
      expect(arrow.toBinding).toBeUndefined();
    }
  });

  describe('layer migration', () => {
    it('adds default layer when layers array is missing', () => {
      const state = validState();
      delete state.layers;
      const json = JSON.stringify(state);
      const parsed = parseState(json);
      expect(parsed.layers).toHaveLength(1);
      const first = parsed.layers?.[0];
      expect(first?.id).toBe('default-layer');
      expect(first?.name).toBe('Layer 1');
    });

    it('adds layerId to elements missing it', () => {
      const state = validState();
      delete state.layers;
      const rawElements = state.elements.map((el) => {
        const raw: Partial<CanvasElement> = { ...el };
        delete raw.layerId;
        return raw;
      });
      const json = JSON.stringify({ ...state, elements: rawElements });
      const parsed = parseState(json);
      for (const el of parsed.elements) {
        expect(el.layerId).toBe('default-layer');
      }
    });

    it('preserves existing layers array', () => {
      const state = validState();
      state.layers = [
        { id: 'L1', name: 'Background', visible: true, locked: true, order: 0, opacity: 1 },
        { id: 'L2', name: 'Foreground', visible: true, locked: false, order: 1, opacity: 1 },
      ];
      const element = state.elements[0];
      if (!element) throw new Error('Test fixture must contain an element');
      element.layerId = 'L1';
      const json = JSON.stringify(state);
      const parsed = parseState(json);
      expect(parsed.layers).toHaveLength(2);
      const first = parsed.layers?.[0];
      expect(first?.name).toBe('Background');
    });

    it('rejects malformed and duplicate layers', () => {
      const nonArray = validState() as unknown as Record<string, unknown>;
      nonArray['layers'] = 'bad';
      expect(() => parseState(JSON.stringify(nonArray))).toThrow('layers must be an array');

      const malformed = validState();
      const malformedLayer = malformed.layers?.[0];
      if (!malformedLayer) throw new Error('Test fixture must contain a layer');
      malformedLayer.opacity = 2;
      expect(() => parseState(JSON.stringify(malformed))).toThrow('malformed layer');

      const duplicate = validState();
      const duplicateLayer = duplicate.layers?.[0];
      if (!duplicateLayer || !duplicate.layers)
        throw new Error('Test fixture must contain a layer');
      duplicate.layers.push(structuredClone(duplicateLayer));
      expect(() => parseState(JSON.stringify(duplicate))).toThrow('duplicate layer id');
    });

    it('rejects a non-string element layerId or activeLayerId', () => {
      const badElementLayer = validState() as unknown as { elements: Record<string, unknown>[] };
      const element = badElementLayer.elements[0];
      if (!element) throw new Error('Test fixture must contain an element');
      element['layerId'] = 3;
      expect(() => parseState(JSON.stringify(badElementLayer))).toThrow('invalid base fields');

      const badActiveLayer = { ...validState(), activeLayerId: 3 };
      expect(() => parseState(JSON.stringify(badActiveLayer))).toThrow(
        'activeLayerId must be a string',
      );
    });
  });

  describe('missing layer repair', () => {
    function layer(id: string, order: number, visible = true, locked = false): Layer {
      return { id, name: id, visible, locked, order, opacity: 1 };
    }

    it('moves a frame, its child and a labelled arrow from a missing layer to the active one', () => {
      const frame = createFrame({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 200, h: 200 },
      });
      const child = {
        ...createNote({ position: { x: 10, y: 10 } }),
        id: 'child',
        index: 'a1',
        parentId: frame.id,
      };
      const arrow = {
        ...createArrow({ from: { x: 0, y: 0 }, to: { x: 20, y: 5 }, label: 'flows to' }),
        id: 'arrow',
        index: 'a2',
      };
      const json = JSON.stringify({
        version: 6,
        camera: makeCamera(),
        elements: [frame, child, arrow].map((el) => ({ ...el, layerId: 'ghost' })),
        layers: [layer('L1', 0)],
        activeLayerId: 'ghost',
      });

      const state = parseState(json);

      expect(state.activeLayerId).toBe('L1');
      expect(state.elements.map((el) => [el.id, el.layerId])).toEqual([
        [frame.id, 'L1'],
        ['child', 'L1'],
        ['arrow', 'L1'],
        ['arrow_label', 'L1'],
      ]);
      expect(state.elements.find((el) => el.id === 'child')?.parentId).toBe(frame.id);
      expect(state.elements.find((el) => el.id === 'arrow_label')).toMatchObject({
        parentId: 'arrow',
        containerId: 'arrow',
      });
    });

    it.each([
      ['the saved active layer', [layer('A', 1), layer('B', 0)], 'A', 'A', 'A'],
      [
        'the lowest visible unlocked layer when the active one is missing',
        [layer('D', 3), layer('A', 2), layer('B', 0, true, true), layer('C', 1, false)],
        'ghost',
        'A',
        'A',
      ],
      [
        'the lowest layer when none is visible and unlocked',
        [layer('A', 1, true, true), layer('B', 0, false)],
        'ghost',
        'B',
        'B',
      ],
      [
        'the lowest visible unlocked layer without touching an absent activeLayerId',
        [layer('A', 1), layer('B', 0)],
        undefined,
        'B',
        undefined,
      ],
    ])('repairs onto %s', (_label, layers, activeLayerId, expectedLayer, expectedActive) => {
      const note = { ...createNote({ position: { x: 0, y: 0 }, layerId: 'ghost' }), index: 'a0' };
      const json = JSON.stringify({
        version: 6,
        camera: makeCamera(),
        elements: [note],
        layers,
        activeLayerId,
      });

      const state = parseState(json);

      expect(state.elements[0]?.layerId).toBe(expectedLayer);
      expect(state.activeLayerId).toBe(expectedActive);
    });

    it('loads an empty layer list with a missing active layer onto the default layer', () => {
      const note = { ...createNote({ position: { x: 0, y: 0 }, layerId: 'ghost' }), index: 'a0' };
      const json = JSON.stringify({
        version: 6,
        camera: makeCamera(),
        elements: [note],
        layers: [],
        activeLayerId: 'ghost',
      });

      const state = parseState(json);

      expect(state.elements[0]?.layerId).toBe('default-layer');
      expect(state.activeLayerId).toBe('default-layer');
    });

    it('parses a state with valid layer references to the same value', () => {
      const note = { ...createNote({ position: { x: 0, y: 0 }, layerId: 'B' }), index: 'a0' };
      const saved = {
        version: 6,
        camera: makeCamera(),
        elements: [note],
        layers: [layer('A', 0), layer('B', 1)],
        activeLayerId: 'B',
      };

      expect(parseState(JSON.stringify(saved))).toEqual(saved);
    });
  });

  describe('edge cases', () => {
    it('parseState handles empty elements array', () => {
      const data = {
        version: 2,
        camera: { position: { x: 0, y: 0 }, zoom: 1 },
        elements: [],
      };
      const state = parseState(JSON.stringify(data));
      expect(state.elements).toEqual([]);
      expect(state.layers).toHaveLength(1);
    });

    it('exportState with empty store produces valid state', () => {
      const state = exportState([], makeCamera());
      expect(state.version).toBe(6);
      expect(state.elements).toEqual([]);
      expect(state.camera).toEqual({ position: { x: 0, y: 0 }, zoom: 1 });

      const json = JSON.stringify(state);
      const parsed = parseState(json);
      expect(parsed.elements).toEqual([]);
    });
  });

  describe('extensions', () => {
    it('exportState includes extensions when provided', () => {
      const extensions = {
        somePlugin: { version: 1, data: { definition: { version: 1 }, tiles: [] } },
      };
      const state = exportState([], makeCamera(), [], undefined, extensions);
      expect(state.extensions).toEqual(extensions);
    });

    it('exportState omits extensions when empty', () => {
      const state = exportState([], makeCamera(), [], undefined, {});
      expect(state.extensions).toBeUndefined();
    });

    it('exportState omits extensions when not provided', () => {
      const state = exportState([], makeCamera());
      expect(state.extensions).toBeUndefined();
    });

    it('exportState deep-copies extensions', () => {
      const extensions = { somePlugin: { version: 1, data: { foo: 'bar' } } };
      const state = exportState([], makeCamera(), [], undefined, extensions);
      extensions.somePlugin.data = { foo: 'mutated' };
      const pluginData = state.extensions?.somePlugin?.data as { foo: string } | undefined;
      expect(pluginData?.foo).toBe('bar');
    });

    it('parseState preserves extensions field', () => {
      const data = {
        version: 3,
        camera: { position: { x: 0, y: 0 }, zoom: 1 },
        elements: [],
        extensions: { somePlugin: { version: 1, data: { some: 'state' } } },
      };
      const state = parseState(JSON.stringify(data));
      expect(state.extensions).toEqual({ somePlugin: { version: 1, data: { some: 'state' } } });
    });

    it('parseState preserves unknown plugin extensions', () => {
      const data = {
        version: 3,
        camera: { position: { x: 0, y: 0 }, zoom: 1 },
        elements: [],
        extensions: {
          unknownPlugin: { version: 2, data: { custom: true } },
        },
      };
      const state = parseState(JSON.stringify(data));
      expect(state.extensions?.['unknownPlugin']).toEqual({
        version: 2,
        data: { custom: true },
      });
    });

    it('parseState rejects non-object extensions', () => {
      const data = {
        version: 3,
        camera: { position: { x: 0, y: 0 }, zoom: 1 },
        elements: [],
        extensions: 'bad',
      };
      expect(() => parseState(JSON.stringify(data))).toThrow('extensions must be an object');
    });

    it('roundtrip: extensions survive JSON serialize/parse', () => {
      const extensions = {
        somePlugin: { version: 1, data: { definition: { version: 1 }, tiles: [] } },
        other: { version: 3, data: [1, 2, 3] },
      };
      const exported = exportState([], makeCamera(), [], undefined, extensions);
      const json = JSON.stringify(exported);
      const parsed = parseState(json);
      expect(parsed.extensions).toEqual(extensions);
    });

    it('writes fog plugin state only in the v4 extensions envelope', () => {
      const fog = { definition: { version: 1 }, tiles: [] };
      const state = exportState([], makeCamera(), [], undefined, {
        fog: { version: 1, data: fog },
      });

      expect(state.extensions?.['fog']).toEqual({ version: 1, data: fog });
      expect('fog' in state).toBe(false);
    });

    it('lets registered legacy state migrators inspect and remove arbitrary primitive fields', () => {
      const migrated: unknown[] = [];
      const migrator: LegacyStateMigrator = (legacy) => {
        migrated.push(legacy);
        if ('legacyMarker' in legacy) {
          legacy.extensions ??= {};
          legacy.extensions['test'] = { version: 1, data: legacy.legacyMarker };
          delete legacy.legacyMarker;
        }
      };

      registerLegacyStateMigrator(migrator);
      try {
        const state = parseState(
          JSON.stringify({
            version: 3,
            camera: { position: { x: 0, y: 0 }, zoom: 1 },
            elements: [],
            legacyMarker: 42,
          }),
        );

        expect(migrated).toHaveLength(1);
        expect(state.extensions?.['test']).toEqual({ version: 1, data: 42 });
        expect('legacyMarker' in state).toBe(false);
      } finally {
        unregisterLegacyStateMigrator(migrator);
      }
    });
  });
});

describe('extension dataVersion', () => {
  const layer: Layer = {
    id: 'default-layer',
    name: 'Layer 1',
    visible: true,
    locked: false,
    order: 0,
    opacity: 1,
  };

  function envelope(data: Record<string, unknown>, dataVersion?: unknown) {
    return {
      id: 'm1',
      type: 'extension',
      extensionType: 'test:marker',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'default-layer',
      data,
      ...(dataVersion === undefined ? {} : { dataVersion }),
    };
  }

  function stateJson(el: unknown): string {
    return JSON.stringify({
      version: 5,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [el],
      layers: [layer],
    });
  }

  // v1/v2 data stored `name`; v3 renamed it to `label`, which validateData requires.
  function versionedRegistry() {
    const migrate = vi.fn((data: Record<string, unknown>, from: number) => ({
      label: `${String(data['name'])}@${from}`,
    }));
    const registry = new ElementRegistry();
    registry.register({ ...markerDefinition, dataVersion: 3, migrate });
    return { registry, migrate };
  }

  it('migrates an envelope without dataVersion from 1 and stamps the current version', () => {
    const { registry, migrate } = versionedRegistry();

    const state = parseState(stateJson(envelope({ name: 'a' })), registry);

    expect(migrate.mock.calls).toEqual([[{ name: 'a' }, 1]]);
    expect(state.elements[0]).toMatchObject({ dataVersion: 3, data: { label: 'a@1' } });
  });

  it('migrates an envelope at dataVersion 2 from 2', () => {
    const { registry, migrate } = versionedRegistry();

    const state = parseState(stateJson(envelope({ name: 'b' }, 2)), registry);

    expect(migrate.mock.calls).toEqual([[{ name: 'b' }, 2]]);
    expect(state.elements[0]).toMatchObject({ dataVersion: 3, data: { label: 'b@2' } });
  });

  it.each([3, 4])('leaves an envelope at dataVersion %s untouched', (dataVersion) => {
    const { registry, migrate } = versionedRegistry();

    const state = parseState(stateJson(envelope({ label: 'c' }, dataVersion)), registry);

    expect(migrate).not.toHaveBeenCalled();
    expect(state.elements[0]).toMatchObject({ dataVersion, data: { label: 'c' } });
  });

  it('throws when migrate throws', () => {
    const registry = new ElementRegistry();
    registry.register({
      ...markerDefinition,
      dataVersion: 2,
      migrate: () => {
        throw new Error('cannot migrate');
      },
    });

    expect(() => parseState(stateJson(envelope({ name: 'a' })), registry)).toThrow(
      'cannot migrate',
    );
  });

  it.each([0, 1.5, '2', -1])('rejects dataVersion %j as an invalid element', (dataVersion) => {
    const { registry } = versionedRegistry();

    expect(() => parseState(stateJson(envelope({ label: 'x' }, dataVersion)), registry)).toThrow(
      'Invalid element "m1"',
    );
  });

  it.each([0, 1.5, '2', -1])(
    'migrateState rejects dataVersion %j as an invalid element',
    (dataVersion) => {
      const { registry } = versionedRegistry();
      const state = JSON.parse(stateJson(envelope({ label: 'x' }, dataVersion))) as CanvasState;

      expect(() => migrateState(state, registry)).toThrow(
        'Invalid element "m1": invalid dataVersion',
      );
    },
  );

  it('leaves unversioned types unchanged and unstamped', () => {
    const registry = new ElementRegistry();
    registry.register(markerDefinition);

    const state = parseState(stateJson(envelope({ label: 'x' })), registry);

    expect(state.elements[0]).toEqual(envelope({ label: 'x' }));
  });

  it('exportState stamps the current dataVersion without mutating the input', () => {
    const { registry } = versionedRegistry();
    const input = envelope({ label: 'x' }) as CanvasElement;

    const state = exportState([input], makeCamera(), [layer], undefined, undefined, registry);

    expect(state.elements[0]).toEqual({ ...envelope({ label: 'x' }), dataVersion: 3 });
    expect(input).toEqual(envelope({ label: 'x' }));
  });

  it('exportState keeps an existing dataVersion and leaves unversioned or unregistered envelopes unchanged', () => {
    const { registry } = versionedRegistry();
    registry.register({ ...markerDefinition, type: 'test:plain', legacyTypes: [] });
    const own = envelope({ label: 'x' }, 4) as CanvasElement;
    const plain = { ...envelope({ label: 'y' }), id: 'p1', extensionType: 'test:plain' };
    const unknown = { ...envelope({ any: 1 }), id: 'u1', extensionType: 'app:unknown' };

    const state = exportState(
      [own, plain as CanvasElement, unknown as CanvasElement],
      makeCamera(),
      [layer],
      undefined,
      undefined,
      registry,
    );

    expect(state.elements).toEqual([own, plain, unknown]);
  });

  it('a parse of an exported in-memory envelope does not migrate it', () => {
    const { registry, migrate } = versionedRegistry();
    const current = envelope({ label: 'x' }) as CanvasElement;

    const exported = exportState([current], makeCamera(), [layer], undefined, undefined, registry);
    const reparsed = parseState(JSON.stringify(exported), registry);

    expect(migrate).not.toHaveBeenCalled();
    expect(reparsed.elements[0]).toMatchObject({ dataVersion: 3, data: { label: 'x' } });
  });

  it('rejects a migrate result that is not a record as malformed data', () => {
    const registry = new ElementRegistry();
    registry.register({
      ...markerDefinition,
      dataVersion: 2,
      migrate: () => 'oops' as unknown as Record<string, unknown>,
      validateData: () => true,
    });

    expect(() => parseState(stateJson(envelope({ name: 'a' })), registry)).toThrow(
      'Invalid element "m1": malformed test:marker data',
    );
  });

  it('names the element when migrate throws', () => {
    const registry = new ElementRegistry();
    registry.register({
      ...markerDefinition,
      dataVersion: 2,
      migrate: () => {
        throw new Error('boom');
      },
    });

    expect(() => parseState(stateJson(envelope({ name: 'a' })), registry)).toThrow(
      /Invalid element "m1".*boom/,
    );
  });

  describe('viewport.loadState', () => {
    function stateObject(el: unknown) {
      return JSON.parse(stateJson(el)) as CanvasState;
    }

    it('migrates an envelope without dataVersion once from 1', () => {
      const { registry, migrate } = versionedRegistry();
      const viewport = new Viewport(document.createElement('div'), { elementRegistry: registry });

      viewport.loadState(stateObject(envelope({ name: 'a' })));

      expect(migrate.mock.calls).toEqual([[{ name: 'a' }, 1]]);
      expect(viewport.store.getById('m1')).toMatchObject({
        dataVersion: 3,
        data: { label: 'a@1' },
      });
      viewport.destroy();
    });

    it('loadJSON migrates an envelope exactly once', () => {
      const { registry, migrate } = versionedRegistry();
      const viewport = new Viewport(document.createElement('div'), { elementRegistry: registry });

      viewport.loadJSON(stateJson(envelope({ name: 'a' })));

      expect(migrate).toHaveBeenCalledTimes(1);
      expect(viewport.store.getById('m1')).toMatchObject({ data: { label: 'a@1' } });
      viewport.destroy();
    });

    it('loadJSON of a legacy element does not migrate the decoded envelope', () => {
      const { registry, migrate } = versionedRegistry();
      const viewport = new Viewport(document.createElement('div'), { elementRegistry: registry });
      const legacy = {
        id: 'm1',
        type: 'marker',
        position: { x: 0, y: 0 },
        zIndex: 0,
        locked: false,
        layerId: 'default-layer',
        label: 'old',
      };

      viewport.loadJSON(JSON.stringify({ ...stateObject(legacy), version: 3, elements: [legacy] }));

      expect(migrate).not.toHaveBeenCalled();
      expect(viewport.store.getById('m1')).toMatchObject({
        dataVersion: 3,
        data: { label: 'old' },
      });
      viewport.destroy();
    });

    it('loadState of a raw legacy element stamps the current dataVersion without migrating', () => {
      const { registry, migrate } = versionedRegistry();
      const viewport = new Viewport(document.createElement('div'), { elementRegistry: registry });
      const legacy = {
        id: 'm1',
        type: 'marker',
        position: { x: 0, y: 0 },
        zIndex: 0,
        locked: false,
        layerId: 'default-layer',
        label: 'old',
      };

      viewport.loadState({ ...stateObject(legacy), version: 3, elements: [legacy] });

      expect(migrate).not.toHaveBeenCalled();
      expect(viewport.store.getById('m1')).toMatchObject({
        dataVersion: 3,
        data: { label: 'old' },
      });
      viewport.destroy();
    });

    it('rejects a migrate result that is not a record and keeps the current state', () => {
      const registry = new ElementRegistry();
      registry.register({
        ...markerDefinition,
        dataVersion: 2,
        migrate: () => 'oops' as unknown as Record<string, unknown>,
      });
      const viewport = new Viewport(document.createElement('div'), { elementRegistry: registry });
      viewport.loadState(stateObject({ ...envelope({ label: 'kept' }, 2), id: 'm0' }));

      expect(() => viewport.loadState(stateObject(envelope({ name: 'a' })))).toThrow(
        'Invalid element "m1": malformed test:marker data',
      );
      expect(viewport.store.getAll().map((el) => el.id)).toEqual(['m0']);
      viewport.destroy();
    });

    it('rolls back each malformed and parented frame state load to the exact baseline', () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const viewport = new Viewport(container);
      const kept = createNote({ position: { x: 1, y: 2 } });
      viewport.store.add(kept);
      const content = document.createElement('div');
      content.id = 'rollback-content';
      content.textContent = 'kept content';
      document.body.appendChild(content);
      const htmlId = viewport.addHtmlElement(content, { x: 30, y: 40 });
      (viewport as unknown as { renderLoop: { flush(): void } }).renderLoop.flush();
      const extraLayer = viewport.layerManager.createLayer('Kept layer');
      viewport.layerManager.setActiveLayer(extraLayer.id);
      viewport.camera.moveTo(40, 50);
      viewport.camera.setZoom(2);
      const select = new SelectTool();
      viewport.toolManager.register(select);
      viewport.toolManager.setTool('select', viewport.toolContext);
      select.setSelection([kept.id]);
      viewport.history.clear();
      viewport.store.update(kept.id, { text: 'kept update' });
      const before = viewport.store.getById(kept.id);
      const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 } });
      const malformed = { ...frame, size: { w: 79, h: 48 } };
      const parented = { ...frame, parentId: kept.id };
      const storeChanges = vi.fn();
      const layerChanges = vi.fn();
      const cameraChanges = vi.fn();
      const historyChanges = vi.fn();
      viewport.store.onChange(storeChanges);
      viewport.layerManager.on('change', layerChanges);
      viewport.camera.onChange(cameraChanges);
      viewport.history.onChange(historyChanges);
      const html = viewport.store.getById(htmlId);
      if (!before || !html) throw new Error('expected baseline elements');
      const routedParent = content.parentElement;
      if (!routedParent) throw new Error('expected routed content parent');
      const baselineElements = viewport.store.getAll();
      const keptVersion = viewport.store.getVersion(kept.id);
      const htmlVersion = viewport.store.getVersion(htmlId);
      const baselineLayers = viewport.layerManager.getLayers();
      const assertBaseline = () => {
        expect(container.isConnected).toBe(true);
        expect(routedParent.contains(content)).toBe(true);
        expect(content.parentElement).toBe(routedParent);
        expect(viewport.store.getAll()).toEqual(baselineElements);
        expect(viewport.store.getById(kept.id)).toEqual(before);
        expect(viewport.store.getById(htmlId)).toEqual(html);
        expect(viewport.store.getVersion(kept.id)).toBe(keptVersion);
        expect(viewport.store.getVersion(htmlId)).toBe(htmlVersion);
        expect(viewport.store.getById(frame.id)).toBeUndefined();
        expect(viewport.layerManager.getLayers()).toEqual(baselineLayers);
        expect(viewport.layerManager.getLayer('incoming-layer')).toBeUndefined();
        expect(viewport.layerManager.activeLayerId).toBe(extraLayer.id);
        expect(viewport.camera.position).toEqual({ x: 40, y: 50 });
        expect(viewport.camera.zoom).toBe(2);
        expect(viewport.history.undoCount).toBe(1);
        expect(viewport.history.redoCount).toBe(0);
        expect(viewport.getSelectedIds()).toEqual([kept.id]);
        expect(content.isConnected).toBe(true);
        expect(content.textContent).toBe('kept content');
        expect(viewport.store.getById(htmlId)).toMatchObject({ domId: 'rollback-content' });
        expect(storeChanges).not.toHaveBeenCalled();
        expect(layerChanges).not.toHaveBeenCalled();
        expect(cameraChanges).not.toHaveBeenCalled();
        expect(historyChanges).not.toHaveBeenCalled();
      };
      const frameState = (element: CanvasElement): CanvasState => ({
        version: 6,
        camera: { position: { x: 0, y: 0 }, zoom: 1 },
        elements: [element],
        layers: [layer, { ...extraLayer, id: 'incoming-layer' }],
      });

      assertBaseline();
      expect(() => viewport.loadState(frameState(malformed))).toThrow('Invalid extension envelope');
      assertBaseline();
      expect(() => viewport.loadState(frameState(parented))).toThrow(/Invalid hierarchy/);
      assertBaseline();
      viewport.destroy();
      content.remove();
      container.remove();
    });
  });

  describe('migrateElementData', () => {
    const asElement = (raw: object) => raw as unknown as CanvasElement;

    it('migrates data without dataVersion from 1 and stamps the current version', () => {
      const { registry, migrate } = versionedRegistry();
      const input = asElement(envelope({ name: 'a' }));
      const before = structuredClone(input);
      expect(migrateElementData(input, registry)).toMatchObject({
        dataVersion: 3,
        data: { label: 'a@1' },
      });
      expect(migrate).toHaveBeenCalledWith({ name: 'a' }, 1);
      expect(input).toEqual(before);
    });

    it('migrates an older dataVersion from that version', () => {
      const { registry } = versionedRegistry();
      expect(migrateElementData(asElement(envelope({ name: 'a' }, 2)), registry)).toMatchObject({
        dataVersion: 3,
        data: { label: 'a@2' },
      });
    });

    it.each([3, 4])('returns dataVersion %i data unchanged', (dataVersion) => {
      const { registry, migrate } = versionedRegistry();
      const input = asElement(envelope({ label: 'x' }, dataVersion));
      expect(migrateElementData(input, registry)).toBe(input);
      expect(migrate).not.toHaveBeenCalled();
    });

    it('returns unknown extension types and core elements unchanged', () => {
      const unknown = asElement(envelope({ name: 'a' }));
      expect(migrateElementData(unknown, new ElementRegistry())).toBe(unknown);
      const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 1, h: 1 } });
      expect(migrateElementData(shape, versionedRegistry().registry)).toBe(shape);
    });

    it('rejects a current registered envelope that fails adapter validation', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      const invalid = asElement(envelope({ label: 1 }, 1));

      expect(() => migrateElementData(invalid, registry)).toThrow(
        'Invalid element "m1": malformed test:marker data',
      );
    });

    it('returns an element unchanged when its type has no dataVersion', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      const input = asElement(envelope({ label: 'a' }));
      expect(migrateElementData(input, registry)).toBe(input);
    });

    it('throws the load-path errors', () => {
      const throwing = new ElementRegistry();
      throwing.register({
        ...markerDefinition,
        dataVersion: 2,
        migrate: () => {
          throw new Error('boom');
        },
      });
      const malformed = new ElementRegistry();
      malformed.register({
        ...markerDefinition,
        dataVersion: 2,
        migrate: () => 'nope' as unknown as Record<string, unknown>,
      });
      const input = asElement(envelope({ name: 'a' }));

      expect(() => migrateElementData(input, throwing)).toThrow(
        'Invalid element "m1": test:marker migrate failed: boom',
      );
      expect(() => migrateElementData(input, malformed)).toThrow(
        'Invalid element "m1": malformed test:marker data',
      );
    });

    it.each([0, 1.5, '2'])('rejects dataVersion %j', (dataVersion) => {
      const { registry } = versionedRegistry();
      expect(() =>
        migrateElementData(asElement(envelope({ name: 'a' }, dataVersion)), registry),
      ).toThrow('Invalid element "m1": invalid dataVersion');
    });
  });

  describe('with the default registry', () => {
    let previous: ElementRegistry;
    beforeEach(() => {
      previous = getDefaultElementRegistry();
    });
    afterEach(() => setDefaultElementRegistry(previous));

    it('an export and parse that both omit the registry do not migrate a current element', () => {
      const { registry, migrate } = versionedRegistry();
      setDefaultElementRegistry(registry);
      const current = envelope({ label: 'x' }) as CanvasElement;

      const reparsed = parseState(JSON.stringify(exportState([current], makeCamera(), [layer])));

      expect(migrate).not.toHaveBeenCalled();
      expect(reparsed.elements[0]).toMatchObject({ dataVersion: 3, data: { label: 'x' } });
    });
  });
});

describe('persisted state v5', () => {
  const layers = [
    { id: 'L1', name: 'One', visible: true, locked: false, order: 0, opacity: 1 },
    { id: 'L2', name: 'Two', visible: true, locked: false, order: 1, opacity: 1 },
  ];

  function legacyNote(id: string, layerId: string, zIndex: number) {
    return {
      id,
      type: 'note',
      position: { x: 0, y: 0 },
      zIndex,
      locked: false,
      layerId,
      size: { w: 10, h: 10 },
      text: '',
      backgroundColor: '#fff',
      textColor: '#000',
    };
  }

  function legacyState(version: number, elements: unknown[]) {
    return { version, camera: makeCamera(), elements, layers };
  }

  function storeOrder(state: CanvasState): string[] {
    const store = new ElementStore();
    store.setLayerOrder(new Map(layers.map((l) => [l.id, l.order])));
    store.loadSnapshot(state.elements);
    return store.getAll().map((el) => el.id);
  }

  function labelState(version: number) {
    const base = {
      position: { x: 0, y: 0 },
      locked: false,
      layerId: 'L1',
    };
    const left = {
      ...base,
      id: 'left',
      type: 'shape' as const,
      index: 'a0',
      version: 1,
      shape: 'rectangle' as const,
      size: { w: 80, h: 60 },
      strokeColor: '#000000',
      strokeWidth: 2,
      fillColor: 'none',
      ...(version < 5 ? { zIndex: 0 } : {}),
    };
    const right = {
      ...left,
      id: 'right',
      position: { x: 220, y: 80 },
      index: 'a1',
      ...(version < 5 ? { zIndex: 1 } : {}),
    };
    const arrow = {
      ...base,
      id: 'arrow',
      type: 'arrow' as const,
      index: 'a2',
      version: 7,
      from: { x: 40, y: 30 },
      to: { x: 260, y: 110 },
      bend: 70,
      color: '#000000',
      width: 2,
      fromBinding: { elementId: left.id },
      toBinding: { elementId: right.id },
      label: 'a<b',
      ...(version < 5 ? { zIndex: 2 } : {}),
    };
    return { version, camera: makeCamera(), elements: [left, right, arrow], layers };
  }

  it.each([1, 2, 3, 4, 5, 6] as const)(
    'migrates a v%s bent arrow label into deterministic bound text',
    (version) => {
      setTextMeasurer((text) => text.length * 10);
      try {
        const parsed = parseState(JSON.stringify(labelState(version)));
        const arrow = parsed.elements.find((element) => element.id === 'arrow');
        const label = parsed.elements.find((element) => element.id === 'arrow_label');

        expect(arrow).toMatchObject({ type: 'arrow', version: 7 });
        expect(arrow).not.toHaveProperty('label');
        expect(label).toMatchObject({
          id: 'arrow_label',
          type: 'text',
          parentId: 'arrow',
          containerId: 'arrow',
          layerId: 'L1',
          index: 'a0',
          version: 1,
          locked: false,
          text: 'a&lt;b',
          fontSize: 14,
          color: '#1a1a1a',
          textAlign: 'center',
          wrap: false,
        });
        if (!arrow || arrow.type !== 'arrow' || !label || label.type !== 'text') {
          throw new Error('Expected migrated arrow label');
        }
        expect(label.position.x).toBeCloseTo(121.43526606320597, 6);
        expect(label.position.y).toBeCloseTo(91.23638624610543, 6);
        expect(label.size.w).toBeCloseTo(34, 6);
        expect(label.size.h).toBeCloseTo(23.599999999999998, 6);
        expect(
          parseState(JSON.stringify(exportState(parsed.elements, parsed.camera, parsed.layers))),
        ).toEqual(parsed);
      } finally {
        setTextMeasurer(null);
      }
    },
  );

  it('escapes every HTML-significant character in a legacy arrow label', () => {
    const arrow = {
      ...createArrow({
        index: 'a0',
        from: { x: 0, y: 0 },
        to: { x: 40, y: 0 },
        layerId: 'L1',
        label: `&<>"'`,
      }),
      id: 'arrow',
    };
    const parsed = parseState(
      JSON.stringify({ version: 6, camera: makeCamera(), elements: [arrow], layers }),
    );
    expect(parsed.elements.find((element) => element.id === 'arrow_label')).toMatchObject({
      text: '&amp;&lt;&gt;&quot;&#39;',
    });
  });

  it('preserves escaped legacy arrow labels after loading more than 256 migrations', () => {
    const arrows = Array.from({ length: 257 }, (_, index) => ({
      ...createArrow({
        index: 'a0',
        from: { x: 0, y: 0 },
        to: { x: 40, y: 0 },
        layerId: 'L1',
        label: `label-${index} &<>"'`,
      }),
      id: `arrow-${index}`,
    }));

    setTextMeasurer((text) => text.length * 10);
    try {
      const parsed = parseState(
        JSON.stringify({ version: 6, camera: makeCamera(), elements: arrows, layers }),
      );
      const store = new ElementStore();
      store.loadSnapshot(parsed.elements);

      for (let index = 0; index < 257; index++) {
        expect(store.getById(`arrow-${index}_label`)).toMatchObject({
          text: `label-${index} &amp;&lt;&gt;&quot;&#39;`,
        });
      }
    } finally {
      setTextMeasurer(null);
    }
  });

  it('uses one lookup map while resolving several migrated arrow bindings', () => {
    const target = {
      ...createShape({
        index: 'a0',
        shape: 'rectangle',
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        layerId: 'L1',
      }),
      id: 'target',
    };
    const arrows = ['one', 'two', 'three'].map((id, index) => ({
      ...createArrow({
        index: `a${index + 1}`,
        from: { x: 0, y: 0 },
        to: { x: 100, y: 0 },
        layerId: 'L1',
        fromBinding: { elementId: target.id },
        label: id,
      }),
      id,
    }));
    const elements = [target, ...arrows];
    const find = vi.spyOn(elements, 'find');
    const migrated = migrateState({
      version: 6,
      camera: makeCamera(),
      elements,
      layers,
    });
    expect(find).not.toHaveBeenCalled();
    find.mockRestore();
    expect(migrated.elements.filter((element) => element.type === 'text')).toHaveLength(3);
  });

  it('migrateArrowLabels places a legacy label on the clipped curve', () => {
    const diamond = {
      ...createShape({
        index: 'a0',
        shape: 'diamond',
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        layerId: 'L1',
      }),
      id: 'd',
    };
    const arrow = {
      ...createArrow({
        index: 'a1',
        from: { x: -50, y: -50 },
        to: { x: 50, y: 50 },
        layerId: 'L1',
        toBinding: { elementId: 'd' },
        label: 'yes',
      }),
      id: 'arrow',
    };
    const parsed = parseState(JSON.stringify(legacyState(5, [diamond, arrow])));
    const label = parsed.elements.find((element) => element.id === 'arrow_label');
    if (label?.type !== 'text') throw new Error('expected migrated label');
    expect(label.position.x + label.size.w / 2).toBeCloseTo(-12.5, 1);
    expect(label.position.y + label.size.h / 2).toBeCloseTo(-12.5, 1);
  });

  it('migrates depth-31 arrows but preserves depth-32 legacy labels', () => {
    const parents: CanvasElement[] = [];
    for (let depth = 0; depth <= 31; depth++) {
      parents.push({
        ...createShape({
          index: `a${depth}x`,
          shape: 'rectangle',
          position: { x: depth * 10, y: 0 },
          size: { w: 10, h: 10 },
          layerId: 'L1',
        }),
        id: `parent-${depth}`,
        ...(depth === 0 ? {} : { parentId: `parent-${depth - 1}` }),
      });
    }
    const depth31 = {
      ...createArrow({
        index: 'a1',
        from: { x: 0, y: 0 },
        to: { x: 40, y: 0 },
        layerId: 'L1',
        label: 'migrate',
      }),
      id: 'depth-31',
      parentId: 'parent-30',
    };
    const depth32 = {
      ...createArrow({
        index: 'a2',
        from: { x: 0, y: 20 },
        to: { x: 40, y: 20 },
        layerId: 'L1',
        label: 'keep',
      }),
      id: 'depth-32',
      parentId: 'parent-31',
    };
    const parsed = parseState(
      JSON.stringify({
        version: 6,
        camera: makeCamera(),
        elements: [...parents, depth31, depth32],
        layers,
      }),
    );
    expect(parsed.elements.find((element) => element.id === 'depth-31_label')).toMatchObject({
      parentId: 'depth-31',
    });
    expect(parsed.elements.find((element) => element.id === 'depth-32')).toMatchObject({
      label: 'keep',
    });
    expect(parsed.elements.find((element) => element.id === 'depth-32_label')).toBeUndefined();
    expect(() => parseState(JSON.stringify(parsed))).not.toThrow();
  });

  it.each([
    ['an overlong arrow id', 'a'.repeat(251), undefined],
    ['a deterministic child id collision', 'arrow', { id: 'arrow_label' }],
    [
      'an existing bound text child',
      'arrow',
      { id: 'existing', parentId: 'arrow', containerId: 'arrow' },
    ],
  ])('keeps the legacy fallback for %s', (_name, id, child) => {
    const arrow = {
      ...createArrow({
        index: 'a0',
        from: { x: 0, y: 0 },
        to: { x: 40, y: 0 },
        layerId: 'L1',
        label: 'legacy',
      }),
      id,
    };
    const elements: CanvasElement[] = [arrow];
    if (child) {
      elements.push({
        ...createText({ index: 'a1', position: { x: 0, y: 0 }, layerId: 'L1' }),
        ...child,
      });
    }
    const parsed = parseState(
      JSON.stringify({ version: 6, camera: makeCamera(), elements, layers: [layers[0]] }),
    );
    expect(parsed.elements.find((element) => element.id === id)).toMatchObject({ label: 'legacy' });
    expect(parsed.elements.filter((element) => element.id === `${id}_label`)).toHaveLength(
      child?.id === `${id}_label` ? 1 : 0,
    );
  });

  const v4Elements = () => [
    legacyNote('e1', 'L1', 2),
    legacyNote('e2', 'L2', 0),
    legacyNote('e3', 'L1', 0),
    legacyNote('e4', 'L2', 1),
  ];

  it('v4 file loads in the same order', () => {
    const state = parseState(JSON.stringify(legacyState(4, v4Elements())));
    expect(state.version).toBe(6);
    expect(storeOrder(state)).toEqual(['e3', 'e1', 'e2', 'e4']);
    for (const el of state.elements) {
      expect(el.version).toBe(1);
      expect(el).not.toHaveProperty('zIndex');
    }
  });

  it('v4 file with every zIndex 0 keeps file order, not id order', () => {
    const elements = [legacyNote('c', 'L1', 0), legacyNote('a', 'L1', 0), legacyNote('b', 'L1', 0)];
    const state = parseState(JSON.stringify(legacyState(4, elements)));
    expect(storeOrder(state)).toEqual(['c', 'a', 'b']);
  });

  it('migrateState (the loadState path) gives a v4 file the same order', () => {
    const legacy = legacyState(4, v4Elements()) as unknown as ImportableCanvasState;
    const state = migrateState(legacy);
    expect(state.version).toBe(6);
    expect(storeOrder(state)).toEqual(['e3', 'e1', 'e2', 'e4']);
  });

  it('v3 legacy file still loads with order preserved', () => {
    const registry = new ElementRegistry();
    registry.register(markerDefinition);
    const marker = { ...legacyNote('m', 'L1', 1), type: 'marker', label: 'x' };
    const elements = [marker, legacyNote('n', 'L1', 0), legacyNote('o', 'L1', 2)];
    const state = parseState(JSON.stringify(legacyState(3, elements)), registry);
    expect(storeOrder(state)).toEqual(['n', 'm', 'o']);
    expect(state.elements[0]).toMatchObject({ type: 'extension', version: 1 });
  });

  it.each([2, 3, 4, 5, 6])(
    'v%s moves elements on a missing layer to the active layer',
    (version) => {
      const note =
        version < 5
          ? legacyNote('n', 'ghost', 0)
          : { ...createNote({ position: { x: 0, y: 0 }, layerId: 'ghost' }), id: 'n', index: 'a0' };
      const state = parseState(
        JSON.stringify({ ...legacyState(version, [note]), activeLayerId: 'L2' }),
      );
      expect(state.elements[0]).toMatchObject({ id: 'n', layerId: 'L2' });
      expect(state.activeLayerId).toBe('L2');
    },
  );

  it('v5 round trip keeps index, version and editor', () => {
    const note = { ...createNote({ position: { x: 1, y: 2 }, layerId: 'L1' }), index: 'a3' };
    const edited = { ...note, id: 'edited', version: 7, editor: 'peer-1' };
    const json = JSON.stringify(exportState([note, edited], makeCamera(), layers));
    const state = parseState(json);
    expect(state.version).toBe(6);
    expect(state.elements[0]).toMatchObject({ index: 'a3', version: 1 });
    expect(state.elements[0]).not.toHaveProperty('editor');
    expect(state.elements[1]).toMatchObject({ index: 'a3', version: 7, editor: 'peer-1' });
  });

  it.each([
    ['an empty index', { index: '' }, 'invalid index'],
    ['a malformed index', { index: 'a00' }, 'invalid index'],
    ['version 0', { version: 0 }, 'invalid version'],
    ['a fractional version', { version: 1.5 }, 'invalid version'],
    ['a non-string editor', { editor: 3 }, 'invalid editor'],
  ])('v5 rejects %s', (_label, patch, message) => {
    const note = { ...createNote({ position: { x: 0, y: 0 }, layerId: 'L1' }), index: 'a0' };
    const state = { version: 5, camera: makeCamera(), elements: [{ ...note, ...patch }], layers };
    expect(() => parseState(JSON.stringify(state))).toThrow(message);
  });

  it('v5 extension envelopes require index and version', () => {
    const envelope = {
      id: 'x1',
      type: 'extension',
      extensionType: 'test:unknown',
      position: { x: 0, y: 0 },
      locked: false,
      layerId: 'L1',
      version: 1,
      data: {},
    };
    const state = { version: 5, camera: makeCamera(), elements: [envelope], layers };
    expect(() => parseState(JSON.stringify(state))).toThrow('invalid index');
  });

  it.each([1, 2, 3, 4, 5])('migrates v%s without retaining stray parentId', (version) => {
    const note = {
      ...createNote({ position: { x: 0, y: 0 }, layerId: 'L1' }),
      ...(version < 5 ? { zIndex: 0 } : { index: 'a0' }),
      parentId: version === 1 ? { injected: true } : 'ignored',
    };
    const state = parseState(
      JSON.stringify({ version, camera: makeCamera(), elements: [note], layers }),
    );
    expect(state.version).toBe(6);
    expect(state.elements[0]).not.toHaveProperty('parentId');
  });

  it('migrates an explicit v5 fixture preserving indexed envelopes and metadata', () => {
    const envelope = {
      id: 'extension',
      type: 'extension',
      extensionType: 'test:marker',
      position: { x: 0, y: 0 },
      index: 'a1',
      version: 7,
      editor: 'peer',
      locked: false,
      layerId: 'L1',
      data: { label: 'kept' },
    };
    const registry = new ElementRegistry();
    registry.register(markerDefinition);
    const state = parseState(
      JSON.stringify({ version: 5, camera: makeCamera(), elements: [envelope], layers }),
      registry,
    );
    expect(state).toMatchObject({
      version: 6,
      elements: [{ index: 'a1', version: 7, editor: 'peer', data: { label: 'kept' } }],
    });
  });

  it('accepts v6 child-before-parent and preserves the relationship through export and parse', () => {
    const parent = {
      ...createNote({ position: { x: 0, y: 0 }, layerId: 'L1' }),
      id: 'parent',
      index: 'a0',
    };
    const child = { ...parent, id: 'child', index: 'a1', parentId: 'parent' };
    const state = parseState(
      JSON.stringify({ version: 6, camera: makeCamera(), elements: [child, parent], layers }),
    );
    const reparsed = parseState(JSON.stringify(exportState(state.elements, makeCamera(), layers)));
    expect(reparsed.elements.find((element) => element.id === 'child')).toMatchObject({
      parentId: 'parent',
    });
  });

  it.each([
    ['non-string parent', { parentId: 4 }],
    ['missing parent', { parentId: 'missing' }],
    ['self parent', { parentId: 'note' }],
  ])('rejects v6 %s', (_label, patch) => {
    const note = {
      ...createNote({ position: { x: 0, y: 0 }, layerId: 'L1' }),
      id: 'note',
      index: 'a0',
      ...patch,
    };
    expect(() =>
      parseState(JSON.stringify({ version: 6, camera: makeCamera(), elements: [note], layers })),
    ).toThrow(/Invalid hierarchy|base fields/);
  });

  it('rejects v6 cycles and cross-layer parents while accepting depth 32', () => {
    const base = createNote({ position: { x: 0, y: 0 }, layerId: 'L1' });
    const cycle = [
      { ...base, id: 'a', index: 'a0', parentId: 'b' },
      { ...base, id: 'b', index: 'a1', parentId: 'a' },
    ];
    const crossLayer = [
      { ...base, id: 'a', index: 'a0' },
      { ...base, id: 'b', index: 'a1', layerId: 'L2', parentId: 'a' },
    ];
    expect(() =>
      parseState(JSON.stringify({ version: 6, camera: makeCamera(), elements: cycle, layers })),
    ).toThrow(/Invalid hierarchy/);
    expect(() =>
      parseState(
        JSON.stringify({ version: 6, camera: makeCamera(), elements: crossLayer, layers }),
      ),
    ).toThrow(/Invalid hierarchy/);
    const chain = Array.from({ length: 33 }, (_, index) => ({
      ...base,
      id: `n${index}`,
      index: 'a1',
      parentId: index === 0 ? undefined : `n${index - 1}`,
    }));
    expect(
      parseState(JSON.stringify({ version: 6, camera: makeCamera(), elements: chain, layers }))
        .elements,
    ).toHaveLength(33);
  });

  it('rejects v6 full-canvas parent and child endpoints plus depth 33', () => {
    const registry = new ElementRegistry();
    registry.register({ ...markerDefinition, type: 'test:full', fullCanvas: true });
    const full = {
      id: 'full',
      type: 'extension',
      extensionType: 'test:full',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'L1',
      data: { label: 'full' },
    };
    const note = {
      ...createNote({ position: { x: 0, y: 0 }, layerId: 'L1' }),
      id: 'note',
      index: 'a1',
    };
    for (const elements of [
      [full, { ...note, parentId: 'full' }],
      [
        { ...note, id: 'parent' },
        { ...full, parentId: 'parent' },
      ],
    ]) {
      expect(() =>
        parseState(
          JSON.stringify({ version: 6, camera: makeCamera(), elements, layers }),
          registry,
        ),
      ).toThrow(/Invalid hierarchy/);
    }
    const chain = Array.from({ length: 34 }, (_, index) => ({
      ...note,
      id: `deep${index}`,
      parentId: index === 0 ? undefined : `deep${index - 1}`,
    }));
    expect(() =>
      parseState(JSON.stringify({ version: 6, camera: makeCamera(), elements: chain, layers })),
    ).toThrow(/Invalid hierarchy/);
  });

  it('rejects v7 state', () => {
    expect(() =>
      parseState(JSON.stringify({ version: 7, camera: makeCamera(), elements: [], layers })),
    ).toThrow(/unsupported version 7/);
  });
});

describe('parseElements', () => {
  const registry = getDefaultElementRegistry();
  const box = { position: { x: 0, y: 0 }, size: { w: 10, h: 10 } };
  const extension = (id: string, type: string) => ({
    id,
    type: 'extension',
    extensionType: type,
    position: { x: 0, y: 0 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: 'L',
    data: {},
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects a stroke without points', () => {
    const stroke = createStroke({
      index: 'a0',
      points: [{ x: 0, y: 0, pressure: 0.5 }],
      layerId: 'L',
    });
    expect(() => parseElements([{ ...stroke, points: undefined }], 6, registry)).toThrow(
      /malformed stroke data/,
    );
  });

  it('rewrites every layerId to the synthetic layer', () => {
    expect(
      parseElements([createShape({ ...box, index: 'a0', layerId: 'whatever' })], 6, registry)[0]
        ?.layerId,
    ).toBe('default-layer');
  });

  it('migrates an older stateVersion', () => {
    const parent = createShape({ ...box, index: 'a0' });
    const child = createShape({ ...box, index: 'a1', parentId: parent.id });
    const [, out] = parseElements([parent, child], 5, registry);
    expect(out !== undefined && 'parentId' in out).toBe(false);
  });

  it('drops extension elements whose type has no adapter', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(parseElements([extension('e1', 'test:unknown')], 6, new ElementRegistry())).toEqual([]);
  });

  it('rejects a stateVersion above CANVAS_STATE_VERSION', () => {
    expect(() => parseElements([], 7, registry)).toThrow(/unsupported version 7/);
  });

  it('rejects an element with an empty index', () => {
    expect(() => parseElements([createShape(box)], 6, registry)).toThrow(
      /missing or invalid index/,
    );
  });

  it('rejects a v6 element whose parent is missing', () => {
    expect(() =>
      parseElements([{ ...createShape({ ...box, index: 'a0' }), parentId: 'ghost' }], 6, registry),
    ).toThrow(/Invalid hierarchy/);
  });
});

describe('image flip fields', () => {
  const layer = {
    id: 'default-layer',
    name: 'Layer 1',
    visible: true,
    locked: false,
    order: 0,
    opacity: 1,
  };
  const masterImage = {
    id: 'image_1',
    type: 'image',
    position: { x: 10, y: 20 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: 'default-layer',
    size: { w: 100, h: 50 },
    src: 'https://images.example/photo.png',
  };

  function imageState(fields: Record<string, unknown>): string {
    return JSON.stringify({
      version: 6,
      camera: { position: { x: 0, y: 0 }, zoom: 1 },
      elements: [{ ...masterImage, ...fields }],
      layers: [layer],
    });
  }

  it('exportState writes no flip keys for an untouched image', () => {
    const image = createImage({
      position: { x: 0, y: 0 },
      size: { w: 10, h: 10 },
      src: 'a.png',
    });
    const el = exportState([image], makeCamera()).elements[0];
    expect(el && 'flipX' in el).toBe(false);
    expect(el && 'flipY' in el).toBe(false);
  });

  it('exportState writes only flags that are true', () => {
    const image = {
      ...createImage({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, src: 'a.png' }),
      flipX: false,
      flipY: true,
    };
    const el = exportState([image], makeCamera()).elements[0];
    expect(el && 'flipX' in el).toBe(false);
    expect(el && 'flipY' in el && el.flipY).toBe(true);
  });

  it('parseState accepts a boolean flipX', () => {
    const el = parseState(imageState({ flipX: true })).elements[0];
    expect(el?.type === 'image' && el.flipX).toBe(true);
  });

  it('parseState rejects a non-boolean flipX', () => {
    expect(() => parseState(imageState({ flipX: 'yes' }))).toThrow('malformed image data');
  });

  it('parseState rejects a non-boolean flipY', () => {
    expect(() => parseState(imageState({ flipY: 1 }))).toThrow('malformed image data');
  });

  it('parseState reads an image saved before flip fields existed unchanged and re-saves it as is', () => {
    const parsed = parseState(imageState({}));
    expect(parsed.elements).toEqual([masterImage]);
    expect(JSON.stringify(exportState(parsed.elements, parsed.camera, parsed.layers))).toBe(
      imageState({}),
    );
  });

  describe('image alt', () => {
    const image = createImage({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, src: 'a.png' });

    it.each<[string, Record<string, unknown>, unknown]>([
      ['no alt', {}, 'absent'],
      ['an empty alt', { alt: '' }, 'absent'],
      ['a non-empty alt', { alt: 'A red barn' }, 'A red barn'],
    ])('exportState of an image with %s', (_, fields, expected) => {
      const el = exportState([{ ...image, ...fields }], makeCamera()).elements[0];
      expect(el && 'alt' in el ? el.alt : 'absent').toBe(expected);
    });

    it('parseState accepts a string alt', () => {
      const el = parseState(imageState({ alt: 'A red barn' })).elements[0];
      expect(el?.type === 'image' && el.alt).toBe('A red barn');
    });

    it('parseState rejects a non-string alt', () => {
      expect(() => parseState(imageState({ alt: 3 }))).toThrow('malformed image data');
    });

    it('viewport.loadState cuts a 2,001-character alt to 2,000', () => {
      const viewport = new Viewport(document.createElement('div'));
      viewport.loadState(JSON.parse(imageState({ alt: 'a'.repeat(2001) })) as CanvasState);
      const el = viewport.store.getById('image_1');
      expect(el?.type === 'image' && el.alt).toBe('a'.repeat(2000));
      viewport.destroy();
    });
  });
});
