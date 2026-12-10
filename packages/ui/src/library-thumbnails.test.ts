import { afterEach, describe, expect, it } from 'vitest';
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

afterEach(destroyViewports);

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
    const svg = decode(
      await createThumbnails(createViewport()).get(
        item(image('https://example.com/a.png', 0), image(PIXEL, 20)),
      ),
    );
    expect(svg).not.toContain('example.com');
    expect(svg.match(/<image/g)).toHaveLength(1);
  });
});
