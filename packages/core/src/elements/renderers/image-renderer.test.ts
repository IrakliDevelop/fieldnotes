// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createImage } from '../element-factory';
import { renderImage, renderImagePlaceholder } from './image-renderer';
import { resolveTheme } from '../../canvas/theme';

function mockCtx(): CanvasRenderingContext2D {
  const strokeStyles: string[] = [];
  const ctx = {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    fillStyle: '',
    get strokeStyle() {
      return strokeStyles.at(-1) ?? '';
    },
    set strokeStyle(value: string) {
      strokeStyles.push(value);
    },
    lineWidth: 0,
  } as unknown as CanvasRenderingContext2D;
  return Object.assign(ctx, { strokeStyles });
}

function imageElement() {
  return createImage({
    position: { x: 10, y: 20 },
    size: { w: 30, h: 40 },
    src: 'https://images.example/photo.png',
  });
}

describe('renderImage', () => {
  const images: HTMLImageElement[] = [];

  beforeEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- replaces the browser constructor
    class FakeImage {
      constructor() {
        const image = document.createElement('img');
        Object.defineProperty(image, 'complete', { value: false, writable: true });
        images.push(image);
        return image;
      }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('createImageBitmap', undefined);
  });

  afterEach(() => {
    images.length = 0;
    vi.unstubAllGlobals();
  });

  function start(
    cache = new Map<string, ImageBitmap | HTMLImageElement | 'failed'>(),
    onImageLoad: ((src: string) => void) | null = null,
    onImageError: ((src: string, cause?: unknown) => void) | null = null,
  ) {
    const ctx = mockCtx();
    const image = imageElement();
    renderImage(ctx, image, cache, onImageLoad, onImageError);
    return { cache, ctx, image };
  }

  function retry(first: HTMLImageElement): HTMLImageElement {
    first.dispatchEvent(new Event('error'));
    const result = images[images.length - 1];
    if (!result) throw new Error('expected retry image');
    return result;
  }

  it('draws the same complete image before and after load without converting it', async () => {
    const convert = vi.fn().mockResolvedValue({ close: vi.fn() });
    vi.stubGlobal('createImageBitmap', convert);
    const onLoad = vi.fn();
    const { cache, ctx, image } = start(undefined, onLoad);
    const original = images[0];
    if (!original) throw new Error('expected first image');
    Object.defineProperty(original, 'complete', { value: true });

    renderImage(ctx, image, cache, onLoad, null);
    original.dispatchEvent(new Event('load'));
    await Promise.resolve();
    renderImage(ctx, image, cache, onLoad, null);

    expect(convert).not.toHaveBeenCalled();
    const draws = vi.mocked(ctx.drawImage).mock.calls;
    expect(draws).toHaveLength(2);
    expect(draws[0]?.[0]).toBe(original);
    expect(draws[1]?.[0]).toBe(original);
    expect(onLoad.mock.calls).toEqual([[image.src]]);
  });

  it('first load is anonymous CORS', () => {
    const { image } = start();

    expect(images).toHaveLength(1);
    expect(images[0]?.crossOrigin).toBe('anonymous');
    expect(images[0]?.src).toBe(image.src);
  });

  it('retries once without crossOrigin after a CORS error', () => {
    const onImageError = vi.fn();
    const { cache, image } = start(undefined, null, onImageError);
    const first = images[0];
    if (!first) throw new Error('expected first image');

    const second = retry(first);

    expect(images).toHaveLength(2);
    expect(second.src).toBe(image.src);
    expect(second.crossOrigin).toBeNull();
    expect(second.getAttribute('crossorigin')).toBeNull();
    expect(cache.get(image.src)).toBe(second);
    expect(onImageError).not.toHaveBeenCalled();
  });

  it('marks failed after the retry fails', () => {
    const onImageLoad = vi.fn();
    const onImageError = vi.fn();
    const { cache, ctx, image } = start(undefined, onImageLoad, onImageError);
    const first = images[0];
    if (!first) throw new Error('expected first image');
    const second = retry(first);
    const cause = new Event('error');

    second.dispatchEvent(cause);

    expect(cache.get(image.src)).toBe('failed');
    expect(onImageError).toHaveBeenCalledWith(image.src, cause);
    expect(onImageLoad).toHaveBeenCalledWith(image.src);
    renderImage(ctx, image, cache, onImageLoad, onImageError);
    expect(ctx.fillRect).toHaveBeenCalledWith(10, 20, 30, 40);
    expect(ctx.fillStyle).toBe('#eeeeee');
  });

  it('draws after the retry loads', () => {
    const { cache, ctx, image } = start();
    const first = images[0];
    if (!first) throw new Error('expected first image');
    const second = retry(first);
    Object.defineProperty(second, 'complete', { value: true, writable: true });
    second.dispatchEvent(new Event('load'));

    renderImage(ctx, image, cache, null, null);

    expect(ctx.drawImage).toHaveBeenCalledWith(second, 10, 20, 30, 40);
  });

  it('ignores a late load from the original request and keeps the retry image', () => {
    const onLoad = vi.fn();
    const { cache, image } = start(undefined, onLoad);
    const first = images[0];
    if (!first) throw new Error('expected first image');
    const second = retry(first);

    first.dispatchEvent(new Event('load'));
    expect(onLoad).not.toHaveBeenCalled();
    second.dispatchEvent(new Event('load'));

    expect(cache.get(image.src)).toBe(second);
    expect(onLoad.mock.calls).toEqual([[image.src]]);
  });
});

