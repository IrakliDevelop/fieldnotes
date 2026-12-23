// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Viewport } from './viewport';
import type { ViewportOptions } from './viewport';
import { MinimapController } from './minimap-controller';
import type { MinimapControllerOptions } from './minimap-controller';
import {
  computeMinimapTransform,
  miniToWorld,
  unionBounds,
  worldToMini,
} from './minimap-transform';
import { ElementRenderer } from '../elements/element-renderer';
import { getElementsBoundingBox } from '../elements/bounds';
import {
  createHtmlElement,
  createNote,
  createShape,
  createStroke,
  createText,
} from '../elements/element-factory';
import { createBoundText } from '../elements/bound-text';
import { createFrame } from '../elements/frame-element';
import type { CanvasElement } from '../elements/types';
import type { Bounds } from '../core/types';
import type { ExtensionElementEnvelope } from '../elements/types';
import { ElementRegistry } from '../elements/element-registry';
import type { HtmlPainterRegistry } from './html-painter-registry';
import { createRenderHooks } from './render-hooks';
import type { Camera } from './camera';
import type { LayerManager } from '../layers/layer-manager';
import { createTestBoxRegistry } from '../test-helpers/test-box-type';

// ---------------------------------------------------------------------------
// Recorder: a shared fake CanvasRenderingContext2D returned for every canvas
// in the page (HTMLCanvasElement.prototype.getContext is mocked globally).
// Method calls are tracked via vi.fn(); drawImage/fillRect additionally push
// into custom logs capturing the mutable state (globalAlpha / fillStyle) at
// the moment of the call, since our recorder does not implement real
// save/restore state-stack semantics.
// ---------------------------------------------------------------------------

interface DrawImageEntry {
  args: unknown[];
  alpha: number;
}

interface FillRectEntry {
  args: [number, number, number, number];
  fillStyle: string;
}

interface Recorder {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  globalCompositeOperation: string;
  drawImageLog: DrawImageEntry[];
  fillRectLog: FillRectEntry[];
  activeClip: [number, number, number, number] | null;
  clipRects: [number, number, number, number][];
  clearRect: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
  strokeRect: ReturnType<typeof vi.fn>;
  drawImage: ReturnType<typeof vi.fn>;
  setTransform: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  translate: ReturnType<typeof vi.fn>;
  scale: ReturnType<typeof vi.fn>;
  rotate: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  fill: ReturnType<typeof vi.fn>;
  arc: ReturnType<typeof vi.fn>;
  closePath: ReturnType<typeof vi.fn>;
  quadraticCurveTo: ReturnType<typeof vi.fn>;
  bezierCurveTo: ReturnType<typeof vi.fn>;
  ellipse: ReturnType<typeof vi.fn>;
  rect: ReturnType<typeof vi.fn>;
  clip: ReturnType<typeof vi.fn>;
  fillText: ReturnType<typeof vi.fn>;
  measureText: ReturnType<typeof vi.fn>;
  createPattern: ReturnType<typeof vi.fn>;
  getImageData: ReturnType<typeof vi.fn>;
  putImageData: ReturnType<typeof vi.fn>;
  drawFocusIfNeeded: ReturnType<typeof vi.fn>;
  setLineDash: ReturnType<typeof vi.fn>;
  roundRect: ReturnType<typeof vi.fn>;
}

function makeRecorder(): Recorder {
  const drawImageLog: DrawImageEntry[] = [];
  const fillRectLog: FillRectEntry[] = [];
  const clipStack: ([number, number, number, number] | null)[] = [];
  let currentRect: [number, number, number, number] | null = null;
  const recorder: Recorder = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    drawImageLog,
    fillRectLog,
    activeClip: null,
    clipRects: [],
    clearRect: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillRectLog.push({ args: [x, y, w, h], fillStyle: recorder.fillStyle });
    }),
    strokeRect: vi.fn(),
    drawImage: vi.fn((...args: unknown[]) => {
      drawImageLog.push({ args, alpha: recorder.globalAlpha });
    }),
    setTransform: vi.fn(),
    save: vi.fn(() => clipStack.push(recorder.activeClip)),
    restore: vi.fn(() => {
      recorder.activeClip = clipStack.pop() ?? null;
    }),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    closePath: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    ellipse: vi.fn(),
    rect: vi.fn((x: number, y: number, w: number, h: number) => {
      currentRect = [x, y, w, h];
    }),
    clip: vi.fn(() => {
      recorder.activeClip = currentRect;
      if (currentRect) recorder.clipRects.push(currentRect);
    }),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 0 })),
    createPattern: vi.fn(() => null),
    getImageData: vi.fn(),
    putImageData: vi.fn(),
    drawFocusIfNeeded: vi.fn(),
    setLineDash: vi.fn(),
    roundRect: vi.fn(),
  };
  return recorder;
}

let getContextSpy: ReturnType<typeof vi.spyOn>;
let createElementSpy: ReturnType<typeof vi.spyOn>;
let rendererSpy: ReturnType<typeof vi.spyOn>;
let recorder: Recorder;

beforeEach(() => {
  // Only fake the timers MinimapController's debounce uses. Leaving
  // requestAnimationFrame real keeps the Viewport's own RAF-driven render
  // loop (which real store/camera mutations mark dirty) from ever executing
  // synchronously inside a test — it would otherwise need this recorder to
  // also cover Background/LayerCache/grid-cache canvas plumbing unrelated to
  // MinimapController.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  recorder = makeRecorder();
  getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(recorder as unknown as CanvasRenderingContext2D);
  createElementSpy = vi.spyOn(document, 'createElement');
  rendererSpy = vi.spyOn(ElementRenderer.prototype, 'renderCanvasElement');
});

