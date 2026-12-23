// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { exportSvg } from './export-svg';
import { readSceneFile } from './scene-file';
import {
  createStroke,
  createNote,
  createArrow,
  createImage,
  createText,
  createShape,
} from '../elements/element-factory';
import { ElementStore } from '../elements/element-store';
import { LayerManager } from '../layers/layer-manager';
import type { CanvasState } from '../core/state-serializer';
import { createFrame } from '../elements/frame-element';
import { ElementRegistry } from '../elements/element-registry';
import { HtmlPainterRegistry, HtmlPainterMissingError } from './html-painter-registry';
import type {
  BaseElement,
  ElementTypeDefinition,
  ExtensionElementEnvelope,
  HtmlElement,
} from '../elements/types';
import { createRenderHooks } from './render-hooks';
import { createBoundText } from '../elements/bound-text';
import { setTextFontFamily } from '../elements/text-measure';

const HTML_MARKER = 'data-distinctive-html-marker-xyz';

function htmlEl(): HtmlElement {
  return {
    id: 'html-1',
    type: 'html' as const,
    position: { x: 0, y: 0 },
    size: { w: 100, h: 100 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    htmlType: 'chart',
    data: { marker: HTML_MARKER },
  };
}

function buildStore() {
  const store = new ElementStore();
  store.add(
    createStroke({
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 50, y: 50, pressure: 0.5 },
      ],
      position: { x: 0, y: 0 },
      width: 4,
    }),
  );
  store.add(
    createShape({
      position: { x: 100, y: 100 },
      size: { w: 80, h: 60 },
      shape: 'rectangle',
      fillColor: '#ff0000',
    }),
  );
  store.add(createArrow({ from: { x: 200, y: 200 }, to: { x: 300, y: 250 } }));
  store.add(createText({ position: { x: 0, y: 200 }, text: 'Hello\nWorld', color: '#123456' }));
  store.add(createNote({ position: { x: 400, y: 0 }, size: { w: 120, h: 80 }, text: 'Note' }));
  store.add(
    createImage({
      position: { x: 0, y: 400 },
      size: { w: 100, h: 100 },
      src: 'data:image/png;base64,iVBORw0KGgo=',
    }),
  );
  store.add(htmlEl());
  return store;
}

