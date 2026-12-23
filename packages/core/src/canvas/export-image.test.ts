// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { computeBounds, exportImage, loadImages, fitExportScale } from './export-image';
import { getElementRect } from '../elements/element-rect';
import type { ExportImageOptions } from './export-image';
import {
  createStroke,
  createNote,
  createArrow,
  createImage,
  createText,
  createShape,
  createHtmlElement,
} from '../elements/element-factory';
import { ElementStore } from '../elements/element-store';
import { LayerManager } from '../layers/layer-manager';
import { parseState } from '../core/state-serializer';
import type { CanvasState } from '../core/state-serializer';
import { findItxtChunk } from './png-chunks';
import { createFrame } from '../elements/frame-element';
import { HtmlPainterRegistry, HtmlPainterMissingError } from './html-painter-registry';
import type {
  CanvasElement,
  ElementRenderContext,
  ExtensionElementEnvelope,
  HtmlElement,
} from '../elements/types';
import { ElementRegistry } from '../elements/element-registry';
import { createRenderHooks } from './render-hooks';
import { createBoundText } from '../elements/bound-text';

function extensionFixture(): {
  element: ExtensionElementEnvelope;
  registry: ElementRegistry;
} {
  const element: ExtensionElementEnvelope = {
    id: 'extension-1',
    type: 'extension',
    extensionType: 'test:bounded',
    position: { x: 20, y: 30 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
  };
  const registry = new ElementRegistry();
  registry.register<ExtensionElementEnvelope>({
    type: 'test:bounded',
    legacyTypes: [],
    decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
    validateData: () => true,
    unwrap: (el) => el,
    wrap: (el) => el,
    bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 40, h: 50 }),
  });
  return { element, registry };
}

describe('getElementRect', () => {
  it('PNG export bounds cover the conservative authored region and local route', () => {
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 200, y: 100 },
      routing: 'elbow',
      fixedSegments: [{ axis: 'x', value: 80 }],
      width: 2,
    });

    expect(getElementRect(arrow)).toEqual({ x: -271, y: -271, w: 742, h: 642 });
  });

  it('returns bounds for a note', () => {
    const note = createNote({ position: { x: 10, y: 20 }, size: { w: 200, h: 100 } });
    const rect = getElementRect(note);
    expect(rect).toEqual({ x: 10, y: 20, w: 200, h: 100 });
  });

  it('returns bounds for a shape', () => {
    const shape = createShape({ position: { x: 5, y: 5 }, size: { w: 50, h: 50 } });
    const rect = getElementRect(shape);
    expect(rect).toEqual({ x: 5, y: 5, w: 50, h: 50 });
  });

  it('expands bounds to rotated AABB for a rotated note', () => {
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
    note.rotation = Math.PI / 4;
    const rect = getElementRect(note);
    expect(rect).not.toBeNull();
    if (rect) {
      const diag = 100 * Math.SQRT2;
      expect(rect.w).toBeCloseTo(diag, 5);
      expect(rect.h).toBeCloseTo(diag, 5);
      expect(rect.x).toBeCloseTo(50 - diag / 2, 5);
      expect(rect.y).toBeCloseTo(50 - diag / 2, 5);
    }
  });

  it('expands bounds to rotated AABB for a rotated stroke', () => {
    const stroke = createStroke({
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 100, y: 0, pressure: 0.5 },
      ],
      position: { x: 0, y: 0 },
      width: 0,
    });
    stroke.rotation = Math.PI / 2;
    const rect = getElementRect(stroke);
    expect(rect).not.toBeNull();
    if (rect) {
      expect(rect.h).toBeCloseTo(100, 5);
      expect(rect.w).toBeCloseTo(0, 5);
    }
  });

  it('returns bounds for a text element', () => {
    const text = createText({ position: { x: 0, y: 0 }, size: { w: 200, h: 28 } });
    const rect = getElementRect(text);
    expect(rect).toEqual({ x: 0, y: 0, w: 200, h: 28 });
  });

  it('returns bounds for an image', () => {
    const img = createImage({ position: { x: 50, y: 50 }, size: { w: 300, h: 200 }, src: '' });
    const rect = getElementRect(img);
    expect(rect).toEqual({ x: 50, y: 50, w: 300, h: 200 });
  });

  it('returns bounds for a stroke', () => {
    const stroke = createStroke({
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 100, y: 50, pressure: 0.5 },
      ],
      position: { x: 10, y: 10 },
      width: 4,
    });
    const rect = getElementRect(stroke);
    expect(rect).toEqual({ x: 8, y: 8, w: 104, h: 54 });
  });

  it('returns bounds for a straight arrow with padding', () => {
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 0 },
      width: 2,
    });
    const rect = getElementRect(arrow);
    expect(rect).not.toBeNull();
    if (rect) {
      expect(rect.x).toBeLessThan(0);
      expect(rect.w).toBeGreaterThan(100);
    }
  });

  it('returns null for extension elements without a registered bounds adapter', () => {
    const { element } = extensionFixture();
    expect(getElementRect(element)).toBeNull();
  });

  it('returns null for stroke with no points', () => {
    const stroke = createStroke({ points: [] as never[] });
    expect(getElementRect(stroke)).toBeNull();
  });

  it('uses the supplied registry for extension bounds', () => {
    const { element, registry } = extensionFixture();
    expect(getElementRect(element, registry)).toEqual({ x: 20, y: 30, w: 40, h: 50 });
  });
});

describe('computeBounds', () => {
  it('computes bounding box of multiple elements with padding', () => {
    const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
    const shape = createShape({ position: { x: 400, y: 50 }, size: { w: 100, h: 80 } });
    const bounds = computeBounds([note, shape], 10);
    expect(bounds).toEqual({ x: 90, y: 40, w: 420, h: 170 });
  });

  it('returns null for empty element list', () => {
    expect(computeBounds([], 10)).toBeNull();
  });

  it('returns null when all elements are unbounded extensions', () => {
    const { element } = extensionFixture();
    expect(computeBounds([element], 10)).toBeNull();
  });

  it('ignores unbounded extension elements in bounds calculation', () => {
    const note = createNote({ position: { x: 50, y: 50 }, size: { w: 100, h: 100 } });
    const { element } = extensionFixture();
    const bounds = computeBounds([note, element], 0);
    expect(bounds).toEqual({ x: 50, y: 50, w: 100, h: 100 });
  });

  it('computes non-empty bounds for an extension-only export', () => {
    const { element, registry } = extensionFixture();
    expect(computeBounds([element], 5, registry)).toEqual({ x: 15, y: 25, w: 50, h: 60 });
  });
});

describe('fitExportScale', () => {
  it('returns the requested scale when the output fits', () => {
    expect(fitExportScale({ w: 100, h: 50 }, 2, {})).toBe(2);
  });

  it('clamps to the dimension cap and never upscales', () => {
    const s = fitExportScale({ w: 1000, h: 500 }, 4, { maxDimension: 2000 });
    expect(s).toBeLessThanOrEqual(2);
    expect(Math.ceil(1000 * s)).toBeLessThanOrEqual(2000);
    expect(s).toBeGreaterThan(1.9);
  });

  it('clamps to the pixel cap', () => {
    const s = fitExportScale({ w: 1000, h: 1000 }, 4, { maxPixels: 1_000_000 });
    expect(Math.ceil(1000 * s) * Math.ceil(1000 * s)).toBeLessThanOrEqual(1_000_000);
  });

  it('handles an analytical candidate that only violates a cap after ceil rounding', () => {
    // sqrt(10/9) ≈ 1.054 → ceil(3 × 1.054) = 4 → 4 × 4 = 16 > 10.
    // The largest fitting scale is 1 (3 × 3 = 9 ≤ 10).
    const s = fitExportScale({ w: 3, h: 3 }, 4, { maxPixels: 10 });
    expect(Math.ceil(3 * s) * Math.ceil(3 * s)).toBeLessThanOrEqual(10);
    expect(s).toBeGreaterThan(0.99);
    expect(s).toBeLessThanOrEqual(1);
  });

  it('fits astronomically large bounds instead of collapsing to zero', () => {
    // 1e200 × 1e200 overflows to Infinity — the pixel candidate must be
    // computed without forming the area product.
    const s = fitExportScale({ w: 1e200, h: 1e200 }, 2, {});
    expect(s).toBeGreaterThan(0);
    const dim = Math.ceil(1e200 * s);
    // For square bounds under the default caps the PIXEL cap binds (8192²),
    // not the dimension cap — assert near-optimality against the binding cap.
    expect(dim).toBeLessThanOrEqual(16_384);
    expect(dim * dim).toBeLessThanOrEqual(67_108_864);
    expect(dim * dim).toBeGreaterThan(67_108_864 * 0.98);
  });
});

describe('loadImages', () => {
  it('loads the exact source URL without rewriting it', async () => {
    const originalImage = globalThis.Image;
    let requestedSrc = '';
    globalThis.Image = class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      set src(value: string) {
        requestedSrc = value;
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    try {
      const image = createImage({
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        src: 'https://assets.example/map.png?token=signed',
      });
      await loadImages([image]);
      expect(requestedSrc).toBe(image.src);
    } finally {
      globalThis.Image = originalImage;
    }
  });

  it('reports a load failure with element context', async () => {
    const originalImage = globalThis.Image;
    const cause = new Event('error');
    globalThis.Image = class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.(cause));
      }
    } as unknown as typeof Image;

    try {
      const onAssetError = vi.fn();
      const image = createImage({
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        src: 'https://assets.example/missing.png',
      });
      const result = await loadImages([image], { onAssetError });
      expect(result.size).toBe(0);
      expect(onAssetError).toHaveBeenCalledWith({
        elementId: image.id,
        src: image.src,
        reason: 'load',
        cause,
      });
    } finally {
      globalThis.Image = originalImage;
    }
  });

  it('times out an image that never settles', async () => {
    vi.useFakeTimers();
    const originalImage = globalThis.Image;
    globalThis.Image = class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      set src(_value: string) {
        void _value;
      }
    } as unknown as typeof Image;

    try {
      const onAssetError = vi.fn();
      const image = createImage({
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        src: 'https://assets.example/hung.png',
      });
      const loading = loadImages([image], { imageTimeoutMs: 25, onAssetError });
      await vi.advanceTimersByTimeAsync(25);
      await expect(loading).resolves.toEqual(new Map());
      expect(onAssetError).toHaveBeenCalledWith({
        elementId: image.id,
        src: image.src,
        reason: 'timeout',
      });
    } finally {
      globalThis.Image = originalImage;
      vi.useRealTimers();
    }
  });
});

