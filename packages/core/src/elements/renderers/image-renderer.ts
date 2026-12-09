import type { ImageElement } from '../types';
import { DEFAULT_THEME } from '../../canvas/theme';
import type { ResolvedTheme } from '../../canvas/theme';

export function renderImage(
  ctx: CanvasRenderingContext2D,
  image: ImageElement,
  imageCache: Map<string, ImageBitmap | HTMLImageElement | 'failed'>,
  onImageLoad: ((src: string) => void) | null,
  onImageError: ((src: string, cause?: unknown) => void) | null,
  theme: ResolvedTheme = DEFAULT_THEME,
): void {
  if (imageCache.get(image.src) === 'failed') {
    renderImagePlaceholder(ctx, image, theme);
    return;
  }
  const img = getImage(image.src, imageCache, onImageLoad, onImageError);
  if (!img) return;
  drawImageMirrored(ctx, image, img);
}

/** Draws a loaded image, mirrored about its centre when `flipX` or `flipY` is set. */
export function drawImageMirrored(
  ctx: CanvasRenderingContext2D,
  image: ImageElement,
  source: CanvasImageSource,
): void {
  const { x, y } = image.position;
  const { w, h } = image.size;
  if (!image.flipX && !image.flipY) {
    ctx.drawImage(source, x, y, w, h);
    return;
  }
  const cx = x + w / 2;
  const cy = y + h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(image.flipX ? -1 : 1, image.flipY ? -1 : 1);
  ctx.translate(-cx, -cy);
  ctx.drawImage(source, x, y, w, h);
  ctx.restore();
}

/** Draws the fallback for an image that could not load. */
export function renderImagePlaceholder(
  ctx: CanvasRenderingContext2D,
  image: ImageElement,
  theme: ResolvedTheme = DEFAULT_THEME,
): void {
  const { x, y } = image.position;
  const { w, h } = image.size;
  ctx.save();
  ctx.fillStyle = theme.tokens.placeholderFill;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = theme.tokens.placeholderStroke;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);

  const glyph = Math.min(24, w / 2, h / 2);
  const cx = x + w / 2;
  const cy = y + h / 2;
  ctx.strokeStyle = theme.tokens.placeholderText;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, glyph / 2, 0, Math.PI * 2);
  ctx.moveTo(cx - glyph / 2, cy + glyph / 2);
  ctx.lineTo(cx + glyph / 2, cy - glyph / 2);
  ctx.stroke();
  ctx.restore();
}

function getImage(
  src: string,
  imageCache: Map<string, ImageBitmap | HTMLImageElement | 'failed'>,
  onImageLoad: ((src: string) => void) | null,
  onImageError: ((src: string, cause?: unknown) => void) | null,
): ImageBitmap | HTMLImageElement | null {
  const cached = imageCache.get(src);
  if (cached) {
    if (cached === 'failed') return null;
    if (cached instanceof HTMLImageElement) return cached.complete ? cached : null;
    return cached;
  }

  const load = (img: HTMLImageElement): void => {
    img.onload = () => {
      if (imageCache.get(src) !== img) return;
      if (typeof createImageBitmap === 'undefined') {
        onImageLoad?.(src);
        return;
      }
      // Decode from already-loaded image in memory, not a re-fetch
      createImageBitmap(img).then(
        (bitmap) => {
          // The cache was cleared (viewport destroyed) while decoding; do not leak the bitmap.
          if (imageCache.get(src) !== img) {
            bitmap.close();
            return;
          }
          imageCache.set(src, bitmap);
          onImageLoad?.(src);
        },
        // keep HTMLImageElement fallback — handles CORS rejection
        () => {
          if (imageCache.get(src) === img) onImageLoad?.(src);
        },
      );
    };
  };

  const fail = (img: HTMLImageElement, event: Event | string): void => {
    if (imageCache.get(src) !== img) return;
    imageCache.set(src, 'failed');
    onImageError?.(src, event);
    onImageLoad?.(src);
  };

  const img = new Image();
  img.crossOrigin = 'anonymous';
  imageCache.set(src, img);
  load(img);
  img.onerror = () => {
    if (imageCache.get(src) !== img) return;
    const retry = new Image();
    imageCache.set(src, retry);
    load(retry);
    retry.onerror = (retryEvent) => fail(retry, retryEvent);
    retry.src = src;
  };
  img.src = src;
  return null;
}