describe('exportSvg', () => {
  afterEach(() => {
    setTextFontFamily(null);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses the dark board and adapted black ink', async () => {
    const store = new ElementStore();
    store.add(
      createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 20, y: 20, pressure: 0.5 },
        ],
        position: { x: 0, y: 0 },
        color: '#000000',
      }),
    );

    const svg = await exportSvg(store, { theme: 'dark' });

    expect(svg).toMatch(
      /^<svg[^>]*><rect x="-1" y="-1" width="22" height="22" fill="#1e1f22" \/><path/,
    );
    expect(svg).toContain('stroke="#ededed"');
  });

  it('preserves stored black ink in a light SVG export', async () => {
    const store = new ElementStore();
    store.add(
      createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 20, y: 20, pressure: 0.5 },
        ],
        position: { x: 0, y: 0 },
        color: '#000000',
      }),
    );

    expect(await exportSvg(store, { theme: 'light' })).toContain('stroke="#000000"');
  });

  it('writes the required dark and light export groups and backgrounds', async () => {
    const store = new ElementStore();
    const highlighter = createStroke({
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 20, y: 20, pressure: 0.5 },
      ],
      position: { x: 0, y: 0 },
      color: '#ffeb3b',
      blendMode: 'multiply',
      layerId: 'ink',
    });
    store.add(highlighter);
    const dark = await exportSvg(store, { theme: 'dark' }, {
      isLayerVisible: () => true,
      getLayer: () => ({ opacity: 1 }),
    } as never);
    expect(dark).toContain('<g style="isolation:isolate"><path');
    expect(dark).toContain(
      'stroke="#ffeb3b" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" opacity="1" style="mix-blend-mode:screen"',
    );
    expect(dark.match(/isolation:isolate/g) ?? []).toHaveLength(1);
    const half = await exportSvg(store, { theme: 'dark' }, {
      isLayerVisible: () => true,
      getLayer: () => ({ opacity: 0.5 }),
    } as never);
    expect(half).toContain('<g opacity="0.5" style="isolation:isolate"><path');
    expect(half.match(/isolation:isolate/g) ?? []).toHaveLength(1);
    const light = await exportSvg(store, { theme: 'light' });
    expect(light).not.toContain('<rect ');
    expect(light).toContain(
      'stroke="#ffeb3b" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" opacity="1" style="mix-blend-mode:multiply"',
    );
    expect(light).not.toContain('isolation:isolate');
  });

  it('adapts low-lightness dark highlighter ink for screen SVG output', async () => {
    const store = new ElementStore();
    store.add(
      createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 20, y: 20, pressure: 0.5 },
        ],
        position: { x: 0, y: 0 },
        color: '#1e1e1e',
        blendMode: 'multiply',
      }),
    );

    const svg = await exportSvg(store, { theme: 'dark' });
    expect(svg).toContain('stroke="#d3d3d3"');
    expect(svg).toContain('mix-blend-mode:screen');
  });

  it('applies themed note, bound text, extension context, frame, and custom board output', async () => {
    const registry = new ElementRegistry();
    let extensionBase = '';
    registry.register({
      type: 'test:theme-context',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:theme-context',
        data: {},
      }),
      bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 10, h: 10 }),
      emitSvg: (_element, _all, _bounds, context) => {
        if (!context) throw new Error('theme context missing');
        extensionBase = context.theme.base;
        return '<path data-theme-context="dark" />';
      },
    });
    const store = new ElementStore(registry);
    const shape = createShape({
      position: { x: 0, y: 0 },
      size: { w: 80, h: 40 },
      fillColor: '#1e88e5',
    });
    const text = {
      ...createBoundText(shape, { text: 'bound', color: '#ffffff' }),
      position: { x: 4, y: 4 },
      size: { w: 72, h: 24 },
    };
    const frame = createFrame({ position: { x: 100, y: 0 }, size: { w: 80, h: 60 } });
    frame.id = 'theme-frame';
    store.add(shape);
    store.add(text);
    store.add(createNote({ position: { x: 0, y: 60 }, size: { w: 80, h: 40 }, text: 'note' }));
    store.add({
      id: 'extension',
      type: 'extension',
      extensionType: 'test:theme-context',
      position: { x: 100, y: 70 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(frame);
    const dark = await exportSvg(store, { theme: 'dark', elementRegistry: registry });
    expect(dark).toContain('fill="#5c540d"');
    expect(dark).toContain('<g fill="#ededed"');
    expect(dark).toContain('<g fill="#0d0d0d"');
    expect(dark).toContain('data-theme-context="dark"');
    expect(extensionBase).toBe('dark');
    const frameSvg = await exportSvg(store, {
      frameId: frame.id,
      theme: 'dark',
      elementRegistry: registry,
    });
    expect(frameSvg).not.toContain('fill="#1e1f22"');
    const custom = await exportSvg(store, {
      theme: { base: 'light', tokens: { board: '#fffbe6' } },
    });
    expect(custom).toContain('fill="#fffbe6"');
  });

  it('isolates dark layers for stored multiply strokes, not extension SVG text', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:screen-text',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:screen-text',
        data: {},
      }),
      bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 20, h: 20 }),
      emitSvg: () => '<text>mix-blend-mode:screen</text>',
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'extension',
      type: 'extension',
      extensionType: 'test:screen-text',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });

    const fromExtension = await exportSvg(store, { elementRegistry: registry, theme: 'dark' });

    expect(fromExtension).not.toContain('isolation:isolate');

    store.add(
      createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 20, y: 20, pressure: 0.5 },
        ],
        position: { x: 0, y: 0 },
        blendMode: 'multiply',
      }),
    );

    const fromStroke = await exportSvg(store, { elementRegistry: registry, theme: 'dark' });

    expect(fromStroke).toContain('isolation:isolate');
  });

  it('warns once for a remote image failure and keeps its original URL', async () => {
    const originalImage = globalThis.Image;
    globalThis.Image = class MockImage {
      crossOrigin: string | null = null;
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.(new Event('error')));
      }
    } as unknown as typeof Image;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = new ElementStore();
    const src = 'https://assets.example/missing.png';
    store.add(createImage({ position: { x: 10, y: 20 }, size: { w: 30, h: 40 }, src }));

    try {
      const svg = await exportSvg(store);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(src));
      expect(svg).toContain(`href="${src}"`);
    } finally {
      globalThis.Image = originalImage;
      warn.mockRestore();
    }
  });

  it('uses final nonzero tangent and omits a wholly degenerate head', async () => {
    const store = new ElementStore();
    const arrow = createArrow({
      from: { x: 40, y: 40 },
      to: { x: 40, y: 40 },
      routing: 'elbow',
    });
    store.add(arrow);

    const svg = await exportSvg(store);

    expect(svg).toContain('<path d="M40 40"');
    expect(svg).not.toContain('<polygon');
  });

  it('measures the legacy arrow label on the middle baseline', async () => {
    const store = new ElementStore();
    store.add(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, label: 'go' }));

    const svg = await exportSvg(store);

    expect(svg).toContain('width="32" height="22" rx="4"');
    expect(svg).toContain(
      'font-family="system-ui, sans-serif" font-size="14" fill="#1a1a1a" text-anchor="middle" dominant-baseline="middle">go</text>',
    );
  });

  it('retains the legacy bezier head for coincident endpoints', async () => {
    const store = new ElementStore();
    store.add(createArrow({ from: { x: 40, y: 40 }, to: { x: 40, y: 40 } }));

    await expect(exportSvg(store)).resolves.toContain('<polygon');
  });

  it('SVG exports local orthogonal detour and authored label', async () => {
    const store = new ElementStore();
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 200, y: 0 },
      routing: 'elbow',
      width: 2,
    });
    const blocker = createShape({
      shape: 'rectangle',
      position: { x: 80, y: -20 },
      size: { w: 40, h: 40 },
    });
    const text = {
      ...createBoundText(arrow, { text: 'turn' }),
      position: { x: 70, y: -10 },
      size: { w: 60, h: 20 },
    };
    store.add(blocker);
    store.add(arrow);
    store.add(text);

    const svg = await exportSvg(store);

    expect(svg).toContain('d="M0 0 L0 -33 L200 -33 L200 0"');
    expect(svg).toContain('<polygon points="200,0 194,-10.392 206,-10.392"');
    expect(svg).toContain('<rect x="66" y="-12" width="68" height="24"');
    expect(svg).not.toContain(' Q');
    expect(svg).not.toContain('cachedRoute');
  });

  it('emits a bound arrow text pill and the text in scene order', async () => {
    const store = new ElementStore();
    const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, label: 'legacy' });
    const text = {
      ...createBoundText(arrow, { text: 'bound' }),
      position: { x: 20, y: -10 },
      size: { w: 60, h: 20 },
    };
    store.add(arrow);
    store.add(text, { origin: 'remote' });
    const laidOut = store.getById(text.id);
    if (!laidOut || laidOut.type !== 'text') throw new Error('Missing bound text');

    const svg = await exportSvg(store);

    expect(svg).toContain(
      `<rect x="${laidOut.position.x - 4}" y="${laidOut.position.y - 2}" width="68" height="24" rx="4" fill="rgba(255,255,255,0.9)" />`,
    );
    expect(svg).toContain('>bound</tspan>');
    expect(svg).not.toContain('<image');
    expect(svg).not.toContain('legacy');
  });

  it('rotates a bound arrow text pill around the text-box center', async () => {
    const store = new ElementStore();
    const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } });
    const text = {
      ...createBoundText(arrow, { text: 'bound' }),
      position: { x: 20, y: -10 },
      size: { w: 60, h: 20 },
      rotation: Math.PI / 6,
    };
    store.add(arrow);
    store.add(text, { origin: 'remote' });
    const laidOut = store.getById(text.id);
    if (!laidOut || laidOut.type !== 'text') throw new Error('Missing bound text');
    laidOut.rotation = Math.PI / 6;

    const svg = await exportSvg(store);

    expect(svg).toContain(
      '<g transform="rotate(30 50 0)"><rect x="16" y="-12" width="68" height="24" rx="4" fill="rgba(255,255,255,0.9)" /></g>',
    );
  });

  it('uses exact frame content bounds and excludes the frame and overlapping roots', async () => {
    const store = new ElementStore();
    const frame = createFrame({
      position: { x: 10.0625, y: 20.0625 },
      size: { w: 80.0625, h: 48.0625 },
    });
    frame.id = 'frame';
    const child = createShape({
      parentId: frame.id,
      position: { x: 20, y: 50 },
      size: { w: 10, h: 10 },
      fillColor: '#00ff00',
    });
    const overlap = createShape({
      position: { x: 10, y: 44 },
      size: { w: 80, h: 24 },
      fillColor: '#ff0000',
    });
    store.add(frame);
    store.add(child);
    store.add(overlap);

    const svg = await exportSvg(store, {
      frameId: frame.id,
      padding: 0.0625,
      background: '#123456',
    });

    expect(svg).toContain('width="80.1875" height="24.1875" viewBox="10 44 80.1875 24.1875"');
    expect(svg).toContain('<rect x="10" y="44" width="80.1875" height="24.1875" fill="#123456" />');
    expect(svg).toContain('#00ff00');
    expect(svg).not.toContain('#ff0000');
    expect(svg).not.toContain('Frame');
  });

  it('composes frame membership, filtered-parent clips, layer opacity, and exact background', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:frame-clip',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:frame-clip',
        data: {},
      }),
      bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 20, h: 20 }),
      clipBounds: (element) => ({ x: element.position.x, y: element.position.y, w: 20, h: 20 }),
      emitSvg: () => '',
    });
    const store = new ElementStore(registry);
    const frame = createFrame({
      position: { x: 10.0625, y: 20.0625 },
      size: { w: 80.0625, h: 48.0625 },
    });
    frame.id = 'svg-frame';
    frame.layerId = 'faded';
    store.add(frame);
    store.add({
      id: 'clip',
      type: 'extension',
      extensionType: 'test:frame-clip',
      position: { x: 20, y: 50 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'faded',
      parentId: frame.id,
      data: {},
    });
    store.add(
      Object.assign(
        createShape({
          parentId: 'clip',
          position: { x: 22, y: 52 },
          size: { w: 8, h: 8 },
          fillColor: '#00ff00',
          layerId: 'faded',
        }),
        { id: 'included' },
      ),
    );
    store.add(
      Object.assign(
        createShape({ position: { x: 22, y: 52 }, size: { w: 8, h: 8 }, fillColor: '#ff0000' }),
        { id: 'overlap' },
      ),
    );

    const svg = await exportSvg(
      store,
      {
        frameId: frame.id,
        padding: 0.0625,
        background: '#123456',
        filter: (element) => element.id !== 'clip',
      },
      { isLayerVisible: () => true, getLayer: () => ({ opacity: 0.5 }) } as never,
    );

    expect(svg).toContain('viewBox="10 44 80.1875 24.1875"');
    expect(svg).toContain('<clipPath');
    expect(svg).toContain('opacity="0.5"');
    expect(svg).toContain('#00ff00');
    expect(svg).toContain('#123456');
    expect(svg).not.toContain('#ff0000');
  });

  it('runs empty-frame SVG hooks in order and fails capabilities closed', async () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 80, h: 48 } });
    store.add(frame);
    const order: string[] = [];
    const hooks = createRenderHooks();
    hooks.svgExport.register(
      { afterElements: () => order.push('registered') },
      { satisfies: ['x'] },
    );

    const context = {
      translate: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    const toDataUrl = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,hook');

    try {
      const svg = await exportSvg(store, {
        frameId: frame.id,
        padding: 2,
        afterElements: () => order.push('legacy'),
        renderHooks: hooks,
        requiredCapabilities: ['x'],
      });
      expect(order).toEqual(['legacy', 'registered']);
      expect(svg).toContain('viewBox="-2 22 84 28"');
      await expect(
        exportSvg(store, {
          frameId: frame.id,
          renderHooks: hooks,
          requiredCapabilities: ['missing'],
        }),
      ).rejects.toThrow('missing');
    } finally {
      getContext.mockRestore();
      toDataUrl.mockRestore();
    }
  });

  it.each([
    ['horizontal', { x: 40, y: 80 }, { x: 160, y: 80 }],
    ['vertical', { x: 100, y: 40 }, { x: 100, y: 140 }],
  ])('emits a %s line shape inside a frame', async (_axis, from, to) => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 200, h: 150 } });
    store.add(frame);
    store.add(
      createShape({
        shape: 'line',
        position: from,
        size: { w: to.x - from.x, h: to.y - from.y },
        strokeColor: '#123456',
        parentId: frame.id,
      }),
    );

    expect(await exportSvg(store)).toContain('#123456');
  });

  it('omits a flat stroke in a frame that lies wholly outside the frame clip', async () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 200, h: 150 } });
    store.add(frame);
    store.add(
      createStroke({
        points: [
          { x: 40, y: 200, pressure: 1 },
          { x: 160, y: 200, pressure: 1 },
        ],
        color: '#123456',
        parentId: frame.id,
      }),
    );

    expect(await exportSvg(store)).not.toContain('#123456');
  });

  it('emits exact scene-order clips without masking clipping parents', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:clip',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:clip',
        data: {},
      }),
      bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 100, h: 100 }),
      clipBounds: (el) =>
        el.id === 'clip-a' ? { x: 10, y: 10, w: 80, h: 80 } : { x: 40, y: 10, w: 50, h: 60 },
      emitSvg: (el) => `<rect data-fragment="${el.id}" />`,
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'clip-a',
      type: 'extension',
      extensionType: 'test:clip',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(
      Object.assign(
        createShape({
          parentId: 'clip-a',
          position: { x: 20, y: 20 },
          size: { w: 10, h: 10 },
          index: 'a1',
        }),
        { id: 'child' },
      ),
    );
    store.add({
      id: 'clip-b',
      type: 'extension',
      extensionType: 'test:clip',
      parentId: 'clip-a',
      position: { x: 40, y: 10 },
      index: 'a2',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(
      Object.assign(
        createShape({
          parentId: 'clip-b',
          position: { x: 45, y: 20 },
          size: { w: 10, h: 10 },
          index: 'a3',
        }),
        { id: 'grandchild' },
      ),
    );

    const svg = await exportSvg(store, { elementRegistry: registry });
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const clips = [...doc.querySelectorAll('clipPath')];
    const groups = [...doc.querySelectorAll('g[clip-path]')];

    expect(doc.querySelector('[data-fragment="clip-a"]')?.parentElement?.tagName).toBe('svg');
    expect(
      clips.map((clip) => {
        const rect = clip.querySelector('rect');
        return [
          rect?.getAttribute('x'),
          rect?.getAttribute('y'),
          rect?.getAttribute('width'),
          rect?.getAttribute('height'),
        ];
      }),
    ).toEqual([
      ['10', '10', '80', '80'],
      ['10', '10', '80', '80'],
      ['40', '10', '50', '60'],
    ]);
    expect(groups.map((group) => group.getAttribute('clip-path'))).toEqual([
      'url(#fieldnotes-export-clip-0)',
      'url(#fieldnotes-export-clip-1)',
      'url(#fieldnotes-export-clip-2)',
    ]);
    expect(groups.map((group) => group.firstElementChild?.getAttribute('x'))).toEqual([
      '20',
      null,
      '45',
    ]);
    expect(groups[1]?.querySelector('[data-fragment="clip-b"]')).not.toBeNull();
    expect(clips.map((clip) => clip.id)).toEqual([
      'fieldnotes-export-clip-0',
      'fieldnotes-export-clip-1',
      'fieldnotes-export-clip-2',
    ]);
  });

  it('skips two colliding prefixes from extension and hook ids', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:colliding-clip',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:colliding-clip',
        data: {},
      }),
      bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 100, h: 100 }),
      clipBounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
      emitSvg: (el) =>
        el.id === 'parent'
          ? '<g id = "fieldnotes-export-clip-0" data-consumer="extension" />'
          : `<rect data-fragment="${el.id}" />`,
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'parent',
      type: 'extension',
      extensionType: 'test:colliding-clip',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(
      Object.assign(
        createShape({
          parentId: 'parent',
          position: { x: 10, y: 10 },
          size: { w: 5, h: 5 },
          index: 'a1',
        }),
        { id: 'first' },
      ),
    );
    store.add(
      Object.assign(
        createShape({
          parentId: 'parent',
          position: { x: 20, y: 20 },
          size: { w: 5, h: 5 },
          index: 'a2',
        }),
        { id: 'second' },
      ),
    );
    const hooks = createRenderHooks();
    hooks.svgExport.register({
      afterElements: ({ appendSvg }) =>
        appendSvg(
          '<g id\t=\t\'fieldnotes-export-clip-1-1\' data-id="fieldnotes-export-clip-2-0" data-consumer="hook" />',
        ),
    });

    const svg = await exportSvg(store, { elementRegistry: registry, renderHooks: hooks });
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const ids = [...doc.querySelectorAll('[id]')].map((node) => node.id);
    const generated = [...doc.querySelectorAll('clipPath')].map((node) => node.id);

    expect(generated).toEqual(['fieldnotes-export-clip-2-0', 'fieldnotes-export-clip-2-1']);
    expect(new Set(ids).size).toBe(ids.length);
    expect(svg).toContain('id = "fieldnotes-export-clip-0"');
    expect(svg).toContain("id\t=\t'fieldnotes-export-clip-1-1'");
    expect(svg).toContain('data-id="fieldnotes-export-clip-2-0"');
    expect(
      [...doc.querySelectorAll('g[clip-path]')].map((node) => node.getAttribute('clip-path')),
    ).toEqual(['url(#fieldnotes-export-clip-2-0)', 'url(#fieldnotes-export-clip-2-1)']);
  });

  it('reuses deterministic export-local ids for identical exports', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:deterministic-clip',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:deterministic-clip',
        data: {},
      }),
      bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 100, h: 100 }),
      clipBounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'parent',
      type: 'extension',
      extensionType: 'test:deterministic-clip',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(
      createShape({
        parentId: 'parent',
        position: { x: 10, y: 10 },
        size: { w: 5, h: 5 },
        index: 'a1',
      }),
    );

    const ids = async () => {
      const doc = new DOMParser().parseFromString(
        await exportSvg(store, { elementRegistry: registry }),
        'image/svg+xml',
      );
      return [...doc.querySelectorAll('clipPath, g[clip-path]')].map(
        (node) => node.id || node.getAttribute('clip-path'),
      );
    };
    expect(await ids()).toEqual(await ids());
  });

  it('does not derive generated ids from hostile element ids', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:hostile-clip',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:hostile-clip',
        data: {},
      }),
      bounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
      clipBounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'clip',
      type: 'extension',
      extensionType: 'test:hostile-clip',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(
      Object.assign(
        createShape({
          parentId: 'clip',
          position: { x: 10, y: 10 },
          size: { w: 5, h: 5 },
          index: 'a1',
        }),
        { id: 'hostile & <id> /?' },
      ),
    );

    const svg = await exportSvg(store, { elementRegistry: registry });
    expect(
      [...svg.matchAll(/(?:id|clip-path)="([^"]+)"/g)].map((match) => match[1]).join(''),
    ).not.toContain('hostile');
  });

  it('keeps raw view-box geometry for an omitted large descendant', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:empty',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:empty',
        data: {},
      }),
      bounds: (el) => ({
        x: el.position.x,
        y: el.position.y,
        w: el.id === 'large' ? 1000 : 100,
        h: el.id === 'large' ? 800 : 100,
      }),
      clipBounds: (el) => (el.id === 'clip' ? { x: 0, y: 0, w: 100, h: 100 } : null),
      emitSvg: () => '',
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'clip',
      type: 'extension',
      extensionType: 'test:empty',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add({
      id: 'large',
      type: 'extension',
      extensionType: 'test:empty',
      parentId: 'clip',
      position: { x: 500, y: 500 },
      index: 'a1',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(createShape({ position: { x: 10, y: 10 }, size: { w: 5, h: 5 }, index: 'a2' }));
    expect(await exportSvg(store, { elementRegistry: registry })).toContain(
      'viewBox="0 0 1500 1300"',
    );
  });

  it('omits hidden and empty descendants before preparation or definition allocation', async () => {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:classify',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:classify',
        data: {},
      }),
      bounds: (el) =>
        el.id === 'null' ? null : { x: el.position.x, y: el.position.y, w: 100, h: 100 },
      clipBounds: (el) => (el.id === 'clip' ? { x: 0, y: 0, w: 100, h: 100 } : null),
      emitSvg: (el) => (el.id === 'empty' ? '' : `<rect data-fragment="${el.id}" />`),
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'clip',
      type: 'extension',
      extensionType: 'test:classify',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add(
      Object.assign(
        createShape({
          parentId: 'clip',
          position: { x: 10, y: 10 },
          size: { w: 10, h: 10 },
          index: 'a1',
        }),
        { id: 'visible' },
      ),
    );
    store.add(
      Object.assign(
        createShape({
          parentId: 'clip',
          position: { x: 200, y: 200 },
          size: { w: 10, h: 10 },
          index: 'a2',
        }),
        { id: 'disjoint' },
      ),
    );
    store.add({
      id: 'null',
      type: 'extension',
      extensionType: 'test:classify',
      parentId: 'clip',
      position: { x: 10, y: 10 },
      index: 'a3',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add({
      id: 'empty',
      type: 'extension',
      extensionType: 'test:classify',
      parentId: 'clip',
      position: { x: 10, y: 10 },
      index: 'a4',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    const dom = htmlEl();
    dom.id = 'dom-disjoint';
    dom.parentId = 'clip';
    dom.position = { x: 200, y: 10 };
    dom.index = 'a5';
    const canvas = markerElement({
      id: 'canvas-disjoint',
      parentId: 'clip',
      position: { x: 200, y: 20 },
      index: 'a6',
    });
    store.add(dom);
    store.add(canvas);
    store.add(
      Object.assign(
        createShape({
          parentId: 'missing',
          position: { x: 500, y: 500 },
          size: { w: 10, h: 10 },
        }),
        { id: 'unresolved' },
      ),
      { origin: 'remote' },
    );
    const renderHtml = vi.fn();
    const painters = registryWith('rk-marker');
    const paint = vi.fn();
    painters.register('rk-marker', paint);

    const onHtmlError = vi.fn();
    const svg = await exportSvg(store, {
      renderHtml,
      htmlPainters: painters,
      expectedCanvasTypes: new Set(['rk-marker']),
      strictMissingCanvasHtml: true,
      elementRegistry: registry,
      onHtmlError,
    });

    expect(renderHtml).not.toHaveBeenCalled();
    expect(paint).not.toHaveBeenCalled();
    expect(onHtmlError).not.toHaveBeenCalled();
    expect(svg).toContain('x="10"');
    expect(svg).not.toContain('data-fragment="empty"');
    expect(svg).not.toContain('x="200"');
    expect(svg.match(/<clipPath/g)).toHaveLength(1);
  });

  it('leaves background full-canvas overlay and hook output outside element clips', async () => {
    const { restore } = installFakeRasterCanvas();
    try {
      const order: string[] = [];
      const registry = new ElementRegistry();
      registry.register({
        type: 'test:outputs',
        legacyTypes: [],
        decodeLegacy: () => {
          throw new Error('no legacy');
        },
        validateData: () => true,
        unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
        wrap: ({ type: _type, ...base }) => ({
          ...base,
          type: 'extension',
          extensionType: 'test:outputs',
          data: {},
        }),
        bounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
        clipBounds: (el) => (el.id === 'clip' ? { x: 0, y: 0, w: 100, h: 100 } : null),
        emitSvg: (el) => {
          order.push(el.id);
          return '';
        },
      });
      registry.register({
        type: 'test:full-output',
        legacyTypes: [],
        decodeLegacy: () => {
          throw new Error('no legacy');
        },
        validateData: () => true,
        unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
        wrap: ({ type: _type, ...base }) => ({
          ...base,
          type: 'extension',
          extensionType: 'test:full-output',
          data: {},
        }),
        bounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
        fullCanvas: true,
        emitSvg: (el) => {
          order.push(el.id);
          return '<g data-full="true" />';
        },
      });
      const store = new ElementStore(registry);
      store.add({
        id: 'clip',
        type: 'extension',
        extensionType: 'test:outputs',
        position: { x: 0, y: 0 },
        index: 'a0',
        version: 1,
        locked: false,
        layerId: '',
        data: {},
      });
      store.add({
        id: 'last',
        type: 'extension',
        extensionType: 'test:outputs',
        position: { x: 20, y: 20 },
        index: 'a3',
        version: 1,
        locked: false,
        layerId: '',
        data: {},
      });
      store.add(
        Object.assign(
          createShape({
            parentId: 'clip',
            position: { x: 10, y: 10 },
            size: { w: 10, h: 10 },
            index: 'a1',
          }),
          { id: 'ordinary' },
        ),
      );
      store.add({
        id: 'full',
        type: 'extension',
        extensionType: 'test:full-output',
        position: { x: 0, y: 0 },
        index: 'a2',
        version: 1,
        locked: false,
        layerId: '',
        data: {},
      });
      const hooks = createRenderHooks();
      hooks.svgExport.register({
        afterElements: ({ appendSvg }) => {
          order.push('hook');
          appendSvg('<g id="fieldnotes-export-clip-0" data-hook="true" />');
        },
      });

      const doc = new DOMParser().parseFromString(
        await exportSvg(store, {
          elementRegistry: registry,
          background: '#fff',
          afterElements: () => order.push('overlay'),
          renderHooks: hooks,
        }),
        'image/svg+xml',
      );
      const root = doc.documentElement;
      const visible = [...root.children].filter((node) => node.tagName !== 'defs');
      expect(order).toEqual(['clip', 'full', 'last', 'overlay', 'hook']);
      expect(visible.map((node) => node.tagName)).toEqual(['rect', 'g', 'g', 'image', 'g']);
      expect(root.querySelector('[data-full="true"]')?.closest('g[clip-path]')).toBeNull();
      expect(root.querySelector('[data-hook="true"]')?.closest('g[clip-path]')).toBeNull();
      expect(root.querySelector('image')?.closest('g[clip-path]')).toBeNull();
      expect(root.querySelector('rect[fill="#fff"]')?.closest('g[clip-path]')).toBeNull();
      expect(root.querySelector('g[clip-path] > rect')).not.toBeNull();
      expect(root.querySelector('clipPath')?.id).toBe('fieldnotes-export-clip-1-0');
    } finally {
      restore();
    }
  });

  it('passes the computed padded view box to inline extension SVG emitters', async () => {
    let receivedViewBox: { x: number; y: number; w: number; h: number } | undefined;
    const definition: ElementTypeDefinition<BaseElement> = {
      type: 'test:inline-svg',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:inline-svg',
        data: {},
      }),
      bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 30, h: 40 }),
      emitSvg: (_el, _allElements, viewBox) => {
        receivedViewBox = viewBox;
        return '<rect data-inline-extension="true" />';
      },
    };
    const registry = new ElementRegistry();
    registry.register(definition);
    const store = new ElementStore(registry);
    const element: ExtensionElementEnvelope = {
      id: 'inline-svg',
      type: 'extension',
      extensionType: 'test:inline-svg',
      position: { x: 100, y: 200 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    };
    store.add(element);

    const svg = await exportSvg(store, { elementRegistry: registry, padding: 7 });

    expect(receivedViewBox).toEqual({ x: 93, y: 193, w: 44, h: 54 });
    expect(svg).toContain('viewBox="93 193 44 54"');
    expect(svg).toContain('data-inline-extension="true"');
  });

  it('passes frame inline emitters the original scene but gates output by membership', async () => {
    const received: { id: string; scene: string[] }[] = [];
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:frame-inline',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:frame-inline',
        data: {},
      }),
      bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 10, h: 10 }),
      emitSvg: (element, allElements) => {
        received.push({ id: element.id, scene: allElements.map(({ id }) => id) });
        const rootId = allElements.find(({ id }) => id === 'inline-root')?.id;
        return `<rect data-frame-inline="${element.id}" data-scene-root="${rootId}" />`;
      },
    });
    registry.register({
      type: 'test:frame-full',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:frame-full',
        data: {},
      }),
      bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 10, h: 10 }),
      fullCanvas: true,
      emitSvg: (element, allElements) => {
        received.push({ id: element.id, scene: allElements.map(({ id }) => id) });
        return `<rect data-frame-full="${element.id}" />`;
      },
    });
    const store = new ElementStore(registry);
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
    frame.id = 'frame';
    const inline = {
      id: 'inline-child',
      type: 'extension' as const,
      extensionType: 'test:frame-inline',
      position: { x: 20, y: 30 },
      index: 'b',
      version: 1,
      locked: false,
      layerId: '',
      parentId: frame.id,
      data: {},
    };
    const root = { ...inline, id: 'inline-root', index: 'c', parentId: undefined };
    const full = {
      ...inline,
      id: 'full-root',
      index: 'd',
      parentId: undefined,
      extensionType: 'test:frame-full',
    };
    store.add(frame);
    store.add(inline);
    store.add(root);
    store.add(full);

    const frameSvg = await exportSvg(store, { frameId: frame.id, elementRegistry: registry });
    expect(frameSvg).toContain('data-frame-inline="inline-child"');
    expect(frameSvg).toContain('data-scene-root="inline-root"');
    expect(frameSvg).not.toContain('data-frame-inline="inline-root"');
    expect(frameSvg).not.toContain('data-frame-full="full-root"');
    expect(received).toEqual([
      { id: inline.id, scene: ['frame', 'inline-child', 'inline-root', 'full-root'] },
    ]);

    received.length = 0;
    await exportSvg(store, {
      elementRegistry: registry,
      filter: (element) => element.id === inline.id || element.id === full.id,
    });
    expect(received).toEqual([
      { id: inline.id, scene: ['frame', 'inline-child', 'inline-root', 'full-root'] },
      { id: full.id, scene: ['inline-child', 'full-root'] },
    ]);
  });

  it("passes a frame export's padded content bounds to inline emitters", async () => {
    let receivedViewBox: { x: number; y: number; w: number; h: number } | undefined;
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:frame-view-box',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:frame-view-box',
        data: {},
      }),
      bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 30, h: 40 }),
      emitSvg: (_el, _allElements, viewBox) => {
        receivedViewBox = viewBox;
        return '';
      },
    });
    const store = new ElementStore(registry);
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 100, h: 74 } });
    const child: ExtensionElementEnvelope = {
      id: 'frame-child',
      type: 'extension',
      extensionType: 'test:frame-view-box',
      position: { x: 10, y: 30 },
      index: '',
      version: 1,
      locked: false,
      layerId: '',
      parentId: frame.id,
      data: {},
    };
    store.add(frame);
    store.add(child);

    const svg = await exportSvg(store, {
      frameId: frame.id,
      padding: 7,
      elementRegistry: registry,
    });

    expect(receivedViewBox).toEqual({ x: -7, y: 17, w: 114, h: 64 });
    expect(svg).toContain('viewBox="-7 17 114 64"');
  });

  it.each([
    [{ padding: -1 }, 'padding'],
    [{ rasterScale: 0 }, 'rasterScale'],
    [{ maxDimension: Number.POSITIVE_INFINITY }, 'maxDimension'],
    [{ htmlTimeoutMs: 0 }, 'htmlTimeoutMs'],
  ])('rejects invalid options %o', async (options, optionName) => {
    const store = new ElementStore();
    store.add(createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }));
    await expect(exportSvg(store, options)).rejects.toThrow(optionName);
  });

  it('rejects output exceeding its configured size limits', async () => {
    const store = new ElementStore();
    store.add(createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }));
    await expect(exportSvg(store, { maxPixels: 9_999 })).rejects.toThrow('maximum of 9999 pixels');
  });

  it('wraps exported elements in their layer opacity', async () => {
    const store = new ElementStore();
    store.add(createShape({ layerId: 'faded', position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
    const layerManager = {
      isLayerVisible: () => true,
      getLayer: () => ({ opacity: 0.25 }),
    };

    const svg = await exportSvg(store, {}, layerManager as never);

    expect(svg).toContain('<g opacity="0.25"><rect');
  });

  it('returns an empty svg for an empty store', async () => {
    const svg = await exportSvg(new ElementStore());
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('viewBox="0 0 0 0"');
  });

  it('produces a well-formed svg with a viewBox reflecting content + padding', async () => {
    const store = buildStore();
    const svg = await exportSvg(store, { background: '#fff', padding: 10 });

    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');

    const vb = svg.match(/viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/);
    expect(vb).not.toBeNull();
    if (vb) {
      const x = Number(vb[1]);
      const y = Number(vb[2]);
      const w = Number(vb[3]);
      const h = Number(vb[4]);
      // content spans roughly x:[0..520], y:[0..500]; padding 10 pushes origin negative
      expect(x).toBeLessThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(0);
      expect(w).toBeGreaterThan(500);
      expect(h).toBeGreaterThan(450);
    }
  });

  it('emits a background rect when background is provided', async () => {
    const store = buildStore();
    const svg = await exportSvg(store, { background: '#fff' });
    expect(svg).toMatch(/<rect[^>]*fill="#fff"/);
  });

  it('emits paths for stroke and arrow', async () => {
    const store = buildStore();
    const svg = await exportSvg(store);
    expect(svg).toContain('<path');
    // arrowhead polygon
    expect(svg).toContain('<polygon');
  });

  it('emits a rect for the rectangle shape', async () => {
    const store = buildStore();
    const svg = await exportSvg(store);
    expect(svg).toMatch(/<rect[^>]*fill="#ff0000"/);
  });

  it('emits a text element as positioned tspans with its spaces', async () => {
    const store = new ElementStore();
    store.add(
      createText({
        position: { x: 0, y: 200 },
        size: { w: 200, h: 60 },
        text: 'Line 1<b>bold</b>',
        fontSize: 16,
        color: '#123456',
      }),
    );

    const svg = await exportSvg(store);

    expect(svg).toContain(
      '<g fill="#123456" font-family="system-ui, sans-serif" xml:space="preserve"><text dominant-baseline="text-before-edge"><tspan x="2" y="202" font-size="16">Line </tspan><tspan x="52" y="202" font-size="16">1</tspan><tspan x="62" y="202" font-size="16" font-weight="bold">bold</tspan></text></g>',
    );
    expect(svg).not.toContain('<image');
  });

  it('never emits literal HTML tags from text', async () => {
    const store = new ElementStore();
    store.add(createText({ position: { x: 0, y: 200 }, text: 'Line 1<b>bold</b>' }));

    const svg = await exportSvg(store);

    expect(svg).toContain('>bold</tspan>');
    expect(svg).not.toContain('<b>');
    expect(svg).not.toContain('&lt;b&gt;');
  });

  it('uses the measured ascent when a 2D context exists', async () => {
    const store = new ElementStore();
    store.add(
      createText({
        position: { x: 0, y: 200 },
        size: { w: 200, h: 60 },
        text: 'Line 1<b>bold</b>',
        fontSize: 16,
      }),
    );
    const createElement = document.createElement.bind(document);
    const ctx = {
      font: '',
      textBaseline: '',
      measureText(this: { textBaseline: string }, text: string) {
        return {
          width: text.length * 10,
          fontBoundingBoxAscent: this.textBaseline === 'alphabetic' ? 13 : 0.5,
        };
      },
    } as unknown as CanvasRenderingContext2D;
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = createElement(tag);
      if (tag === 'canvas')
        vi.spyOn(element as HTMLCanvasElement, 'getContext').mockReturnValue(ctx);
      return element;
    });

    const svg = await exportSvg(store);
    createSpy.mockRestore();

    expect(svg).toContain('<text><tspan x="2" y="214.5" font-size="16">Line </tspan>');
    expect(svg).not.toContain('dominant-baseline');
  });

  it('wraps the way the canvas does', async () => {
    const store = new ElementStore();
    store.add(
      createText({
        position: { x: 0, y: 200 },
        size: { w: 40, h: 60 },
        text: 'ab cd',
        fontSize: 16,
      }),
    );

    const svg = await exportSvg(store);

    expect(svg).toContain('<tspan x="2" y="202" font-size="16">ab </tspan>');
    expect(svg).toContain(
      '<text dominant-baseline="text-before-edge"><tspan x="2" y="224.4" font-size="16">cd</tspan></text>',
    );
  });

  it.each([
    ['center', '50'],
    ['right', '98'],
  ] as const)('aligns each line by its own width for %s text', async (textAlign, x) => {
    const store = new ElementStore();
    store.add(
      createText({
        position: { x: 0, y: 200 },
        size: { w: 200, h: 60 },
        text: 'Line 1<b>bold</b>',
        fontSize: 16,
        textAlign,
      }),
    );

    expect(await exportSvg(store)).toContain(
      `<tspan x="${x}" y="202" font-size="16">Line </tspan>`,
    );
  });

  it('keeps one line when wrap is false', async () => {
    const store = new ElementStore();
    store.add(
      createText({
        position: { x: 0, y: 200 },
        size: { w: 40, h: 60 },
        text: 'ab cd',
        fontSize: 16,
        wrap: false,
      }),
    );

    const svg = await exportSvg(store);

    expect(svg.match(/<text /g)).toHaveLength(1);
    expect(svg).toContain('<tspan x="2" y="202" font-size="16">ab </tspan>');
    expect(svg).toContain('<tspan x="32" y="202" font-size="16">cd</tspan>');
  });

  it('draws underline as a one pixel rect', async () => {
    const store = new ElementStore();
    store.add(createText({ position: { x: 0, y: 200 }, text: '<u>ab</u>', fontSize: 16 }));

    const svg = await exportSvg(store);
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const group = root.querySelector('g[fill="#1a1a1a"]');
    const rect = group?.querySelector('rect');

    expect(svg).toContain('<rect x="2" y="219" width="20" height="1" />');
    expect(rect?.parentElement).toBe(group);
    expect(root.querySelector('text > rect')).toBeNull();
  });

  it('drops XML-forbidden characters and stays parseable', async () => {
    const store = new ElementStore();
    const text = createText({ position: { x: 0, y: 200 }, text: 'a\u000cb\ud800c' });
    store.add(text);

    const svg = await exportSvg(store, { embedScene: true });
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const state = await readSceneFile(new Blob([svg], { type: 'image/svg+xml' }));

    expect(parsed.querySelector('parsererror')).toBeNull();
    expect(parsed.querySelector('tspan')?.textContent).toBe('abc');
    expect(state?.elements.find((element) => element.type === 'text')?.text).toBe(text.text);
    expect(text.text).toContain('\u000c');
  });

  it('keeps every XML-legal character', async () => {
    const store = new ElementStore();
    store.add(createText({ position: { x: 0, y: 200 }, text: 'aＡb😀' }));

    expect((await exportSvg(store)).match(/<tspan[^>]*>(.*?)<\/tspan>/)?.[1]).toBe('aＡb😀');
  });

  it('emits only the note rect without DOMParser', async () => {
    const store = new ElementStore();
    store.add(
      createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 60 },
        backgroundColor: '#abcabc',
        text: 'x',
      }),
    );
    vi.stubGlobal('DOMParser', undefined);

    const svg = await exportSvg(store);

    expect(svg).toContain('fill="#abcabc"');
    expect(svg).not.toContain('<text');
    expect(svg).not.toContain('<image');
  });

  it('emits a note as a clipped vector text block', async () => {
    const store = new ElementStore();
    store.add(
      createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 60 },
        backgroundColor: '#abcabc',
        textColor: '#222222',
        text: 'x',
      }),
    );

    const svg = await exportSvg(store);

    expect(svg).toContain(
      '<rect x="0" y="0" width="100" height="60" rx="4" fill="#abcabc" /><svg x="0" y="0" width="100" height="60" viewBox="0 0 100 60" overflow="hidden"><g fill="#222222" font-family="system-ui, sans-serif" xml:space="preserve"><text dominant-baseline="text-before-edge"><tspan x="8" y="8" font-size="18">x</tspan></text></g></svg>',
    );
    expect(svg).not.toContain('<image');
  });

  it('emits an image element (data-uri passthrough)', async () => {
    const store = buildStore();
    const svg = await exportSvg(store);
    expect(svg).toContain('<image');
    expect(svg).toContain('data:image/png;base64,iVBORw0KGgo=');
  });

  it('excludes html embeds', async () => {
    const store = buildStore();
    const svg = await exportSvg(store);
    expect(svg).not.toContain(HTML_MARKER);
  });

  it('embeds html renderer output as a rotated raster image', async () => {
    const store = new ElementStore();
    const html = htmlEl();
    html.rotation = Math.PI / 2;
    store.add(html);
    const source = document.createElement('canvas');
    const originalCreate = document.createElement.bind(document);
    const ctx = { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const node = originalCreate(tag);
      if (tag === 'canvas') {
        vi.spyOn(node as HTMLCanvasElement, 'getContext').mockReturnValue(ctx as never);
        vi.spyOn(node as HTMLCanvasElement, 'toDataURL').mockReturnValue(
          'data:image/png;base64,HTML',
        );
      }
      return node;
    });

    const svg = await exportSvg(store, { renderHtml: () => source });
    vi.restoreAllMocks();

    expect(ctx.drawImage).toHaveBeenCalledWith(source, 0, 0, 200, 200);
    expect(svg).toContain('data:image/png;base64,HTML');
    expect(svg).toMatch(/<g transform="rotate\(90 /);
  });

  it('snaps a bound arrow endpoint to the target edge, not its raw center', async () => {
    const store = new ElementStore();
    // Note spans x:[300..400], y:[180..220]; its center is (350, 200).
    const note = createNote({ position: { x: 300, y: 180 }, size: { w: 100, h: 40 } });
    store.add(note);
    // Arrow comes in horizontally from the left, terminating at the note CENTER.
    const arrow = createArrow({ from: { x: 100, y: 200 }, to: { x: 350, y: 200 } });
    arrow.toBinding = { elementId: note.id };
    store.add(arrow);

    const svg = await exportSvg(store);

    // Binding no longer forces dashing — a bound arrow with no strokeStyle is SOLID.
    expect(svg).not.toContain('stroke-dasharray');

    const path = svg.match(/<path d="M[^"]*L([\d.]+) ([\d.]+)"/);
    expect(path).not.toBeNull();
    if (path) {
      const endX = Number(path[1]);
      const endY = Number(path[2]);
      // Snapped to the left edge of the note (x≈300), NOT the raw center (x=350).
      expect(endX).toBeCloseTo(300, 0);
      expect(endX).toBeLessThan(350);
      expect(endY).toBeCloseTo(200, 0);
    }

    // The arrowhead polygon tip sits at the snapped endpoint too, not the center.
    const poly = svg.match(/<polygon points="([\d.]+),([\d.]+)/);
    expect(poly).not.toBeNull();
    if (poly) {
      expect(Number(poly[1])).toBeCloseTo(300, 0);
      expect(Number(poly[1])).toBeLessThan(350);
    }
  });

  it('SVG arrow path ends on the outline', async () => {
    const store = new ElementStore();
    const diamond = createShape({
      shape: 'diamond',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
    });
    const arrow = createArrow({
      from: { x: -50, y: -50 },
      to: { x: 50, y: 50 },
      toBinding: { elementId: diamond.id },
    });
    store.add(diamond);
    store.add(arrow);

    const svg = await exportSvg(store);
    const path = svg.match(/<path d="M-50 -50 L([^ ]+) ([^"]+)"/);
    const polygons = [...svg.matchAll(/<polygon points="([^"]+)"/g)];
    const head = polygons.at(-1)?.[1]?.split(/[ ,]/).map(Number);
    if (!path || !head) throw new Error('expected arrow path and arrowhead');

    expect(Number(path[1])).toBeCloseTo(25, 1);
    expect(Number(path[2])).toBeCloseTo(25, 1);
    const expectedHead = [25, 25, 13.409, 21.894, 21.894, 13.409];
    expect(head).toHaveLength(6);
    head.forEach((value, i) => expect(value).toBeCloseTo(expectedHead[i] ?? NaN, 1));
  });

  it('exports the persisted bound curve and arrowhead rather than a stale cache', async () => {
    const store = new ElementStore();
    const from = createShape({
      shape: 'rectangle',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
    });
    const to = createShape({
      shape: 'rectangle',
      position: { x: 300, y: 0 },
      size: { w: 100, h: 100 },
    });
    const arrow = createArrow({
      from: { x: 50, y: 50 },
      to: { x: 350, y: 50 },
      bend: 60,
      fromBinding: { elementId: from.id },
      toBinding: { elementId: to.id },
    });
    arrow.cachedControlPoint = { x: 200, y: -200 };
    store.add(from);
    store.add(to);
    store.add(arrow);

    const svg = await exportSvg(store);
    const path = svg.match(/<path d="M([^ ]+) ([^ ]+) Q([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+)"/);
    const polygon = svg.match(/<polygon points="([^,]+),([^ ]+) ([^,]+),([^ ]+) ([^,]+),([^ ]+)"/);
    if (!path || !polygon) throw new Error('expected arrow path and arrowhead');

    const expectedPath = [100, 66.66666666666667, 200, 93.33333333333334, 300, 66.66666666666667];
    const pathNumbers = path.slice(1).map(Number);
    for (const [actual, expected] of pathNumbers.map((actual, i) => [actual, expectedPath[i]])) {
      if (expected === undefined) throw new Error('expected path number');
      expect(actual).toBeCloseTo(expected, 2);
    }

    const angle = Math.atan2(-80, 300);
    const expectedArrowhead = [
      300,
      66.66666666666667,
      300 - 12 * Math.cos(angle - Math.PI / 6),
      66.66666666666667 - 12 * Math.sin(angle - Math.PI / 6),
      300 - 12 * Math.cos(angle + Math.PI / 6),
      66.66666666666667 - 12 * Math.sin(angle + Math.PI / 6),
    ];
    for (const [actual, expected] of polygon
      .slice(1)
      .map(Number)
      .map((actual, i) => [actual, expectedArrowhead[i]])) {
      if (expected === undefined) throw new Error('expected arrowhead number');
      expect(actual).toBeCloseTo(expected, 2);
    }
  });

  it('keeps frame arrows bound to excluded targets without emitting their output', async () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 100, y: 100 }, size: { w: 240, h: 164 } });
    frame.id = 'arrow-frame';
    const target = createShape({
      position: { x: 400, y: 180 },
      size: { w: 100, h: 40 },
      fillColor: '#ff00ff',
    });
    target.id = 'excluded-target';
    const arrow = createArrow({ from: { x: 200, y: 200 }, to: { x: 450, y: 200 } });
    arrow.id = 'included-arrow';
    arrow.parentId = frame.id;
    arrow.toBinding = { elementId: target.id };
    store.add(frame);
    store.add(arrow);
    store.add(target);

    const svg = await exportSvg(store, { frameId: frame.id });
    const path = svg.match(/<path d="M[^"]*L([\d.]+) ([\d.]+)"/);
    const arrowhead = svg.match(/<polygon points="([\d.]+),([\d.]+)/);

    expect(Number(path?.[1])).toBeCloseTo(400, 2);
    expect(Number(path?.[2])).toBeCloseTo(200, 2);
    expect(Number(arrowhead?.[1])).toBeCloseTo(400, 2);
    expect(Number(arrowhead?.[2])).toBeCloseTo(200, 2);
    expect(svg).not.toContain('#ff00ff');
  });

  it('emits stroke-dasharray="8 4" for a dashed arrow', async () => {
    const store = new ElementStore();
    store.add(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, strokeStyle: 'dashed' }));
    const svg = await exportSvg(store);
    expect(svg).toContain('stroke-dasharray="8 4"');
  });

  it('emits stroke-dasharray="2 4" for a dotted arrow', async () => {
    const store = new ElementStore();
    store.add(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, strokeStyle: 'dotted' }));
    const svg = await exportSvg(store);
    expect(svg).toContain('stroke-dasharray="2 4"');
  });

  it('omits stroke-dasharray for a solid arrow', async () => {
    const store = new ElementStore();
    store.add(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, strokeStyle: 'solid' }));
    const svg = await exportSvg(store);
    expect(svg).not.toContain('stroke-dasharray');
  });

  it('renders a bound solid arrow without dasharray (decoupled from binding)', async () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 300, y: 180 }, size: { w: 100, h: 40 } });
    store.add(note);
    const arrow = createArrow({ from: { x: 100, y: 200 }, to: { x: 350, y: 200 } });
    arrow.toBinding = { elementId: note.id };
    store.add(arrow);
    const svg = await exportSvg(store);
    expect(svg).not.toContain('stroke-dasharray');
  });

  it('wraps rotated elements in a rotation group', async () => {
    const store = new ElementStore();
    const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
    shape.rotation = Math.PI / 2;
    store.add(shape);
    const svg = await exportSvg(store);
    expect(svg).toMatch(/<g transform="rotate\(90 /);
  });

  it('draws a diamond as a polygon', async () => {
    const store = new ElementStore();
    store.add(
      createShape({
        shape: 'diamond',
        position: { x: 10, y: 20 },
        size: { w: 100, h: 60 },
        fillColor: '#ffeeaa',
      }),
    );
    const svg = await exportSvg(store);
    expect(svg).toContain('<polygon points="60,20 110,50 60,80 10,50" fill="#ffeeaa"');
  });

  it('keeps a rotated diamond rotation in its group', async () => {
    const store = new ElementStore();
    const diamond = createShape({
      shape: 'diamond',
      position: { x: 10, y: 20 },
      size: { w: 100, h: 60 },
    });
    diamond.rotation = 0.5;
    store.add(diamond);
    const svg = await exportSvg(store);
    expect(svg).toContain(
      '<g transform="rotate(28.648 60 50)"><polygon points="60,20 110,50 60,80 10,50"',
    );
  });

  it('respects the filter option', async () => {
    const store = buildStore();
    const svg = await exportSvg(store, { filter: (el) => el.type === 'shape' });
    expect(svg).toMatch(/<rect[^>]*fill="#ff0000"/);
    expect(svg).not.toContain('<polygon');
  });

  it('skips elements on hidden layers', async () => {
    const store = new ElementStore();
    store.add(createShape({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 }, layerId: 'hidden' }));
    store.add(
      createShape({
        position: { x: 200, y: 200 },
        size: { w: 50, h: 50 },
        fillColor: '#00ff00',
        layerId: 'visible',
      }),
    );
    const layerManager = { isLayerVisible: (id: string) => id === 'visible' };
    const svg = await exportSvg(store, {}, layerManager as never);
    expect(svg).toMatch(/<rect[^>]*fill="#00ff00"/);
    // hidden shape would sit at origin; visible shape at 200,200 — viewBox origin near 200
    const vb = svg.match(/viewBox="([\d.]+) ([\d.]+)/);
    expect(vb).not.toBeNull();
    if (vb) {
      expect(Number(vb[1])).toBeGreaterThanOrEqual(200);
    }
  });

  it('degrades note to a background-color rect when canvas raster is unavailable (jsdom)', async () => {
    // jsdom canvas.getContext returns null, so the note emitter falls back to a
    // colored placeholder rect rather than a rasterized <image>.
    const store = new ElementStore();
    store.add(
      createNote({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 60 },
        backgroundColor: '#abcabc',
        text: 'x',
      }),
    );
    const svg = await exportSvg(store);
    // Either a rasterized image (if canvas works) or a placeholder rect.
    const hasImage = svg.includes('<image');
    const hasPlaceholder = /<rect[^>]*fill="#abcabc"/.test(svg);
    expect(hasImage || hasPlaceholder).toBe(true);
  });
});