describe('getElementRect — html element', () => {
  it('returns bounds for an html element with size', () => {
    const html = {
      id: 'html-1',
      type: 'html' as const,
      position: { x: 10, y: 20 },
      size: { w: 300, h: 200 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
    };
    const rect = getElementRect(html);
    expect(rect).toEqual({ x: 10, y: 20, w: 300, h: 200 });
  });
});

describe('exportImage', () => {
  it('reports cors when only the plain probe loads', async () => {
    const originalImage = globalThis.Image;
    const images: MockImage[] = [];
    class MockImage {
      crossOrigin: string | null = null;
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      constructor() {
        images.push(this);
      }
      set src(_value: string) {
        void _value;
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;
    const context = mockCanvasCtx();
    const fills: string[] = [];
    (context.fillRect as ReturnType<typeof vi.fn>).mockImplementation(() =>
      fills.push(context.fillStyle as string),
    );
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as never);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback) => callback(new Blob(['image'])));
    const store = new ElementStore();
    const image = createImage({
      position: { x: 10, y: 20 },
      size: { w: 30, h: 40 },
      src: 'https://assets.example/cors.png',
    });
    store.add(image);
    const onAssetError = vi.fn();

    try {
      const exporting = exportImage(store, { scale: 1, onAssetError });
      const initial = images[0];
      if (!initial) throw new Error('Initial image missing');
      const initialError = initial.onerror;
      const initialCause = new Event('error');
      initialError?.(initialCause);
      const probe = images[1];
      if (!probe) throw new Error('Plain probe missing');
      const probeLoad = probe.onload;
      const probeError = probe.onerror;
      probeLoad?.();
      await exporting;

      const expected = { elementId: image.id, src: image.src, reason: 'cors' };
      expect(onAssetError).toHaveBeenCalledTimes(1);
      expect(onAssetError).toHaveBeenCalledWith({
        elementId: image.id,
        src: image.src,
        reason: 'cors',
      });
      initialError?.(new Event('error'));
      probeLoad?.();
      probeError?.(new Event('error'));
      expect(onAssetError).toHaveBeenCalledTimes(1);
      expect(onAssetError).toHaveBeenCalledWith(expected);
      expect(context.drawImage).not.toHaveBeenCalled();
      expect(context.fillRect).toHaveBeenCalledWith(10, 20, 30, 40);
      expect(fills).toContain('#eeeeee');
    } finally {
      globalThis.Image = originalImage;
      getContext.mockRestore();
      toBlob.mockRestore();
    }
  });

  it('reports load when both loads fail', async () => {
    const originalImage = globalThis.Image;
    const images: MockImage[] = [];
    class MockImage {
      crossOrigin: string | null = null;
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      constructor() {
        images.push(this);
      }
      set src(_value: string) {
        void _value;
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;
    const context = mockCanvasCtx();
    const fills: string[] = [];
    (context.fillRect as ReturnType<typeof vi.fn>).mockImplementation(() =>
      fills.push(context.fillStyle as string),
    );
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as never);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback) => callback(new Blob(['image'])));
    const store = new ElementStore();
    const image = createImage({
      position: { x: 10, y: 20 },
      size: { w: 30, h: 40 },
      src: 'https://assets.example/missing.png',
    });
    store.add(image);
    const onAssetError = vi.fn();

    try {
      const exporting = exportImage(store, { scale: 1, onAssetError });
      const initial = images[0];
      if (!initial) throw new Error('Initial image missing');
      const initialError = initial.onerror;
      const initialCause = new Event('error');
      initialError?.(initialCause);
      const probe = images[1];
      if (!probe) throw new Error('Plain probe missing');
      const probeLoad = probe.onload;
      const probeError = probe.onerror;
      probeError?.(new Event('error'));
      await exporting;

      const expected = { elementId: image.id, src: image.src, reason: 'load', cause: initialCause };
      expect(onAssetError).toHaveBeenCalledTimes(1);
      expect(onAssetError).toHaveBeenCalledWith(expected);
      initialError?.(new Event('error'));
      probeLoad?.();
      probeError?.(new Event('error'));
      expect(onAssetError).toHaveBeenCalledTimes(1);
      expect(onAssetError).toHaveBeenCalledWith(expected);
      expect(fills).toContain('#eeeeee');
    } finally {
      globalThis.Image = originalImage;
      getContext.mockRestore();
      toBlob.mockRestore();
    }
  });

  it('draws the placeholder on timeout', async () => {
    vi.useFakeTimers();
    const originalImage = globalThis.Image;
    const images: MockImage[] = [];
    class MockImage {
      crossOrigin: string | null = null;
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      constructor() {
        images.push(this);
      }
      set src(_value: string) {
        void _value;
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;
    const context = mockCanvasCtx();
    const fills: string[] = [];
    (context.fillRect as ReturnType<typeof vi.fn>).mockImplementation(() =>
      fills.push(context.fillStyle as string),
    );
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as never);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback) => callback(new Blob(['image'])));
    const store = new ElementStore();
    const image = createImage({
      position: { x: 10, y: 20 },
      size: { w: 30, h: 40 },
      src: 'https://assets.example/hung.png',
    });
    store.add(image);
    const onAssetError = vi.fn();

    try {
      const exporting = exportImage(store, { scale: 1, imageTimeoutMs: 20, onAssetError });
      const initial = images[0];
      if (!initial) throw new Error('Initial image missing');
      const initialLoad = initial.onload;
      const initialError = initial.onerror;
      initialError?.(new Event('error'));
      const probe = images[1];
      if (!probe) throw new Error('Plain probe missing');
      const probeLoad = probe.onload;
      const probeError = probe.onerror;
      await vi.advanceTimersByTimeAsync(20);
      await exporting;

      const expected = { elementId: image.id, src: image.src, reason: 'timeout' };
      expect(onAssetError).toHaveBeenCalledTimes(1);
      expect(onAssetError).toHaveBeenCalledWith({
        elementId: image.id,
        src: image.src,
        reason: 'timeout',
      });
      initialLoad?.();
      initialError?.(new Event('error'));
      probeLoad?.();
      probeError?.(new Event('error'));
      expect(onAssetError).toHaveBeenCalledTimes(1);
      expect(onAssetError).toHaveBeenCalledWith(expected);
      expect(fills).toContain('#eeeeee');
    } finally {
      globalThis.Image = originalImage;
      getContext.mockRestore();
      toBlob.mockRestore();
      vi.useRealTimers();
    }
  });

  it('warns once per src without onAssetError', async () => {
    const originalImage = globalThis.Image;
    globalThis.Image = class MockImage {
      crossOrigin: string | null = null;
      onload: (() => void) | null = null;
      onerror: ((cause: unknown) => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.(new Event('error')));
      }
    } as unknown as typeof Image;
    const context = mockCanvasCtx();
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as never);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback) => callback(new Blob(['image'])));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = new ElementStore();
    const src = 'https://assets.example/missing.png';
    store.add(createImage({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 }, src }));
    store.add(createImage({ position: { x: 30, y: 0 }, size: { w: 20, h: 20 }, src }));

    try {
      await exportImage(store, { scale: 1 });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(src));
    } finally {
      globalThis.Image = originalImage;
      getContext.mockRestore();
      toBlob.mockRestore();
      warn.mockRestore();
    }
  });

  it('uses an empty frame content crop and rejects a conflicting region before allocation', async () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 10, y: 20 }, size: { w: 80, h: 48 } });
    frame.id = 'frame';
    store.add(frame);
    const createSpy = vi.spyOn(document, 'createElement');

    await expect(
      exportImage(store, { frameId: frame.id, region: { x: 0, y: 0, w: 1, h: 1 } }),
    ).rejects.toThrow(/frameId.*region/);
    expect(createSpy).not.toHaveBeenCalled();
    await exportImage(store, { frameId: frame.id, scale: 1, padding: 3 });

    const canvas = createSpy.mock.results.find(
      (result) => result.type === 'return' && result.value instanceof HTMLCanvasElement,
    )?.value as HTMLCanvasElement | undefined;
    expect(canvas?.width).toBe(86);
    expect(canvas?.height).toBe(30);
    createSpy.mockRestore();
  });

  it('keeps exact frame bounds through layer/filter, padding, scale, and caps', async () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 10, y: 20 }, size: { w: 80, h: 48 } });
    frame.id = 'exact-frame';
    store.add(frame);
    const createSpy = vi.spyOn(document, 'createElement');

    await expect(
      exportImage(store, {
        frameId: frame.id,
        padding: 3,
        scale: 2,
        filter: () => false,
        maxDimension: 171,
      }),
    ).rejects.toThrow('maximum dimension');
    await exportImage(store, {
      frameId: frame.id,
      padding: 3,
      scale: 2,
      scaleMode: 'fit',
      filter: () => false,
      maxDimension: 171,
    });

    const canvas = createSpy.mock.results.find(
      (result) => result.type === 'return' && result.value instanceof HTMLCanvasElement,
    )?.value as HTMLCanvasElement | undefined;
    expect(canvas?.width).toBe(171);
    expect(canvas?.height).toBeLessThanOrEqual(171);
    createSpy.mockRestore();
  });

  it('runs empty-frame legacy and registered hooks in order and fails capabilities closed', async () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 80, h: 48 } });
    store.add(frame);
    const order: string[] = [];
    const hooks = createRenderHooks();
    hooks.imageExport.register(
      { afterElements: () => order.push('registered') },
      { satisfies: ['x'] },
    );

    const context = mockCanvasCtx();
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as never);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback) => callback(new Blob(['frame'])));

    try {
      await exportImage(store, {
        frameId: frame.id,
        padding: 2,
        scale: 2,
        afterElements: () => order.push('legacy'),
        renderHooks: hooks,
        requiredCapabilities: ['x'],
      });
      expect(order).toEqual(['legacy', 'registered']);
      await expect(
        exportImage(store, {
          frameId: frame.id,
          renderHooks: hooks,
          requiredCapabilities: ['missing'],
        }),
      ).rejects.toThrow('missing');
    } finally {
      getContext.mockRestore();
      toBlob.mockRestore();
    }
  });

  it.each([
    [{ scale: 0 }, 'scale'],
    [{ scale: Number.NaN }, 'scale'],
    [{ padding: -1 }, 'padding'],
    [{ imageTimeoutMs: 0 }, 'imageTimeoutMs'],
    [{ htmlTimeoutMs: 0 }, 'htmlTimeoutMs'],
  ])('rejects invalid options %o', async (options, optionName) => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }));
    await expect(exportImage(store, options)).rejects.toThrow(optionName);
  });

  it.each([
    [{ format: 'webp' as never }, 'format'],
    [{ quality: 0 }, 'quality'],
    [{ quality: 1.5 }, 'quality'],
    [{ quality: Number.NaN }, 'quality'],
  ])('rejects invalid encoding options %o', async (options, optionName) => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }));
    await expect(exportImage(store, options)).rejects.toThrow(optionName);
  });

  it('rejects an export exceeding the dimension limit before creating a canvas', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 101, h: 10 } }));
    const createSpy = vi.spyOn(document, 'createElement');

    await expect(exportImage(store, { scale: 1, maxDimension: 100 })).rejects.toThrow(
      'maximum dimension',
    );
    expect(createSpy).not.toHaveBeenCalled();
    createSpy.mockRestore();
  });

  it('rejects an export exceeding the pixel limit before creating a canvas', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 } }));
    const createSpy = vi.spyOn(document, 'createElement');

    await expect(exportImage(store, { scale: 1, maxPixels: 399 })).rejects.toThrow(
      'maximum of 399 pixels',
    );
    expect(createSpy).not.toHaveBeenCalled();
    createSpy.mockRestore();
  });

  it('returns null for empty store', async () => {
    const store = new ElementStore();
    const result = await exportImage(store);
    expect(result).toBeNull();
  });

  it('returns null when all elements are unbounded extensions', async () => {
    const store = new ElementStore();
    const { element } = extensionFixture();
    store.add(element);
    const result = await exportImage(store);
    expect(result).toBeNull();
  });

  it('returns null when filter excludes all elements', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 } }));
    const result = await exportImage(store, { filter: () => false });
    expect(result).toBeNull();
  });

  it('returns null in jsdom because getContext returns null', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }));
    const result = await exportImage(store);
    expect(result).toBeNull();
  });

  it('applies scale option to canvas dimensions', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }));

    const createSpy = vi.spyOn(document, 'createElement');
    await exportImage(store, { scale: 3, padding: 10 });

    const canvasCall = createSpy.mock.results.find(
      (r) => r.type === 'return' && r.value instanceof HTMLCanvasElement,
    );
    if (canvasCall && canvasCall.type === 'return') {
      const canvas = canvasCall.value as HTMLCanvasElement;
      expect(canvas.width).toBe(Math.ceil(120 * 3));
      expect(canvas.height).toBe(Math.ceil(70 * 3));
    }
    createSpy.mockRestore();
  });

  it('filters elements by layer visibility', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 }, layerId: 'hidden' }));
    store.add(
      createNote({ position: { x: 200, y: 200 }, size: { w: 100, h: 50 }, layerId: 'visible' }),
    );

    const mockLayerManager = {
      isLayerVisible: (id: string) => id === 'visible',
    };

    const result = await exportImage(store, {}, mockLayerManager as never);
    expect(result).toBeNull();
  });

  it('applies custom filter to elements', async () => {
    const store = new ElementStore();
    const note1 = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
    const note2 = createNote({ position: { x: 500, y: 500 }, size: { w: 100, h: 50 } });
    store.add(note1);
    store.add(note2);

    const bounds = computeBounds([note1], 0);
    expect(bounds).toEqual({ x: 0, y: 0, w: 100, h: 50 });

    const bothBounds = computeBounds([note1, note2], 0);
    expect(bothBounds).toEqual({ x: 0, y: 0, w: 600, h: 550 });
  });

  describe('exportImage — region option', () => {
    it.each([
      [{ x: 0, y: 0, w: 0, h: 10 }],
      [{ x: 0, y: 0, w: 10, h: -1 }],
      [{ x: Number.NaN, y: 0, w: 10, h: 10 }],
      [{ x: 0, y: Infinity, w: 10, h: 10 }],
    ])('rejects invalid region %o', async (region) => {
      const store = new ElementStore();
      store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }));
      await expect(exportImage(store, { region })).rejects.toThrow('region');
    });

    it('uses the region as canvas bounds instead of content bounds', async () => {
      const store = new ElementStore();
      store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 500, h: 500 } }));
      const createSpy = vi.spyOn(document, 'createElement');
      await exportImage(store, { scale: 1, region: { x: 10, y: 20, w: 100, h: 50 } });
      const canvasCall = createSpy.mock.results.find(
        (r) => r.type === 'return' && r.value instanceof HTMLCanvasElement,
      );
      expect(canvasCall).toBeDefined();
      if (canvasCall && canvasCall.type === 'return') {
        const canvas = canvasCall.value as HTMLCanvasElement;
        expect(canvas.width).toBe(100);
        expect(canvas.height).toBe(50);
      }
      createSpy.mockRestore();
    });

    it('applies padding around the region', async () => {
      const store = new ElementStore();
      store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }));
      const createSpy = vi.spyOn(document, 'createElement');
      await exportImage(store, { scale: 1, padding: 5, region: { x: 0, y: 0, w: 100, h: 50 } });
      const canvasCall = createSpy.mock.results.find(
        (r) => r.type === 'return' && r.value instanceof HTMLCanvasElement,
      );
      if (canvasCall && canvasCall.type === 'return') {
        const canvas = canvasCall.value as HTMLCanvasElement;
        expect(canvas.width).toBe(110);
        expect(canvas.height).toBe(60);
      }
      createSpy.mockRestore();
    });
  });

  describe('exportImage — scaleMode fit', () => {
    it('shrinks the canvas to the caps instead of throwing', async () => {
      const store = new ElementStore();
      store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 1000, h: 500 } }));
      const createSpy = vi.spyOn(document, 'createElement');
      await exportImage(store, { scale: 4, scaleMode: 'fit', maxDimension: 2000 });
      const canvasCall = createSpy.mock.results.find(
        (r) => r.type === 'return' && r.value instanceof HTMLCanvasElement,
      );
      expect(canvasCall).toBeDefined();
      if (canvasCall && canvasCall.type === 'return') {
        const canvas = canvasCall.value as HTMLCanvasElement;
        expect(canvas.width).toBeLessThanOrEqual(2000);
        expect(canvas.height).toBeLessThanOrEqual(1000);
        expect(canvas.width).toBeGreaterThan(1900);
      }
      createSpy.mockRestore();
    });

    it("keeps 'exact' mode throwing on oversized exports", async () => {
      const store = new ElementStore();
      store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 1000, h: 500 } }));
      await expect(
        exportImage(store, { scale: 4, scaleMode: 'exact', maxDimension: 2000 }),
      ).rejects.toThrow('maximum dimension');
    });

    it('rejects an unknown scaleMode', async () => {
      const store = new ElementStore();
      store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }));
      await expect(exportImage(store, { scaleMode: 'zoom' as never })).rejects.toThrow('scaleMode');
    });
  });
});