describe('renderImagePlaceholder theme', () => {
  it('uses dark placeholder tokens and keeps light literals', () => {
    const dark = mockCtx();
    renderImagePlaceholder(dark, imageElement(), resolveTheme('dark'));
    expect(dark.fillStyle).toBe('#2a2b30');
    expect((dark as CanvasRenderingContext2D & { strokeStyles: string[] }).strokeStyles).toEqual([
      '#4b4b4b',
      '#9aa0a6',
    ]);
    const light = mockCtx();
    renderImagePlaceholder(light, imageElement());
    expect(light.fillStyle).toBe('#eeeeee');
    expect((light as CanvasRenderingContext2D & { strokeStyles: string[] }).strokeStyles).toEqual([
      '#bdbdbd',
      '#9e9e9e',
    ]);
  });
});

describe('renderImage flip', () => {
  function recordingCtx() {
    const calls: unknown[][] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) =>
        calls.push([name, ...args]);
    const ctx = {
      save: record('save'),
      restore: record('restore'),
      translate: record('translate'),
      scale: record('scale'),
      drawImage: (_img: unknown, ...rest: unknown[]) => calls.push(['drawImage', ...rest]),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
    } as unknown as CanvasRenderingContext2D;
    return { ctx, calls };
  }

  function flipped(flags: { flipX?: boolean; flipY?: boolean }) {
    return {
      ...createImage({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 }, src: 'loaded.png' }),
      ...flags,
    };
  }

  function loadedCache() {
    const bitmap = {} as ImageBitmap;
    return new Map<string, ImageBitmap | HTMLImageElement | 'failed'>([['loaded.png', bitmap]]);
  }

  it.each([
    [{ flipX: true }, [-1, 1]],
    [{ flipY: true }, [1, -1]],
    [{ flipX: true, flipY: true }, [-1, -1]],
  ])('mirrors %o about the image centre', (flags, scale) => {
    const { ctx, calls } = recordingCtx();
    renderImage(ctx, flipped(flags), loadedCache(), null, null);
    expect(calls).toEqual([
      ['save'],
      ['translate', 60, 45],
      ['scale', ...scale],
      ['translate', -60, -45],
      ['drawImage', 10, 20, 100, 50],
      ['restore'],
    ]);
  });

  it('draws an unflipped image without a transform', () => {
    const { ctx, calls } = recordingCtx();
    renderImage(ctx, flipped({ flipX: false }), loadedCache(), null, null);
    expect(calls).toEqual([['drawImage', 10, 20, 100, 50]]);
  });

  it('never mirrors the failed-load placeholder', () => {
    const { ctx, calls } = recordingCtx();
    const cache = new Map<string, ImageBitmap | HTMLImageElement | 'failed'>([
      ['loaded.png', 'failed'],
    ]);
    renderImage(ctx, flipped({ flipX: true, flipY: true }), cache, null, null);
    expect(calls.some(([name]) => name === 'scale' || name === 'translate')).toBe(false);
  });
});