describe('exportSvg fonts', () => {
  afterEach(() => {
    setTextFontFamily(null);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function textStore(text: string): ElementStore {
    const store = new ElementStore();
    store.add(createText({ position: { x: 0, y: 0 }, text }));
    return store;
  }

  it('does not infer bold styling from a font family name', async () => {
    setTextFontFamily('Foo bold Sans, sans-serif');

    const svg = await exportSvg(textStore('plain'), {
      fonts: [
        {
          family: 'Foo bold Sans',
          src: new Blob([new Uint8Array([1, 2])], { type: 'font/woff2' }),
        },
        {
          family: 'Foo bold Sans',
          weight: 'bold',
          src: new Blob([new Uint8Array([3, 4])], { type: 'font/woff2' }),
        },
      ],
    });

    expect(svg).not.toContain('font-weight="bold"');
    expect(svg).toContain(
      '<style>@font-face{font-family:&quot;Foo bold Sans&quot;;font-weight:normal;font-style:normal;src:url(&quot;data:font/woff2;base64,AQI=&quot;)}</style>',
    );
    expect(svg).not.toContain('font-weight:bold');
    expect(svg).not.toContain('base64,AwQ=');
  });

  it('embeds a used face from a Blob', async () => {
    setTextFontFamily('Inter');
    const svg = await exportSvg(textStore('a<b>b</b>'), {
      fonts: [
        {
          family: 'Inter',
          weight: 'bold',
          src: new Blob([new Uint8Array([1, 2, 3])], { type: 'font/woff2' }),
        },
      ],
      embedScene: true,
    });
    expect(svg).toContain('<metadata>');
    expect(svg).toContain(
      '<style>@font-face{font-family:&quot;Inter&quot;;font-weight:bold;font-style:normal;src:url(&quot;data:font/woff2;base64,AQID&quot;)}</style>',
    );
    expect(svg.indexOf('<metadata>')).toBeLessThan(svg.indexOf('<style>'));
    const defs = svg.indexOf('<defs>');
    expect(defs < 0 || svg.indexOf('<style>') < defs).toBe(true);
  });

  it('skips an unused weight', async () => {
    setTextFontFamily('Inter');
    expect(
      await exportSvg(textStore('normal'), {
        fonts: [{ family: 'Inter', weight: 'bold', src: new Blob([new Uint8Array([1])]) }],
      }),
    ).not.toContain('<style>');
  });

  it('skips a family outside the stack', async () => {
    expect(
      await exportSvg(textStore('normal'), {
        fonts: [{ family: 'Inter', src: new Blob([new Uint8Array([1])]) }],
      }),
    ).not.toContain('<style>');
  });

  it('reports a failing URL once and keeps the text', async () => {
    const cause = new Error('down');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(cause));
    setTextFontFamily('Inter');
    const onFontError = vi.fn();
    const svg = await exportSvg(textStore('text'), {
      fonts: [{ family: 'Inter', src: 'https://fonts.test/inter.woff2' }],
      onFontError,
    });
    expect(onFontError).toHaveBeenCalledOnce();
    expect(onFontError).toHaveBeenCalledWith({
      family: 'Inter',
      weight: 'normal',
      style: 'normal',
      reason: 'load',
      cause,
    });
    expect(svg).toContain('<tspan');
  });

  it('reports a timeout', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<void>(() => undefined)),
    );
    setTextFontFamily('Inter');
    const onFontError = vi.fn();
    const pending = exportSvg(textStore('text'), {
      fonts: [{ family: 'Inter', src: 'https://fonts.test/inter.woff2' }],
      imageTimeoutMs: 50,
      onFontError,
    });
    await vi.runAllTimersAsync();
    await pending;
    expect(onFontError).toHaveBeenCalledWith(expect.objectContaining({ reason: 'timeout' }));
  });

  it('times out while a fetched Blob arrayBuffer never settles', async () => {
    class StalledBlob extends Blob {
      override arrayBuffer(): Promise<ArrayBuffer> {
        return new Promise(() => undefined);
      }
    }

    vi.useFakeTimers();
    const response = new Response();
    vi.spyOn(response, 'blob').mockResolvedValue(new StalledBlob());
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    setTextFontFamily('Inter');
    const onFontError = vi.fn();
    const pending = exportSvg(textStore('text'), {
      fonts: [{ family: 'Inter', src: 'https://fonts.test/inter.woff2' }],
      imageTimeoutMs: 50,
      onFontError,
    });
    await vi.runAllTimersAsync();
    expect(await pending).not.toContain('<style>');
    expect(onFontError).toHaveBeenCalledOnce();
    expect(onFontError).toHaveBeenCalledWith({
      family: 'Inter',
      weight: 'normal',
      style: 'normal',
      reason: 'timeout',
      cause: undefined,
    });
  });

  it('reports an arrayBuffer rejection as encode once', async () => {
    const cause = new Error('bytes failed');
    class FailingBlob extends Blob {
      override arrayBuffer(): Promise<ArrayBuffer> {
        return Promise.reject(cause);
      }
    }

    const response = new Response();
    vi.spyOn(response, 'blob').mockResolvedValue(new FailingBlob());
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    setTextFontFamily('Inter');
    const onFontError = vi.fn();
    expect(
      await exportSvg(textStore('text'), {
        fonts: [{ family: 'Inter', src: 'https://fonts.test/inter.woff2' }],
        onFontError,
      }),
    ).not.toContain('<style>');
    expect(onFontError).toHaveBeenCalledOnce();
    expect(onFontError).toHaveBeenCalledWith({
      family: 'Inter',
      weight: 'normal',
      style: 'normal',
      reason: 'encode',
      cause,
    });
  });

  it('reports empty bytes as encode once', async () => {
    const response = new Response();
    vi.spyOn(response, 'blob').mockResolvedValue(new Blob());
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    setTextFontFamily('Inter');
    const onFontError = vi.fn();
    expect(
      await exportSvg(textStore('text'), {
        fonts: [{ family: 'Inter', src: 'https://fonts.test/inter.woff2' }],
        onFontError,
      }),
    ).not.toContain('<style>');
    expect(onFontError).toHaveBeenCalledOnce();
    expect(onFontError).toHaveBeenCalledWith({
      family: 'Inter',
      weight: 'normal',
      style: 'normal',
      reason: 'encode',
      cause: undefined,
    });
  });

  it('warns when there is no onFontError', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    setTextFontFamily('Inter');
    await exportSvg(textStore('text'), {
      fonts: [{ family: 'Inter', src: 'https://fonts.test/inter.woff2' }],
    });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain('Inter');
    warn.mockRestore();
  });

  it('escapes a quoted family in the SVG', async () => {
    setTextFontFamily('A"B');
    expect(
      await exportSvg(textStore('text'), {
        fonts: [{ family: 'A"B', src: new Blob([new Uint8Array([1])]) }],
      }),
    ).toContain('font-family:&quot;A\\&quot;B&quot;');
  });

  it('does no fetch without fonts', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await exportSvg(textStore('text'));
    expect(fetch).not.toHaveBeenCalled();
  });
});