function mockCanvasCtx() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    globalAlpha: 1,
    fillText: vi.fn(),
    measureText: vi.fn().mockReturnValue({ width: 40 }),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    arcTo: vi.fn(),
    ellipse: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    drawImage: vi.fn(),
    setTransform: vi.fn(),
    setLineDash: vi.fn(),
    roundRect: vi.fn(),
    font: '',
    textBaseline: '',
    textAlign: '',
    lineCap: '',
    lineJoin: '',
  } as unknown as CanvasRenderingContext2D;
}

interface RecordedClip {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface RecordedCanvas {
  label: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function recordExportCanvases() {
  const originalCreate = document.createElement.bind(document);
  const canvases: RecordedCanvas[] = [];
  const draws: {
    source: CanvasImageSource;
    ctx: CanvasRenderingContext2D;
    context: string;
    clip: RecordedClip | null;
    globalAlpha: number;
  }[] = [];
  const states = new WeakMap<
    CanvasRenderingContext2D,
    {
      clip: RecordedClip | null;
      pending: RecordedClip | null;
      globalAlpha: number;
      stack: { clip: RecordedClip | null; pending: RecordedClip | null; globalAlpha: number }[];
    }
  >();
  const copy = (clip: RecordedClip | null): RecordedClip | null => (clip ? { ...clip } : null);
  const intersect = (a: RecordedClip | null, b: RecordedClip): RecordedClip | null => {
    if (!a) return copy(b);
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const maxX = Math.min(a.x + a.w, b.x + b.w);
    const maxY = Math.min(a.y + a.h, b.y + b.h);
    return maxX > x && maxY > y ? { x, y, w: maxX - x, h: maxY - y } : null;
  };
  const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const element = originalCreate(tag);
    if (tag !== 'canvas') return element;
    const ctx = mockCanvasCtx();
    const state: {
      clip: RecordedClip | null;
      pending: RecordedClip | null;
      globalAlpha: number;
      stack: { clip: RecordedClip | null; pending: RecordedClip | null; globalAlpha: number }[];
    } = { clip: null, pending: null, globalAlpha: 1, stack: [] };
    states.set(ctx, state);
    Object.defineProperty(ctx, 'globalAlpha', {
      configurable: true,
      get: () => state.globalAlpha,
      set: (value: number) => {
        state.globalAlpha = value;
      },
    });
    ctx.save = vi.fn(() =>
      state.stack.push({
        clip: copy(state.clip),
        pending: copy(state.pending),
        globalAlpha: state.globalAlpha,
      }),
    );
    ctx.restore = vi.fn(() => {
      const saved = state.stack.pop();
      if (!saved) return;
      state.clip = saved.clip;
      state.pending = saved.pending;
      state.globalAlpha = saved.globalAlpha;
    });
    ctx.rect = vi.fn((x: number, y: number, w: number, h: number) => {
      state.pending = { x, y, w, h };
    });
    ctx.clip = vi.fn(() => {
      if (state.pending) state.clip = intersect(state.clip, state.pending);
    });
    ctx.drawImage = vi.fn((source: CanvasImageSource) => {
      draws.push({
        source,
        ctx,
        context: canvases.length === 0 ? 'output' : `layer-${canvases.length}`,
        clip: copy(state.clip),
        globalAlpha: state.globalAlpha,
      });
    });
    vi.spyOn(element as HTMLCanvasElement, 'getContext').mockReturnValue(ctx as never);
    vi.spyOn(element as HTMLCanvasElement, 'toBlob').mockImplementation((callback) =>
      callback(new Blob(['fake'])),
    );
    canvases.push({
      label: canvases.length === 0 ? 'output' : `layer-${canvases.length}`,
      canvas: element as HTMLCanvasElement,
      ctx,
    });
    return element;
  });
  const snapshot = (ctx: CanvasRenderingContext2D) => {
    const state = states.get(ctx);
    const recorded = canvases.find((entry) => entry.ctx === ctx);
    if (!state || !recorded) throw new Error('unrecorded canvas context');
    return { context: recorded.label, clip: copy(state.clip), globalAlpha: state.globalAlpha };
  };
  const label = (ctx: CanvasRenderingContext2D, name: string): void => {
    const recorded = canvases.find((entry) => entry.ctx === ctx);
    if (!recorded) throw new Error('unrecorded canvas context');
    recorded.label = name;
    for (const draw of draws) {
      if (draw.ctx === ctx) draw.context = name;
    }
  };
  return { canvases, draws, createSpy, label, snapshot, restore: () => createSpy.mockRestore() };
}