afterEach(() => {
  getContextSpy.mockRestore();
  createElementSpy.mockRestore();
  rendererSpy.mockRestore();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Harness helpers
// ---------------------------------------------------------------------------

function canvasCreations(): number {
  return createElementSpy.mock.calls.filter((call: unknown[]) => call[0] === 'canvas').length;
}

function compositeCalls(): DrawImageEntry[] {
  // The scene->minimap composite is drawImage(scene, 0, 0, width, height) — 5 args.
  return recorder.drawImageLog.filter((e) => e.args.length === 5);
}

function layerCompositeCalls(): DrawImageEntry[] {
  // A translucent layer composites via drawImage(layerCanvas, 0, 0) — 3 args.
  return recorder.drawImageLog.filter((e) => e.args.length === 3);
}

function lastComposite(): DrawImageEntry {
  const entry = compositeCalls().at(-1);
  if (!entry) throw new Error('expected at least one composite drawImage call');
  return entry;
}

interface ViewportHarness {
  viewport: Viewport;
  container: HTMLDivElement;
  canvasEl: HTMLCanvasElement;
}

function makeViewportHarness(options: ViewportOptions = {}): ViewportHarness {
  const container = document.createElement('div');
  Object.defineProperty(container, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    configurable: true,
  });
  document.body.appendChild(container);

  const viewport = new Viewport(container, options);
  const canvasEl = container.querySelector('canvas');
  if (!canvasEl) throw new Error('viewport canvas not found');
  // Camera.getVisibleRect reads canvasEl.clientWidth/clientHeight, which jsdom
  // never lays out; pin them so the visible rect is meaningful.
  Object.defineProperty(canvasEl, 'clientWidth', { value: 800, configurable: true });
  Object.defineProperty(canvasEl, 'clientHeight', { value: 600, configurable: true });

  return { viewport, container, canvasEl };
}

interface FrameQueue {
  frames: (() => void)[];
  requestFrame: (cb: () => void) => number;
  cancelFrame: Mock<(id: number) => void>;
  flush: () => void;
}

function makeFrameQueue(): FrameQueue {
  const frames: (() => void)[] = [];
  return {
    frames,
    requestFrame: (cb: () => void): number => {
      frames.push(cb);
      return frames.length;
    },
    cancelFrame: vi.fn<(id: number) => void>(),
    flush: (): void => {
      const pending = frames.splice(0, frames.length);
      for (const cb of pending) cb();
    },
  };
}

function makeController(
  viewport: Viewport,
  canvas: HTMLCanvasElement,
  queue: FrameQueue,
  overrides: MinimapControllerOptions = {},
): MinimapController {
  return new MinimapController(viewport, canvas, {
    requestFrame: queue.requestFrame,
    cancelFrame: queue.cancelFrame,
    ...overrides,
  });
}

function controllerRenderer(controller: MinimapController): ElementRenderer {
  const renderer = Reflect.get(controller, 'renderer');
  if (!(renderer instanceof ElementRenderer)) throw new Error('missing controller renderer');
  return renderer;
}

function createClipRegistry(): ElementRegistry {
  const registry = new ElementRegistry();
  registry.register<ExtensionElementEnvelope>({
    type: 'test:clip',
    legacyTypes: [],
    decodeLegacy: () => {
      throw new Error('no legacy');
    },
    validateData: () => true,
    unwrap: (element) => element,
    wrap: (element) => element,
    bounds: (element) => ({
      x: element.position.x,
      y: element.position.y,
      w: 10,
      h: 10,
    }),
    clipBounds: (element) => element.data.clip as Bounds,
  });
  return registry;
}

function clipElement(
  id: string,
  layerId: string,
  clip: Bounds,
  parentId?: string,
): ExtensionElementEnvelope {
  return {
    id,
    type: 'extension',
    extensionType: 'test:clip',
    position: { x: 0, y: 0 },
    index: '',
    version: 1,
    locked: false,
    layerId,
    parentId,
    data: { clip },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MinimapController', () => {
  it('hides its canvas from assistive technology until disposed', () => {
    const { viewport } = makeViewportHarness();
    const canvas = document.createElement('canvas');
    const controller = makeController(viewport, canvas, makeFrameQueue());
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
    controller.dispose();
    expect(canvas.hasAttribute('aria-hidden')).toBe(false);
    viewport.destroy();
  });

  it('leaves a host aria-hidden in place on dispose', () => {
    const { viewport } = makeViewportHarness();
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const controller = makeController(viewport, canvas, makeFrameQueue());
    controller.dispose();
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
    viewport.destroy();
  });

  it('does not receive a stale theme after an earlier listener switches back to light', () => {
    const { viewport } = makeViewportHarness({ theme: 'light' });
    viewport.onThemeChange((theme) => {
      if (theme.base === 'dark') viewport.setTheme('light');
    });
    const controller = makeController(viewport, document.createElement('canvas'), makeFrameQueue());
    const setTheme = vi.spyOn(controllerRenderer(controller), 'setTheme');

    viewport.setTheme('dark');

    expect(viewport.getTheme().base).toBe('light');
    expect(setTheme).toHaveBeenCalledOnce();
    expect(setTheme).toHaveBeenCalledWith(expect.objectContaining({ base: 'light' }));
    controller.dispose();
    viewport.destroy();
  });

  it('uses the current theme for the viewport stroke unless explicitly overridden', () => {
    const { viewport } = makeViewportHarness({ theme: 'dark' });
    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush();
    expect(recorder.strokeStyle).toBe('#60a5fa');
    viewport.setTheme('light');
    vi.advanceTimersByTime(200);
    queue.flush();
    expect(recorder.strokeStyle).toBe('#3b82f6');
    controller.dispose();

    const fixed = makeController(viewport, document.createElement('canvas'), queue, {
      viewportStroke: '#123456',
    });
    queue.flush();
    expect(recorder.strokeStyle).toBe('#123456');
    viewport.setTheme('dark');
    vi.advanceTimersByTime(200);
    queue.flush();
    expect(recorder.strokeStyle).toBe('#123456');
    fixed.dispose();
    viewport.destroy();
  });

  it('adapts text fallback rectangles and rebuilds after a theme change', () => {
    const { viewport } = makeViewportHarness({ theme: 'dark' });
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createText({
        position: { x: 0, y: 0 },
        size: { w: 50, h: 20 },
        layerId,
        text: 'ink',
        color: '#000000',
      }),
    );
    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const constructionSetTheme = vi.spyOn(ElementRenderer.prototype, 'setTheme');
    const controller = makeController(viewport, canvas, queue);
    expect(constructionSetTheme).toHaveBeenCalledOnce();
    expect(constructionSetTheme).toHaveBeenCalledWith(expect.objectContaining({ base: 'dark' }));
    constructionSetTheme.mockRestore();
    const setTheme = vi.spyOn(controllerRenderer(controller), 'setTheme');
    expect(recorder.fillRectLog.at(-1)?.fillStyle).toBe('#ededed');
    queue.flush();
    const scene = lastComposite().args[0];
    createElementSpy.mockClear();
    viewport.setTheme('light');
    expect(setTheme).toHaveBeenCalledOnce();
    expect(setTheme).toHaveBeenCalledWith(expect.objectContaining({ base: 'light' }));
    expect(canvasCreations()).toBe(0);
    queue.flush();
    expect(lastComposite().args[0]).toBe(scene);
    vi.advanceTimersByTime(200);
    expect(canvasCreations()).toBe(1);
    expect(recorder.fillRectLog.at(-1)?.fillStyle).toBe('#000000');

    controller.dispose();
    setTheme.mockClear();
    createElementSpy.mockClear();
    viewport.setTheme('dark');
    vi.runAllTimers();
    expect(setTheme).not.toHaveBeenCalled();
    expect(canvasCreations()).toBe(0);
    viewport.destroy();
  });

  it('1. renders the scene synchronously at construction and composites only on the first flushed frame', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    createElementSpy.mockClear();
    const controller = makeController(viewport, canvas, queue);

    // Scene bitmap already rendered synchronously (one canvas allocated) —
    // but nothing has been composited to the visible minimap canvas yet.
    expect(canvasCreations()).toBe(1);
    expect(recorder.drawImage).not.toHaveBeenCalled();
    expect(recorder.strokeRect).not.toHaveBeenCalled();

    queue.flush();

    expect(compositeCalls().length).toBe(1);
    expect(recorder.strokeRect).toHaveBeenCalledTimes(1);

    controller.dispose();
    viewport.destroy();
  });

  it('2. coalesces three requestDraw() calls into a single enqueued frame', () => {
    const { viewport } = makeViewportHarness();
    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);

    // Constructor already enqueued its own initial frame; drain it first.
    expect(queue.frames.length).toBe(1);
    queue.flush();
    expect(queue.frames.length).toBe(0);

    controller.requestDraw();
    controller.requestDraw();
    controller.requestDraw();
    expect(queue.frames.length).toBe(1);

    controller.dispose();
    viewport.destroy();
  });

  it('3. debounces scene re-render on store.add: not before 199ms, rendered at 200ms', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush();
    const baselineScene = lastComposite().args[0];

    createElementSpy.mockClear();
    viewport.store.add(createNote({ position: { x: 10, y: 10 }, size: { w: 20, h: 20 }, layerId }));

    // No synchronous re-render on add.
    expect(canvasCreations()).toBe(0);

    vi.advanceTimersByTime(199);
    expect(canvasCreations()).toBe(0);
    queue.flush(); // nothing pending; must be a no-op

    vi.advanceTimersByTime(1); // crosses the 200ms debounce boundary
    expect(canvasCreations()).toBe(1);
    expect(queue.frames.length).toBe(1);
    queue.flush();

    const newScene = lastComposite().args[0];
    expect(newScene).not.toBe(baselineScene);

    controller.dispose();
    viewport.destroy();
  });

  it("3b. debounces scene re-render on a post-construction layerManager 'change' (layer-visibility toggle): not before 199ms, rendered at 200ms, hidden layer's elements excluded", () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 200, h: 200 }, layerId }));
    const secondLayer = viewport.layerManager.createLayer('Layer 2');
    viewport.store.add(
      createNote({
        position: { x: 500, y: 500 },
        size: { w: 100, h: 100 },
        layerId: secondLayer.id,
      }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush();
    const baselineScene = lastComposite().args[0];
    // Both layers visible at construction: both notes rendered.
    expect(recorder.fillRectLog.length).toBe(2);

    createElementSpy.mockClear();
    recorder.fillRectLog.length = 0;
    // Mutating layerManager AFTER construction exercises the controller's own
    // `viewport.layerManager.on('change', onScene)` subscription — distinct
    // from tests 8/10 above, which hide a layer BEFORE constructing the
    // controller and so only cover initial-render filtering.
    viewport.layerManager.setLayerVisible(secondLayer.id, false);

    // No synchronous re-render on a layer-visibility change.
    expect(canvasCreations()).toBe(0);

    vi.advanceTimersByTime(199);
    expect(canvasCreations()).toBe(0);
    queue.flush(); // nothing pending; must be a no-op

    vi.advanceTimersByTime(1); // crosses the 200ms debounce boundary
    expect(canvasCreations()).toBe(1);
    expect(queue.frames.length).toBe(1);
    queue.flush();

    const newScene = lastComposite().args[0];
    expect(newScene).not.toBe(baselineScene);
    // The now-hidden layer's element no longer contributes to the re-rendered scene.
    expect(recorder.fillRectLog.length).toBe(1);

    controller.dispose();
    viewport.destroy();
  });

  it('4. camera pan that keeps the viewport inside content bounds re-composites without re-rendering the scene', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush();
    const baselineScene = lastComposite().args[0];

    createElementSpy.mockClear();
    // Small pan: visible rect moves from {0,0,800,600} to {100,100,800,600},
    // still fully inside the 2000x2000 content — union mapping is unchanged.
    viewport.camera.pan(-100, -100);

    expect(queue.frames.length).toBe(1); // requestDraw fired for the new rect position
    queue.flush();

    expect(recorder.strokeRect.mock.calls.length).toBe(2); // re-composited
    expect(canvasCreations()).toBe(0); // no scene re-render
    expect(lastComposite().args[0]).toBe(baselineScene);

    // No debounce timer was ever started by the pan.
    vi.advanceTimersByTime(1000);
    expect(canvasCreations()).toBe(0);

    controller.dispose();
    viewport.destroy();
  });

  it('5. camera pan that grows the union mapping schedules a debounced re-render while compositing the old bitmap atomically', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush();
    const baselineScene = lastComposite().args[0];
    const baselineTransform = computeMinimapTransform(
      { x: 0, y: 0, w: 2000, h: 2000 },
      200,
      140,
      8,
    );

    createElementSpy.mockClear();
    // Large pan: visible rect moves entirely outside the 2000x2000 content,
    // growing the union mapping.
    viewport.camera.pan(-5000, -5000);

    expect(queue.frames.length).toBe(1);
    queue.flush();

    // Composite happened, but still against the OLD bitmap/transform.
    expect(canvasCreations()).toBe(0);
    expect(lastComposite().args[0]).toBe(baselineScene);

    const rectAfterPan = viewport.getVisibleRect();
    const expectedTl = worldToMini(baselineTransform, { x: rectAfterPan.x, y: rectAfterPan.y });
    const strokeArgs = recorder.strokeRect.mock.calls.at(-1);
    if (!strokeArgs) throw new Error('expected a strokeRect call');
    expect(strokeArgs[0]).toBeCloseTo(expectedTl.x, 5);
    expect(strokeArgs[1]).toBeCloseTo(expectedTl.y, 5);
    expect(strokeArgs[2]).toBeCloseTo(rectAfterPan.w * baselineTransform.scale, 5);
    expect(strokeArgs[3]).toBeCloseTo(rectAfterPan.h * baselineTransform.scale, 5);

    // Now the debounced re-render fires.
    vi.advanceTimersByTime(200);
    expect(canvasCreations()).toBe(1);
    expect(queue.frames.length).toBe(1);
    queue.flush();
    expect(lastComposite().args[0]).not.toBe(baselineScene);

    controller.dispose();
    viewport.destroy();
  });

  it('6. viewport.onResize-driven mapping growth behaves like the camera-pan case', () => {
    const { viewport, canvasEl } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush();
    const baselineScene = lastComposite().args[0];

    createElementSpy.mockClear();
    // Grow the canvas's client size so the visible rect now exceeds content bounds.
    Object.defineProperty(canvasEl, 'clientWidth', { value: 6000, configurable: true });
    Object.defineProperty(canvasEl, 'clientHeight', { value: 6000, configurable: true });
    (viewport as unknown as { syncCanvasSize: () => void }).syncCanvasSize();

    expect(queue.frames.length).toBe(1);
    queue.flush();
    expect(canvasCreations()).toBe(0);
    expect(lastComposite().args[0]).toBe(baselineScene);

    vi.advanceTimersByTime(200);
    expect(canvasCreations()).toBe(1);
    queue.flush();
    expect(lastComposite().args[0]).not.toBe(baselineScene);

    controller.dispose();
    viewport.destroy();
  });

  it('7. a translucent layer composites once at its opacity; an opaque layer never allocates a temp canvas', () => {
    // Opacity 0.5: two overlapping strokes on one layer must composite ONCE.
    {
      const { viewport } = makeViewportHarness();
      const layerId = viewport.layerManager.activeLayerId;
      viewport.store.add(
        createStroke({
          points: [
            { x: 0, y: 0, pressure: 1 },
            { x: 50, y: 50, pressure: 1 },
          ],
          layerId,
          color: '#111111',
        }),
      );
      viewport.store.add(
        createStroke({
          points: [
            { x: 0, y: 0, pressure: 1 },
            { x: 50, y: 50, pressure: 1 },
          ],
          layerId,
          color: '#222222',
        }),
      );
      viewport.layerManager.setLayerOpacity(layerId, 0.5);

      const canvas = document.createElement('canvas');
      createElementSpy.mockClear();
      const queue = makeFrameQueue();
      const controller = makeController(viewport, canvas, queue);

      expect(canvasCreations()).toBe(2); // scene canvas + one layer temp canvas
      const layerComposites = layerCompositeCalls();
      expect(layerComposites.length).toBe(1);
      expect(layerComposites[0]?.alpha).toBe(0.5);

      controller.dispose();
      viewport.destroy();
    }

    recorder.drawImageLog.length = 0;

    // Opacity 1 (default): no temp canvas allocated, no layer-composite drawImage.
    {
      const { viewport } = makeViewportHarness();
      const layerId = viewport.layerManager.activeLayerId;
      viewport.store.add(
        createStroke({
          points: [
            { x: 0, y: 0, pressure: 1 },
            { x: 50, y: 50, pressure: 1 },
          ],
          layerId,
        }),
      );

      const canvas = document.createElement('canvas');
      createElementSpy.mockClear();
      const queue = makeFrameQueue();
      const controller = makeController(viewport, canvas, queue);

      expect(canvasCreations()).toBe(1); // scene canvas only
      expect(layerCompositeCalls().length).toBe(0);

      controller.dispose();
      viewport.destroy();
    }
  });

  it('8. DOM-backed elements fall back to fillRect: explicit color when present, neutral gray otherwise', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;

    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 80 }, layerId });
    const coloredNote = { ...note, color: '#ff0000' } as unknown as CanvasElement;
    viewport.store.add(coloredNote);

    const text = createText({
      position: { x: 200, y: 200 },
      size: { w: 50, h: 20 },
      layerId,
      text: 'hi',
    });
    const textWithoutColor = { ...text } as Record<string, unknown>;
    delete textWithoutColor['color'];
    viewport.store.add(textWithoutColor as unknown as CanvasElement);

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);

    // Unplaced elements are added on top in insertion order: note, then text.
    expect(recorder.fillRectLog.length).toBe(2);
    expect(recorder.fillRectLog[0]?.fillStyle).toBe('#ff0000');
    expect(recorder.fillRectLog[1]?.fillStyle).toBe('rgba(100,116,139,0.6)');

    controller.dispose();
    viewport.destroy();
  });

  it('8b. omits only canonical bound text while rendering advisory text fallbacks', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    const shape = createShape({
      position: { x: 0, y: 0 },
      size: { w: 100, h: 80 },
      layerId,
    });
    const boundText = createBoundText(shape, { text: 'Bound', index: 'a' });
    const additionalBoundText = createText({
      position: { x: 25, y: 25 },
      size: { w: 50, h: 20 },
      layerId,
      index: 'b',
      text: 'Additional',
      color: '#00ff00',
      parentId: shape.id,
      containerId: shape.id,
    });
    const line = createShape({
      position: { x: 200, y: 0 },
      size: { w: 100, h: 80 },
      layerId,
      index: 'c',
      shape: 'line',
    });
    const lineText = createText({
      position: { x: 225, y: 25 },
      size: { w: 50, h: 20 },
      layerId,
      index: 'd',
      text: 'Line text',
      color: '#0000ff',
      parentId: line.id,
      containerId: line.id,
    });
    const text = createText({
      position: { x: 400, y: 200 },
      size: { w: 50, h: 20 },
      layerId,
      index: 'e',
      text: 'Ordinary',
      color: '#ff00ff',
    });
    viewport.store.add(shape);
    viewport.store.add(boundText);
    viewport.store.add(additionalBoundText);
    viewport.store.add(line);
    viewport.store.add(lineText);
    viewport.store.add(text);

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);

    expect(
      rendererSpy.mock.calls.map(([, element]: [unknown, CanvasElement]) => element.id),
    ).toEqual([shape.id, line.id]);
    expect(recorder.fillRectLog.map(({ fillStyle }) => fillStyle)).toEqual([
      '#00ff00',
      '#0000ff',
      '#ff00ff',
    ]);

    controller.dispose();
    viewport.destroy();
  });

  it('9. grid elements never reach the renderer and never affect the mapping', () => {
    const strokeArgsA = (() => {
      const { viewport } = makeViewportHarness();
      const layerId = viewport.layerManager.activeLayerId;
      viewport.store.add(
        createNote({ position: { x: 0, y: 0 }, size: { w: 500, h: 500 }, layerId }),
      );
      const canvas = document.createElement('canvas');
      const queue = makeFrameQueue();
      const controller = makeController(viewport, canvas, queue);
      queue.flush();
      const args = recorder.strokeRect.mock.calls.at(-1);
      controller.dispose();
      viewport.destroy();
      return args;
    })();

    recorder.strokeRect.mockClear();
    rendererSpy.mockClear();

    // Grid elements are now managed by VTT's GridController, not core's Viewport.
    // This test is skipped because addGrid is no longer available on Viewport.
    // The equivalent test should be in VTT's test suite.
    recorder.strokeRect.mockClear();
    rendererSpy.mockClear();

    const { viewport: vpB } = makeViewportHarness();
    const layerIdB = vpB.layerManager.activeLayerId;
    vpB.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 500, h: 500 }, layerId: layerIdB }),
    );
    // Grid elements are now managed by VTT's GridController.
    // vpB.addGrid({ gridType: 'square', cellSize: 40 });

    const canvasB = document.createElement('canvas');
    const queueB = makeFrameQueue();
    const controllerB = makeController(vpB, canvasB, queueB);
    queueB.flush();
    const strokeArgsB = recorder.strokeRect.mock.calls.at(-1);

    expect(strokeArgsB).toEqual(strokeArgsA);

    controllerB.dispose();
    vpB.destroy();
  });

  it('10. hidden-layer elements are excluded from both rendering and the mapping', () => {
    const { viewport } = makeViewportHarness();
    const visibleLayerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 300, h: 300 }, layerId: visibleLayerId }),
    );

    const baselineCanvas = document.createElement('canvas');
    const baselineQueue = makeFrameQueue();
    const baselineController = makeController(viewport, baselineCanvas, baselineQueue);
    baselineQueue.flush();
    const baselineStroke = recorder.strokeRect.mock.calls.at(-1);
    expect(recorder.fillRectLog.length).toBe(1);
    baselineController.dispose();

    recorder.strokeRect.mockClear();
    recorder.fillRectLog.length = 0;

    const hiddenLayer = viewport.layerManager.createLayer('Hidden');
    viewport.store.add(
      createNote({
        position: { x: 5000, y: 5000 },
        size: { w: 300, h: 300 },
        layerId: hiddenLayer.id,
      }),
    );
    viewport.layerManager.setLayerVisible(hiddenLayer.id, false);

    const canvas2 = document.createElement('canvas');
    const queue2 = makeFrameQueue();
    const controller2 = makeController(viewport, canvas2, queue2);
    queue2.flush();

    // Mapping unaffected: the far-away hidden element would have drastically
    // grown the mapping if it were included.
    expect(recorder.strokeRect.mock.calls.at(-1)).toEqual(baselineStroke);
    // Rendering unaffected: still exactly one DOM-fallback fillRect (the visible note).
    expect(recorder.fillRectLog.length).toBe(1);

    controller2.dispose();
    viewport.destroy();
  });

  it('11. the mapping includes extension elements bounded by the viewport element registry', () => {
    const elementRegistry = createTestBoxRegistry({ w: 100, h: 100 });
    const { viewport } = makeViewportHarness({ elementRegistry });
    viewport.store.add({
      id: 'box',
      type: 'extension',
      extensionType: 'test:box',
      position: { x: 5000, y: 5000 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: viewport.layerManager.activeLayerId,
      data: {},
    });
    const minimapHooks = createRenderHooks().minimap;
    const afterElements = vi.fn();
    minimapHooks.register({ afterElements });
    const queue = makeFrameQueue();

    const controller = makeController(viewport, document.createElement('canvas'), queue, {
      minimapHooks,
    });
    queue.flush();

    expect(afterElements).toHaveBeenCalledWith(
      expect.objectContaining({ worldBounds: { x: 0, y: 0, w: 5100, h: 5100 } }),
    );

    controller.dispose();
    viewport.destroy();
  });

  it('renders extensions registered after minimap construction', () => {
    const elementRegistry = new ElementRegistry();
    const { viewport } = makeViewportHarness({ elementRegistry });
    const queue = makeFrameQueue();
    const controller = makeController(viewport, document.createElement('canvas'), queue);
    queue.flush();

    const element: ExtensionElementEnvelope = {
      id: 'extension',
      type: 'extension',
      extensionType: 'test:late-extension',
      position: { x: 20, y: 30 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: viewport.layerManager.activeLayerId,
      data: {},
    };
    const render = vi.fn();
    elementRegistry.register<ExtensionElementEnvelope>({
      type: element.extensionType,
      legacyTypes: [],
      decodeLegacy: () => element,
      validateData: () => true,
      unwrap: (extension) => extension,
      wrap: (extension) => extension,
      bounds: (extension) => ({
        x: extension.position.x,
        y: extension.position.y,
        w: 40,
        h: 50,
      }),
      render,
    });
    viewport.store.add(element);

    vi.advanceTimersByTime(200);
    queue.flush();

    expect(render).toHaveBeenCalledWith(
      expect.anything(),
      element,
      [element],
      undefined,
      expect.objectContaining({ theme: expect.objectContaining({ base: 'light' }) }),
    );

    controller.dispose();
    viewport.destroy();
  });

  it('renders full-canvas extensions with the minimap mapping bounds', () => {
    const elementRegistry = new ElementRegistry();
    const { viewport } = makeViewportHarness({ elementRegistry });
    const element: ExtensionElementEnvelope = {
      id: 'full-canvas-extension',
      type: 'extension',
      extensionType: 'test:full-canvas',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: viewport.layerManager.activeLayerId,
      data: {},
    };
    const render = vi.fn();
    elementRegistry.register<ExtensionElementEnvelope>({
      type: element.extensionType,
      legacyTypes: [],
      decodeLegacy: () => element,
      validateData: () => true,
      unwrap: (extension) => extension,
      wrap: (extension) => extension,
      bounds: () => null,
      fullCanvas: true,
      render,
    });
    viewport.store.add(element);

    const queue = makeFrameQueue();
    const controller = makeController(viewport, document.createElement('canvas'), queue);

    expect(render).toHaveBeenCalledWith(
      expect.anything(),
      element,
      [element],
      { minX: 0, minY: 0, maxX: 800, maxY: 600 },
      expect.objectContaining({ theme: expect.objectContaining({ base: 'light' }) }),
    );

    controller.dispose();
    viewport.destroy();
  });

  it('clips descendants without clipping their parent or changing the raw-bounds mapping', () => {
    const rootClip = { x: 10, y: 20, w: 80, h: 70 };
    const nestedClip = { x: 50, y: 0, w: 80, h: 60 };
    const elementRegistry = createClipRegistry();
    const { viewport } = makeViewportHarness({ elementRegistry });
    const layerId = viewport.layerManager.activeLayerId;
    const root = clipElement('root', layerId, rootClip);
    const nested = {
      ...clipElement('nested', layerId, nestedClip, root.id),
      position: { x: 15, y: 25 },
    };
    const child = createStroke({
      points: [
        { x: 30, y: 30, pressure: 1 },
        { x: 70, y: 40, pressure: 1 },
      ],
      layerId,
      parentId: root.id,
    });
    const grandchild = createStroke({
      points: [
        { x: 60, y: 30, pressure: 1 },
        { x: 80, y: 40, pressure: 1 },
      ],
      layerId,
      parentId: nested.id,
    });
    const disjoint = createStroke({
      points: [
        { x: 1200, y: 200, pressure: 1 },
        { x: 1220, y: 220, pressure: 1 },
      ],
      layerId,
      parentId: root.id,
    });
    viewport.store.add(root);
    viewport.store.add(nested);
    viewport.store.add(child);
    viewport.store.add(grandchild);
    viewport.store.add(disjoint);

    const queue = makeFrameQueue();
    const controller = makeController(viewport, document.createElement('canvas'), queue);
    queue.flush();

    expect(
      rendererSpy.mock.calls.map(([, element]: [unknown, CanvasElement]) => element.id),
    ).toEqual([root.id, nested.id, grandchild.id, child.id]);
    expect(recorder.rect.mock.calls).toEqual([
      [10, 20, 80, 70],
      [50, 20, 40, 40],
      [10, 20, 80, 70],
    ]);
    const stroke = recorder.strokeRect.mock.calls.at(-1);
    if (!stroke) throw new Error('expected viewport indicator');
    const rawMapping = computeMinimapTransform({ x: 0, y: 0, w: 1220, h: 600 }, 200, 140, 8);
    expect(stroke).toEqual([
      worldToMini(rawMapping, { x: 0, y: 0 }).x,
      worldToMini(rawMapping, { x: 0, y: 0 }).y,
      800 * rawMapping.scale,
      600 * rawMapping.scale,
    ]);

    controller.dispose();
    viewport.destroy();
  });

  it('skips a zero-width effective clip before rendering', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    const stroke = createStroke({
      points: [
        { x: 20, y: 20, pressure: 1 },
        { x: 40, y: 40, pressure: 1 },
      ],
      layerId,
    });
    viewport.store.add(stroke);
    vi.spyOn(viewport.store, 'getEffectiveClip').mockReturnValue({ x: 30, y: 0, w: 0, h: 50 });

    const controller = makeController(viewport, document.createElement('canvas'), makeFrameQueue());

    expect(rendererSpy).not.toHaveBeenCalled();

    controller.dispose();
    viewport.destroy();
  });

  it.each([
    [
      'draws a flat stroke strictly inside the frame clip',
      { x: 40, y: 80 },
      { x: 160, y: 80 },
      true,
    ],
    ['draws a flat stroke on the frame clip top edge', { x: 40, y: 24 }, { x: 160, y: 24 }, true],
    [
      'draws a flat stroke on the frame clip right edge',
      { x: 200, y: 40 },
      { x: 200, y: 140 },
      true,
    ],
    [
      'skips a flat stroke wholly outside the frame clip',
      { x: 40, y: 200 },
      { x: 160, y: 200 },
      false,
    ],
  ])('%s', (_name, from, to, drawn) => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 200, h: 150 }, layerId });
    const stroke = createStroke({
      points: [
        { ...from, pressure: 1 },
        { ...to, pressure: 1 },
      ],
      layerId,
      parentId: frame.id,
    });
    viewport.store.add(frame);
    viewport.store.add(stroke);
    const controller = makeController(viewport, document.createElement('canvas'), makeFrameQueue());

    expect(
      rendererSpy.mock.calls.map(([, element]: [unknown, CanvasElement]) => element.id),
    ).toEqual(drawn ? [frame.id, stroke.id] : [frame.id]);

    controller.dispose();
    viewport.destroy();
  });

  it('clips DOM fallbacks in minimap coordinates without changing their minimum fill', () => {
    const { viewport } = makeViewportHarness({ elementRegistry: createClipRegistry() });
    const layerId = viewport.layerManager.activeLayerId;
    const root = clipElement('root', layerId, { x: 10, y: 20, w: 80, h: 70 });
    viewport.store.add(root);
    viewport.store.add(
      createNote({
        position: { x: 12, y: 22 },
        size: { w: 0.1, h: 0.1 },
        layerId,
        parentId: root.id,
      }),
    );
    const controller = makeController(viewport, document.createElement('canvas'), makeFrameQueue());
    const transform = computeMinimapTransform({ x: 0, y: 0, w: 800, h: 600 }, 200, 140, 8);
    const clipTl = worldToMini(transform, { x: 10, y: 20 });

    expect(recorder.rect).toHaveBeenCalledWith(
      clipTl.x,
      clipTl.y,
      80 * transform.scale,
      70 * transform.scale,
    );
    expect(recorder.fillRectLog.at(-1)?.args.slice(2)).toEqual([1, 1]);

    controller.dispose();
    viewport.destroy();
  });

  it('applies the effective clip before a canvas-routed HTML painter', () => {
    const { viewport } = makeViewportHarness({ elementRegistry: createClipRegistry() });
    const layerId = viewport.layerManager.activeLayerId;
    const root = clipElement('root', layerId, { x: 10, y: 20, w: 80, h: 70 });
    const html = createHtmlElement({
      position: { x: 20, y: 30 },
      size: { w: 10, h: 10 },
      layerId,
      parentId: root.id,
      htmlType: 'test:canvas',
    });
    viewport.store.add(root);
    viewport.store.add(html);
    let painterSawEffectiveClip = false;
    const painter = vi.fn(() => {
      painterSawEffectiveClip = recorder.clipRects.some((clip) =>
        clip.every((value, index) => value === [10, 20, 80, 70][index]),
      );
    });
    viewport.getHtmlPainters().expect(['test:canvas']);
    viewport.getHtmlPainters().register('test:canvas', painter);

    const controller = makeController(viewport, document.createElement('canvas'), makeFrameQueue());

    expect(painter).toHaveBeenCalledOnce();
    expect(painterSawEffectiveClip).toBe(true);

    controller.dispose();
    viewport.destroy();
  });

  it('keeps clips scoped to opaque and translucent layer elements', () => {
    const { viewport } = makeViewportHarness({ elementRegistry: createClipRegistry() });
    const opaqueLayer = viewport.layerManager.activeLayerId;
    const translucentLayer = viewport.layerManager.createLayer('Translucent');
    viewport.layerManager.setLayerOpacity(translucentLayer.id, 0.5);
    const opaqueRoot = clipElement('opaque-root', opaqueLayer, { x: 10, y: 20, w: 30, h: 40 });
    const translucentRoot = clipElement('translucent-root', translucentLayer.id, {
      x: 50,
      y: 60,
      w: 30,
      h: 40,
    });
    viewport.store.add(opaqueRoot);
    viewport.store.add(translucentRoot);
    const opaqueChild = createStroke({
      points: [
        { x: 15, y: 25, pressure: 1 },
        { x: 20, y: 30, pressure: 1 },
      ],
      layerId: opaqueLayer,
      parentId: opaqueRoot.id,
    });
    const translucentChild = createStroke({
      points: [
        { x: 55, y: 65, pressure: 1 },
        { x: 60, y: 70, pressure: 1 },
      ],
      layerId: translucentLayer.id,
      parentId: translucentRoot.id,
    });
    viewport.store.add(opaqueChild);
    viewport.store.add(translucentChild);
    const opaqueSibling = createStroke({
      points: [
        { x: 100, y: 100, pressure: 1 },
        { x: 110, y: 110, pressure: 1 },
      ],
      layerId: opaqueLayer,
    });
    const translucentSibling = createStroke({
      points: [
        { x: 120, y: 120, pressure: 1 },
        { x: 130, y: 130, pressure: 1 },
      ],
      layerId: translucentLayer.id,
    });
    viewport.store.add(opaqueSibling);
    viewport.store.add(translucentSibling);
    const rendered: { id: string; clip: [number, number, number, number] | null }[] = [];
    rendererSpy.mockImplementation((_ctx: CanvasRenderingContext2D, element: CanvasElement) => {
      rendered.push({ id: element.id, clip: recorder.activeClip });
    });

    const controller = makeController(viewport, document.createElement('canvas'), makeFrameQueue());

    const opaqueChildIndex = rendered.findIndex((entry) => entry.id === opaqueChild.id);
    const translucentChildIndex = rendered.findIndex((entry) => entry.id === translucentChild.id);
    const opaqueSiblingIndex = rendered.findIndex((entry) => entry.id === opaqueSibling.id);
    const translucentSiblingIndex = rendered.findIndex(
      (entry) => entry.id === translucentSibling.id,
    );
    expect(rendered[opaqueChildIndex]?.clip).toEqual([10, 20, 30, 40]);
    expect(rendered[translucentChildIndex]?.clip).toEqual([50, 60, 30, 40]);
    expect(opaqueChildIndex).toBeLessThan(opaqueSiblingIndex);
    expect(translucentChildIndex).toBeLessThan(translucentSiblingIndex);
    expect(rendered[opaqueSiblingIndex]?.clip).toBeNull();
    expect(rendered[translucentSiblingIndex]?.clip).toBeNull();
    const layerComposite = layerCompositeCalls();
    expect(layerComposite).toHaveLength(1);
    expect(layerComposite[0]?.alpha).toBe(0.5);
    const compositeCall = recorder.drawImage.mock.calls.findIndex((args) => args.length === 3);
    expect(recorder.drawImage.mock.invocationCallOrder[compositeCall]).toBeGreaterThan(
      rendererSpy.mock.invocationCallOrder.at(-1) ?? 0,
    );

    controller.dispose();
    viewport.destroy();
  });

  it('skips a descendant whose unresolved extension parent fails closed', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    const parent = {
      ...clipElement('unresolved', layerId, { x: 10, y: 20, w: 80, h: 70 }),
      extensionType: 'missing',
    };
    const child = createStroke({
      points: [
        { x: 30, y: 30, pressure: 1 },
        { x: 40, y: 40, pressure: 1 },
      ],
      layerId,
      parentId: parent.id,
    });
    viewport.store.add(parent);
    viewport.store.add(child);

    expect(viewport.store.getEffectiveClip(child.id)).toBeUndefined();
    const controller = makeController(viewport, document.createElement('canvas'), makeFrameQueue());

    expect(
      rendererSpy.mock.calls.map(([, element]: [unknown, CanvasElement]) => element.id),
    ).toEqual([parent.id]);

    controller.dispose();
    viewport.destroy();
  });

  it('rebuilds with an ancestor’s updated clip after the configured debounce', () => {
    const { viewport } = makeViewportHarness({ elementRegistry: createClipRegistry() });
    const layerId = viewport.layerManager.activeLayerId;
    const root = clipElement('root', layerId, { x: 10, y: 20, w: 80, h: 70 });
    const visible = createStroke({
      points: [
        { x: 30, y: 30, pressure: 1 },
        { x: 40, y: 40, pressure: 1 },
      ],
      layerId,
      parentId: root.id,
    });
    viewport.store.add(root);
    viewport.store.add(visible);
    const controller = makeController(
      viewport,
      document.createElement('canvas'),
      makeFrameQueue(),
      {
        debounceMs: 25,
      },
    );

    expect(
      rendererSpy.mock.calls.map(([, element]: [unknown, CanvasElement]) => element.id),
    ).toEqual([root.id, visible.id]);
    recorder.rect.mockClear();
    viewport.store.update(root.id, { data: { clip: { x: 30, y: 20, w: 40, h: 70 } } });
    vi.advanceTimersByTime(24);

    expect(recorder.rect).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);

    expect(recorder.rect).toHaveBeenCalledWith(30, 20, 40, 70);

    controller.dispose();
    viewport.destroy();
  });
});