// --- canvas-routed html raster helpers -------------------------------------------------
//
// jsdom's HTMLCanvasElement.getContext('2d') returns null (no `canvas` npm package is
// installed in this workspace — confirmed via `pnpm ls canvas -r`), so real pixel
// rasterization is unavailable. To genuinely test "did the localizing transform run"
// rather than merely "was fillRect called with plausible-looking arguments", the mock
// below implements a small software affine-transform + pixel-buffer simulation: it tracks
// the real cumulative matrix through save/scale/translate/rotate calls exactly as a real
// CanvasRenderingContext2D would, and fillRect marks pixels in a same-sized buffer only
// where that matrix actually places them. A missing localizing translate therefore maps
// fillRect's coordinates outside the buffer for real, not by assertion — the resulting
// data URI (still prefixed `data:image/png;base64,` so it matches the SVG's <image> href
// regex) carries a JSON-encoded alpha buffer that `opaquePixelRatio` decodes and measures.

interface FakeMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const FAKE_IDENTITY: FakeMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function matMul(m1: FakeMatrix, m2: FakeMatrix): FakeMatrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

function matApply(m: FakeMatrix, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

// This file always runs under `@vitest-environment jsdom` (see the top-of-file pragma),
// so the browser-global btoa/atob are always present — no Node Buffer fallback needed.
function toBase64(json: string): string {
  return btoa(json);
}

function fromBase64(encoded: string): string {
  return atob(encoded);
}

/** Builds a fake 2D context + matching toDataURL backed by a real simulated pixel buffer. */
function createFakeRasterContext(
  width: number,
  height: number,
  rotateLog: number[],
): { ctx: CanvasRenderingContext2D; toDataURL: () => string } {
  const alpha = new Uint8ClampedArray(Math.max(0, width * height));
  let current: FakeMatrix = FAKE_IDENTITY;
  const stack: FakeMatrix[] = [];
  let globalAlpha = 1;

  const ctx = {
    save: () => stack.push(current),
    restore: () => {
      const m = stack.pop();
      if (m) current = m;
    },
    scale: (sx: number, sy: number) => {
      current = matMul(current, { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 });
    },
    translate: (dx: number, dy: number) => {
      current = matMul(current, { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
    },
    rotate: (theta: number) => {
      rotateLog.push(theta);
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      current = matMul(current, { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 });
    },
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    drawImage: vi.fn(),
    fillRect: (x: number, y: number, w: number, h: number) => {
      const corners = [
        matApply(current, x, y),
        matApply(current, x + w, y),
        matApply(current, x, y + h),
        matApply(current, x + w, y + h),
      ];
      const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x))));
      const maxX = Math.min(width, Math.ceil(Math.max(...corners.map((c) => c.x))));
      const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y))));
      const maxY = Math.min(height, Math.ceil(Math.max(...corners.map((c) => c.y))));
      for (let py = minY; py < maxY; py++) {
        for (let px = minX; px < maxX; px++) {
          alpha[py * width + px] = 255;
        }
      }
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    fillStyle: '#000000',
  } as unknown as CanvasRenderingContext2D;

  const toDataURL = (): string => {
    const payload = JSON.stringify({ width, height, alpha: Array.from(alpha) });
    return `data:image/png;base64,${toBase64(payload)}`;
  };

  return { ctx, toDataURL };
}