describe('exportImage bound arrow labels', () => {
  it('paints the arrow pill before its bound text and still exports a legacy label', async () => {
    const recorder = recordExportCanvases();
    const store = new ElementStore();
    const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } });
    const text = { ...createBoundText(arrow, { text: 'bound' }), size: { w: 60, h: 20 } };
    store.add(arrow);
    store.add(text);

    await expect(exportImage(store, {})).resolves.toBeInstanceOf(Blob);
    const ctx = recorder.canvases[0]?.ctx;
    if (!ctx) throw new Error('Missing export canvas');
    expect(ctx.roundRect).toHaveBeenCalledTimes(1);
    expect(ctx.fillText).toHaveBeenCalledTimes(1);
    expect(vi.mocked(ctx.roundRect).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(ctx.fillText).mock.invocationCallOrder[0] ?? Infinity,
    );
    recorder.restore();

    const legacyRecorder = recordExportCanvases();
    const legacy = new ElementStore();
    legacy.add(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, label: 'legacy' }));
    await expect(exportImage(legacy, {})).resolves.toBeInstanceOf(Blob);
    const legacyCtx = legacyRecorder.canvases[0]?.ctx;
    if (!legacyCtx) throw new Error('Missing legacy export canvas');
    expect(legacyCtx.roundRect).toHaveBeenCalledWith(24, -11, 52, 22, 4);
    expect(legacyCtx.fillText).toHaveBeenCalledWith('legacy', 50, 0);
    legacyRecorder.restore();
  });
});

interface ClipData extends Record<string, unknown> {
  label: string;
  bounds: RecordedClip | null;
  clip: RecordedClip | null;
}

type ClipElement = ExtensionElementEnvelope & { data: ClipData };

