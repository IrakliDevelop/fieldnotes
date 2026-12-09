import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Viewport } from './viewport';
import type { ViewportOptions } from './viewport-options';
import { REDUCED_MOTION_QUERY } from './motion';
import { createShape } from '../elements/element-factory';

let frames: FrameRequestCallback[];
let listeners: Set<() => void>;
let media: { matches: boolean };

beforeEach(() => {
  frames = [];
  listeners = new Set();
  media = { matches: false };
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('matchMedia', (query: string) =>
    query === REDUCED_MOTION_QUERY
      ? {
          get matches() {
            return media.matches;
          },
          addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
          removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
        }
      : {},
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function flushFrames(): void {
  for (let n = 0; n < 200 && frames.length > 0; n++) frames.shift()?.(0);
}

function board(options?: ViewportOptions) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const viewport = new Viewport(container, options);
  const wrapper = container.firstElementChild;
  if (!(wrapper instanceof HTMLDivElement)) throw new Error('wrapper not found');
  return { viewport, wrapper };
}

function pointer(el: HTMLElement, type: string, clientX: number): void {
  el.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: 1,
      clientX,
      clientY: 100,
    }),
  );
}

/** True when a middle-button pan flick keeps moving the camera after release. */
function flickCoasts(viewport: Viewport, wrapper: HTMLElement): boolean {
  flushFrames();
  pointer(wrapper, 'pointerdown', 100);
  pointer(wrapper, 'pointermove', 130);
  pointer(wrapper, 'pointermove', 160);
  pointer(wrapper, 'pointerup', 160);
  const released = viewport.camera.position.x;
  flushFrames();
  return viewport.camera.position.x !== released;
}

describe('Viewport motion', () => {
  it.each([
    { label: 'system reduced', matches: true, options: {}, coasts: false },
    {
      label: 'reduced with panInertia true',
      matches: false,
      options: { motion: 'reduced', panInertia: true },
      coasts: true,
    },
    {
      label: 'full with panInertia false',
      matches: false,
      options: { motion: 'full', panInertia: false },
      coasts: false,
    },
    { label: 'full', matches: true, options: { motion: 'full' }, coasts: true },
  ] as const)('$label: a flick coasts is $coasts', ({ matches, options, coasts }) => {
    media.matches = matches;
    const { viewport, wrapper } = board(options);

    expect(flickCoasts(viewport, wrapper)).toBe(coasts);
    viewport.destroy();
  });

  it('setMotion reduced stops the next flick from coasting', () => {
    const { viewport, wrapper } = board({ motion: 'full' });
    expect(flickCoasts(viewport, wrapper)).toBe(true);

    viewport.setMotion('reduced');

    expect(flickCoasts(viewport, wrapper)).toBe(false);
    viewport.destroy();
  });

  it('reports the setting, marks the wrapper, notifies changes and detaches on destroy', () => {
    const { viewport, wrapper } = board();
    const change = vi.fn();
    viewport.onMotionChange(change);
    expect(viewport.getMotion()).toBe('system');
    expect(viewport.isMotionReduced()).toBe(false);
    expect(wrapper.dataset.fieldnotesMotion).toBe('full');

    media.matches = true;
    for (const fn of [...listeners]) fn();
    expect(viewport.isMotionReduced()).toBe(true);
    expect(wrapper.dataset.fieldnotesMotion).toBe('reduced');

    viewport.setMotion('full');
    expect(viewport.getMotion()).toBe('full');
    expect(wrapper.dataset.fieldnotesMotion).toBe('full');
    viewport.setMotion('full');
    expect(change.mock.calls).toEqual([[true], [false]]);

    viewport.destroy();
    expect(listeners.size).toBe(0);
  });

  it('motion reduced reaches tools through the tool context', () => {
    const { viewport } = board({ motion: 'reduced' });
    expect(viewport.toolContext.isMotionReduced?.()).toBe(true);
    viewport.destroy();
  });

  it('motion reduced makes an internal link jump the camera synchronously', () => {
    const { viewport } = board({ motion: 'reduced' });
    vi.spyOn(viewport, 'getCanvasSize').mockReturnValue({ w: 800, h: 600 });
    const target = createShape({
      shape: 'rectangle',
      position: { x: 5000, y: 5000 },
      size: { w: 100, h: 50 },
    });
    const source = {
      ...createShape({ shape: 'rectangle', position: { x: 0, y: 0 }, size: { w: 100, h: 50 } }),
      link: `#fn:element=${target.id}`,
    };
    viewport.store.add(target);
    viewport.store.add(source);

    viewport.toolContext.openLink?.(source.id);

    const visible = viewport.camera.getVisibleRect(800, 600);
    expect(visible.x).toBeLessThanOrEqual(5000);
    expect(visible.x + visible.w).toBeGreaterThanOrEqual(5100);
    viewport.destroy();
  });
});