/** Fraction of pixels with nonzero alpha in a data URI produced by createFakeRasterContext. */
async function opaquePixelRatio(dataUri: string): Promise<number> {
  const commaIndex = dataUri.indexOf(',');
  const base64 = commaIndex === -1 ? '' : dataUri.slice(commaIndex + 1);
  const parsed = JSON.parse(fromBase64(base64)) as { alpha: number[] };
  if (parsed.alpha.length === 0) return 0;
  const opaque = parsed.alpha.filter((a) => a > 0).length;
  return opaque / parsed.alpha.length;
}

/** Routes every `document.createElement('canvas')` to a fake raster context/buffer.
 *  Returns the rotate-call log (shared across every canvas created while installed,
 *  since these tests only ever raster one html element at a time) and a restore fn. */
function installFakeRasterCanvas(): { rotateLog: number[]; restore: () => void } {
  const rotateLog: number[] = [];
  const origCreate = document.createElement.bind(document);
  const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const node = origCreate(tag);
    if (tag === 'canvas') {
      const canvasEl = node as HTMLCanvasElement;
      vi.spyOn(canvasEl, 'getContext').mockImplementation(() => {
        const { ctx, toDataURL } = createFakeRasterContext(
          canvasEl.width,
          canvasEl.height,
          rotateLog,
        );
        vi.spyOn(canvasEl, 'toDataURL').mockImplementation(toDataURL);
        return ctx as never;
      });
    }
    return node;
  });
  return { rotateLog, restore: () => spy.mockRestore() };
}