function isRecordedClip(value: unknown): value is RecordedClip | null {
  return (
    value === null ||
    (isRecord(value) && ['x', 'y', 'w', 'h'].every((key) => typeof value[key] === 'number'))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isClipData(data: Record<string, unknown>): data is ClipData {
  return typeof data.label === 'string' && isRecordedClip(data.bounds) && isRecordedClip(data.clip);
}

function unwrapClip(element: ExtensionElementEnvelope): ClipElement {
  if (!isClipData(element.data)) throw new Error('invalid clip data');
  return { ...element, data: element.data };
}

function clipElement(
  label: string,
  bounds: RecordedClip | null,
  parentId?: string,
  clip: RecordedClip | null = { x: 10, y: 20, w: 40, h: 40 },
): ClipElement {
  return {
    id: label,
    type: 'extension',
    extensionType: 'test:recorded-clip',
    position: { x: bounds?.x ?? 0, y: bounds?.y ?? 0 },
    index: label,
    version: 1,
    locked: false,
    layerId: '',
    parentId,
    data: { label, bounds, clip },
  };
}

function clipRegistry(
  render: (ctx: CanvasRenderingContext2D, element: ClipElement) => void,
): ElementRegistry {
  const registry = new ElementRegistry();
  registry.register<ClipElement>({
    type: 'test:recorded-clip',
    legacyTypes: [],
    decodeLegacy: () => {
      throw new Error('no legacy');
    },
    validateData: isClipData,
    unwrap: unwrapClip,
    wrap: (element) => ({ ...element, data: { ...element.data } }),
    bounds: (element) => element.data.bounds,
    clipBounds: (element) => element.data.clip,
    render,
  });
  return registry;
}

function clipStore(registry: ElementRegistry, ...elements: CanvasElement[]): ElementStore {
  const store = new ElementStore(registry);
  for (const [index, element] of elements.entries()) store.add({ ...element, index: `a${index}` });
  return store;
}

const painterCallCounts = new WeakMap<HtmlPainterRegistry, number>();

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

function htmlElement(htmlType: string, overrides: Partial<HtmlElement> = {}): HtmlElement {
  return {
    id: `html-${htmlType}`,
    type: 'html',
    position: { x: 0, y: 0 },
    size: { w: 100, h: 100 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    htmlType,
    ...overrides,
  };
}

function storeWith(el: HtmlElement): ElementStore {
  const store = new ElementStore();
  store.add(el);
  return store;
}

/** A registry with an active, call-counted painter for `htmlType`. */
function registryWith(htmlType: string): HtmlPainterRegistry {
  const registry = new HtmlPainterRegistry();
  registry.expect([htmlType]);
  painterCallCounts.set(registry, 0);
  registry.register(htmlType, () => {
    painterCallCounts.set(registry, (painterCallCounts.get(registry) ?? 0) + 1);
  });
  return registry;
}

function painterCalls(registry: HtmlPainterRegistry): number {
  return painterCallCounts.get(registry) ?? 0;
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

describe('exportImage — rendering paths', () => {
  const origCreate = document.createElement.bind(document);
  let lastToBlobArgs: [string | undefined, unknown] | null = null;
  let lastCreateSpy: ReturnType<typeof vi.spyOn> | null = null;

  function mockGetContext() {
    lastToBlobArgs = null;
    lastCreateSpy = null;
    const ctx = mockCanvasCtx();
    lastCreateSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'canvas') {
        vi.spyOn(el as HTMLCanvasElement, 'getContext').mockReturnValue(ctx as never);
        vi.spyOn(el as HTMLCanvasElement, 'toBlob').mockImplementation(function (
          this: HTMLCanvasElement,
          cb: BlobCallback,
          type?: string,
          q?: unknown,
        ) {
          lastToBlobArgs = [type, q];
          cb(new Blob(['fake'], { type: type ?? 'image/png' }));
        });
      }
      return el;
    });
    return ctx;
  }

  it('uses dark export backgrounds, adapted ink, and preserves explicit and frame transparency', async () => {
    const ctx = mockGetContext();
    const fills: string[] = [];
    (ctx.fillRect as ReturnType<typeof vi.fn>).mockImplementation(() =>
      fills.push(ctx.fillStyle.toString()),
    );
    const store = new ElementStore();
    const stroke = createStroke({
      points: [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 20, y: 20, pressure: 0.5 },
      ],
      position: { x: 0, y: 0 },
      color: '#000000',
    });
    store.add(stroke);
    await exportImage(store, { theme: 'dark' });
    expect(fills[0]).toBe('#1e1f22');
    expect(ctx.strokeStyle).toBe('#ededed');
    fills.length = 0;
    await exportImage(store, { theme: { base: 'dark', tokens: { board: 'transparent' } } });
    expect(fills[0]).toBe('#1e1f22');
    fills.length = 0;
    await exportImage(store, { theme: 'dark', background: '#ffffff' });
    expect(fills[0]).toBe('#ffffff');
    fills.length = 0;
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 80, h: 48 } });
    frame.id = 'transparent-frame';
    store.add(frame);
    await exportImage(store, { theme: 'dark', frameId: frame.id });
    expect(fills).toEqual(['transparent']);
    fills.length = 0;
    await exportImage(store, { theme: { base: 'light', tokens: { board: '#fffbe6' } } });
    expect(fills[0]).toBe('#fffbe6');
    vi.restoreAllMocks();
  });

  it('uses a layer canvas only for dark multiply ink and passes dark extension contexts', async () => {
    const recorder = recordExportCanvases();
    const registry = new ElementRegistry();
    const ordinaryContexts: ElementRenderContext[] = [];
    const fullCanvasContexts: ElementRenderContext[] = [];
    const definition = {
      legacyTypes: [],
      decodeLegacy: () => {
        throw new Error('legacy');
      },
      validateData: () => true,
      unwrap: ({ data: _data, extensionType: _extensionType, ...base }: ExtensionElementEnvelope) =>
        base,
      wrap: ({ type: _type, ...base }: ExtensionElementEnvelope) => ({
        ...base,
        type: 'extension' as const,
        data: {},
      }),
      bounds: (element: ExtensionElementEnvelope) => ({
        x: element.position.x,
        y: element.position.y,
        w: 10,
        h: 10,
      }),
    };
    registry.register({
      type: 'test:theme-image',
      ...definition,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:theme-image',
        data: {},
      }),
      render: (_ctx, _element, _all, _bounds, context) => {
        if (!context) throw new Error('theme context missing');
        ordinaryContexts.push(context);
      },
    });
    registry.register({
      type: 'test:theme-image-full',
      ...definition,
      wrap: ({ type: _type, ...base }) => ({
        ...base,
        type: 'extension',
        extensionType: 'test:theme-image-full',
        data: {},
      }),
      fullCanvas: true,
      render: (_ctx, _element, _all, _bounds, context) => {
        if (!context) throw new Error('theme context missing');
        fullCanvasContexts.push(context);
      },
    });
    const store = new ElementStore(registry);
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
    store.add({
      id: 'extension',
      type: 'extension',
      extensionType: 'test:theme-image',
      position: { x: 30, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add({
      id: 'full-extension',
      type: 'extension',
      extensionType: 'test:theme-image-full',
      position: { x: 45, y: 0 },
      index: 'a1',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add({
      id: 'second-extension',
      type: 'extension',
      extensionType: 'test:theme-image',
      position: { x: 60, y: 0 },
      index: 'a2',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    store.add({
      id: 'second-full-extension',
      type: 'extension',
      extensionType: 'test:theme-image-full',
      position: { x: 75, y: 0 },
      index: 'a3',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    await exportImage(store, { theme: 'dark', elementRegistry: registry });
    expect(recorder.canvases).toHaveLength(2);
    expect(ordinaryContexts).toHaveLength(2);
    expect(ordinaryContexts[0]).toBe(ordinaryContexts[1]);
    expect(fullCanvasContexts).toHaveLength(2);
    expect(fullCanvasContexts[0]).toBe(fullCanvasContexts[1]);
    for (const context of [...ordinaryContexts, ...fullCanvasContexts]) {
      expect(Object.isFrozen(context)).toBe(true);
      expect(context.theme.base).toBe('dark');
    }
    recorder.restore();
    const lightRecorder = recordExportCanvases();
    ordinaryContexts.length = 0;
    fullCanvasContexts.length = 0;
    await exportImage(store, { theme: 'light', elementRegistry: registry });
    expect(lightRecorder.draws).toHaveLength(0);
    expect(ordinaryContexts).toHaveLength(2);
    expect(ordinaryContexts[0]).toBe(ordinaryContexts[1]);
    expect(fullCanvasContexts).toHaveLength(2);
    expect(fullCanvasContexts[0]).toBe(fullCanvasContexts[1]);
    for (const context of [...ordinaryContexts, ...fullCanvasContexts]) {
      expect(Object.isFrozen(context)).toBe(true);
      expect(context.theme.base).toBe('light');
    }
    lightRecorder.restore();
  });

  it('adapts dark note, text, bound text, and image placeholder colours independently', async () => {
    const ctx = mockGetContext();
    const textFills: { text: string; fill: string }[] = [];
    const rectFills: { x: number; y: number; w: number; h: number; fill: string }[] = [];
    const pathFills: string[] = [];
    const placeholderStrokes: { operation: string; stroke: string }[] = [];
    (ctx.fillText as ReturnType<typeof vi.fn>).mockImplementation((text: string) =>
      textFills.push({ text, fill: ctx.fillStyle.toString() }),
    );
    (ctx.fillRect as ReturnType<typeof vi.fn>).mockImplementation((x, y, w, h) =>
      rectFills.push({ x, y, w, h, fill: ctx.fillStyle.toString() }),
    );
    (ctx.fill as ReturnType<typeof vi.fn>).mockImplementation(() =>
      pathFills.push(ctx.fillStyle.toString()),
    );
    (ctx.strokeRect as ReturnType<typeof vi.fn>).mockImplementation(() =>
      placeholderStrokes.push({ operation: 'rect', stroke: ctx.strokeStyle.toString() }),
    );
    (ctx.stroke as ReturnType<typeof vi.fn>).mockImplementation(() =>
      placeholderStrokes.push({ operation: 'glyph', stroke: ctx.strokeStyle.toString() }),
    );
    const store = new ElementStore();
    const shape = createShape({
      position: { x: 0, y: 0 },
      size: { w: 80, h: 40 },
      fillColor: '#1e88e5',
    });
    store.add(shape);
    store.add({
      ...createBoundText(shape, { text: 'bound', color: '#ffffff' }),
      position: { x: 4, y: 4 },
      size: { w: 72, h: 24 },
    });
    store.add(createNote({ position: { x: 0, y: 50 }, size: { w: 80, h: 40 }, text: 'note' }));
    store.add(createText({ position: { x: 0, y: 100 }, text: 'text', color: '#1a1a1a' }));
    store.add(createImage({ position: { x: 0, y: 140 }, size: { w: 20, h: 20 }, src: '' }));
    await exportImage(store, { theme: 'dark', imageTimeoutMs: 1 });
    expect(pathFills).toContain('#5c540d');
    expect(textFills).toContainEqual({ text: 'note', fill: '#ededed' });
    expect(textFills).toContainEqual({ text: 'text', fill: '#d7d7d7' });
    expect(textFills).toContainEqual({ text: 'bound', fill: '#0d0d0d' });
    expect(rectFills).toContainEqual({ x: 0, y: 140, w: 20, h: 20, fill: '#2a2b30' });
    expect(placeholderStrokes).toContainEqual({ operation: 'rect', stroke: '#4b4b4b' });
    expect(placeholderStrokes).toContainEqual({ operation: 'glyph', stroke: '#9aa0a6' });
    vi.restoreAllMocks();
  });

  it.each([
    ['horizontal', { x: 40, y: 80 }, { x: 160, y: 80 }],
    ['vertical', { x: 100, y: 40 }, { x: 100, y: 140 }],
  ])('paints a %s line shape inside a frame', async (_axis, from, to) => {
    const ctx = mockGetContext();
    const strokedStyles: unknown[] = [];
    vi.mocked(ctx.stroke).mockImplementation(() => strokedStyles.push(ctx.strokeStyle));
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

    await exportImage(store);
    expect(strokedStyles).toContain('#123456');
    vi.restoreAllMocks();
  });

  it('skips a flat stroke in a frame that lies wholly outside the frame clip', async () => {
    const ctx = mockGetContext();
    const strokedStyles: unknown[] = [];
    vi.mocked(ctx.stroke).mockImplementation(() => strokedStyles.push(ctx.strokeStyle));
    vi.mocked(ctx.fill).mockImplementation(() => strokedStyles.push(ctx.fillStyle));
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

    await exportImage(store);
    expect(strokedStyles).not.toContain('#123456');
    vi.restoreAllMocks();
  });

  it('renders notes via note-canvas-renderer', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 }, text: 'Hello' }));

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.fill).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('composites a translucent layer as one group', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(
      createShape({
        layerId: 'faded',
        position: { x: 0, y: 0 },
        size: { w: 50, h: 50 },
      }),
    );
    const layerManager = {
      isLayerVisible: () => true,
      getLayer: () => ({ opacity: 0.25 }),
    };

    const blob = await exportImage(store, {}, layerManager as never);

    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.globalAlpha).toBe(0.25);
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0);
    vi.restoreAllMocks();
  });

  it('renders text elements with correct positioning', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createText({ position: { x: 10, y: 20 }, text: 'Hello\nWorld' }));

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.fillText).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('renders rich text and never draws literal HTML tags', async () => {
    // Text now renders via the shared run renderer (same as notes): bold/italic runs,
    // word-wrapped left alignment. The literal markup must never reach fillText.
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(
      createText({
        position: { x: 10, y: 20 },
        size: { w: 200, h: 28 },
        text: 'Line 1<b>bold</b>',
      }),
    );

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);

    const calls = (ctx.fillText as ReturnType<typeof vi.fn>).mock.calls;
    const drawn = calls.map((c) => c[0] as string);
    expect(drawn).toContain('bold');
    for (const word of drawn) {
      expect(word).not.toContain('<b>');
      expect(word).not.toContain('</b>');
    }
    vi.restoreAllMocks();
  });

  it('skips text rendering when text is empty', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createText({ position: { x: 0, y: 0 }, text: '' }));

    await exportImage(store);
    expect(ctx.fillText).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('renders strokes via element renderer', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(
      createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 50, y: 50, pressure: 0.5 },
        ],
      }),
    );

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.bezierCurveTo).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('renders arrows via element renderer', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 100 } }));

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.moveTo).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('applies a dash pattern for a dashed arrow', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 100 }, strokeStyle: 'dashed' }));

    await exportImage(store);
    expect(ctx.setLineDash).toHaveBeenCalledWith([8, 4]);
    vi.restoreAllMocks();
  });

  it('renders shapes via element renderer', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(
      createShape({
        position: { x: 10, y: 10 },
        size: { w: 80, h: 60 },
        fillColor: '#ff0000',
      }),
    );

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.fillRect).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('renders html elements through the application hook', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    const html = {
      id: 'html-1',
      type: 'html',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      htmlType: 'chart',
    } as const;
    store.add(html);

    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }));
    const source = document.createElement('canvas');

    const blob = await exportImage(store, { renderHtml: () => source });
    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.drawImage).toHaveBeenCalledWith(source, 0, 0, 100, 100);
    vi.restoreAllMocks();
  });

  it('reports html elements omitted without an application hook', async () => {
    mockGetContext();
    const store = new ElementStore();
    const html = {
      id: 'html-unsupported',
      type: 'html',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      htmlType: 'chart',
    } as const;
    store.add(html);
    const onHtmlError = vi.fn();

    await exportImage(store, { onHtmlError });

    expect(onHtmlError).toHaveBeenCalledWith({
      elementId: html.id,
      htmlType: 'chart',
      reason: 'unsupported',
    });
    vi.restoreAllMocks();
  });

  it('uses default options when none provided', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }));

    await exportImage(store);
    expect(ctx.scale).toHaveBeenCalledWith(2, 2);
    vi.restoreAllMocks();
  });

  it('uses custom background color', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(
      createShape({
        position: { x: 10, y: 10 },
        size: { w: 50, h: 50 },
        fillColor: 'none',
        strokeWidth: 0,
      }),
    );

    await exportImage(store, { background: '#000000' });
    expect(ctx.fillRect).toHaveBeenCalled();
    const firstFillRectCall = (ctx.fillRect as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(firstFillRectCall).toBeDefined();
    vi.restoreAllMocks();
  });

  it('handles image elements in export via onerror fallback', async () => {
    mockGetContext();
    const store = new ElementStore();
    const img = createImage({
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
      src: 'data:image/png;base64,iVBORw0KGgo=',
    });
    store.add(img);

    const OrigImage = globalThis.Image;
    globalThis.Image = class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        setTimeout(() => {
          if (this.onerror) this.onerror();
        }, 0);
      }
    } as unknown as typeof Image;

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);
    globalThis.Image = OrigImage;
    vi.restoreAllMocks();
  });

  it('renders loaded images in export via onload', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    const img = createImage({
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
      src: 'data:image/png;base64,abc',
    });
    store.add(img);

    const OrigImage = globalThis.Image;
    globalThis.Image = class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      width = 100;
      height = 100;
      complete = true;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        setTimeout(() => {
          if (this.onload) this.onload();
        }, 0);
      }
    } as unknown as typeof Image;

    const blob = await exportImage(store);
    expect(blob).toBeInstanceOf(Blob);
    expect(ctx.drawImage).toHaveBeenCalled();
    globalThis.Image = OrigImage;
    vi.restoreAllMocks();
  });

  it('mirrors a flipX image about its centre before drawing it', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    const img = createImage({
      position: { x: 10, y: 20 },
      size: { w: 100, h: 50 },
      src: 'data:image/png;base64,abc',
    });
    store.add({ ...img, flipX: true });

    const OrigImage = globalThis.Image;
    globalThis.Image = class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      complete = true;
      set src(_val: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    } as unknown as typeof Image;

    try {
      await exportImage(store, { scale: 2 });
      const order = (fn: unknown, ...args: unknown[]) => {
        const mock = vi.mocked(fn as (...a: unknown[]) => unknown).mock;
        const at = mock.calls.findIndex((call) => JSON.stringify(call) === JSON.stringify(args));
        return mock.invocationCallOrder[at] ?? -1;
      };
      const translate = order(ctx.translate, 60, 45);
      const mirror = order(ctx.scale, -1, 1);
      const back = order(ctx.translate, -60, -45);
      const draws = vi.mocked(ctx.drawImage).mock;
      const drawAt = draws.calls.findIndex((call) => call[1] === 10 && call[2] === 20);
      const draw = draws.invocationCallOrder[drawAt] ?? -1;
      expect(translate).toBeGreaterThan(0);
      expect([translate < mirror, mirror < back, back < draw]).toEqual([true, true, true]);
    } finally {
      globalThis.Image = OrigImage;
      vi.restoreAllMocks();
    }
  });

  it('produces a background-only image for a region with no elements', async () => {
    mockGetContext();
    const store = new ElementStore();
    const blob = await exportImage(store, { region: { x: 0, y: 0, w: 50, h: 50 } });
    expect(blob).toBeInstanceOf(Blob);
    vi.restoreAllMocks();
  });

  it('still applies filter and layer visibility under a region', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 }, layerId: 'hidden' }));
    store.add(createNote({ position: { x: 30, y: 0 }, size: { w: 20, h: 20 }, text: 'kept' }));
    const mockLayerManager = { isLayerVisible: (id: string) => id !== 'hidden' };
    const blob = await exportImage(
      store,
      { region: { x: 0, y: 0, w: 100, h: 100 }, filter: (el) => el.type === 'note' },
      mockLayerManager as never,
    );
    expect(blob).toBeInstanceOf(Blob);
    // Exactly one note rendered: the hidden-layer note is excluded even though
    // it intersects the region. renderNoteOnCanvas uses roundRect+fill once per note.
    expect((ctx.fill as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    vi.restoreAllMocks();
  });

  it('encodes jpeg with quality when requested', async () => {
    mockGetContext();
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 } }));
    const blob = await exportImage(store, { format: 'jpeg', quality: 0.8 });
    expect(blob?.type).toBe('image/jpeg');
    expect(lastToBlobArgs).toEqual(['image/jpeg', 0.8]);
    vi.restoreAllMocks();
  });

  it('composes region, filter, fit scale, and jpeg encoding in one export', async () => {
    const ctx = mockGetContext();
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 500, h: 500 }, text: 'kept' }));
    const excluded = createNote({ position: { x: 600, y: 0 }, size: { w: 40, h: 40 } });
    store.add(excluded);

    const blob = await exportImage(store, {
      // Offset from the kept note's {0,0,500,500} content bounds so a
      // silently ignored region (content-bounds fallback → 1000×1000 canvas)
      // fails the height assertion below.
      region: { x: 100, y: 50, w: 400, h: 300 },
      filter: (el) => el.id !== excluded.id,
      scale: 4,
      scaleMode: 'fit',
      maxDimension: 1000,
      format: 'jpeg',
      quality: 0.85,
    });

    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe('image/jpeg');
    expect(lastToBlobArgs).toEqual(['image/jpeg', 0.85]);
    // fit clamps 4x on a 400-wide region to the 1000px dimension cap (2.5x)
    const canvasCall = lastCreateSpy?.mock.results.find(
      (r: { type: string; value: unknown }) =>
        r.type === 'return' && r.value instanceof HTMLCanvasElement,
    );
    expect(canvasCall).toBeDefined();
    if (canvasCall && canvasCall.type === 'return') {
      const canvas = canvasCall.value as HTMLCanvasElement;
      expect(canvas.width).toBeLessThanOrEqual(1000);
      expect(canvas.width).toBeGreaterThan(990);
      expect(canvas.height).toBe(750);
    }
    // exactly one note rendered: the filtered-out note never draws
    expect((ctx.fill as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    vi.restoreAllMocks();
  });

  it('defaults to png encoding', async () => {
    mockGetContext();
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 } }));
    const blob = await exportImage(store, {});
    expect(blob?.type).toBe('image/png');
    expect(lastToBlobArgs).toEqual(['image/png', undefined]);
    vi.restoreAllMocks();
  });

  describe('exportImage — required render capabilities', () => {
    function shapeStore(): ElementStore {
      const store = new ElementStore();
      store.add(createShape({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
      return store;
    }

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it.each([
      ['a store with content', shapeStore()],
      ['an empty store', new ElementStore()],
    ])('rejects a missing required capability without render hooks for %s', async (_, store) => {
      mockGetContext();
      await expect(exportImage(store, { requiredCapabilities: ['x', 'y'] })).rejects.toThrow(
        'Required render capabilities are missing on imageExport: x, y',
      );
    });

    it('rejects a requirement stored on the registry, as a viewport export inherits it', async () => {
      mockGetContext();
      const renderHooks = createRenderHooks();
      renderHooks.imageExport.setRequiredCapabilities(['x']);

      await expect(exportImage(shapeStore(), { renderHooks })).rejects.toThrow(
        'Required render capabilities are missing on imageExport: x',
      );
    });

    it('resolves when a registered, enabled hook satisfies the requirement', async () => {
      mockGetContext();
      const renderHooks = createRenderHooks();
      const afterElements = vi.fn();
      renderHooks.imageExport.register({ afterElements }, { satisfies: ['x'] });

      const blob = await exportImage(shapeStore(), { renderHooks, requiredCapabilities: ['x'] });

      expect(blob).toBeInstanceOf(Blob);
      expect(afterElements).toHaveBeenCalledTimes(1);
    });

    it('reports a throwing optional hook and still resolves', async () => {
      const reportSpy = vi.fn();
      vi.stubGlobal('reportError', reportSpy);
      mockGetContext();
      const renderHooks = createRenderHooks();
      const later = vi.fn();
      renderHooks.imageExport.register({
        afterElements: () => {
          throw new Error('decor failed');
        },
      });
      renderHooks.imageExport.register({ afterElements: later });

      const blob = await exportImage(shapeStore(), { renderHooks });

      expect(blob).toBeInstanceOf(Blob);
      expect(later).toHaveBeenCalledTimes(1);
      expect(reportSpy).toHaveBeenCalledWith(new Error('decor failed'));
    });

    it('rejects when the hook satisfying a required capability throws', async () => {
      vi.stubGlobal('reportError', vi.fn());
      mockGetContext();
      const renderHooks = createRenderHooks();
      renderHooks.imageExport.register(
        {
          afterElements: () => {
            throw new Error('fog failed');
          },
        },
        { satisfies: ['x'] },
      );

      await expect(
        exportImage(shapeStore(), { renderHooks, requiredCapabilities: ['x'] }),
      ).rejects.toThrow('Required render capabilities are missing on imageExport: x');
    });
  });

  describe('exportImage canvas-routed html', () => {
    it('paints a marker through the registry', async () => {
      mockGetContext();
      const registry = registryWith('rk-marker');
      const blob = await exportImage(storeWith(markerElement()), {
        htmlPainters: registry,
        expectedCanvasTypes: new Set(['rk-marker']),
      });
      expect(blob).not.toBeNull();
      expect(painterCalls(registry)).toBe(1);
      vi.restoreAllMocks();
    });

    it('does NOT ask renderHtml for canvas-routed elements', async () => {
      mockGetContext();
      const renderHtml = vi.fn();
      await exportImage(storeWith(markerElement()), {
        htmlPainters: registryWith('rk-marker'),
        renderHtml,
      });
      expect(renderHtml).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('throws HtmlPainterMissingError under strictMissingCanvasHtml', async () => {
      mockGetContext();
      await expect(
        exportImage(storeWith(markerElement()), {
          expectedCanvasTypes: new Set(['rk-marker']),
          strictMissingCanvasHtml: true,
        }),
      ).rejects.toBeInstanceOf(HtmlPainterMissingError);
      vi.restoreAllMocks();
    });

    it('reports missing-painter without throwing when strict is off', async () => {
      mockGetContext();
      const onHtmlError = vi.fn();
      await exportImage(storeWith(markerElement()), {
        expectedCanvasTypes: new Set(['rk-marker']),
        onHtmlError,
      });
      expect(onHtmlError).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'missing-painter' }),
      );
      vi.restoreAllMocks();
    });

    it('reports missing-painter for a painter unregistered during the html await', async () => {
      // Routing is resolved BEFORE `await renderHtmlElements(...)`, the painter is looked
      // up after. Unregistering inside that window used to drop the element with no
      // diagnostic at all — the only silent failure in either exporter.
      mockGetContext();
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      const unregister = registry.register('rk-marker', () => {});
      const store = new ElementStore();
      store.add(htmlElement('legacy-embed')); // DOM-routed: gives renderHtml a reason to run
      store.add(markerElement());
      const onHtmlError = vi.fn();

      const blob = await exportImage(store, {
        htmlPainters: registry,
        onHtmlError,
        // Runs inside the awaited window, after routing was decided.
        renderHtml: () => {
          unregister();
          return null;
        },
      });

      expect(blob).not.toBeNull();
      expect(onHtmlError).toHaveBeenCalledWith(
        expect.objectContaining({ elementId: 'marker-1', reason: 'missing-painter' }),
      );
      vi.restoreAllMocks();
    });

    it('keeps DOM-backed html non-fatal under strictMissingCanvasHtml', async () => {
      // Discriminating in both halves: the existing 'unsupported' diagnostic MUST still
      // fire (no renderHtml supplied), and strict mode must NOT escalate it to a throw.
      mockGetContext();
      const onHtmlError = vi.fn();
      const blob = await exportImage(storeWith(htmlElement('legacy-embed')), {
        strictMissingCanvasHtml: true,
        onHtmlError,
      });
      expect(blob).not.toBeNull();
      expect(onHtmlError).toHaveBeenCalledWith(expect.objectContaining({ reason: 'unsupported' }));
      vi.restoreAllMocks();
    });

    it('applies layer opacity once for a canvas-routed marker', async () => {
      mockGetContext();
      // Poison value: if the painter is never invoked (e.g. the marker is silently
      // dropped instead of routed to canvas), this stays -1 and the assertion fails —
      // it must not be able to pass just because nothing ran.
      let observed = -1;
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      registry.register('rk-marker', ({ ctx }) => {
        observed = ctx.globalAlpha;
      });
      await exportImage(
        storeWith(markerElement()),
        { htmlPainters: registry },
        layersWithOpacity(0.5) as never,
      );
      expect(observed).toBe(1);
      vi.restoreAllMocks();
    });

    it('rotates a canvas-routed marker exactly once', async () => {
      // paintHtmlElement rotates internally (applyRotation defaults to true), so the html
      // branch must NOT also wrap canvas-routed elements in withRotation(...). Double
      // rotation still produces a non-null blob, so counting the calls is the only
      // discriminating assertion.
      const ctx = mockGetContext();
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      registry.register('rk-marker', () => {});
      await exportImage(storeWith(markerElement({ rotation: Math.PI / 2 })), {
        htmlPainters: registry,
      });
      const rotateCalls = (ctx.rotate as ReturnType<typeof vi.fn>).mock.calls;
      expect(rotateCalls).toEqual([[Math.PI / 2]]);
      vi.restoreAllMocks();
    });

    // Supplementary to the brief's Step 1 list: Step 3 also requires forwarding
    // paintHtmlElement's own diagnostics (degenerate-size, painter-threw) into
    // onHtmlError with matching reasons — verify the wiring, not just the routing.
    it('forwards a painter-threw diagnostic to onHtmlError with the cause', async () => {
      mockGetContext();
      const boom = new Error('boom');
      const registry = new HtmlPainterRegistry();
      registry.expect(['rk-marker']);
      registry.register('rk-marker', () => {
        throw boom;
      });
      const onHtmlError = vi.fn();
      const blob = await exportImage(storeWith(markerElement()), {
        htmlPainters: registry,
        onHtmlError,
      });
      expect(blob).not.toBeNull();
      expect(onHtmlError).toHaveBeenCalledWith({
        elementId: 'marker-1',
        htmlType: 'rk-marker',
        reason: 'painter-threw',
        cause: boom,
      });
      vi.restoreAllMocks();
    });

    it('forwards a degenerate-size diagnostic to onHtmlError without invoking the painter', async () => {
      mockGetContext();
      const registry = registryWith('rk-marker');
      const onHtmlError = vi.fn();
      // The zero-width marker alone would collapse export bounds to 0×h and fail
      // dimension validation before painting is ever reached; a normal note keeps
      // the canvas non-degenerate so the diagnostic path under test is exercised.
      const store = new ElementStore();
      store.add(createNote({ position: { x: 200, y: 200 }, size: { w: 100, h: 50 } }));
      store.add(markerElement({ size: { w: 0, h: 100 } }));
      const blob = await exportImage(store, { htmlPainters: registry, onHtmlError });
      expect(blob).not.toBeNull();
      expect(painterCalls(registry)).toBe(0);
      expect(onHtmlError).toHaveBeenCalledWith(
        expect.objectContaining({ elementId: 'marker-1', reason: 'degenerate-size' }),
      );
      vi.restoreAllMocks();
    });
  });
});