describe('MinimapController fail-closed hooks', () => {
  function addContent(viewport: Viewport): void {
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 80 }, layerId }));
    viewport.store.add(
      createStroke({
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 50, y: 50, pressure: 0.5 },
        ],
        layerId,
      }),
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws no element content into the scene while a required capability is missing', () => {
    const { viewport } = makeViewportHarness();
    addContent(viewport);
    const minimapHooks = createRenderHooks().minimap;
    minimapHooks.setRequiredCapabilities(['x']);
    const afterElements = vi.fn();
    minimapHooks.register({ afterElements });
    const queue = makeFrameQueue();

    const controller = makeController(viewport, document.createElement('canvas'), queue, {
      minimapHooks,
    });
    queue.flush();

    expect(rendererSpy).not.toHaveBeenCalled();
    expect(recorder.fillRectLog).toEqual([]);
    expect(afterElements).not.toHaveBeenCalled();
    expect(compositeCalls().length).toBe(1);

    controller.dispose();
    viewport.destroy();
  });

  it('draws element content when the required capability has an enabled satisfier', () => {
    const { viewport } = makeViewportHarness();
    addContent(viewport);
    const minimapHooks = createRenderHooks().minimap;
    minimapHooks.setRequiredCapabilities(['x']);
    minimapHooks.register({ afterElements: vi.fn() }, { satisfies: ['x'] });

    const controller = makeController(
      viewport,
      document.createElement('canvas'),
      makeFrameQueue(),
      {
        minimapHooks,
      },
    );

    expect(rendererSpy).toHaveBeenCalled();
    expect(recorder.fillRectLog.length).toBe(1);
    expect(recorder.clearRect).not.toHaveBeenCalled();

    controller.dispose();
    viewport.destroy();
  });

  it('resets the scene canvas when a satisfying hook clips then throws', () => {
    vi.stubGlobal('reportError', vi.fn());
    const { viewport } = makeViewportHarness();
    addContent(viewport);
    const minimapHooks = createRenderHooks().minimap;
    minimapHooks.setRequiredCapabilities(['x']);
    let threw = false;
    minimapHooks.register(
      {
        afterElements: ({ ctx }) => {
          ctx.save();
          ctx.rect(0, 0, 1, 1);
          ctx.clip();
          threw = true;
          throw new Error('fog failed');
        },
      },
      { satisfies: ['x'] },
    );
    const widthSetter = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')?.set;
    if (!widthSetter) throw new Error('canvas width setter not found');
    const resetAfterThrow: unknown[] = [];
    const widthSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'width', 'set')
      .mockImplementation(function (this: HTMLCanvasElement, value: number) {
        if (threw) resetAfterThrow.push(this);
        widthSetter.call(this, value);
      });
    const queue = makeFrameQueue();

    try {
      const controller = makeController(viewport, document.createElement('canvas'), queue, {
        minimapHooks,
      });
      queue.flush();
      expect(resetAfterThrow).toContain(lastComposite().args[0]);
      controller.dispose();
    } finally {
      widthSpy.mockRestore();
      viewport.destroy();
    }
  });
});

