const ZOOM_SENSITIVITY = 0.001;
const MAX_ZOOM_DELTA = 500;

/** Pixels per line for `WheelEvent.DOM_DELTA_LINE`. */
export const WHEEL_LINE_PX = 16;

/** Screen-pixel deltas for any deltaMode; page mode uses `pageHeight`. */
export function normalizeWheel(
  e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>,
  pageHeight: number,
): { dx: number; dy: number } {
  let scale = 1;
  if (e.deltaMode === 1) scale = WHEEL_LINE_PX;
  if (e.deltaMode === 2) scale = pageHeight;
  return { dx: e.deltaX * scale, dy: e.deltaY * scale };
}

/** `1 - clamp(dy, -500, 500) * 0.001`, so a factor in [0.5, 1.5]; ±100 gives 0.9 / 1.1. */
export function wheelZoomFactor(dy: number): number {
  const clamped = Math.max(-MAX_ZOOM_DELTA, Math.min(MAX_ZOOM_DELTA, dy));
  return 1 - clamped * ZOOM_SENSITIVITY;
}