describe('exportImage — hierarchy clips', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reports exact nested clips to labeled renderers and restores before an unmasked sibling', async () => {
    const recorder = recordExportCanvases();
    const calls: Record<string, ReturnType<typeof recorder.snapshot>> = {};
    const registry = clipRegistry((ctx, element) => {
      calls[element.data.label] = recorder.snapshot(ctx);
    });
    const root = clipElement('root', { x: 10, y: 20, w: 40, h: 40 });
    const child = clipElement('child', { x: 20, y: 30, w: 10, h: 10 }, root.id);
    const nested = clipElement('nested', { x: 25, y: 25, w: 30, h: 30 }, root.id, {
      x: 25,
      y: 25,
      w: 30,
      h: 30,
    });
    const grandchild = clipElement('grandchild', { x: 27, y: 27, w: 8, h: 8 }, nested.id);
    const sibling = clipElement('sibling', { x: 70, y: 20, w: 10, h: 10 });
    const store = clipStore(registry, root, child, nested, grandchild, sibling);

    await exportImage(store, { elementRegistry: registry, scale: 1 });

    expect(calls).toEqual({
      root: { context: 'output', clip: null, globalAlpha: 1 },
      child: { context: 'output', clip: { x: 10, y: 20, w: 40, h: 40 }, globalAlpha: 1 },
      nested: { context: 'output', clip: { x: 10, y: 20, w: 40, h: 40 }, globalAlpha: 1 },
      grandchild: { context: 'output', clip: { x: 25, y: 25, w: 25, h: 30 }, globalAlpha: 1 },
      sibling: { context: 'output', clip: null, globalAlpha: 1 },
    });
    recorder.restore();
  });

  it('omits fail-closed, disjoint, and null-footprint descendants before rendering', async () => {
    const recorder = recordExportCanvases();
    const render = vi.fn();
    const registry = clipRegistry(render);
    const unresolved: ExtensionElementEnvelope = {
      ...clipElement('unresolved-parent', { x: 0, y: 0, w: 10, h: 10 }),
      extensionType: 'missing:clip-parent',
    };
    const unknownChild = clipElement('unknown-child', { x: 1, y: 1, w: 2, h: 2 }, unresolved.id);
    const clipped = clipElement('clipped-parent', { x: 20, y: 20, w: 10, h: 10 }, undefined, {
      x: 20,
      y: 20,
      w: 10,
      h: 10,
    });
    const disjoint = clipElement('disjoint-child', { x: 50, y: 50, w: 5, h: 5 }, clipped.id);
    const nullFootprint = clipElement('null-footprint', null, clipped.id);
    const store = clipStore(registry, unresolved, unknownChild, clipped, disjoint, nullFootprint);

    await exportImage(store, { elementRegistry: registry, region: { x: 0, y: 0, w: 100, h: 100 } });

    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]?.[1].data.label).toBe('clipped-parent');
    recorder.restore();
  });

  it('restores a clipped renderer failure before the next sibling', async () => {
    const recorder = recordExportCanvases();
    const calls: Record<string, ReturnType<typeof recorder.snapshot>> = {};
    const registry = clipRegistry((ctx, element) => {
      calls[element.data.label] = recorder.snapshot(ctx);
      if (element.data.label === 'throwing') throw new Error('expected renderer fault');
    });
    const root = clipElement('root', { x: 10, y: 20, w: 30, h: 30 }, undefined, {
      x: 10,
      y: 20,
      w: 30,
      h: 30,
    });
    const throwing = clipElement('throwing', { x: 15, y: 25, w: 5, h: 5 }, root.id);
    const sibling = clipElement('sibling', { x: 50, y: 20, w: 5, h: 5 });

    await expect(
      exportImage(clipStore(registry, root, throwing, sibling), { elementRegistry: registry }),
    ).resolves.toBeInstanceOf(Blob);

    expect(calls.throwing).toEqual({
      context: 'output',
      clip: { x: 10, y: 20, w: 30, h: 30 },
      globalAlpha: 1,
    });
    expect(calls.sibling).toEqual({ context: 'output', clip: null, globalAlpha: 1 });
    expect((recorder.canvases[0]?.ctx.restore as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      (recorder.canvases[0]?.ctx.save as ReturnType<typeof vi.fn>).mock.calls.length,
    );
    recorder.restore();
  });

  it('clips canvas-routed HTML on the translucent layer before one unclipped composite', async () => {
    const recorder = recordExportCanvases();
    const painterCalls: ReturnType<typeof recorder.snapshot>[] = [];
    const extensionCalls: ReturnType<typeof recorder.snapshot>[] = [];
    const registry = new HtmlPainterRegistry();
    registry.register('painted', ({ ctx }) => {
      recorder.label(ctx, 'layer');
      painterCalls.push(recorder.snapshot(ctx));
    });
    const clips = clipRegistry((ctx, element) => {
      if (element.data.label === 'sibling') {
        recorder.label(ctx, 'layer');
        extensionCalls.push(recorder.snapshot(ctx));
      }
    });
    const root = {
      ...clipElement('root', { x: 10, y: 20, w: 30, h: 30 }, undefined, {
        x: 10,
        y: 20,
        w: 30,
        h: 30,
      }),
      layerId: 'faded',
    };
    const html = htmlElement('painted', { id: 'painted', parentId: root.id, layerId: 'faded' });
    const sibling = { ...clipElement('sibling', { x: 60, y: 20, w: 5, h: 5 }), layerId: 'faded' };
    const store = clipStore(clips, root, html, sibling);

    await exportImage(
      store,
      { elementRegistry: clips, htmlPainters: registry },
      layersWithOpacity(0.4) as never,
    );

    const composite = recorder.draws[0];
    if (!composite) throw new Error('missing layer composite');
    recorder.label(composite.ctx, 'output');
    expect(painterCalls).toEqual([
      { context: 'layer', clip: { x: 10, y: 20, w: 30, h: 30 }, globalAlpha: 1 },
    ]);
    expect(extensionCalls).toEqual([{ context: 'layer', clip: null, globalAlpha: 1 }]);
    expect(recorder.draws).toEqual([
      expect.objectContaining({
        source: recorder.canvases.find((canvas) => canvas.label === 'layer')?.canvas,
        context: 'output',
        clip: null,
        globalAlpha: 0.4,
      }),
    ]);
    recorder.restore();
  });

  it('clips DOM-raster HTML and loaded images at their element draw', async () => {
    const htmlSource = document.createElement('canvas');
    const recorder = recordExportCanvases();
    const clips = clipRegistry(() => undefined);
    const root = clipElement('root', { x: 10, y: 20, w: 30, h: 30 }, undefined, {
      x: 10,
      y: 20,
      w: 30,
      h: 30,
    });
    const html = htmlElement('dom', { id: 'dom-child', parentId: root.id });
    const image = Object.assign(
      createImage({
        parentId: root.id,
        position: { x: 15, y: 25 },
        size: { w: 5, h: 5 },
        src: 'image-source',
      }),
      { id: 'image-child' },
    );
    const originalImage = globalThis.Image;
    globalThis.Image = class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      marker = 'loaded-image';
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;
    try {
      await exportImage(clipStore(clips, root, html, image), {
        elementRegistry: clips,
        renderHtml: () => htmlSource,
      });
      const htmlDraw = recorder.draws.find((draw) => draw.source === htmlSource);
      const imageDraw = recorder.draws.find(
        (draw) => (draw.source as { marker?: string }).marker === 'loaded-image',
      );
      if (!htmlDraw || !imageDraw) throw new Error('missing clipped image draw');
      recorder.label(htmlDraw.ctx, 'output');
      recorder.label(imageDraw.ctx, 'output');
      expect(htmlDraw).toMatchObject({
        context: 'output',
        clip: { x: 10, y: 20, w: 30, h: 30 },
        globalAlpha: 1,
      });
      expect(imageDraw).toMatchObject({
        context: 'output',
        clip: { x: 10, y: 20, w: 30, h: 30 },
        globalAlpha: 1,
      });
    } finally {
      globalThis.Image = originalImage;
      recorder.restore();
    }
  });

  it('uses raw geometry for fit scaling and explicit region dimensions', async () => {
    const recorder = recordExportCanvases();
    const registry = clipRegistry(() => undefined);
    const root = clipElement('root', { x: 0, y: 0, w: 10, h: 10 });
    const child = clipElement('wide', { x: 0, y: 0, w: 1000, h: 500 }, root.id);
    const store = clipStore(registry, root, child);

    await exportImage(store, {
      elementRegistry: registry,
      scale: 4,
      scaleMode: 'fit',
      maxDimension: 2000,
    });
    await exportImage(store, {
      elementRegistry: registry,
      region: { x: 0, y: 0, w: 400, h: 300 },
      scale: 2,
      padding: 5,
    });

    expect(recorder.canvases[0]?.canvas).toMatchObject({ width: 2000, height: 1000 });
    expect(recorder.canvases[1]?.canvas).toMatchObject({ width: 820, height: 620 });
    recorder.restore();
  });

  it('restores the element clip before afterElements and image-export hooks', async () => {
    const recorder = recordExportCanvases();
    const order: string[] = [];
    const registry = clipRegistry((ctx, element) => {
      order.push(element.data.label);
      expect(recorder.snapshot(ctx).clip).toEqual(
        element.data.label === 'child' ? { x: 10, y: 20, w: 30, h: 30 } : null,
      );
    });
    const hooks = createRenderHooks();
    const root = clipElement('root', { x: 10, y: 20, w: 30, h: 30 });
    const child = clipElement('child', { x: 15, y: 25, w: 5, h: 5 }, root.id);
    hooks.imageExport.register({
      afterElements: ({ ctx }) => {
        order.push('hook');
        expect(recorder.snapshot(ctx).clip).toBeNull();
      },
    });

    await exportImage(clipStore(registry, root, child), {
      elementRegistry: registry,
      renderHooks: hooks,
      afterElements: (ctx) => {
        order.push('option');
        expect(recorder.snapshot(ctx).clip).toBeNull();
      },
    });

    expect(order).toEqual(['root', 'child', 'option', 'hook']);
    const ctx = recorder.canvases[0]?.ctx;
    expect((ctx?.restore as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      (ctx?.save as ReturnType<typeof vi.fn>).mock.calls.length,
    );
    recorder.restore();
  });

  it('skips a fail-closed html descendant before routing or DOM preparation', async () => {
    const ctx = mockCanvasCtx();
    const originalCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = originalCreate(tag);
      if (tag === 'canvas') {
        vi.spyOn(element as HTMLCanvasElement, 'getContext').mockReturnValue(ctx as never);
        vi.spyOn(element as HTMLCanvasElement, 'toBlob').mockImplementation((callback) =>
          callback(new Blob(['fake'])),
        );
      }
      return element;
    });
    const registry = new ElementRegistry();
    registry.register<ExtensionElementEnvelope>({
      type: 'test:closed-export',
      legacyTypes: [],
      decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
      validateData: () => true,
      unwrap: (element) => element,
      wrap: (element) => element,
      bounds: () => ({ x: 0, y: 0, w: 10, h: 10 }),
      clipBounds: () => ({ x: 0, y: 0, w: 0, h: 10 }),
    });
    const root: ExtensionElementEnvelope = {
      id: 'closed-root',
      type: 'extension',
      extensionType: 'test:closed-export',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    };
    const child = markerElement({ id: 'hidden-marker', parentId: root.id });
    const store = new ElementStore(registry);
    store.add(root);
    store.add(child);
    const renderHtml = vi.fn();
    const onHtmlError = vi.fn();

    await expect(
      exportImage(store, {
        elementRegistry: registry,
        expectedCanvasTypes: new Set(['rk-marker']),
        strictMissingCanvasHtml: true,
        renderHtml,
        onHtmlError,
      }),
    ).resolves.toBeInstanceOf(Blob);

    expect(renderHtml).not.toHaveBeenCalled();
    expect(onHtmlError).not.toHaveBeenCalled();
    createSpy.mockRestore();
  });

  it('passes frame inline renderers the original scene but gates output by membership', async () => {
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
      render: (_ctx, element, allElements) =>
        received.push({ id: element.id, scene: allElements.map(({ id }) => id) }),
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
      render: (_ctx, element, allElements) =>
        received.push({ id: element.id, scene: allElements.map(({ id }) => id) }),
    });
    const originalCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = originalCreate(tag);
      if (tag === 'canvas') {
        vi.spyOn(element as HTMLCanvasElement, 'getContext').mockReturnValue(
          mockCanvasCtx() as never,
        );
        vi.spyOn(element as HTMLCanvasElement, 'toBlob').mockImplementation((callback) =>
          callback(new Blob(['frame'])),
        );
      }
      return element;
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

    try {
      await exportImage(store, { frameId: frame.id, elementRegistry: registry });
      expect(received).toEqual([
        { id: inline.id, scene: ['frame', 'inline-child', 'inline-root', 'full-root'] },
      ]);
      received.length = 0;
      await exportImage(store, {
        elementRegistry: registry,
        filter: (element) => element.id === inline.id || element.id === full.id,
      });
      expect(received).toEqual([
        { id: inline.id, scene: ['frame', 'inline-child', 'inline-root', 'full-root'] },
        { id: full.id, scene: ['inline-child', 'full-root'] },
      ]);
    } finally {
      createSpy.mockRestore();
    }
  });
});