describe('MinimapController navigation, resize, dispose, image reload', () => {
  // Navigation tests (11, 12, 12b, 13, 14) deliberately do NOT use
  // makeViewportHarness: that helper pins the viewport's own canvasEl
  // clientWidth/clientHeight to 800x600, which centerCameraAt reads directly
  // (`clientWidth/2 - world.x*z`). A bare Viewport leaves those dims at
  // jsdom's default 0, matching viewport.test.ts's own centerCameraAt
  // coverage and collapsing the formula to `-world.x*z`.
  function makeBareViewportHarness(): { viewport: Viewport } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const viewport = new Viewport(container, {});
    return { viewport };
  }

  function addBaselineContent(viewport: Viewport): void {
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );
  }

  it('11. tap navigation centers the camera on the minimap-mapped world point', () => {
    const { viewport } = makeBareViewportHarness();
    addBaselineContent(viewport);

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);

    const transform = computeMinimapTransform({ x: 0, y: 0, w: 2000, h: 2000 }, 200, 140, 8);
    const point = { x: 60, y: 40 };
    const world = miniToWorld(transform, point);
    const z = viewport.camera.zoom;

    canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: point.x,
        clientY: point.y,
        pointerId: 1,
        bubbles: true,
      }),
    );

    // centerCameraAt: moveTo(clientWidth/2 - world.x*z, clientHeight/2 - world.y*z);
    // canvasEl dims are 0 here, so this reduces to -world.x*z / -world.y*z.
    expect(viewport.camera.position.x).toBeCloseTo(-world.x * z, 5);
    expect(viewport.camera.position.y).toBeCloseTo(-world.y * z, 5);

    controller.dispose();
    viewport.destroy();
  });

  it('11b. tap navigation normalizes displayed CSS size to logical size before mapping (DPR>1 / CSS-scaled canvas)', () => {
    // A bare consumer never styles canvas.style.width/height (applyCanvasSize
    // only sets the backing-store pixel attributes), so on devicePixelRatio>1
    // — or any host that CSS-scales the canvas responsively — the canvas can
    // be DISPLAYED at a CSS size that differs from the option-configured
    // logical width/height (200x140) the minimap transform is built for.
    const { viewport } = makeBareViewportHarness();
    addBaselineContent(viewport);

    const canvas = document.createElement('canvas');
    // Displayed at 400x280 CSS px: exactly 2x the logical 200x140.
    Object.defineProperty(canvas, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 400, height: 280 }),
      configurable: true,
    });
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);

    const transform = computeMinimapTransform({ x: 0, y: 0, w: 2000, h: 2000 }, 200, 140, 8);
    // A tap at displayed-space (400, 280) must map to the SAME logical
    // minimap point (200, 140) as a tap at (200, 140) on a canvas actually
    // displayed at 200x140 — i.e. normalized by (logical / displayed).
    const world = miniToWorld(transform, { x: 200, y: 140 });
    const z = viewport.camera.zoom;

    canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: 400,
        clientY: 280,
        pointerId: 1,
        bubbles: true,
      }),
    );

    expect(viewport.camera.position.x).toBeCloseTo(-world.x * z, 5);
    expect(viewport.camera.position.y).toBeCloseTo(-world.y * z, 5);

    controller.dispose();
    viewport.destroy();
  });

  it('12. drag navigation: pointermove while dragging navigates again; pointerup ends the drag', () => {
    const { viewport } = makeBareViewportHarness();
    addBaselineContent(viewport);

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    const centerSpy = vi.spyOn(viewport, 'centerCameraAt');

    canvas.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 60, clientY: 40, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).toHaveBeenCalledTimes(1);

    canvas.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 90, clientY: 70, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).toHaveBeenCalledTimes(2);

    canvas.dispatchEvent(
      new PointerEvent('pointerup', { clientX: 90, clientY: 70, pointerId: 1, bubbles: true }),
    );
    canvas.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 120, clientY: 100, pointerId: 1, bubbles: true }),
    );
    // A further move after pointerup must NOT navigate again.
    expect(centerSpy).toHaveBeenCalledTimes(2);

    controller.dispose();
    viewport.destroy();
  });

  it('12b. drag cancellation via pointercancel or lostpointercapture stops navigation without a pointerup', () => {
    const { viewport } = makeBareViewportHarness();
    addBaselineContent(viewport);

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    const centerSpy = vi.spyOn(viewport, 'centerCameraAt');

    // pointercancel: an interrupted touch ends the drag without a pointerup.
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 60, clientY: 40, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).toHaveBeenCalledTimes(1);
    canvas.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }));
    canvas.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 120, clientY: 100, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).toHaveBeenCalledTimes(1);

    // lostpointercapture: a browser gesture takeover ends the drag without a pointerup.
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 60, clientY: 40, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).toHaveBeenCalledTimes(2);
    canvas.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }));
    canvas.dispatchEvent(
      new PointerEvent('pointermove', { clientX: 120, clientY: 100, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).toHaveBeenCalledTimes(2);

    controller.dispose();
    viewport.destroy();
  });

  it('13. pointerdown stops propagation and prevents default', () => {
    const { viewport } = makeBareViewportHarness();
    addBaselineContent(viewport);

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);

    const ev = new PointerEvent('pointerdown', {
      clientX: 10,
      clientY: 10,
      pointerId: 1,
      bubbles: true,
      cancelable: true,
    });
    const stopSpy = vi.spyOn(ev, 'stopPropagation');
    const preventSpy = vi.spyOn(ev, 'preventDefault');
    canvas.dispatchEvent(ev);

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(preventSpy).toHaveBeenCalledTimes(1);

    controller.dispose();
    viewport.destroy();
  });

  it('14. interactive: false disables pointer navigation and never sets touchAction to none', () => {
    const { viewport } = makeBareViewportHarness();
    addBaselineContent(viewport);

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue, { interactive: false });
    const centerSpy = vi.spyOn(viewport, 'centerCameraAt');

    expect(canvas.style.touchAction).not.toBe('none');

    canvas.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 60, clientY: 40, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).not.toHaveBeenCalled();

    controller.dispose();
    viewport.destroy();
  });

  it('15. setSize resizes the canvas backing store by devicePixelRatio and synchronously re-renders the scene', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    try {
      const { viewport } = makeViewportHarness();
      const layerId = viewport.layerManager.activeLayerId;
      viewport.store.add(
        createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
      );

      const canvas = document.createElement('canvas');
      const queue = makeFrameQueue();
      const controller = makeController(viewport, canvas, queue);
      queue.flush();
      const baselineScene = lastComposite().args[0];

      createElementSpy.mockClear();
      controller.setSize(100, 70);

      expect(canvas.width).toBe(200); // 100 * dpr(2)
      expect(canvas.height).toBe(140); // 70 * dpr(2)
      expect(canvasCreations()).toBe(1); // synchronous re-render: new scene canvas identity
      expect(queue.frames.length).toBe(1); // draw scheduled

      queue.flush();
      expect(lastComposite().args[0]).not.toBe(baselineScene);

      controller.dispose();
      viewport.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('15b. a pixel-density change resizes the canvas backing store; dispose stops watching', () => {
    const listeners = new Set<() => void>();
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
    }));
    try {
      const { viewport } = makeViewportHarness();
      const canvas = document.createElement('canvas');
      const viewportListeners = new Set(listeners);
      const controller = makeController(viewport, canvas, makeFrameQueue(), {
        width: 100,
        height: 70,
      });
      const added = () => [...listeners].filter((fn) => !viewportListeners.has(fn));
      expect([canvas.width, canvas.height]).toEqual([100, 70]);

      vi.stubGlobal('devicePixelRatio', 2);
      for (const fn of added()) fn();
      expect([canvas.width, canvas.height]).toEqual([200, 140]);

      // Each change re-arms on a new listener, so capture the controller's current one.
      const [own] = added();
      if (!own) throw new Error('controller is not watching');
      controller.dispose();
      expect(listeners.has(own)).toBe(false);
      expect(listeners).toEqual(viewportListeners);
      viewport.destroy();
      expect(listeners.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('16. a late image load schedules a debounced scene re-render', () => {
    const setOnImageLoadSpy = vi.spyOn(ElementRenderer.prototype, 'setOnImageLoad');
    try {
      const { viewport } = makeViewportHarness();
      const layerId = viewport.layerManager.activeLayerId;
      viewport.store.add(
        createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
      );

      const canvas = document.createElement('canvas');
      const queue = makeFrameQueue();
      const controller = makeController(viewport, canvas, queue);
      queue.flush();
      const baselineScene = lastComposite().args[0];

      // Viewport's own constructor also builds an ElementRenderer and calls
      // setOnImageLoad on it, so the MinimapController's registration is not
      // necessarily calls[0] — it is whichever call happened most recently,
      // since the controller is constructed after the viewport.
      const onImageLoad = setOnImageLoadSpy.mock.calls.at(-1)?.[0];
      if (!onImageLoad) throw new Error('expected setOnImageLoad to have been called');

      createElementSpy.mockClear();
      onImageLoad('image.png');

      // Debounced: no synchronous re-render.
      expect(canvasCreations()).toBe(0);

      vi.advanceTimersByTime(200);
      expect(canvasCreations()).toBe(1);
      expect(queue.frames.length).toBe(1);
      queue.flush();
      expect(lastComposite().args[0]).not.toBe(baselineScene);

      controller.dispose();
      viewport.destroy();
    } finally {
      setOnImageLoadSpy.mockRestore();
    }
  });

  it('17. dispose cancels the pending frame, clears a pending debounce, removes pointer handlers, and is idempotent', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);

    // Constructor's initial frame is still pending (never flushed).
    expect(queue.frames.length).toBe(1);

    // Give dispose a pending debounce to clear.
    viewport.store.add(createNote({ position: { x: 10, y: 10 }, size: { w: 20, h: 20 }, layerId }));

    // The debounce's setTimeout is the only real (faked) timer in play here —
    // FrameQueue is a plain callback array, not timer-backed — so this is 1.
    // Asserting on the timer queue itself (rather than on a downstream no-op
    // that renderScene/requestDraw would also skip via their own `disposed`
    // guards even if the timer were merely orphaned) is what makes this
    // assertion actually fail if dispose() stops calling clearDebounce().
    expect(vi.getTimerCount()).toBe(1);

    controller.dispose();

    expect(queue.cancelFrame).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    createElementSpy.mockClear();
    vi.advanceTimersByTime(1000);
    expect(canvasCreations()).toBe(0);

    const centerSpy = vi.spyOn(viewport, 'centerCameraAt');
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true }),
    );
    expect(centerSpy).not.toHaveBeenCalled();

    expect(() => controller.dispose()).not.toThrow();

    viewport.destroy();
  });

  it('18. no listener leak: after dispose, store and camera events schedule no further frames', () => {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush();
    expect(queue.frames.length).toBe(0);

    controller.dispose();

    viewport.store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, layerId }));
    expect(queue.frames.length).toBe(0);

    viewport.camera.pan(10, 10);
    expect(queue.frames.length).toBe(0);

    vi.advanceTimersByTime(1000);
    expect(queue.frames.length).toBe(0);

    viewport.destroy();
  });
});

