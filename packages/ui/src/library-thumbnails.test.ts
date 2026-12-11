import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImage, createShape } from '@fieldnotes/core';
import type { CanvasElement, LibraryItem } from '@fieldnotes/core';
import { createThumbnails } from './library-thumbnails';
import { createViewport, destroyViewports } from './test-utils/create-viewport';

const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function item(...elements: CanvasElement[]): LibraryItem {
  return { id: 'item', name: 'Item', elements };
}

const ellipse = (): CanvasElement => ({
  ...createShape({ shape: 'ellipse', position: { x: 0, y: 0 }, size: { w: 40, h: 20 } }),
  index: 'a0',
});

const image = (src: string, x: number): CanvasElement => ({
  ...createImage({ src, position: { x, y: 0 }, size: { w: 10, h: 10 } }),
  index: 'a1',
});

function decode(url: string): string {
  const prefix = 'data:image/svg+xml;charset=utf-8,';
  expect(url.startsWith(prefix)).toBe(true);
  return decodeURIComponent(url.slice(prefix.length));
}

// jsdom never loads images, so fail each load at once and record what was requested.
function stubImageLoads(): string[] {
  const requested: string[] = [];
  vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (
    this: HTMLImageElement,
    src: string,
  ) {
    requested.push(src);
    queueMicrotask(() => this.dispatchEvent(new Event('error')));
  });
  return requested;
}

afterEach(() => {
  vi.restoreAllMocks();
  destroyViewports();
});

describe('createThumbnails', () => {
  it('draws the item as an SVG data URL', async () => {
    const svg = decode(await createThumbnails(createViewport()).get(item(ellipse())));
    expect(svg).toContain('<ellipse');
  });

  it('returns the same promise for the same item object', () => {
    const thumbnails = createThumbnails(createViewport());
    const box = item(ellipse());
    expect(thumbnails.get(box)).toBe(thumbnails.get(box));
  });

  it('exports again after clear', () => {
    const thumbnails = createThumbnails(createViewport());
    const box = item(ellipse());
    const first = thumbnails.get(box);
    thumbnails.clear();
    expect(thumbnails.get(box)).not.toBe(first);
  });

  it('resolves to an empty string when the export throws', async () => {
    const huge: CanvasElement = {
      ...createShape({ shape: 'rectangle', position: { x: 0, y: 0 }, size: { w: 1e6, h: 10 } }),
      index: 'a0',
    };
    expect(await createThumbnails(createViewport()).get(item(huge))).toBe('');
  });

  it('leaves out images with a remote src and keeps data: ones', async () => {
    const requested = stubImageLoads();
    const svg = decode(
      await createThumbnails(createViewport()).get(
        item(image('https://example.com/a.png', 0), image(PIXEL, 20)),
      ),
    );
    expect(requested.filter((src) => src.startsWith('https:'))).toEqual([]);
    expect(svg).not.toContain('example.com');
    expect(svg.match(/<image/g)).toHaveLength(1);
  });

  it('keeps images with a blob: src', async () => {
    const requested = stubImageLoads();
    await createThumbnails(createViewport()).get(item(image('blob:local/1', 0)));
    expect(requested).toContain('blob:local/1');
  });
});