describe('exportImage — embedded scene', () => {
  // Signature, a 1x1 RGBA IHDR and IEND with their literal CRCs.
  const MOCK_PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
    0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);

  async function exportBytes(
    store: ElementStore,
    options: ExportImageOptions,
    layerManager?: LayerManager,
  ): Promise<Uint8Array> {
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(mockCanvasCtx() as never);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback) => callback(new Blob([MOCK_PNG], { type: 'image/png' })));
    try {
      const blob = await exportImage(store, options, layerManager);
      if (!blob) throw new Error('export returned null');
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      getContext.mockRestore();
      toBlob.mockRestore();
    }
  }

  function embedded(bytes: Uint8Array): { type: string; version: number; state: CanvasState } {
    const text = findItxtChunk(bytes, 'fieldnotes:scene', 1 << 30);
    if (text === null) throw new Error('no scene chunk');
    return JSON.parse(text) as { type: string; version: number; state: CanvasState };
  }

  function embeddedIds(bytes: Uint8Array): string[] {
    return embedded(bytes).state.elements.map((el) => el.id);
  }

  it('embeds a loadable scene of the exported elements in an iTXt chunk', async () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
    const shape = createShape({ position: { x: 200, y: 0 }, size: { w: 40, h: 40 } });
    store.add(note);
    store.add(shape);
    const bytes = await exportBytes(store, { embedScene: true });
    expect(bytes.length).toBeGreaterThan(MOCK_PNG.length);
    const scene = embedded(bytes);
    expect(scene.type).toBe('fieldnotes/scene');
    expect(scene.version).toBe(1);
    expect(scene.state.version).toBe(6);
    expect(scene.state.elements.map((el) => el.id).sort()).toEqual([note.id, shape.id].sort());
    expect(() => parseState(JSON.stringify(scene.state))).not.toThrow();
  });

  it('leaves the PNG bytes untouched without embedScene', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 } }));
    expect([...(await exportBytes(store, {}))]).toEqual([...MOCK_PNG]);
  });

  it('ignores embedScene for JPEG', async () => {
    const store = new ElementStore();
    store.add(createNote({ position: { x: 0, y: 0 } }));
    expect([...(await exportBytes(store, { format: 'jpeg', embedScene: true }))]).toEqual([
      ...MOCK_PNG,
    ]);
  });

  it('embeds only the elements intersecting a region', async () => {
    const store = new ElementStore();
    const inside = createNote({ position: { x: 10, y: 10 }, size: { w: 50, h: 50 } });
    const outside = createNote({ position: { x: 500, y: 500 }, size: { w: 50, h: 50 } });
    store.add(inside);
    store.add(outside);
    const bytes = await exportBytes(store, {
      embedScene: true,
      region: { x: 0, y: 0, w: 100, h: 100 },
    });
    expect(embeddedIds(bytes)).toEqual([inside.id]);
  });

  it('honours hidden layers, the filter and transient html', async () => {
    const store = new ElementStore();
    const layers = new LayerManager(store);
    const visible = layers.activeLayer;
    const hidden = layers.createLayer('Hidden');
    layers.setLayerVisible(hidden.id, false);
    const shown = createNote({ position: { x: 0, y: 0 }, layerId: visible.id });
    const onHidden = createNote({ position: { x: 20, y: 0 }, layerId: hidden.id });
    const filtered = createNote({ position: { x: 40, y: 0 }, layerId: visible.id });
    const transient = createHtmlElement({
      position: { x: 60, y: 0 },
      size: { w: 40, h: 40 },
      layerId: visible.id,
      transient: true,
    });
    for (const el of [shown, onHidden, filtered, transient]) store.add(el);
    const bytes = await exportBytes(
      store,
      { embedScene: true, filter: (el) => el.id !== filtered.id },
      layers,
    );
    const { state } = embedded(bytes);
    expect(state.elements.map((el) => el.id)).toEqual([shown.id]);
    expect(state.layers?.map((layer) => layer.id)).toEqual([visible.id]);
  });

  it('embeds a frame export as its descendants without the frame', async () => {
    const store = new ElementStore();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 200, h: 200 } });
    const child = createNote({
      position: { x: 10, y: 10 },
      size: { w: 50, h: 50 },
      parentId: frame.id,
    });
    store.add(frame);
    store.add(child);
    const { state } = embedded(await exportBytes(store, { embedScene: true, frameId: frame.id }));
    expect(state.elements.map((el) => el.id)).toEqual([child.id]);
    expect(state.elements[0]).not.toHaveProperty('parentId');
  });

  it('strips ownerId and audience from embedded elements', async () => {
    const store = new ElementStore();
    store.add(
      Object.assign(createNote({ position: { x: 0, y: 0 } }), {
        ownerId: 'user-1',
        audience: 'gm',
      }) as CanvasElement,
    );
    const [el] = embedded(await exportBytes(store, { embedScene: true })).state.elements;
    expect(el).toBeDefined();
    expect(el).not.toHaveProperty('ownerId');
    expect(el).not.toHaveProperty('audience');
  });

  it('omits a scene over 16 MiB, reports it and leaves the PNG untouched', async () => {
    const store = new ElementStore();
    store.add({
      ...createNote({ position: { x: 0, y: 0 } }),
      text: 'x'.repeat(16 * 1024 * 1024),
    });
    const onSceneOmitted = vi.fn();
    const bytes = await exportBytes(store, { embedScene: true, onSceneOmitted });
    expect([...bytes]).toEqual([...MOCK_PNG]);
    expect(onSceneOmitted).toHaveBeenCalledTimes(1);
    const [info] = onSceneOmitted.mock.calls[0] ?? [];
    expect(info.limit).toBe(16 * 1024 * 1024);
    expect(info.bytes).toBeGreaterThan(16 * 1024 * 1024);
  }, 30_000);
});