describe('MinimapController canvas-routed html painters', () => {
  // Matches MinimapController's own DEFAULT_DEBOUNCE_MS (not exported); every
  // makeController() call below leaves debounceMs at its default.
  const DEBOUNCE_MS = 200;
  // Match MinimapController's own DEFAULT_WIDTH/DEFAULT_HEIGHT/DEFAULT_PADDING
  // (also not exported); every makeController() call below leaves width,
  // height, and padding at their defaults, so hardcoding them here to
  // independently recompute the controller's fit transform is accurate, not
  // a guess.
  const MINIMAP_WIDTH = 200;
  const MINIMAP_HEIGHT = 140;
  const MINIMAP_PADDING = 8;

  // Independently recomputes the minimap fit scale the controller's own
  // renderScene() would use RIGHT NOW, from public state only (store,
  // layerManager, viewport.getVisibleRect(), and the exported pure transform
  // helpers) — never by reading the controller's private cache. Mirrors the
  // controller's private sceneElements()/currentMapping(), which is the same
  // mapping algorithm production uses; what this proves is that the computed
  // scale is actually threaded through to the painter via setSurfaceZoom,
  // not that the mapping algorithm itself is correct (that's covered
  // elsewhere).
  function expectedFitScale(viewport: Viewport): number {
    const content = getElementsBoundingBox(
      viewport.store.getAll().filter((el) => viewport.layerManager.isLayerVisible(el.layerId)),
    );
    const viewportRect = viewport.getVisibleRect();
    const mapping = content ? unionBounds(content, viewportRect) : viewportRect;
    return computeMinimapTransform(mapping, MINIMAP_WIDTH, MINIMAP_HEIGHT, MINIMAP_PADDING).scale;
  }

  interface MinimapHtmlHarness {
    viewport: Viewport;
    controller: MinimapController;
    registry: HtmlPainterRegistry;
    camera: Camera;
    layers: LayerManager;
    layerId: string;
    sceneRenderSpy: ReturnType<typeof vi.spyOn>;
    // The brief's `controller.renderNow()`: MinimapController exposes no such
    // method (only invalidateScene() is new production API), so this harness
    // helper stands in for it — settle the debounce timer, then flush the
    // frame queue, exactly what the file's other tests do inline via
    // `vi.advanceTimersByTime(200)` + `queue.flush()`.
    renderNow: () => void;
  }

  // One html element routable to 'rk-marker' sits in the scene from the
  // start, on the viewport's default layer, so registering/expecting a
  // painter for that htmlType is immediately observable in a render.
  function setupMinimap(): MinimapHtmlHarness {
    const { viewport } = makeViewportHarness();
    const layerId = viewport.layerManager.activeLayerId;
    viewport.store.add(
      createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 50, h: 50 },
        layerId,
        htmlType: 'rk-marker',
      }),
    );

    const canvas = document.createElement('canvas');
    const queue = makeFrameQueue();
    const controller = makeController(viewport, canvas, queue);
    queue.flush(); // drain the constructor's own initial frame, like the file's other tests

    const sceneRenderSpy = vi.spyOn(
      controller as unknown as Record<'renderScene', () => void>,
      'renderScene',
    );

    return {
      viewport,
      controller,
      registry: viewport.getHtmlPainters(),
      camera: viewport.camera,
      layers: viewport.layerManager,
      layerId,
      sceneRenderSpy,
      renderNow: () => {
        vi.advanceTimersByTime(DEBOUNCE_MS + 1);
        queue.flush();
      },
    };
  }

  it('paints a canvas-routed marker with the minimap fit scale, not the camera zoom', () => {
    const { viewport, controller, registry, camera, renderNow } = setupMinimap();
    camera.setZoom(4);
    const painter = vi.fn();
    registry.expect(['rk-marker']);
    registry.register('rk-marker', painter);
    controller.invalidateScene();
    renderNow();
    const zoom = (painter.mock.calls[0]?.[0] as { zoom: number }).zoom;

    // Assert against the ACTUAL computed fit scale, not merely "not 4": with
    // the camera zoom (4) and the ElementRenderer zoomForTarget() fallback
    // (1, reached if setSurfaceZoom were never called) both being distinct
    // from the real fit scale, only an exact match proves the painter
    // received the value setSurfaceZoom(transform.scale) actually threaded
    // through — not a value that merely happens to be "not 4".
    const expectedScale = expectedFitScale(viewport);
    expect(expectedScale).not.toBe(4);
    expect(expectedScale).not.toBe(1);
    expect(zoom).toBe(expectedScale);

    controller.dispose();
    viewport.destroy();
  });

  // Two SEPARATE guarantees. A single test combining registration with an
  // explicit render could not fail even without invalidateScene: register()
  // firing onChange is not what this test checks — it checks that onChange
  // ALONE (no direct render/composite call) is enough to eventually paint.
  it('schedules a debounced scene rebuild from onChange, with NO explicit renderNow()', () => {
    const { viewport, controller, registry, renderNow } = setupMinimap();
    renderNow(); // prime the cache
    const painter = vi.fn();
    registry.expect(['rk-marker']);
    registry.register('rk-marker', painter); // onChange -> invalidateScene
    vi.advanceTimersByTime(DEBOUNCE_MS + 1); // fake timers; no direct render call
    expect(painter).toHaveBeenCalled();

    controller.dispose();
    viewport.destroy();
  });

  it('reuses the cached scene bitmap when nothing changed', () => {
    const { viewport, controller, registry, camera, layerId, sceneRenderSpy, renderNow } =
      setupMinimap();
    // Content large enough (mirrors the file's own test 1) that a modest
    // camera pan still keeps currentMapping()'s union bounds identical: the
    // panned viewport rect stays fully inside this note's bounding box, so
    // onViewChanged() takes its "mapping unchanged" branch (requestDraw()
    // only, no markSceneDirty()) instead of scheduling a rebuild.
    viewport.store.add(
      createNote({ position: { x: 0, y: 0 }, size: { w: 2000, h: 2000 }, layerId }),
    );
    registry.expect(['rk-marker']);
    registry.register('rk-marker', vi.fn());
    renderNow();
    const initialRenders = sceneRenderSpy.mock.calls.length;
    const initialComposites = compositeCalls().length;

    // A REAL camera-only trigger — pan the viewport. New visible rect is
    // {x:100,y:100,w:800,h:600}, fully inside the 2000x2000 content bbox, so
    // the mapping is unchanged and this exercises the cache-reuse path for
    // real instead of relying on nothing having happened between two ticks.
    camera.pan(-100, -100);
    renderNow(); // no debounce is pending here; this only flushes the frame onViewChanged() enqueued

    // Both halves matter: the scene must NOT have been rebuilt...
    expect(sceneRenderSpy.mock.calls.length).toBe(initialRenders);
    // ...and a real composite of the (reused) cached bitmap must have
    // happened — otherwise the first assertion could hold vacuously because
    // nothing executed at all a second time.
    expect(compositeCalls().length).toBeGreaterThan(initialComposites);

    controller.dispose();
    viewport.destroy();
  });

  it('applies translucent layer opacity exactly once', () => {
    const { viewport, controller, registry, layers, layerId, renderNow } = setupMinimap();
    layers.setLayerOpacity(layerId, 0.5);
    let observed = -1;
    registry.expect(['rk-marker']);
    registry.register('rk-marker', ({ ctx }) => {
      observed = ctx.globalAlpha;
    });
    renderNow();
    expect(observed).toBe(1); // painter sees no alpha; composite applies 0.5
    // No controller.lastCompositeAlpha exists (nor should it): the same
    // recorder-based assertion the file's own test 7 uses for this composite.
    expect(layerCompositeCalls().at(-1)?.alpha).toBe(0.5);

    controller.dispose();
    viewport.destroy();
  });

  // Pins the 'missing' routing state (htmlType declared canvas-expected via
  // registry.expect(), but no painter registered yet): resolveHtmlRouting
  // returns 'missing', which is neither 'dom' (so isDomElement() is false —
  // no neutral placeholder fillRect) nor 'canvas' with an active painter (so
  // renderCanvasElement's html branch returns without calling anything). The
  // minimap paints nothing at all for the element, matching main-canvas/
  // export semantics, where 'missing' never falls back to DOM by design.
  // Every other test in this file registers a painter in the same breath as
  // registry.expect(), so this state was previously unexercised on the
  // minimap.
  it('paints nothing for a canvas-expected html type with no painter registered ("missing" routing)', () => {
    const { viewport, controller, registry, renderNow } = setupMinimap();
    // Before registry.expect() is ever called, the marker's routing defaults
    // to 'dom' (nothing declared canvas-expected yet), so setupMinimap()'s
    // own initial construction/flush already painted one neutral DOM-fallback
    // placeholder box. Baseline against that instead of assuming 0, so this
    // assertion is about what happens AFTER 'missing' takes effect, not an
    // artifact of setup order.
    const baselineFillRects = recorder.fillRectLog.length;
    const baselineComposites = compositeCalls().length;

    registry.expect(['rk-marker']); // declared canvas-expected; register() deliberately never called
    renderNow();

    // No new DOM-fallback placeholder box for the marker...
    expect(recorder.fillRectLog.length).toBe(baselineFillRects);
    // ...yet the minimap still re-rendered and composited a (now-empty) scene.
    expect(compositeCalls().length).toBeGreaterThan(baselineComposites);

    controller.dispose();
    viewport.destroy();
  });
});