function markerElement(overrides: Partial<HtmlElement> = {}): HtmlElement {
  return {
    id: 'marker-1',
    type: 'html',
    position: { x: 0, y: 0 },
    size: { w: 100, h: 100 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    htmlType: 'rk-marker',
    ...overrides,
  };
}

function storeWith(el: HtmlElement): ElementStore {
  const store = new ElementStore();
  store.add(el);
  return store;
}

/** A registry with an active painter for `htmlType` that does nothing (pixel-agnostic). */
function registryWith(htmlType: string): HtmlPainterRegistry {
  const registry = new HtmlPainterRegistry();
  registry.expect([htmlType]);
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  registry.register(htmlType, () => {});
  return registry;
}

function layersWithOpacity(opacity: number): {
  isLayerVisible: () => boolean;
  getLayer: () => { opacity: number };
} {
  return {
    isLayerVisible: () => true,
    getLayer: () => ({ opacity }),
  };
}

describe('exportSvg — required render capabilities', () => {
  function shapeStore(): ElementStore {
    const store = new ElementStore();
    store.add(createShape({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
    return store;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['a store with content', shapeStore()],
    ['an empty store', new ElementStore()],
  ])('rejects a missing required capability without render hooks for %s', async (_, store) => {
    await expect(exportSvg(store, { requiredCapabilities: ['x', 'y'] })).rejects.toThrow(
      'Required render capabilities are missing on svgExport: x, y',
    );
  });

  it('rejects a requirement stored on the registry, as a viewport export inherits it', async () => {
    const renderHooks = createRenderHooks();
    renderHooks.svgExport.setRequiredCapabilities(['x']);

    await expect(exportSvg(shapeStore(), { renderHooks })).rejects.toThrow(
      'Required render capabilities are missing on svgExport: x',
    );
  });

  it('resolves when a registered, enabled hook satisfies the requirement', async () => {
    const renderHooks = createRenderHooks();
    renderHooks.svgExport.register(
      { afterElements: ({ appendSvg }) => appendSvg('<g id="fog"/>') },
      { satisfies: ['x'] },
    );

    const svg = await exportSvg(shapeStore(), { renderHooks, requiredCapabilities: ['x'] });

    expect(svg).toContain('<g id="fog"/>');
  });

  it('reports a throwing optional hook and still resolves', async () => {
    const reportSpy = vi.fn();
    vi.stubGlobal('reportError', reportSpy);
    const renderHooks = createRenderHooks();
    renderHooks.svgExport.register({
      afterElements: () => {
        throw new Error('decor failed');
      },
    });
    renderHooks.svgExport.register({
      afterElements: ({ appendSvg }) => appendSvg('<g id="later"/>'),
    });

    const svg = await exportSvg(shapeStore(), { renderHooks });

    expect(svg).toContain('<g id="later"/>');
    expect(reportSpy).toHaveBeenCalledWith(new Error('decor failed'));
  });

  it('rejects when the hook satisfying a required capability throws', async () => {
    vi.stubGlobal('reportError', vi.fn());
    const renderHooks = createRenderHooks();
    renderHooks.svgExport.register(
      {
        afterElements: () => {
          throw new Error('fog failed');
        },
      },
      { satisfies: ['x'] },
    );

    await expect(
      exportSvg(shapeStore(), { renderHooks, requiredCapabilities: ['x'] }),
    ).rejects.toThrow('Required render capabilities are missing on svgExport: x');
  });
});

describe('exportSvg canvas-routed html', () => {
  function clippedHtmlStore(html: HtmlElement[]): {
    store: ElementStore;
    registry: ElementRegistry;
  } {
    const registry = new ElementRegistry();
    registry.register({
      type: 'test:html-clip',
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('no legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:html-clip',
        data: {},
      }),
      bounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
      clipBounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
    });
    const store = new ElementStore(registry);
    store.add({
      id: 'clip-parent',
      type: 'extension',
      extensionType: 'test:html-clip',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: html[0]?.layerId ?? '',
      data: {},
    });
    for (const element of html) store.add({ ...element, parentId: 'clip-parent' });
    return { store, registry };
  }

  it('rasterises a marker at a NONZERO position into non-blank pixels', async () => {
    // Discriminating: a missing localizing transform paints outside the offscreen
    // canvas and yields a fully transparent raster, which an <image>-presence
    // assertion alone would happily accept.
    const { restore } = installFakeRasterCanvas();
    try {
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      registry.register('rk-marker', ({ ctx, size }) => {
        ctx.fillStyle = '#ff0000';
        ctx.fillRect(0, 0, size.w, size.h);
      });
      const el = markerElement({ position: { x: 640, y: 480 } });
      const svg = await exportSvg(storeWith(el), { htmlPainters: registry });
      const dataUri = /href="(data:image\/[^"]+)"/.exec(svg)?.[1];
      if (dataUri === undefined) throw new Error('expected an embedded raster data URI');
      expect(await opaquePixelRatio(dataUri)).toBeGreaterThan(0.9);
    } finally {
      restore();
    }
  });

  it('does not double-apply rotation: the raster is unrotated, the <image> carries rotate()', async () => {
    const { rotateLog, restore } = installFakeRasterCanvas();
    try {
      const svg = await exportSvg(storeWith(markerElement({ rotation: 0.3 })), {
        htmlPainters: registryWith('rk-marker'),
      });
      expect(svg).toContain('<image');
      expect(svg).toMatch(/rotate\(/);
      expect(rotateLog.length).toBe(0); // spy installed on the offscreen context
    } finally {
      restore();
    }
  });

  it('wraps a translucent layer once in a <g opacity> and not in the raster', async () => {
    const { restore } = installFakeRasterCanvas();
    try {
      // Poison value: if the painter never runs (e.g. the marker is silently dropped
      // instead of routed to canvas), this stays -1 and the assertion fails — it must
      // not be able to pass just because nothing ran.
      let observed = -1;
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      registry.register('rk-marker', ({ ctx }) => {
        observed = ctx.globalAlpha;
      });
      const svg = await exportSvg(
        storeWith(markerElement()),
        { htmlPainters: registry },
        layersWithOpacity(0.5) as never,
      );
      expect(observed).toBe(1);
      expect(svg).toContain('<g opacity="0.5">');
    } finally {
      restore();
    }
  });

  it('wraps canvas-routed and DOM-raster HTML images in their effective clip groups', async () => {
    const { restore } = installFakeRasterCanvas();
    try {
      const canvasElement = markerElement({ id: 'canvas', position: { x: 10, y: 10 } });
      const domElement = htmlEl();
      domElement.id = 'dom';
      domElement.position = { x: 40, y: 20 };
      domElement.index = 'a2';
      const { store, registry: elementRegistry } = clippedHtmlStore([canvasElement, domElement]);
      const painters = registryWith('rk-marker');
      const paint = vi.fn();
      painters.register('rk-marker', paint);
      const source = document.createElement('canvas');
      const renderHtml = vi.fn(() => source);

      const doc = new DOMParser().parseFromString(
        await exportSvg(store, { elementRegistry, htmlPainters: painters, renderHtml }),
        'image/svg+xml',
      );
      const images = [...doc.querySelectorAll('image')];
      expect(renderHtml).toHaveBeenCalledTimes(1);
      expect(paint).toHaveBeenCalledTimes(1);
      expect(images.map((image) => image.parentElement?.getAttribute('clip-path'))).toEqual([
        'url(#fieldnotes-export-clip-0)',
        'url(#fieldnotes-export-clip-1)',
      ]);
    } finally {
      restore();
    }
  });

  it('keeps clipped HTML inside one translucent layer opacity group', async () => {
    const { restore } = installFakeRasterCanvas();
    try {
      let alpha = -1;
      const painters = new HtmlPainterRegistry();
      painters.expect(['rk-marker']);
      painters.register('rk-marker', ({ ctx }) => {
        alpha = ctx.globalAlpha;
      });
      const element = markerElement({ layerId: 'faded' });
      const { store, registry } = clippedHtmlStore([element]);
      const doc = new DOMParser().parseFromString(
        await exportSvg(
          store,
          { elementRegistry: registry, htmlPainters: painters },
          layersWithOpacity(0.5) as never,
        ),
        'image/svg+xml',
      );
      const opacity = doc.querySelector('g[opacity="0.5"]');
      expect(alpha).toBe(1);
      expect(opacity?.querySelector(':scope > g[clip-path] > image')).not.toBeNull();
      expect(doc.querySelector('defs')?.parentElement?.tagName).toBe('svg');
      expect(doc.querySelectorAll('g[opacity="0.5"]')).toHaveLength(1);
    } finally {
      restore();
    }
  });

  it('throws HtmlPainterMissingError under strictMissingCanvasHtml', async () => {
    await expect(
      exportSvg(storeWith(markerElement()), {
        expectedCanvasTypes: new Set(['rk-marker']),
        strictMissingCanvasHtml: true,
      }),
    ).rejects.toBeInstanceOf(HtmlPainterMissingError);
  });

  it('reports missing-painter without throwing when strict is off', async () => {
    const onHtmlError = vi.fn();
    const svg = await exportSvg(storeWith(markerElement()), {
      expectedCanvasTypes: new Set(['rk-marker']),
      onHtmlError,
    });
    expect(svg).not.toContain('<image');
    expect(onHtmlError).toHaveBeenCalledWith(
      expect.objectContaining({ elementId: 'marker-1', reason: 'missing-painter' }),
    );
  });

  it('reports missing-painter for a painter unregistered during the html await', async () => {
    // Routing is resolved BEFORE `await renderHtmlElements(...)`, the painter is looked up
    // after. Unregistering inside that window used to drop the element with no diagnostic.
    const { restore } = installFakeRasterCanvas();
    try {
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      const unregister = registry.register('rk-marker', () => {});
      const store = new ElementStore();
      store.add(markerElement({ id: 'legacy-embed', htmlType: 'legacy-embed' })); // DOM-routed
      store.add(markerElement());
      const onHtmlError = vi.fn();

      const svg = await exportSvg(store, {
        htmlPainters: registry,
        onHtmlError,
        // Runs inside the awaited window, after routing was decided.
        renderHtml: () => {
          unregister();
          return null;
        },
      });

      expect(svg).toContain('<svg');
      expect(onHtmlError).toHaveBeenCalledWith(
        expect.objectContaining({ elementId: 'marker-1', reason: 'missing-painter' }),
      );
    } finally {
      restore();
    }
  });

  it('does NOT ask renderHtml for canvas-routed elements', async () => {
    const { restore } = installFakeRasterCanvas();
    try {
      const renderHtml = vi.fn();
      await exportSvg(storeWith(markerElement()), {
        htmlPainters: registryWith('rk-marker'),
        renderHtml,
      });
      expect(renderHtml).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  // Supplementary to the brief's Step 1 list (mirrors A7's export-image coverage):
  // Step 3 also requires forwarding paintHtmlElement's own diagnostics into onHtmlError
  // with matching reasons — verify the wiring, not just the routing.
  it('forwards a painter-threw diagnostic to onHtmlError with the cause', async () => {
    const { restore } = installFakeRasterCanvas();
    try {
      const boom = new Error('boom');
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      registry.register('rk-marker', () => {
        throw boom;
      });
      const onHtmlError = vi.fn();
      const svg = await exportSvg(storeWith(markerElement()), {
        htmlPainters: registry,
        onHtmlError,
      });
      // The offscreen canvas is still encoded (blank) even though the painter threw.
      expect(svg).toContain('<image');
      expect(onHtmlError).toHaveBeenCalledWith({
        elementId: 'marker-1',
        htmlType: 'rk-marker',
        reason: 'painter-threw',
        cause: boom,
      });
    } finally {
      restore();
    }
  });

  it('forwards a degenerate-size diagnostic to onHtmlError without invoking the painter', async () => {
    const { restore } = installFakeRasterCanvas();
    try {
      const registry = registryWith('rk-marker');
      const painted = vi.fn();
      registry.register('rk-marker', painted);
      const onHtmlError = vi.fn();
      // A zero-width marker alone would collapse export bounds to 0×h and fail dimension
      // validation before painting is ever reached; a normal shape keeps the overall
      // canvas non-degenerate so the diagnostic path under test is exercised.
      const store = new ElementStore();
      store.add(createShape({ position: { x: 200, y: 200 }, size: { w: 50, h: 50 } }));
      store.add(markerElement({ size: { w: 0, h: 100 } }));
      // The raster still encodes (blank) for a degenerate element, same as A7's
      // exportImage — 'degenerate-size' is a paint-time diagnostic, not an encode
      // failure, so the assertions that matter are: painter untouched, diagnostic fired.
      await exportSvg(store, { htmlPainters: registry, onHtmlError });
      expect(painted).not.toHaveBeenCalled();
      expect(onHtmlError).toHaveBeenCalledWith(
        expect.objectContaining({ elementId: 'marker-1', reason: 'degenerate-size' }),
      );
    } finally {
      restore();
    }
  });
});

describe('exportSvg — embedded scene', () => {
  function metadataOf(svg: string): Element | null {
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    const first = root.firstElementChild;
    return first?.tagName === 'metadata' ? first : null;
  }

  it('puts the escaped scene envelope in a first-child metadata element', async () => {
    const store = new ElementStore();
    const layers = new LayerManager(store);
    const note = {
      ...createNote({ position: { x: 0, y: 0 }, layerId: layers.activeLayerId }),
      text: '<b>bold</b>',
    };
    store.add(note);
    const svg = await exportSvg(store, { embedScene: true }, layers);
    const metadata = metadataOf(svg);
    expect(metadata).not.toBeNull();
    const scene = JSON.parse(metadata?.textContent ?? '') as {
      type: string;
      version: number;
      state: CanvasState;
    };
    expect(scene.type).toBe('fieldnotes/scene');
    expect(scene.version).toBe(1);
    expect(scene.state.elements.map((el) => el.id)).toEqual([note.id]);
    expect(scene.state.layers?.map((layer) => layer.id)).toEqual([layers.activeLayerId]);
    const raw = svg.slice(svg.indexOf('<metadata>'), svg.indexOf('</metadata>'));
    expect(raw).toContain('&lt;b&gt;bold&lt;/b&gt;');
    expect(raw).not.toContain('<b>');
  });

  it('emits no metadata without embedScene', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 } }));
    expect(await exportSvg(store)).not.toContain('<metadata');
  });

  it('synthesizes a default layer when called without a LayerManager', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, layerId: 'somewhere' }));
    const scene = JSON.parse(
      metadataOf(await exportSvg(store, { embedScene: true }))?.textContent ?? '',
    ) as { state: CanvasState };
    expect(scene.state.layers?.map((layer) => layer.id)).toEqual(['default-layer']);
    expect(scene.state.elements.map((el) => el.layerId)).toEqual(['default-layer']);
  });
});

describe('exportSvg image flip', () => {
  const src = 'data:image/png;base64,iVBORw0KGgo=';
  const mirror = 'transform="translate(60 45) scale(-1 1) translate(-60 -45)"';

  it('mirrors a flipX image about its centre', async () => {
    const store = new ElementStore();
    const image = createImage({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 }, src });
    store.add({ ...image, flipX: true });
    const svg = await exportSvg(store);
    expect(svg).toContain(
      `<image href="${src}" x="10" y="20" width="100" height="50" ${mirror} />`,
    );
  });

  it('mirrors a flipY image top to bottom', async () => {
    const store = new ElementStore();
    const image = createImage({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 }, src });
    store.add({ ...image, flipY: true });
    const svg = await exportSvg(store);
    expect(svg).toContain('transform="translate(60 45) scale(1 -1) translate(-60 -45)"');
  });

  it('keeps rotation outside the mirror', async () => {
    const store = new ElementStore();
    const image = createImage({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 }, src });
    store.add({ ...image, flipX: true, rotation: Math.PI / 2 });
    const svg = await exportSvg(store);
    expect(svg).toContain(`<g transform="rotate(90 60 45)"><image href="${src}"`);
    expect(svg).toContain(`${mirror} /></g>`);
  });

  it('writes a non-empty alt as an escaped title inside the image', async () => {
    const store = new ElementStore();
    const image = createImage({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 }, src });
    store.add({ ...image, alt: 'Barn & <silo>' });
    const svg = await exportSvg(store);
    expect(svg).toContain(
      `<image href="${src}" x="10" y="20" width="100" height="50"><title>Barn &amp; &lt;silo&gt;</title></image>`,
    );
  });

  it('writes an image with an empty alt exactly as one without alt', async () => {
    const plain = new ElementStore();
    const empty = new ElementStore();
    const image = createImage({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 }, src });
    plain.add(image);
    empty.add({ ...image, alt: '' });
    expect(await exportSvg(empty)).toBe(await exportSvg(plain));
  });

  it('keeps rotation and mirror on an image with alt', async () => {
    const store = new ElementStore();
    const image = createImage({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 }, src });
    store.add({ ...image, flipX: true, rotation: Math.PI / 2, alt: 'Barn' });
    const svg = await exportSvg(store);
    expect(svg).toContain(
      `<g transform="rotate(90 60 45)"><image href="${src}" x="10" y="20" width="100" height="50" ${mirror}><title>Barn</title></image></g>`,
    );
  });

  it('never mirrors an html element', async () => {
    const store = new ElementStore();
    const html = { ...htmlEl(), flipX: true };
    store.add(html);
    const source = document.createElement('canvas');
    const originalCreate = document.createElement.bind(document);
    const ctx = { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const node = originalCreate(tag);
      if (tag === 'canvas') {
        vi.spyOn(node as HTMLCanvasElement, 'getContext').mockReturnValue(ctx as never);
        vi.spyOn(node as HTMLCanvasElement, 'toDataURL').mockReturnValue(
          'data:image/png;base64,HTML',
        );
      }
      return node;
    });

    const svg = await exportSvg(store, { renderHtml: () => source });
    vi.restoreAllMocks();

    expect(svg).toContain('data:image/png;base64,HTML');
    expect(svg).not.toContain('scale(');
  });
});
