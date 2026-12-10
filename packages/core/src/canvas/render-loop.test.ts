/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { RenderLoop } from './render-loop';
import { MarginViewport } from './margin-viewport';
import type { Camera } from './camera';
import type { Background } from './background';
import type { ElementStore } from '../elements/element-store';
import type { ElementRenderer } from '../elements/element-renderer';
import type { ToolManager } from '../tools/tool-manager';
import type { LayerManager } from '../layers/layer-manager';
import type { DomNodeManager } from './dom-node-manager';
import type { LayerCache } from './layer-cache';
import type { HybridRenderSurface } from './hybrid-render-surface';
import { createRenderHooks } from './render-hooks';
import type { RenderHooks, ViewportRenderHooks } from './render-hooks';
import { ElementStore as RealElementStore } from '../elements/element-store';
import { LayerManager as RealLayerManager } from '../layers/layer-manager';
import { LayerCache as RealLayerCache } from './layer-cache';
import {
  createArrow,
  createHtmlElement,
  createNote,
  createShape,
  createStroke,
} from '../elements/element-factory';
import { DEFAULT_THEME, resolveTheme } from './theme';
import { getElbowRoute, invalidateElbowRoutes } from '../elements/elbow-cache';
import type { ExtensionElementEnvelope } from '../elements/types';
import { ElementRegistry } from '../elements/element-registry';
import { createTestBoxRegistry } from '../test-helpers/test-box-type';
import { DomNodeManager as RealDomNodeManager } from './dom-node-manager';

function createMockDeps() {
  const canvasEl = document.createElement('canvas');

  const camera = {
    position: { x: 0, y: 0 },
    zoom: 1,
    screenToWorld: vi.fn().mockReturnValue({ x: 0, y: 0 }),
  } as unknown as Camera;

  const background = {
    render: vi.fn(),
  } as unknown as Background;

  const elements = [
    {
      id: 'el-1',
      type: 'stroke',
      layerId: 'default',
      position: { x: 0, y: 0 },
      points: [{ x: 0, y: 0, pressure: 1 }],
    },
    {
      id: 'el-2',
      type: 'note',
      layerId: 'default',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
    },
  ];

  const store = {
    getAll: vi.fn().mockReturnValue(elements),
    getElementsByType: vi.fn().mockReturnValue([]),
    getEffectiveClip: vi.fn().mockReturnValue(null),
  } as unknown as ElementStore;

  const renderer = {
    setCanvasSize: vi.fn(),
    isDomElement: vi.fn(
      (el: { type: string }) => el.type === 'note' || el.type === 'html' || el.type === 'text',
    ),
    isFullCanvasElement: vi.fn().mockReturnValue(false),
    renderCanvasElement: vi.fn(),
    renderExtensionWithBounds: vi.fn(),
  } as unknown as ElementRenderer;

  const toolManager = {
    activeTool: null,
  } as unknown as ToolManager;

  const layerManager = {
    isLayerVisible: vi.fn().mockReturnValue(true),
    getLayers: vi.fn().mockReturnValue([{ id: 'default', opacity: 1 }]),
  } as unknown as LayerManager;

  const domNodeManager = {
    syncDomNode: vi.fn(),
    hideDomNode: vi.fn(),
  } as unknown as DomNodeManager;

  const offCanvas = document.createElement('canvas');
  offCanvas.width = 800;
  offCanvas.height = 600;
  const offCtx = {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    drawImage: vi.fn(),
  };

  const layerCache = {
    isDirty: vi.fn().mockReturnValue(true),
    markDirty: vi.fn(),
    markClean: vi.fn(),
    markAllDirty: vi.fn(),
    getCanvas: vi.fn().mockReturnValue(offCanvas),
    getContext: vi.fn().mockReturnValue(offCtx),
    resize: vi.fn(),
    retain: vi.fn(),
    clear: vi.fn(),
  } as unknown as LayerCache;

  const marginViewport = new MarginViewport(256);
  marginViewport.setViewport(800, 600, 1);

  const hybridSurface = {
    beginFrame: vi.fn(),
    getContext: vi.fn().mockReturnValue(mockCtx()),
  } as unknown as HybridRenderSurface;

  return {
    canvasEl,
    camera,
    background,
    store,
    renderer,
    toolManager,
    layerManager,
    domNodeManager,
    layerCache,
    marginViewport,
    hybridSurface,
  };
}

function mockCtx(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    setTransform: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    canvas: { width: 300, height: 150 },
  } as unknown as CanvasRenderingContext2D;
}

interface ClipState {
  clips: number;
  scale: number;
}

// A 2d context modelling the clip/scale state stack; reassigning its canvas width resets it.
function statefulCtx(canvas: { width: number; height: number } = { width: 300, height: 150 }) {
  let state: ClipState = { clips: 0, scale: 1 };
  const stack: ClipState[] = [];
  const fills: ClipState[] = [];
  let resets = 0;
  const reset = (): void => {
    resets++;
    state = { clips: 0, scale: 1 };
    stack.length = 0;
  };
  let width = canvas.width;
  Object.defineProperty(canvas, 'width', {
    configurable: true,
    get: () => width,
    set: (value: number) => {
      width = value;
      reset();
    },
  });
  const ctx = {
    ...mockCtx(),
    canvas,
    fillStyle: '',
    save: () => stack.push({ ...state }),
    restore: () => {
      state = stack.pop() ?? state;
    },
    rect: vi.fn(),
    clip: () => {
      state.clips++;
    },
    scale: (x: number) => {
      state.scale *= x;
    },
    setTransform: (a: number) => {
      state.scale = a;
    },
    fillRect: () => fills.push({ ...state }),
  } as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    fills,
    depth: () => stack.length,
    state: () => ({ ...state }),
    resets: () => resets,
  };
}

function clipThenThrow(ctx: CanvasRenderingContext2D): never {
  ctx.save();
  ctx.rect(0, 0, 1, 1);
  ctx.clip();
  ctx.save();
  throw new Error('hook failed');
}

describe('RenderLoop', () => {
  let deps: ReturnType<typeof createMockDeps>;
  let renderLoop: RenderLoop;

  beforeAll(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx() as never);
  });

  beforeEach(() => {
    deps = createMockDeps();
    renderLoop = new RenderLoop(deps);
  });

  it('skips a fail-closed canvas descendant instead of treating it as unclipped', () => {
    vi.mocked(deps.store.getEffectiveClip).mockReturnValue(undefined);
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.renderer.renderCanvasElement).not.toHaveBeenCalled();
  });

  it('applies the same world clip in cached, live/hybrid, and DOM frame paths', () => {
    const clip = { x: 12, y: 14, w: 30, h: 40 };
    const cacheCtx = mockCtx();
    vi.mocked(deps.layerCache.getContext).mockReturnValue(cacheCtx);
    vi.mocked(deps.store.getEffectiveClip).mockImplementation((id) =>
      id === 'parent' || id === 'canvas' || id === 'dom' ? clip : null,
    );
    vi.mocked(deps.store.getAll).mockReturnValue([
      {
        id: 'parent',
        type: 'shape',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 80, h: 80 },
      },
      {
        id: 'dom',
        type: 'note',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 80, h: 80 },
      },
      {
        id: 'canvas',
        type: 'shape',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 80, h: 80 },
      },
    ] as never);
    const hybridCtx = mockCtx();
    vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hybridCtx);

    renderLoop.requestRender();
    renderLoop.flush();

    expect(cacheCtx.rect).toHaveBeenCalledWith(clip.x, clip.y, clip.w, clip.h);
    expect(hybridCtx.rect).toHaveBeenCalledWith(clip.x, clip.y, clip.w, clip.h);
    expect(deps.domNodeManager.syncDomNode).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'dom' }),
      2,
      1,
      clip,
    );
    expect(deps.renderer.renderCanvasElement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'parent' }),
    );
  });

  it('draws axis-aligned arrows and a straight stroke inside a frame clip', () => {
    const clip = { x: 0, y: 0, w: 200, h: 200 };
    vi.mocked(deps.layerCache.getContext).mockReturnValue(mockCtx());
    vi.mocked(deps.store.getEffectiveClip).mockReturnValue(clip);
    vi.mocked(deps.store.getAll).mockReturnValue([
      {
        ...createArrow({ from: { x: 20, y: 50 }, to: { x: 180, y: 50 }, layerId: 'default' }),
        id: 'horizontal',
      },
      {
        ...createArrow({ from: { x: 100, y: 20 }, to: { x: 100, y: 180 }, layerId: 'default' }),
        id: 'vertical',
      },
      {
        ...createStroke({
          points: [
            { x: 20, y: 120, pressure: 0.5 },
            { x: 180, y: 120, pressure: 0.5 },
          ],
          layerId: 'default',
        }),
        id: 'stroke',
      },
      {
        ...createArrow({ from: { x: 300, y: 50 }, to: { x: 400, y: 50 }, layerId: 'default' }),
        id: 'outside',
      },
    ]);

    renderLoop.requestRender();
    renderLoop.flush();

    const rendered = vi
      .mocked(deps.renderer.renderCanvasElement)
      .mock.calls.map(([, element]) => element.id);
    expect(rendered).toContain('horizontal');
    expect(rendered).toContain('vertical');
    expect(rendered).toContain('stroke');
    expect(rendered).not.toContain('outside');
  });

  it('keeps clipped renderer save/restore balanced and hides DOM nodes with empty clips', () => {
    const clip = { x: 5, y: 5, w: 20, h: 20 };
    const cacheCtx = statefulCtx();
    vi.mocked(deps.layerCache.getContext).mockReturnValue(cacheCtx.ctx);
    vi.mocked(deps.store.getEffectiveClip).mockImplementation((id) =>
      id === 'hidden' ? undefined : id === 'canvas' ? clip : null,
    );
    vi.mocked(deps.store.getAll).mockReturnValue([
      {
        id: 'canvas',
        type: 'shape',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 80, h: 80 },
      },
      {
        id: 'hidden',
        type: 'note',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 80, h: 80 },
      },
    ] as never);
    renderLoop.requestRender();
    renderLoop.flush();
    expect(cacheCtx.depth()).toBe(0);
    expect(cacheCtx.state().clips).toBe(0);
    expect(deps.domNodeManager.hideDomNode).toHaveBeenCalledWith('hidden');
  });

  it('hides triple-disjoint DOM geometry and explicitly clears a stale frame clip', () => {
    const dom = {
      id: 'dom',
      type: 'note',
      layerId: 'default',
      position: { x: 0, y: 0 },
      size: { w: 20, h: 20 },
    };
    vi.mocked(deps.store.getAll).mockReturnValue([dom] as never);
    vi.mocked(deps.store.getEffectiveClip).mockReturnValue({ x: 100, y: 100, w: 20, h: 20 });
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.domNodeManager.hideDomNode).toHaveBeenCalledWith(dom.id);

    vi.mocked(deps.store.getEffectiveClip).mockReturnValue(null);
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.domNodeManager.syncDomNode).toHaveBeenLastCalledWith(dom, 1, 1, null);
  });

  it('requestRender marks as dirty', () => {
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.background.render).toHaveBeenCalled();
  });

  it('flush does nothing when not dirty', () => {
    renderLoop.flush();
    expect(deps.background.render).not.toHaveBeenCalled();
  });

  it('renders background', () => {
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.background.render).toHaveBeenCalledWith(expect.anything(), deps.camera);
  });

  it('notifies after a successful full frame', () => {
    const complete = vi.fn();
    const loop = new RenderLoop({ ...deps, onFullFrame: complete });
    loop.requestRender();
    loop.flush();
    expect(complete).toHaveBeenCalledOnce();
  });

  it('does not notify for an overlay-only frame', () => {
    const complete = vi.fn();
    const renderOverlay = vi.fn();
    const loop = new RenderLoop({ ...deps, onFullFrame: complete });
    (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
    loop.requestRender();
    loop.flush();
    loop.requestOverlayRender();
    loop.flush();
    expect(complete).toHaveBeenCalledOnce();
    expect(renderOverlay).toHaveBeenCalledTimes(2);
  });

  it('does not notify when the base canvas has no context', () => {
    const complete = vi.fn();
    Object.defineProperty(deps.canvasEl, 'getContext', { value: () => null });
    const loop = new RenderLoop({ ...deps, onFullFrame: complete });
    loop.requestRender();
    loop.flush();
    expect(complete).not.toHaveBeenCalled();
  });

  it('does not notify when a full frame throws', () => {
    const complete = vi.fn();
    vi.mocked(deps.background.render).mockImplementation(() => {
      throw new Error('render failed');
    });
    const loop = new RenderLoop({ ...deps, onFullFrame: complete });
    loop.requestRender();
    expect(() => loop.flush()).toThrow('render failed');
    expect(complete).not.toHaveBeenCalled();
  });

  it('calls renderCanvasElement for non-DOM elements', () => {
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.renderer.renderCanvasElement).toHaveBeenCalled();
  });

  it('calls domNodeManager.syncDomNode for DOM elements', () => {
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.domNodeManager.syncDomNode).toHaveBeenCalled();
  });

  it('places canvas content between DOM elements in matching paint strata', () => {
    vi.mocked(deps.store.getAll).mockReturnValue([
      {
        id: 'dom-low',
        type: 'note',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
      },
      {
        id: 'canvas-middle',
        type: 'shape',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
      },
      {
        id: 'canvas-middle-2',
        type: 'shape',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
      },
      {
        id: 'dom-high',
        type: 'note',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
      },
    ] as never);

    renderLoop.requestRender();
    renderLoop.flush();

    expect(deps.domNodeManager.syncDomNode).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'dom-low' }),
      1,
      1,
      null,
    );
    expect(deps.hybridSurface.beginFrame).toHaveBeenCalledWith(new Set([2]), 300, 150);
    expect(deps.hybridSurface.getContext).toHaveBeenCalledWith(2);
    expect(deps.domNodeManager.syncDomNode).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'dom-high' }),
      4,
      1,
      null,
    );
    expect(deps.hybridSurface.getContext).toHaveBeenCalledTimes(1);
  });

  describe('hybrid stratum layer opacity', () => {
    function recordingCtx(): {
      ctx: CanvasRenderingContext2D;
      drawImageAlphas: unknown[];
      drawImageArgs: unknown[][];
    } {
      const drawImageAlphas: unknown[] = [];
      const drawImageArgs: unknown[][] = [];
      const ctx = {
        globalAlpha: 1,
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        translate: vi.fn(),
        clearRect: vi.fn(),
        setTransform: vi.fn(),
        drawImage: vi.fn((...args: unknown[]) => {
          drawImageAlphas.push(ctx.globalAlpha);
          drawImageArgs.push(args);
        }),
      };
      return { ctx: ctx as unknown as CanvasRenderingContext2D, drawImageAlphas, drawImageArgs };
    }

    function hybridPair(): { note: unknown; canvasEl: unknown } {
      return {
        note: {
          id: 'dom-first',
          type: 'note',
          layerId: 'default',
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
        },
        canvasEl: {
          id: 'marker',
          type: 'html',
          layerId: 'default',
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
        },
      };
    }

    it('paints canvas-routed html at alpha 1 and composites the result at layer opacity', () => {
      // The painter contract (html-paint.ts) is that layer opacity is applied by the
      // SURFACE, never handed to the painter. Pre-multiplying on the hybrid context lets
      // any painter that assigns globalAlpha wipe the layer's opacity out, so the screen
      // would disagree with both exports and the minimap.
      const { note, canvasEl } = hybridPair();
      vi.mocked(deps.store.getAll).mockReturnValue([note, canvasEl] as never);
      vi.mocked(deps.renderer.isDomElement).mockImplementation(
        (el: { type: string }) => el.type === 'note',
      );
      vi.mocked(deps.layerManager.getLayers).mockReturnValue([
        { id: 'default', opacity: 0.5 },
      ] as never);
      const { ctx: hybridCtx, drawImageAlphas } = recordingCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hybridCtx);
      const paintedAlphas: unknown[] = [];
      vi.mocked(deps.renderer.renderCanvasElement).mockImplementation(
        (ctx: CanvasRenderingContext2D, el: { type: string }) => {
          if (el.type === 'html') paintedAlphas.push(ctx.globalAlpha);
        },
      );

      renderLoop.requestRender();
      renderLoop.flush();

      expect(paintedAlphas).toEqual([1]);
      expect(drawImageAlphas).toEqual([0.5]);
    });

    it('leaves every non-html hybrid element pre-multiplied by layer opacity', () => {
      // Pre-existing behaviour for shapes/strokes/images: unchanged by the html carve-out.
      const { note } = hybridPair();
      const shape = {
        id: 'shape',
        type: 'shape',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
      };
      vi.mocked(deps.store.getAll).mockReturnValue([note, shape] as never);
      vi.mocked(deps.renderer.isDomElement).mockImplementation(
        (el: { type: string }) => el.type === 'note',
      );
      vi.mocked(deps.layerManager.getLayers).mockReturnValue([
        { id: 'default', opacity: 0.5 },
      ] as never);
      const { ctx: hybridCtx, drawImageAlphas } = recordingCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hybridCtx);
      const paintedAlphas: unknown[] = [];
      vi.mocked(deps.renderer.renderCanvasElement).mockImplementation(
        (ctx: CanvasRenderingContext2D, el: { type: string }) => {
          if (el.type === 'shape') paintedAlphas.push(ctx.globalAlpha);
        },
      );

      renderLoop.requestRender();
      renderLoop.flush();

      expect(paintedAlphas).toEqual([0.5]);
      expect(drawImageAlphas).toEqual([]); // no scratch composite for non-html
    });

    it('draws canvas-routed html straight through on a fully opaque layer', () => {
      const { note, canvasEl } = hybridPair();
      vi.mocked(deps.store.getAll).mockReturnValue([note, canvasEl] as never);
      vi.mocked(deps.renderer.isDomElement).mockImplementation(
        (el: { type: string }) => el.type === 'note',
      );
      vi.mocked(deps.layerManager.getLayers).mockReturnValue([
        { id: 'default', opacity: 1 },
      ] as never);
      const { ctx: hybridCtx, drawImageAlphas } = recordingCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hybridCtx);
      const targets: unknown[] = [];
      vi.mocked(deps.renderer.renderCanvasElement).mockImplementation(
        (ctx: CanvasRenderingContext2D, el: { type: string }) => {
          if (el.type === 'html') targets.push(ctx);
        },
      );

      renderLoop.requestRender();
      renderLoop.flush();

      expect(targets).toEqual([hybridCtx]); // cheap path: no scratch canvas at all
      expect(drawImageAlphas).toEqual([]);
    });

    it('sizes the html scratch to the element rect under pan, zoom and dpr', () => {
      // The scratch covers only the element's own device-pixel rect, the way export-svg's
      // rasterizeCanvasRoutedHtml sizes its offscreen to the element rather than the export
      // bounds. That is exact rather than approximate because paintHtmlElement clips every
      // painter to the element's rect. The offset is whole device pixels and the blit is
      // 1:1, so the raster lands on exactly the pixels a full-canvas scratch would have used.
      const { note } = hybridPair();
      const marker = {
        id: 'marker',
        type: 'html',
        layerId: 'default',
        position: { x: 10, y: 20 },
        size: { w: 10, h: 10 },
      };
      const camera = deps.camera as unknown as { position: { x: number; y: number }; zoom: number };
      camera.position.x = 30;
      camera.position.y = 40;
      camera.zoom = 2;
      vi.mocked(deps.store.getAll).mockReturnValue([note, marker] as never);
      vi.mocked(deps.renderer.isDomElement).mockImplementation(
        (el: { type: string }) => el.type === 'note',
      );
      vi.mocked(deps.layerManager.getLayers).mockReturnValue([
        { id: 'default', opacity: 0.5 },
      ] as never);
      const { ctx: hybridCtx, drawImageArgs } = recordingCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hybridCtx);
      // Every canvas in this file shares one mocked 2D context, so the scratch context is
      // reachable through canvasEl; clear it so only this frame's calls are asserted.
      const scratchCtx = deps.canvasEl.getContext('2d');
      if (!scratchCtx) throw new Error('expected the mocked 2D context');
      vi.mocked(scratchCtx.translate).mockClear();

      renderLoop.requestRender();
      renderLoop.flush();

      // world x 10..20 -> css (x*2 + 30) = 50..70 -> device 50..70 at dpr 1;
      // world y 20..30 -> css (y*2 + 40) = 80..100 -> device 80..100.
      expect(drawImageArgs).toEqual([[expect.anything(), 0, 0, 20, 20, 50, 80, 20, 20]]);
      // The scratch origin shift must PAIR with that destination, or the raster lands in
      // the wrong place; nothing else on this frame translates by a negative offset.
      expect(scratchCtx.translate).toHaveBeenCalledWith(-50, -80);
    });

    it('never hands a zero-dimension surface to drawImage when the canvas has no pixels', () => {
      // A host that hides the viewport (a tab panel going display:none) drives
      // canvasEl.width/height to 0 through the ResizeObserver -> syncCanvasSize path, and
      // that same path requests a render. Culling does NOT go degenerate with it: the
      // margin viewport's cached world band is (cssW + 2*256)/zoom, so a marker near the
      // camera still survives and the translucent-layer html branch still runs. Per the
      // spec's "check the usability of the image argument", a CANVAS source with a zero
      // width or height throws InvalidStateError (unlike an image source, which no-ops) —
      // and an exception escaping render() never reaches requestAnimationFrame(loop) in
      // start(), so the viewport would stop rendering for the rest of the session.
      const { note, canvasEl } = hybridPair();
      vi.mocked(deps.store.getAll).mockReturnValue([note, canvasEl] as never);
      vi.mocked(deps.renderer.isDomElement).mockImplementation(
        (el: { type: string }) => el.type === 'note',
      );
      vi.mocked(deps.layerManager.getLayers).mockReturnValue([
        { id: 'default', opacity: 0.5 },
      ] as never);
      const { ctx: hybridCtx, drawImageAlphas, drawImageArgs } = recordingCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hybridCtx);

      deps.canvasEl.width = 0;
      deps.canvasEl.height = 0;
      renderLoop.requestRender();
      renderLoop.flush();

      const degenerate = drawImageArgs.filter((args) => {
        const source = args[0] as { width?: number; height?: number } | undefined;
        const sourceW = args[3];
        const sourceH = args[4];
        return (
          !(typeof source?.width === 'number' && source.width >= 1) ||
          !(typeof source?.height === 'number' && source.height >= 1) ||
          (typeof sourceW === 'number' && sourceW < 1) ||
          (typeof sourceH === 'number' && sourceH < 1)
        );
      });
      expect(degenerate).toEqual([]);

      // Guard against passing vacuously: the very same setup at a real canvas size must
      // still reach the scratch composite, so "no degenerate drawImage" above is the guard
      // firing and not the branch quietly never running.
      deps.canvasEl.width = 300;
      deps.canvasEl.height = 150;
      renderLoop.requestRender();
      renderLoop.flush();
      expect(drawImageAlphas).toEqual([0.5]);
    });
  });

  it('calls domNodeManager.hideDomNode for invisible layer DOM elements', () => {
    vi.mocked(deps.layerManager.isLayerVisible).mockReturnValue(false);
    renderLoop.requestRender();
    renderLoop.flush();
    expect(deps.domNodeManager.hideDomNode).toHaveBeenCalledWith('el-2');
  });

  it('draws tool overlay when active tool has renderOverlay', () => {
    const renderOverlay = vi.fn();
    (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
    renderLoop.requestRender();
    renderLoop.flush();
    expect(renderOverlay).toHaveBeenCalled();
  });

  describe('overlay stratum', () => {
    function loopWithOverlayHook(overlay: NonNullable<ViewportRenderHooks['overlay']>): RenderLoop {
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.register({ overlay });
      return new RenderLoop({ ...deps, hooks });
    }

    it('runs overlay hooks before the active tool overlay', () => {
      const order: string[] = [];
      const overlay = vi.fn(() => order.push('hook'));
      const renderOverlay = vi.fn(() => order.push('tool'));
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
      const loop = loopWithOverlayHook(overlay);
      loop.requestRender();
      loop.flush();
      expect(order).toEqual(['hook', 'tool']);
    });

    it('routes overlay hooks through the hybrid overlay stratum without a tool overlay', () => {
      vi.mocked(deps.store.getAll).mockReturnValue([
        {
          id: 'dom-low',
          type: 'note',
          layerId: 'default',
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
        },
        {
          id: 'canvas-top',
          type: 'shape',
          layerId: 'default',
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
        },
      ] as never);
      const overlay = vi.fn();
      const loop = loopWithOverlayHook(overlay);
      loop.requestRender();
      loop.flush();
      // overlayOrder = visibleElements.length + 1 = 3 joins the strata set
      expect(deps.hybridSurface.beginFrame).toHaveBeenCalledWith(new Set([2, 3]), 300, 150);
      expect(deps.hybridSurface.getContext).toHaveBeenCalledWith(3);
      expect(overlay).toHaveBeenCalledTimes(1);
    });

    it('overlay stratum exists without hybrid content', () => {
      const baseCtx = mockCtx();
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(baseCtx as never);
      const stratumCtx = mockCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(stratumCtx);
      const renderOverlay = vi.fn();
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
      try {
        renderLoop.requestRender();
        renderLoop.flush();
        // stroke + note, no canvas content above the note: the overlay alone is order 3
        expect(deps.hybridSurface.beginFrame).toHaveBeenCalledWith(new Set([3]), 300, 150);
        expect(deps.hybridSurface.getContext).toHaveBeenCalledWith(3);
        expect(renderOverlay).toHaveBeenCalledTimes(1);
        expect(renderOverlay).toHaveBeenCalledWith(stratumCtx);
        expect(renderOverlay).not.toHaveBeenCalledWith(baseCtx);
      } finally {
        getContextSpy.mockReturnValue(mockCtx() as never);
      }
    });

    it('overlay-only frame does not touch the base canvas or layer caches', () => {
      vi.mocked(deps.store.getAll).mockReturnValue([
        {
          id: 'stroke',
          type: 'stroke',
          layerId: 'default',
          position: { x: 0, y: 0 },
          points: [{ x: 0, y: 0, pressure: 1 }],
        },
        { id: 'grid', type: 'grid', layerId: 'default', position: { x: 0, y: 0 } },
      ] as never);
      vi.mocked(deps.renderer.isFullCanvasElement).mockImplementation(
        (el: { type: string }) => el.type === 'grid',
      );
      const overlay = vi.fn();
      const renderOverlay = vi.fn();
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
      const loop = loopWithOverlayHook(overlay);
      loop.requestRender();
      loop.flush();
      expect(deps.background.render).toHaveBeenCalledTimes(1);
      expect(deps.layerCache.getCanvas).toHaveBeenCalled();
      expect(deps.renderer.renderExtensionWithBounds).toHaveBeenCalledTimes(1);
      vi.mocked(deps.layerCache.getCanvas).mockClear();
      vi.mocked(deps.layerCache.isDirty).mockClear();

      loop.requestOverlayRender();
      loop.flush();

      expect(deps.background.render).toHaveBeenCalledTimes(1);
      expect(deps.layerCache.isDirty).not.toHaveBeenCalled();
      expect(deps.layerCache.getCanvas).not.toHaveBeenCalled();
      expect(deps.renderer.renderExtensionWithBounds).toHaveBeenCalledTimes(1);
      expect(overlay).toHaveBeenCalledTimes(2);
      expect(renderOverlay).toHaveBeenCalledTimes(2);
    });

    it('overlay-only request before any full frame renders a full frame', () => {
      const renderOverlay = vi.fn();
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
      renderLoop.requestOverlayRender();
      renderLoop.flush();
      expect(deps.background.render).toHaveBeenCalledTimes(1);
      expect(renderOverlay).toHaveBeenCalledTimes(1);
    });

    it('a pending full render wins over a pending overlay render', () => {
      const renderOverlay = vi.fn();
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
      renderLoop.requestRender();
      renderLoop.flush();
      renderLoop.requestRender();
      renderLoop.requestOverlayRender();
      renderLoop.flush();
      renderLoop.flush();
      expect(deps.background.render).toHaveBeenCalledTimes(2);
      expect(renderOverlay).toHaveBeenCalledTimes(2);
    });

    it('overlay hook runs in world space', () => {
      vi.stubGlobal('devicePixelRatio', 2);
      (deps.camera as { position: { x: number; y: number }; zoom: number }).position = {
        x: 10,
        y: 20,
      };
      (deps.camera as { zoom: number }).zoom = 3;
      // Axis-aligned transform model: [scale, translateX, translateY].
      let m: [number, number, number] = [1, 0, 0];
      const stack: [number, number, number][] = [];
      const stratumCtx = {
        ...mockCtx(),
        save: () => stack.push([...m]),
        restore: () => {
          m = stack.pop() ?? m;
        },
        scale: (s: number) => {
          m = [m[0] * s, m[1], m[2]];
        },
        translate: (x: number, y: number) => {
          m = [m[0], m[1] + m[0] * x, m[2] + m[0] * y];
        },
      } as unknown as CanvasRenderingContext2D;
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(stratumCtx);
      const seen: [number, number, number][] = [];
      const loop = loopWithOverlayHook(vi.fn(() => seen.push([...m])));
      try {
        loop.requestRender();
        loop.flush();
        loop.requestOverlayRender();
        loop.flush();
        expect(seen).toEqual([
          [6, 20, 40],
          [6, 20, 40],
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('setCanvasSize updates canvas buffer dimensions', () => {
    const setViewportSpy = vi.spyOn(deps.marginViewport, 'setViewport');
    renderLoop.setCanvasSize(1600, 1200);
    expect(deps.canvasEl.width).toBe(1600);
    expect(deps.canvasEl.height).toBe(1200);
    expect(setViewportSpy).toHaveBeenCalledWith(1600, 1200, 1);
  });

  it('setCanvasSize clamps the buffer to at least 1x1 and rounds fractional sizes', () => {
    renderLoop.setCanvasSize(0, 0);
    expect(deps.canvasEl.width).toBe(1);
    expect(deps.canvasEl.height).toBe(1);
    renderLoop.setCanvasSize(0.4, 333.6);
    expect(deps.canvasEl.width).toBe(1);
    expect(deps.canvasEl.height).toBe(334);
  });

  it('start and stop control the rAF loop', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockReturnValue(undefined);
    renderLoop.start();
    expect(rafSpy).toHaveBeenCalled();
    renderLoop.stop();
    expect(cafSpy).toHaveBeenCalled();
    rafSpy.mockRestore();
    cafSpy.mockRestore();
  });

  describe('frame loop resilience', () => {
    // Drives the rAF loop by hand: each call runs one scheduled frame.
    function captureFrames() {
      const frames: FrameRequestCallback[] = [];
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        frames.push(cb);
        return frames.length;
      });
      const runFrame = (loop: RenderLoop): void => {
        loop.requestRender();
        const next = frames.shift();
        if (!next) throw new Error('loop stopped scheduling frames');
        next(0);
      };
      return { frames, rafSpy, runFrame };
    }

    // A 2d context that tracks its save-stack depth, the way a real context does.
    function depthCtx(): CanvasRenderingContext2D & { depth: number } {
      const ctx = {
        ...mockCtx(),
        depth: 0,
        save: vi.fn(() => {
          ctx.depth++;
        }),
        restore: vi.fn(() => {
          if (ctx.depth > 0) ctx.depth--;
        }),
      };
      return ctx as unknown as CanvasRenderingContext2D & { depth: number };
    }

    let reportSpy: ReturnType<typeof vi.fn>;
    let errorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      reportSpy = vi.fn();
      vi.stubGlobal('reportError', reportSpy);
      errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      errorSpy.mockRestore();
    });

    it('keeps scheduling frames after render() throws and renders the next frame', () => {
      const { frames, rafSpy, runFrame } = captureFrames();
      const bgRender = deps.background.render as ReturnType<typeof vi.fn>;
      bgRender.mockImplementationOnce(() => {
        throw new DOMException('zero-size source', 'InvalidStateError');
      });
      try {
        renderLoop.start();
        runFrame(renderLoop);
        expect(frames).toHaveLength(1);
        expect(reportSpy).toHaveBeenCalledTimes(1);

        runFrame(renderLoop);
        expect(bgRender).toHaveBeenCalledTimes(2);
        expect(frames).toHaveLength(1);
      } finally {
        renderLoop.stop();
        rafSpy.mockRestore();
      }
    });

    it('reports a persistently failing render once, not every frame', () => {
      const { frames, rafSpy, runFrame } = captureFrames();
      (deps.background.render as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('boom');
      });
      try {
        renderLoop.start();
        for (let i = 0; i < 5; i++) runFrame(renderLoop);
        expect(frames).toHaveLength(1);
        expect(reportSpy).toHaveBeenCalledTimes(1);
      } finally {
        renderLoop.stop();
        rafSpy.mockRestore();
      }
    });

    it('reports again after a successful frame ends the failure streak', () => {
      const { rafSpy, runFrame } = captureFrames();
      const first = new Error('first');
      const second = new Error('second');
      const bgRender = deps.background.render as ReturnType<typeof vi.fn>;
      bgRender
        .mockImplementationOnce(() => {
          throw first;
        })
        .mockImplementationOnce(() => undefined)
        .mockImplementationOnce(() => {
          throw second;
        });
      try {
        renderLoop.start();
        runFrame(renderLoop);
        runFrame(renderLoop);
        runFrame(renderLoop);
        expect(reportSpy).toHaveBeenCalledTimes(2);
        expect(reportSpy).toHaveBeenNthCalledWith(1, first);
        expect(reportSpy).toHaveBeenNthCalledWith(2, second);
      } finally {
        renderLoop.stop();
        rafSpy.mockRestore();
      }
    });

    it('routes the error through reportError so host error monitoring sees it', () => {
      const { rafSpy, runFrame } = captureFrames();
      const error = new Error('boom');
      (deps.background.render as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
        throw error;
      });
      try {
        renderLoop.start();
        runFrame(renderLoop);
        expect(reportSpy).toHaveBeenCalledWith(error);
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        renderLoop.stop();
        rafSpy.mockRestore();
      }
    });

    it('falls back to console.error when reportError is unavailable', () => {
      vi.stubGlobal('reportError', undefined);
      const { rafSpy, runFrame } = captureFrames();
      const error = new Error('boom');
      (deps.background.render as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
        throw error;
      });
      try {
        renderLoop.start();
        runFrame(renderLoop);
        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith('[fieldnotes] render failed', error);
      } finally {
        renderLoop.stop();
        rafSpy.mockRestore();
      }
    });

    it('unwinds the main context save stack when a beforeElements hook throws', () => {
      const ctx = depthCtx();
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(ctx as never);
      const depthAtBackground: number[] = [];
      (deps.background.render as ReturnType<typeof vi.fn>).mockImplementation(() => {
        depthAtBackground.push(ctx.depth);
      });
      const hooks: RenderHooks = createRenderHooks();
      let shouldThrow = false;
      hooks.viewport.register({
        beforeElements: () => {
          if (shouldThrow) throw new Error('hook failed');
        },
      });
      const loop = new RenderLoop({ ...deps, hooks });
      const { rafSpy, runFrame } = captureFrames();
      try {
        loop.start();
        runFrame(loop); // clean frame
        expect(ctx.depth).toBe(0);
        shouldThrow = true;
        runFrame(loop); // throwing frame
        expect(ctx.depth).toBe(0);
        shouldThrow = false;
        runFrame(loop); // recovered frame
        expect(ctx.depth).toBe(0);
        // The recovered frame starts from the same state as the clean one.
        expect(depthAtBackground).toEqual([1, 1, 1]);
      } finally {
        loop.stop();
        rafSpy.mockRestore();
        getContextSpy.mockReturnValue(mockCtx() as never);
      }
    });

    it('unwinds a hybrid stratum context when an afterElements hook throws', () => {
      const hookCtx = depthCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hookCtx);
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.register({
        afterElements: () => {
          throw new Error('fog failed');
        },
      });
      const loop = new RenderLoop({ ...deps, hooks });
      const { rafSpy, runFrame } = captureFrames();
      try {
        loop.start();
        runFrame(loop);
        expect(hookCtx.depth).toBe(0);
        runFrame(loop);
        expect(hookCtx.depth).toBe(0);
      } finally {
        loop.stop();
        rafSpy.mockRestore();
      }
    });

    it('unwinds the main and overlay stratum saves when a tool overlay throws', () => {
      const ctx = depthCtx();
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(ctx as never);
      const stratumCtx = depthCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(stratumCtx);
      const depthAtBackground: number[] = [];
      (deps.background.render as ReturnType<typeof vi.fn>).mockImplementation(() => {
        depthAtBackground.push(ctx.depth);
      });
      const depthAtOverlay: number[][] = [];
      let shouldThrow = true;
      (deps.toolManager as { activeTool: unknown }).activeTool = {
        renderOverlay: (overlayCtx: unknown) => {
          // The overlay draws on its own stratum while the main canvas holds both frame saves.
          expect(overlayCtx).toBe(stratumCtx);
          depthAtOverlay.push([ctx.depth, stratumCtx.depth]);
          if (shouldThrow) throw new Error('overlay failed');
        },
      };
      const loop = new RenderLoop(deps);
      const { rafSpy, runFrame } = captureFrames();
      try {
        loop.start();
        runFrame(loop); // throwing frame
        expect(depthAtOverlay).toEqual([[2, 1]]);
        expect(ctx.depth).toBe(0);
        expect(stratumCtx.depth).toBe(0);
        shouldThrow = false;
        runFrame(loop); // recovered frame
        expect(ctx.depth).toBe(0);
        expect(stratumCtx.depth).toBe(0);
        expect(depthAtBackground).toEqual([1, 1]);
        expect(depthAtOverlay).toEqual([
          [2, 1],
          [2, 1],
        ]);
      } finally {
        loop.stop();
        rafSpy.mockRestore();
        getContextSpy.mockReturnValue(mockCtx() as never);
      }
    });

    it('a re-entrant flush that throws unwinds only its own saves, not the outer frame', () => {
      const ctx = depthCtx();
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(ctx as never);
      (deps.background.render as ReturnType<typeof vi.fn>)
        .mockImplementationOnce(() => undefined)
        .mockImplementationOnce(() => {
          throw new Error('inner failed');
        });
      const hooks: RenderHooks = createRenderHooks();
      const loop = new RenderLoop({ ...deps, hooks });
      let innerError: unknown;
      hooks.viewport.register({
        beforeElements: () => {
          try {
            loop.requestRender();
            loop.flush();
          } catch (error) {
            innerError = error;
          }
        },
      });
      const depthAtOverlay: number[] = [];
      (deps.toolManager as { activeTool: unknown }).activeTool = {
        renderOverlay: () => {
          depthAtOverlay.push(ctx.depth);
        },
      };
      try {
        loop.requestRender();
        loop.flush();
        expect(innerError).toEqual(new Error('inner failed'));
        // The outer frame still holds both of its saves when it reaches the overlay.
        expect(depthAtOverlay).toEqual([2]);
        expect(ctx.depth).toBe(0);
      } finally {
        getContextSpy.mockReturnValue(mockCtx() as never);
      }
    });

    it('leaves contexts balanced when flush() throws, and still rethrows to the caller', () => {
      const ctx = depthCtx();
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(ctx as never);
      (deps.toolManager as { activeTool: unknown }).activeTool = {
        renderOverlay: () => {
          throw new Error('overlay failed');
        },
      };
      try {
        renderLoop.requestRender();
        expect(() => renderLoop.flush()).toThrow('overlay failed');
        expect(ctx.depth).toBe(0);
      } finally {
        getContextSpy.mockReturnValue(mockCtx() as never);
      }
    });

    it('resets the main context and re-renders after a beforeElements hook clips then throws', () => {
      vi.stubGlobal('devicePixelRatio', 2);
      const main = statefulCtx(deps.canvasEl);
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, 'getContext')
        .mockReturnValue(main.ctx as never);
      const atBackground: ClipState[] = [];
      (deps.background.render as ReturnType<typeof vi.fn>).mockImplementation(() => {
        atBackground.push(main.state());
      });
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.register({ beforeElements: clipThenThrow });
      const loop = new RenderLoop({ ...deps, hooks });
      try {
        loop.requestRender();
        loop.flush();
        loop.flush();
        expect(atBackground).toEqual([
          { clips: 0, scale: 2 },
          { clips: 0, scale: 2 },
        ]);
        expect(main.depth()).toBe(0);
      } finally {
        getContextSpy.mockReturnValue(mockCtx() as never);
      }
    });

    it('runs a full frame for an overlay request after an aborted frame left a stale canvas', () => {
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.register({ beforeElements: clipThenThrow });
      let shouldThrow = true;
      const renderOverlay = vi.fn(() => {
        if (shouldThrow) throw new Error('overlay failed');
      });
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
      const loop = new RenderLoop({ ...deps, hooks });
      loop.requestRender();
      expect(() => loop.flush()).toThrow('overlay failed');
      shouldThrow = false;
      loop.requestOverlayRender();
      loop.flush();
      expect(deps.background.render).toHaveBeenCalledTimes(2);
    });

    it('keeps rendering the frame when an afterElements hook throws, reporting it once', () => {
      const { rafSpy, runFrame } = captureFrames();
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.register({
        afterElements: () => {
          throw new Error('fog failed');
        },
      });
      const afterAll = vi.fn();
      hooks.viewport.register({ afterAll });
      const renderOverlay = vi.fn();
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay };
      const loop = new RenderLoop({ ...deps, hooks });
      try {
        loop.start();
        runFrame(loop);
        runFrame(loop);
        expect(afterAll).toHaveBeenCalledTimes(2);
        expect(renderOverlay).toHaveBeenCalledTimes(2);
        expect(reportSpy).toHaveBeenCalledTimes(1);
        expect(reportSpy).toHaveBeenCalledWith(new Error('fog failed'));
      } finally {
        loop.stop();
        rafSpy.mockRestore();
      }
    });
  });

  describe('fail-closed mask', () => {
    function stratumContexts(): Map<number, CanvasRenderingContext2D & { fillStyle: string }> {
      const contexts = new Map<number, CanvasRenderingContext2D & { fillStyle: string }>();
      vi.mocked(deps.hybridSurface.getContext).mockImplementation((order: number) => {
        let ctx = contexts.get(order);
        if (!ctx) {
          const fillRect = vi.fn(() => {
            fillStyles.push(ctx?.fillStyle ?? '');
          });
          const fillStyles: string[] = [];
          ctx = { ...mockCtx(), fillStyle: '', fillRect, fillStyles } as never;
          contexts.set(order, ctx as CanvasRenderingContext2D & { fillStyle: string });
        }
        return ctx as CanvasRenderingContext2D;
      });
      return contexts;
    }

    beforeEach(() => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 640, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 480, configurable: true });
    });

    it('fills the afterElements stratum opaque when a required capability is missing', () => {
      const contexts = stratumContexts();
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.setRequiredCapabilities(['x']);
      const afterAll = vi.fn();
      hooks.viewport.register({ afterAll });
      const loop = new RenderLoop({ ...deps, hooks });

      loop.requestRender();
      loop.flush();

      // Two visible elements: afterElements is order 3, afterAll order 5.
      expect(deps.hybridSurface.beginFrame).toHaveBeenCalledWith(new Set([3, 5]), 300, 150);
      const stratum = contexts.get(3) as unknown as {
        fillRect: ReturnType<typeof vi.fn>;
        fillStyles: string[];
      };
      expect(stratum.fillRect).toHaveBeenCalledWith(0, 0, 640, 480);
      expect(stratum.fillStyles).toEqual(['#000']);
      expect(afterAll).toHaveBeenCalledTimes(1);
    });

    it('draws no mask when the required capability has an enabled satisfier', () => {
      const contexts = stratumContexts();
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.setRequiredCapabilities(['x']);
      hooks.viewport.register({ afterElements: vi.fn() }, { satisfies: ['x'] });
      const loop = new RenderLoop({ ...deps, hooks });

      loop.requestRender();
      loop.flush();

      const stratum = contexts.get(3) as unknown as { fillRect: ReturnType<typeof vi.fn> };
      expect(stratum.fillRect).not.toHaveBeenCalled();
    });

    it('requests no further frame after a healthy frame with hooks registered', () => {
      stratumContexts();
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.setRequiredCapabilities(['x']);
      const afterElements = vi.fn();
      hooks.viewport.register({ afterElements }, { satisfies: ['x'] });
      const loop = new RenderLoop({ ...deps, hooks });

      loop.requestRender();
      loop.flush();
      loop.flush();

      expect(afterElements).toHaveBeenCalledTimes(1);
    });

    it('masks the frame in which a satisfying hook first throws', () => {
      vi.stubGlobal('reportError', vi.fn());
      const contexts = stratumContexts();
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.setRequiredCapabilities(['x']);
      hooks.viewport.register(
        {
          afterElements: () => {
            throw new Error('fog failed');
          },
        },
        { satisfies: ['x'] },
      );
      const loop = new RenderLoop({ ...deps, hooks });

      try {
        loop.requestRender();
        loop.flush();
      } finally {
        vi.unstubAllGlobals();
      }

      const stratum = contexts.get(3) as unknown as { fillRect: ReturnType<typeof vi.fn> };
      expect(stratum.fillRect).toHaveBeenCalledWith(0, 0, 640, 480);
    });
    it('masks an afterElements clip-then-throw with a full unclipped fill and leaks nothing', () => {
      vi.stubGlobal('reportError', vi.fn());
      vi.stubGlobal('devicePixelRatio', 2);
      const stratum = statefulCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(stratum.ctx);
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.setRequiredCapabilities(['x']);
      hooks.viewport.register({ afterElements: clipThenThrow }, { satisfies: ['x'] });
      const probed: ClipState[] = [];
      hooks.viewport.register(
        { afterElements: () => probed.push(stratum.state()) },
        { priority: 1 },
      );
      const loop = new RenderLoop({ ...deps, hooks });

      try {
        loop.requestRender();
        loop.flush();
        expect(stratum.depth()).toBe(0);
        loop.requestRender();
        loop.flush();
      } finally {
        vi.unstubAllGlobals();
      }

      expect(stratum.fills).toEqual([
        { clips: 0, scale: 2 },
        { clips: 0, scale: 2 },
      ]);
      expect(probed.at(-1)).toEqual({ clips: 0, scale: 2 });
      expect(stratum.depth()).toBe(0);
    });

    it('keeps sibling fog pixels for the frame a non-satisfying afterElements hook throws', () => {
      vi.stubGlobal('reportError', vi.fn());
      const stratum = statefulCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(stratum.ctx);
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.setRequiredCapabilities(['x']);
      hooks.viewport.register(
        { afterElements: (ctx) => ctx.fillRect(0, 0, 1, 1) },
        { satisfies: ['x'] },
      );
      hooks.viewport.register({ afterElements: clipThenThrow }, { priority: 1 });
      const loop = new RenderLoop({ ...deps, hooks });

      try {
        loop.requestRender();
        loop.flush();
        expect(stratum.resets()).toBe(0);
        loop.flush();
      } finally {
        vi.unstubAllGlobals();
      }

      expect(stratum.resets()).toBe(1);
      expect(stratum.fills).toHaveLength(2);
      expect(stratum.depth()).toBe(0);
    });

    it('masks the next rAF tick without a request after an afterAll satisfier throws', () => {
      vi.stubGlobal('reportError', vi.fn());
      const frames: FrameRequestCallback[] = [];
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        frames.push(cb);
        return frames.length;
      });
      const contexts = stratumContexts();
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.setRequiredCapabilities(['x']);
      hooks.viewport.register(
        {
          afterAll: () => {
            throw new Error('fog failed');
          },
        },
        { satisfies: ['x'] },
      );
      const loop = new RenderLoop({ ...deps, hooks });

      try {
        loop.start();
        loop.requestRender();
        frames.shift()?.(0);
        frames.shift()?.(0);
      } finally {
        loop.stop();
        rafSpy.mockRestore();
        vi.unstubAllGlobals();
      }

      const stratum = contexts.get(3) as unknown as { fillRect: ReturnType<typeof vi.fn> };
      expect(stratum.fillRect).toHaveBeenCalledWith(0, 0, 640, 480);
    });
  });

  describe('viewport culling', () => {
    beforeEach(() => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
    });

    it('skips canvas elements outside the visible viewport', () => {
      const offScreenStroke = {
        id: 'off-1',
        type: 'stroke',
        layerId: 'default',
        position: { x: 5000, y: 5000 },
        points: [{ x: 0, y: 0, pressure: 1 }],
      };
      vi.mocked(deps.store.getAll).mockReturnValue([offScreenStroke] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderCanvasElement).not.toHaveBeenCalled();
    });

    it('renders canvas elements inside the visible viewport', () => {
      const onScreenRect = {
        id: 'on-1',
        type: 'rectangle',
        layerId: 'default',
        position: { x: 50, y: 50 },
        size: { w: 100, h: 100 },
      };
      vi.mocked(deps.store.getAll).mockReturnValue([onScreenRect] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderCanvasElement).toHaveBeenCalled();
    });

    it('renders a rotated canvas element whose visual bounds enter the viewport', () => {
      const rotatedShape = {
        id: 'rotated-canvas-edge',
        type: 'shape',
        layerId: 'default',
        position: { x: 1130, y: 100 },
        size: { w: 20, h: 200 },
        rotation: Math.PI / 2,
      };
      vi.mocked(deps.store.getAll).mockReturnValue([rotatedShape] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderCanvasElement).toHaveBeenCalledWith(
        expect.anything(),
        rotatedShape,
      );
    });

    it('still culls a rotated canvas element whose visual bounds remain offscreen', () => {
      const rotatedShape = {
        id: 'rotated-canvas-offscreen',
        type: 'shape',
        layerId: 'default',
        position: { x: 5000, y: 5000 },
        size: { w: 20, h: 200 },
        rotation: Math.PI / 4,
      };
      vi.mocked(deps.store.getAll).mockReturnValue([rotatedShape] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderCanvasElement).not.toHaveBeenCalled();
    });

    it('renders a rotated hybrid canvas stratum whose visual bounds enter the viewport', () => {
      const note = {
        id: 'dom-low',
        type: 'note',
        layerId: 'default',
        position: { x: 0, y: 0 },
        size: { w: 20, h: 20 },
      };
      const rotatedShape = {
        id: 'rotated-hybrid-edge',
        type: 'shape',
        layerId: 'default',
        position: { x: 1130, y: 100 },
        size: { w: 20, h: 200 },
        rotation: Math.PI / 2,
      };
      vi.mocked(deps.store.getAll).mockReturnValue([note, rotatedShape] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.hybridSurface.getContext).toHaveBeenCalledWith(2);
      expect(deps.renderer.renderCanvasElement).toHaveBeenCalledWith(
        expect.anything(),
        rotatedShape,
      );
    });

    it('hides DOM elements outside the visible viewport', () => {
      const offScreenNote = {
        id: 'off-note',
        type: 'note',
        layerId: 'default',
        position: { x: 5000, y: 5000 },
        size: { w: 200, h: 200 },
      };
      vi.mocked(deps.store.getAll).mockReturnValue([offScreenNote] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.domNodeManager.hideDomNode).toHaveBeenCalledWith('off-note');
      expect(deps.domNodeManager.syncDomNode).not.toHaveBeenCalled();
    });

    it('syncs a rotated DOM element whose visual bounds enter the viewport', () => {
      const rotatedNote = {
        id: 'rotated-dom-edge',
        type: 'note',
        layerId: 'default',
        position: { x: 1130, y: 100 },
        size: { w: 20, h: 200 },
        rotation: -Math.PI / 2,
      };
      vi.mocked(deps.store.getAll).mockReturnValue([rotatedNote] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.domNodeManager.syncDomNode).toHaveBeenCalledWith(rotatedNote, 1, 1, null);
      expect(deps.domNodeManager.hideDomNode).not.toHaveBeenCalledWith(rotatedNote.id);
    });

    it('routes full-canvas elements through renderExtensionWithBounds', () => {
      const gridElement = {
        id: 'grid-1',
        type: 'grid',
        layerId: 'default',
        position: { x: 0, y: 0 },
      };
      vi.mocked(deps.store.getAll).mockReturnValue([gridElement] as never);
      vi.mocked(deps.renderer.isFullCanvasElement).mockReturnValue(true);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderExtensionWithBounds).toHaveBeenCalled();
    });
  });

  describe('layer caching', () => {
    beforeEach(() => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
    });

    it('composites clean layers via drawImage instead of re-rendering', () => {
      vi.mocked(deps.layerCache.isDirty).mockReturnValue(false);
      const onScreenRect = {
        id: 'on-1',
        type: 'rectangle',
        layerId: 'default',
        position: { x: 50, y: 50 },
        size: { w: 100, h: 100 },
      };
      vi.mocked(deps.store.getAll).mockReturnValue([onScreenRect] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderCanvasElement).not.toHaveBeenCalled();
      expect(deps.layerCache.getCanvas).toHaveBeenCalledWith('default');
    });

    it('applies layer opacity while compositing the cached layer', () => {
      vi.mocked(deps.layerCache.isDirty).mockReturnValue(false);
      vi.mocked(deps.layerManager.getLayers).mockReturnValue([
        { id: 'default', opacity: 0.4 },
      ] as never);
      vi.mocked(deps.store.getAll).mockReturnValue([
        {
          id: 'on-1',
          type: 'rectangle',
          layerId: 'default',
          position: { x: 50, y: 50 },
          size: { w: 100, h: 100 },
        },
      ] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      const mainCtx = deps.canvasEl.getContext('2d');
      expect(mainCtx?.globalAlpha).toBe(0.4);
      expect(mainCtx?.drawImage).toHaveBeenCalled();
    });

    it('re-renders dirty layers to offscreen canvas', () => {
      vi.mocked(deps.layerCache.isDirty).mockReturnValue(true);
      const onScreenRect = {
        id: 'on-1',
        type: 'rectangle',
        layerId: 'default',
        position: { x: 50, y: 50 },
        size: { w: 100, h: 100 },
      };
      vi.mocked(deps.store.getAll).mockReturnValue([onScreenRect] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.layerCache.getContext).toHaveBeenCalledWith('default');
      expect(deps.renderer.renderCanvasElement).toHaveBeenCalled();
      expect(deps.layerCache.markClean).toHaveBeenCalledWith('default');
    });

    it('marks all layers dirty when zoom changes', () => {
      (deps.camera as { zoom: number }).zoom = 2;

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.layerCache.markAllDirty).toHaveBeenCalled();
    });

    it('setCanvasSize resizes the layer cache', () => {
      renderLoop.setCanvasSize(1600, 1200);
      expect(deps.layerCache.resize).toHaveBeenCalled();
    });

    it('markLayerDirty delegates to layerCache', () => {
      renderLoop.markLayerDirty('layer1');
      expect(deps.layerCache.markDirty).toHaveBeenCalledWith('layer1');
    });

    it('markAllLayersDirty delegates to layerCache', () => {
      renderLoop.markAllLayersDirty();
      expect(deps.layerCache.markAllDirty).toHaveBeenCalled();
    });

    it('handles null context from getContext gracefully', () => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });

      vi.mocked(deps.layerCache.isDirty).mockReturnValue(true);
      vi.mocked(deps.layerCache.getContext).mockReturnValue(null);

      const stroke = {
        id: 'stroke-1',
        type: 'stroke',
        layerId: 'default',
        position: { x: 0, y: 0 },
        points: [{ x: 0, y: 0, pressure: 1 }],
      };
      vi.mocked(deps.store.getAll).mockReturnValue([stroke] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderCanvasElement).not.toHaveBeenCalled();
    });

    it('hides DOM elements on invisible layers', () => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });

      vi.mocked(deps.layerManager.isLayerVisible).mockReturnValue(false);

      const stroke = {
        id: 'stroke-1',
        type: 'stroke',
        layerId: 'default',
        position: { x: 0, y: 0 },
        points: [{ x: 0, y: 0, pressure: 1 }],
      };
      vi.mocked(deps.store.getAll).mockReturnValue([stroke] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.renderer.renderCanvasElement).not.toHaveBeenCalled();
    });

    it('renders elements on multiple layers into separate caches', () => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });

      vi.mocked(deps.layerCache.isDirty).mockReturnValue(true);
      vi.mocked(deps.layerManager.isLayerVisible).mockReturnValue(true);

      const el1 = {
        id: 'el-1',
        type: 'stroke',
        layerId: 'default',
        position: { x: 0, y: 0 },
        points: [{ x: 0, y: 0, pressure: 1 }],
      };
      const el2 = {
        id: 'el-2',
        type: 'stroke',
        layerId: 'layer-b',
        position: { x: 10, y: 10 },
        points: [{ x: 0, y: 0, pressure: 1 }],
      };
      vi.mocked(deps.store.getAll).mockReturnValue([el1, el2] as never);

      renderLoop.requestRender();
      renderLoop.flush();

      expect(deps.layerCache.getContext).toHaveBeenCalledWith('default');
      expect(deps.layerCache.getContext).toHaveBeenCalledWith('layer-b');
    });

    it('does NOT mark all layers dirty for a pan within the margin', () => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
      renderLoop.requestRender();
      renderLoop.flush(); // first frame recenters (sets anchor)
      (deps.layerCache.markAllDirty as ReturnType<typeof vi.fn>).mockClear();
      (deps.camera as { position: { x: number; y: number } }).position = { x: 100, y: 0 }; // < 256
      renderLoop.requestRender();
      renderLoop.flush();
      expect(deps.layerCache.markAllDirty).not.toHaveBeenCalled();
    });

    it('marks all layers dirty for a pan beyond the margin', () => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
      renderLoop.requestRender();
      renderLoop.flush();
      (deps.layerCache.markAllDirty as ReturnType<typeof vi.fn>).mockClear();
      (deps.camera as { position: { x: number; y: number } }).position = { x: 300, y: 0 }; // > 256
      renderLoop.requestRender();
      renderLoop.flush();
      expect(deps.layerCache.markAllDirty).toHaveBeenCalled();
    });

    it('does NOT re-render a clean layer on a within-margin pan (cache reused)', () => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
      (deps.layerCache.isDirty as ReturnType<typeof vi.fn>).mockReturnValue(false); // layer already cached/clean
      renderLoop.requestRender();
      renderLoop.flush(); // recenter frame
      (deps.layerCache.getContext as ReturnType<typeof vi.fn>).mockClear();
      (deps.camera as { position: { x: number; y: number } }).position = { x: 100, y: 0 }; // < 256
      renderLoop.requestRender();
      renderLoop.flush();
      expect(deps.layerCache.getContext).not.toHaveBeenCalled(); // composited from cache, no re-raster
    });

    it('invalidates all layer caches on a camera change but not on a static frame', () => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });

      // seed last-frame camera state (this first frame recenters)
      renderLoop.requestRender();
      renderLoop.flush();
      (deps.layerCache.markAllDirty as ReturnType<typeof vi.fn>).mockClear();

      // camera changed (zoom) -> caches invalidated
      (deps.camera as { zoom: number }).zoom = 2;
      renderLoop.requestRender();
      renderLoop.flush();
      expect(deps.layerCache.markAllDirty).toHaveBeenCalled();

      // camera unchanged -> caches survive the static frame
      (deps.layerCache.markAllDirty as ReturnType<typeof vi.fn>).mockClear();
      renderLoop.requestRender();
      renderLoop.flush();
      expect(deps.layerCache.markAllDirty).not.toHaveBeenCalled();
    });
  });

  describe('frame structure cache', () => {
    let store: RealElementStore;
    let layers: RealLayerManager;
    let layerId: string;

    beforeEach(() => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
      store = new RealElementStore();
      layers = new RealLayerManager(store);
      layerId = layers.activeLayerId;
      layers.createLayer(); // a fallback layer, so the active layer can be hidden
      renderLoop = new RenderLoop({ ...deps, store, layerManager: layers });
    });

    function frame(): void {
      renderLoop.requestRender();
      renderLoop.flush();
    }

    function shape(id: string, z: number) {
      return {
        ...createShape({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId,
          index: `a${z}`,
        }),
        id,
      };
    }

    function note(id: string, z: number) {
      return {
        ...createNote({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId,
          index: `a${z}`,
        }),
        id,
      };
    }

    it('checks layer visibility at most once per element on a frame with an unchanged store', () => {
      store.add(shape('a', 1));
      store.add(note('b', 2));
      store.add(shape('c', 3));
      frame();
      const spy = vi.spyOn(layers, 'isLayerVisible');

      frame();

      expect(spy).not.toHaveBeenCalled();
    });

    it('routes canvas content to the layer cache once the only DOM layer is hidden between frames', () => {
      const noteLayerId = layers.createLayer().id;
      const topLayerId = layers.createLayer().id;
      store.add(shape('a', 1));
      store.add({ ...note('b', 1), layerId: noteLayerId });
      store.add({ ...shape('c', 1), layerId: topLayerId });
      store.add({ ...shape('d', 2), layerId: topLayerId });
      frame();
      expect(deps.hybridSurface.beginFrame).toHaveBeenLastCalledWith(new Set([3]), 300, 150);
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();

      layers.setLayerVisible(noteLayerId, false);
      renderLoop.markAllLayersDirty();
      frame();

      expect(deps.hybridSurface.beginFrame).toHaveBeenLastCalledWith(new Set(), 300, 150);
      const offCtx = deps.layerCache.getContext(topLayerId);
      expect(vi.mocked(deps.renderer.renderCanvasElement).mock.calls).toEqual([
        [offCtx, expect.objectContaining({ id: 'a' })],
        [offCtx, expect.objectContaining({ id: 'c' })],
        [offCtx, expect.objectContaining({ id: 'd' })],
      ]);
      expect(deps.domNodeManager.hideDomNode).toHaveBeenCalledWith('b');
    });

    it('activates the hybrid stratum when a DOM element is added beneath canvas content', () => {
      store.add(shape('a', 2));
      frame();
      expect(deps.hybridSurface.beginFrame).toHaveBeenLastCalledWith(new Set(), 300, 150);

      store.add(note('b', 1));
      frame();

      expect(deps.hybridSurface.beginFrame).toHaveBeenLastCalledWith(new Set([2]), 300, 150);
      expect(deps.domNodeManager.syncDomNode).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'b' }),
        1,
        1,
        null,
      );
    });

    it('composites a layer at the opacity it was changed to between frames', () => {
      store.add(shape('a', 1));
      vi.mocked(deps.layerCache.isDirty).mockReturnValue(false);
      const ctx = mockCtx();
      const alphas: number[] = [];
      vi.mocked(ctx.drawImage).mockImplementation(() => {
        alphas.push(ctx.globalAlpha);
      });
      vi.spyOn(deps.canvasEl, 'getContext').mockReturnValue(ctx as never);

      frame();
      layers.setLayerOpacity(layerId, 0.25);
      renderLoop.markAllLayersDirty();
      frame();

      expect(alphas).toEqual([1, 0.25]);
    });

    it('culls extension elements with the bounds of the store element registry', () => {
      const registry = createTestBoxRegistry();
      const box = (id: string, x: number): ExtensionElementEnvelope => ({
        id,
        type: 'extension',
        extensionType: 'test:box',
        position: { x, y: 0 },
        index: 'a0',
        version: 1,
        locked: false,
        layerId,
        data: {},
      });
      store.setElementRegistry(registry);
      store.add(box('inside', 10));
      store.add(box('outside', 100_000));
      renderLoop = new RenderLoop({ ...deps, store, layerManager: layers });

      frame();

      expect(vi.mocked(deps.renderer.renderCanvasElement).mock.calls).toEqual([
        [deps.layerCache.getContext(layerId), expect.objectContaining({ id: 'inside' })],
      ]);
    });

    function routeUpdates(): void {
      store.on('update', ({ previous, current }) =>
        renderLoop.noteElementUpdate(previous, current),
      );
    }

    it('syncs a moved note with its updated element', () => {
      routeUpdates();
      store.add(note('n', 1));
      frame();

      store.update('n', { position: { x: 40, y: 30 } });
      frame();

      expect(vi.mocked(deps.domNodeManager.syncDomNode).mock.lastCall?.[0].position).toEqual({
        x: 40,
        y: 30,
      });
    });

    it('does not rebuild the structure while a note is dragged', () => {
      routeUpdates();
      for (let i = 0; i < 199; i++) store.add(shape(`s${i}`, i));
      store.add(note('n', 500));
      frame();
      const isFullCanvas = vi.mocked(deps.renderer.isFullCanvasElement);
      isFullCanvas.mockClear();

      for (let x = 1; x <= 10; x++) {
        store.update('n', { position: { x, y: 0 } });
        frame();
      }

      expect(isFullCanvas.mock.calls.length).toBeLessThan(200);
    });

    it('hides a note panned out of view and syncs it when panned back', () => {
      store.add(note('n', 1));
      frame();
      const hide = vi.mocked(deps.domNodeManager.hideDomNode);
      const sync = vi.mocked(deps.domNodeManager.syncDomNode);
      sync.mockClear();

      Object.assign(deps.camera, { position: { x: -100_000, y: 0 } });
      frame();
      expect(hide).toHaveBeenLastCalledWith('n');
      expect(sync).not.toHaveBeenCalled();

      Object.assign(deps.camera, { position: { x: 0, y: 0 } });
      frame();
      expect(sync).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n' }), 1, 1, null);
    });

    describe('matches a fresh loop after each structural change', () => {
      let upper: string;

      beforeEach(() => {
        routeUpdates();
        upper = layers.createLayer().id;
        store.add(shape('a', 1));
        store.add(note('b', 2));
        store.add({ ...note('far', 3), position: { x: 100_000, y: 0 } });
        store.add({ ...shape('c', 1), layerId: upper });
        store.add({ ...note('d', 2), layerId: upper });
        store.add({ ...shape('e', 3), layerId: upper });
      });

      function calls(d: ReturnType<typeof createMockDeps>) {
        return {
          drawn: vi.mocked(d.renderer.renderCanvasElement).mock.calls.map(([, el]) => el.id),
          synced: vi
            .mocked(d.domNodeManager.syncDomNode)
            .mock.calls.map(([el, order, opacity]) => [el.id, order, opacity]),
          hidden: new Set(vi.mocked(d.domNodeManager.hideDomNode).mock.calls.map(([id]) => id)),
        };
      }

      it.each<[string, () => void, boolean]>([
        ['layer hidden', () => layers.setLayerVisible(upper, false), true],
        [
          'layer shown',
          () => {
            layers.setLayerVisible(upper, false);
            renderLoop.markAllLayersDirty();
            frame();
            layers.setLayerVisible(upper, true);
          },
          true,
        ],
        ['layers reordered', () => layers.reorderLayer(upper, -1), true],
        ['element added', () => store.add({ ...shape('f', 4), layerId: layerId }), false],
        ['element removed', () => store.remove('b'), false],
        ['element moved to another layer', () => store.update('a', { layerId: upper }), false],
      ])('%s', (_name, change, layerChange) => {
        frame();
        change();
        // Layer state changes reach the loop through the viewport's markAllLayersDirty().
        if (layerChange) renderLoop.markAllLayersDirty();
        vi.clearAllMocks();
        frame();

        const fresh = createMockDeps();
        Object.defineProperty(fresh.canvasEl, 'clientWidth', { value: 800 });
        Object.defineProperty(fresh.canvasEl, 'clientHeight', { value: 600 });
        renderLoop = new RenderLoop({ ...fresh, store, layerManager: layers });
        frame();

        expect(calls(deps)).toEqual(calls(fresh));
      });
    });

    it('rebuilds when an element changes between DOM and canvas routing', () => {
      routeUpdates();
      vi.mocked(deps.renderer.isDomElement).mockImplementation(
        (el) => el.type === 'html' && el.htmlType === 'dom-widget',
      );
      store.add({
        ...createHtmlElement({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId,
          index: 'a1',
          htmlType: 'dom-widget',
        }),
        id: 'h',
      });
      frame();
      expect(deps.domNodeManager.syncDomNode).toHaveBeenCalled();
      vi.clearAllMocks();

      store.update('h', { htmlType: 'canvas-widget' });
      frame();

      expect(deps.domNodeManager.syncDomNode).not.toHaveBeenCalled();
      expect(vi.mocked(deps.renderer.renderCanvasElement).mock.calls).toEqual([
        [deps.layerCache.getContext(layerId), expect.objectContaining({ id: 'h' })],
      ]);
    });

    it('passes hook and overlay orders to the hybrid surface on every frame', () => {
      const hooks = createRenderHooks();
      hooks.viewport.register({ afterElements: () => undefined });
      renderLoop = new RenderLoop({ ...deps, store, layerManager: layers, hooks });
      store.add(shape('a', 1));
      store.add(note('b', 2));
      store.add(shape('c', 3));

      frame();
      frame();

      const [first, second] = vi.mocked(deps.hybridSurface.beginFrame).mock.calls;
      expect(first?.[0]).toEqual(new Set([3, 4]));
      expect(second?.[0]).toEqual(new Set([3, 4]));
      expect(second?.[0]).not.toBe(first?.[0]);
    });

    it('hides a hidden-layer node that was shown outside the frame', () => {
      const domNodeManager = new RealDomNodeManager({
        domLayer: document.createElement('div'),
        onEditRequest: () => undefined,
        isEditingElement: () => false,
      });
      renderLoop = new RenderLoop({ ...deps, store, layerManager: layers, domNodeManager });
      store.add(note('n', 1));
      frame();
      layers.setLayerVisible(layerId, false);
      renderLoop.markAllLayersDirty();
      frame();
      const element = store.getById('n');
      if (!element) throw new Error('expected note');

      domNodeManager.syncDomNode(element);
      expect(domNodeManager.getNode('n')?.style.display).toBe('block');
      frame();

      expect(domNodeManager.getNode('n')?.style.display).toBe('none');
    });

    it('re-renders an elbow layer without rebuilding', () => {
      const arrow = {
        ...createArrow({
          from: { x: 0, y: 0 },
          to: { x: 200, y: 0 },
          routing: 'elbow',
          layerId,
        }),
        id: 'arrow',
      };
      store.add(arrow);
      for (let i = 0; i < 50; i++) store.add(shape(`s${i}`, i));
      const installed = store.getById('arrow');
      if (!installed || installed.type !== 'arrow') throw new Error('expected arrow');
      getElbowRoute(store, installed);
      frame();
      const isFullCanvas = vi.mocked(deps.renderer.isFullCanvasElement);
      isFullCanvas.mockClear();
      vi.mocked(deps.layerCache.markDirty).mockClear();

      invalidateElbowRoutes(store, { projectionChanged: true });
      frame();

      expect(deps.layerCache.markDirty).toHaveBeenCalledWith(layerId);
      expect(isFullCanvas.mock.calls.length).toBeLessThan(51);
    });
  });

  describe('live elements', () => {
    let store: RealElementStore;
    let layers: RealLayerManager;
    let layerId: string;
    let cache: RealLayerCache;
    let now: number;
    let restoreGetContext: () => void;

    beforeEach(() => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
      now = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      // One distinct context per canvas, so cache parts and the main canvas are told apart.
      const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext);
      const previous = getContext.getMockImplementation();
      const contexts = new WeakMap<object, CanvasRenderingContext2D>();
      getContext.mockImplementation(function (this: HTMLCanvasElement) {
        let ctx = contexts.get(this);
        if (!ctx) {
          ctx = mockCtx();
          contexts.set(this, ctx);
        }
        return ctx as never;
      });
      restoreGetContext = () => getContext.mockImplementation(previous ?? (() => null));
      store = new RealElementStore();
      layers = new RealLayerManager(store);
      layerId = layers.activeLayerId;
      cache = new RealLayerCache(deps.marginViewport);
      renderLoop = new RenderLoop({ ...deps, store, layerManager: layers, layerCache: cache });
      store.on('update', ({ previous: before, current }) =>
        renderLoop.noteElementUpdate(before, current),
      );
    });

    afterEach(() => {
      vi.mocked(performance.now).mockRestore();
      restoreGetContext();
    });

    function shape(id: string, z: number, onLayer = layerId) {
      return {
        ...createShape({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId: onLayer,
          index: `a${z}`,
        }),
        id,
      };
    }

    /** Renders one frame and reports whether it rasterised any layer cache part. */
    function frame(): boolean {
      const clean = vi.spyOn(cache, 'markClean');
      renderLoop.requestRender();
      renderLoop.flush();
      const rasterised = clean.mock.calls.length > 0;
      clean.mockRestore();
      return rasterised;
    }

    function move(id: string, x: number): void {
      store.update(id, { position: { x, y: 0 } });
    }

    function liveIds(): string[] {
      return [...(renderLoop as unknown as { live: Map<string, number> }).live.keys()];
    }

    function highlighter(id = 'highlighter') {
      return {
        ...createStroke({
          position: { x: 0, y: 0 },
          layerId,
          index: 'a0',
          color: '#ffeb3b',
          blendMode: 'multiply',
          points: [
            { x: 0, y: 0, pressure: 1 },
            { x: 10, y: 0, pressure: 1 },
          ],
        }),
        id,
      };
    }

    it('a blended stroke never goes live on a dark board', () => {
      renderLoop.setTheme(resolveTheme('dark'));
      store.add(highlighter());
      const dirty = vi.spyOn(cache, 'markDirty');
      move('highlighter', 1);
      now += 16;
      move('highlighter', 2);
      expect(liveIds()).toEqual([]);
      expect(dirty).toHaveBeenCalledWith(layerId);
      store.add(shape('plain', 1));
      move('plain', 1);
      now += 16;
      move('plain', 2);
      expect(liveIds()).toContain('plain');
    });

    it('light keeps the live path for a blended stroke', () => {
      renderLoop.setTheme(DEFAULT_THEME);
      store.add(highlighter());
      move('highlighter', 1);
      now += 16;
      move('highlighter', 2);
      expect(liveIds()).toEqual(['highlighter']);
    });

    it('a live span bracketing a blended stroke redraws its layer each frame on dark', () => {
      store.add({ ...shape('a', 0), index: 'a0' });
      store.add({ ...highlighter('h'), index: 'a1' });
      store.add({ ...shape('b', 2), index: 'a2' });
      move('a', 1);
      now += 16;
      move('a', 2);
      move('b', 1);
      now += 16;
      move('b', 2);
      renderLoop.setTheme(resolveTheme('dark'));
      frame();
      const cacheContext = cache.getContext(layerId);
      expect(drawnIds(deps.canvasEl.getContext('2d'))).toEqual([]);
      expect(drawnIds(cacheContext)).toEqual(expect.arrayContaining(['a', 'h', 'b']));
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();
      move('a', 3);
      frame();
      expect(drawnIds(cacheContext)).toContain('a');
    });

    function drawnIds(ctx: unknown): string[] {
      return vi
        .mocked(deps.renderer.renderCanvasElement)
        .mock.calls.filter(([target]) => target === ctx)
        .map(([, el]) => el.id);
    }

    it('re-rasterises the layer only on lift and on cool-down while an element is dragged', () => {
      for (let i = 0; i < 5; i++) store.add(shape(`s${i}`, i));
      const rasterFrames: boolean[] = [frame()];
      for (let i = 1; i <= 10; i++) {
        move('s2', i);
        now += 16;
        rasterFrames.push(frame());
      }
      expect(rasterFrames.filter(Boolean)).toHaveLength(3);

      now += 250;
      const clean = vi.spyOn(cache, 'markClean');
      renderLoop.flush();
      expect(clean).toHaveBeenCalledTimes(1);
      expect(clean).toHaveBeenCalledWith(layerId);
      clean.mockRestore();
      expect(frame()).toBe(false);
    });

    it('dirties an elbow layer when a live obstacle changes on another layer', () => {
      const obstacleLayer = layers.createLayer().id;
      const arrow = {
        ...createArrow({
          from: { x: 0, y: 0 },
          to: { x: 200, y: 0 },
          routing: 'elbow',
          layerId,
        }),
        id: 'arrow',
      };
      store.add(arrow);
      store.add({ ...shape('obstacle', 1, obstacleLayer), position: { x: 80, y: -20 } });
      const installed = store.getById(arrow.id);
      if (!installed || installed.type !== 'arrow') throw new Error('expected arrow');
      getElbowRoute(store, installed);
      frame();
      const dirty = vi.spyOn(cache, 'markDirty');

      store.update('obstacle', { position: { x: 80, y: 80 } });
      frame();

      expect(dirty).toHaveBeenCalledWith(layerId);
      dirty.mockRestore();
    });

    it('boards without elbows retain cached unrelated layers during live edits', () => {
      const otherLayer = layers.createLayer().id;
      store.add(shape('active', 1));
      store.add(shape('unrelated', 1, otherLayer));
      frame();
      const dirty = vi.spyOn(cache, 'markDirty');

      move('active', 20);
      frame();

      expect(dirty).toHaveBeenCalledWith(layerId);
      expect(dirty).not.toHaveBeenCalledWith(otherLayer);
      dirty.mockRestore();
    });

    it('out-of-region mutations leave cached elbow and unrelated layers clean', () => {
      const elbowLayer = layers.createLayer().id;
      const unrelatedLayer = layers.createLayer().id;
      const arrow = {
        ...createArrow({
          from: { x: 0, y: 0 },
          to: { x: 200, y: 0 },
          routing: 'elbow',
          layerId: elbowLayer,
        }),
        id: 'arrow',
      };
      store.add(arrow);
      store.add({ ...shape('near', 1), position: { x: 80, y: -20 } });
      store.add({ ...shape('far', 1, unrelatedLayer), position: { x: 10_000, y: 10_000 } });
      const installed = store.getById(arrow.id);
      if (!installed || installed.type !== 'arrow') throw new Error('expected arrow');
      getElbowRoute(store, installed);
      frame();
      const dirty = vi.spyOn(cache, 'markDirty');

      move('far', 10_100);
      frame();

      expect(dirty).toHaveBeenCalledWith(unrelatedLayer);
      expect(dirty).not.toHaveBeenCalledWith(elbowLayer);
      dirty.mockRestore();
    });

    it('keeps paint order', () => {
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      store.add(shape('C', 3));
      frame();
      move('B', 1);
      move('B', 2);
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();

      frame();

      const main = deps.canvasEl.getContext('2d');
      const under = cache.getContext(layerId, 'under');
      const over = cache.getContext(layerId, 'over');
      expect(vi.mocked(deps.renderer.renderCanvasElement).mock.calls).toEqual([
        [under, expect.objectContaining({ id: 'A' })],
        [main, expect.objectContaining({ id: 'B' })],
        [over, expect.objectContaining({ id: 'C' })],
      ]);
    });

    it('index or layer change is not lifted', () => {
      const otherLayerId = layers.createLayer().id;
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      frame();
      const rasterFrames: boolean[] = [];
      for (let i = 3; i < 7; i++) {
        store.update('B', { index: `a${i}` });
        rasterFrames.push(frame());
      }
      for (let i = 0; i < 4; i++) {
        store.update('B', { layerId: i % 2 === 0 ? otherLayerId : layerId });
        rasterFrames.push(frame());
      }
      expect(rasterFrames).toEqual(Array(8).fill(true));
      expect(drawnIds(deps.canvasEl.getContext('2d'))).toEqual([]);
    });

    it('layer opacity < 1 is not lifted', () => {
      layers.setLayerOpacity(layerId, 0.5);
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      frame();
      const rasterFrames: boolean[] = [];
      for (let i = 1; i <= 4; i++) {
        move('B', i);
        rasterFrames.push(frame());
      }
      expect(rasterFrames).toEqual([true, true, true, true]);
      expect(drawnIds(deps.canvasEl.getContext('2d'))).toEqual([]);
    });

    it('re-rasterises a clipping extension parent and its child on every live update', () => {
      interface ClippingData extends Record<string, unknown> {
        clip: { x: number; y: number; w: number; h: number };
      }
      type ClippingElement = ExtensionElementEnvelope & { data: ClippingData };
      const hasClippingData = (data: Record<string, unknown>): data is ClippingData => {
        const clip = data.clip;
        return (
          typeof clip === 'object' &&
          clip !== null &&
          'x' in clip &&
          'y' in clip &&
          'w' in clip &&
          'h' in clip &&
          typeof clip.x === 'number' &&
          typeof clip.y === 'number' &&
          typeof clip.w === 'number' &&
          typeof clip.h === 'number'
        );
      };
      const registry = new ElementRegistry();
      registry.register<ClippingElement>({
        type: 'test:live-clip',
        legacyTypes: [],
        decodeLegacy: () => {
          throw new Error('no legacy');
        },
        validateData: hasClippingData,
        unwrap: (element) => {
          if (!hasClippingData(element.data)) throw new Error('invalid clipping data');
          return { ...element, data: element.data };
        },
        wrap: (element) => ({ ...element, data: { ...element.data } }),
        bounds: (element) => element.data.clip,
        clipBounds: (element) => element.data.clip,
        renderMode: 'canvas',
      });
      const parent: ClippingElement = {
        id: 'parent',
        type: 'extension',
        extensionType: 'test:live-clip',
        position: { x: 0, y: 0 },
        index: 'a0',
        version: 1,
        locked: false,
        layerId,
        data: { clip: { x: 0, y: 0, w: 100, h: 100 } },
      };

      store.setElementRegistry(registry);
      store.add(parent);
      store.add({ ...shape('child', 1), parentId: parent.id });
      frame();

      for (const width of [90, 80, 70]) {
        now += 16;
        store.update(parent.id, { data: { clip: { x: 0, y: 0, w: width, h: 100 } } });
        vi.mocked(deps.renderer.renderCanvasElement).mockClear();

        expect(frame()).toBe(true);
        expect(drawnIds(deps.canvasEl.getContext('2d'))).toEqual([]);
        expect(drawnIds(cache.getContext(layerId))).toEqual(['parent', 'child']);
        expect(drawnIds(cache.getContext(layerId, 'over'))).toEqual([]);
      }
    });

    it('a second update after the warm window has passed is not lifted', () => {
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      frame();
      move('B', 1);
      now += 250;
      move('B', 2);
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();

      frame();

      expect(drawnIds(deps.canvasEl.getContext('2d'))).toEqual([]);
    });

    it('an opacity drop on a layer with a live element draws it through the base cache', () => {
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      frame();
      move('B', 1);
      move('B', 2);
      frame();
      layers.setLayerOpacity(layerId, 0.5);
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();

      frame();

      expect(drawnIds(deps.canvasEl.getContext('2d'))).toEqual([]);
      expect(drawnIds(cache.getContext(layerId))).toEqual(['A', 'B']);
    });

    it('DOM element not lifted', () => {
      store.add(shape('A', 1));
      store.add({
        ...createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, layerId, index: 'a2' }),
        id: 'N',
      });
      frame();
      const rasterFrames: boolean[] = [];
      for (let i = 1; i <= 4; i++) {
        move('N', i);
        rasterFrames.push(frame());
      }
      expect(rasterFrames).toEqual([true, true, true, true]);
    });

    it('removing a live element drops it and re-merges', () => {
      store.on('remove', (el) => renderLoop.forgetElement(el.id, el.layerId));
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      store.add(shape('C', 3));
      frame();
      move('B', 1);
      move('B', 2);
      frame();
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();

      store.remove('B');
      frame();

      const base = cache.getContext(layerId);
      expect(vi.mocked(deps.renderer.renderCanvasElement).mock.calls).toEqual([
        [base, expect.objectContaining({ id: 'A' })],
        [base, expect.objectContaining({ id: 'C' })],
      ]);
      vi.mocked(deps.background.render).mockClear();
      renderLoop.flush();
      expect(deps.background.render).not.toHaveBeenCalled();
    });

    /** Renders one frame during which the mocked clock advances by `ms`. */
    function slowFrame(ms: number): boolean {
      vi.mocked(deps.background.render).mockImplementationOnce(() => {
        now += ms;
      });
      return frame();
    }

    function withAfterLayer(afterLayer: () => void): void {
      const hooks = createRenderHooks();
      hooks.viewport.register({ afterLayer });
      renderLoop = new RenderLoop({
        ...deps,
        store,
        layerManager: layers,
        layerCache: cache,
        hooks,
      });
    }

    it('goes live when only a slow frame separates two updates', () => {
      store.add(shape('A', 1));
      frame();
      move('A', 1);
      slowFrame(300);
      move('A', 2);
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();

      frame();

      expect(liveIds()).toEqual(['A']);
      expect(drawnIds(deps.canvasEl.getContext('2d'))).toEqual(['A']);
    });

    it('does not go live when 300 ms pass with no frame', () => {
      store.add(shape('A', 1));
      frame();
      move('A', 1);
      now += 300;
      move('A', 2);

      expect(liveIds()).toEqual([]);
    });

    it('does not go live across slow frames that follow no update', () => {
      store.add(shape('A', 1));
      frame();
      move('A', 1);
      slowFrame(300);
      slowFrame(300);
      move('A', 2);

      expect(liveIds()).toEqual([]);
    });

    it('expires after cool-down frames', () => {
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      frame();
      move('A', 1);
      move('A', 2);
      slowFrame(300);
      expect(liveIds()).toEqual(['A']);
      slowFrame(300);
      vi.mocked(deps.renderer.renderCanvasElement).mockClear();

      expect(frame()).toBe(true);

      expect(liveIds()).toEqual([]);
      expect(drawnIds(cache.getContext(layerId))).toEqual(['A', 'B']);
    });

    it('counts a reentrant frame once', () => {
      let reenter = false;
      withAfterLayer(() => {
        if (!reenter) return;
        reenter = false;
        renderLoop.requestRender();
        renderLoop.flush();
      });
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      frame();
      const reentrantFrame = (): void => {
        reenter = true;
        vi.mocked(deps.background.render)
          .mockImplementationOnce(() => {
            now += 200;
          })
          .mockImplementationOnce(() => {
            now += 100;
          });
        frame();
      };

      move('A', 1);
      reentrantFrame();
      now += 240;
      move('A', 2);
      expect(liveIds()).toEqual(['A']);

      // Counting the inner frame's 100 ms twice would leave this gap at 160 ms and B live.
      move('B', 1);
      reentrantFrame();
      now += 260;
      move('B', 2);
      expect(liveIds()).toEqual(['A']);
    });

    it('clock does not run backwards for an update made during a frame', () => {
      let updateIn: string | null = null;
      withAfterLayer(() => {
        if (updateIn === null) return;
        move(updateIn, 1);
        updateIn = null;
        now += 100;
      });
      store.add(shape('A', 1));
      store.add(shape('B', 2));
      frame();

      updateIn = 'A';
      slowFrame(200);
      move('A', 2);
      expect(liveIds()).toEqual(['A']);

      // An in-frame read 200 ms ahead would leave B warm 260 ms after the frame.
      updateIn = 'B';
      slowFrame(200);
      now += 260;
      move('B', 2);
      expect(liveIds()).toEqual(['A']);
    });
  });

  describe('cached hybrid runs', () => {
    // Paint orders: the bottom-layer shape is 1, the note 2, so the run starts at 3.
    const RUN_ORDER = 3;
    let store: RealElementStore;
    let layers: RealLayerManager;
    let runLayer: string;
    let cache: RealLayerCache;
    let now: number;
    let restoreGetContext: () => void;
    let strata: Map<number, CanvasRenderingContext2D>;

    beforeEach(() => {
      Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
      now = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext);
      const previous = getContext.getMockImplementation();
      const contexts = new WeakMap<object, CanvasRenderingContext2D>();
      getContext.mockImplementation(function (this: HTMLCanvasElement) {
        let ctx = contexts.get(this);
        if (!ctx) {
          ctx = mockCtx();
          contexts.set(this, ctx);
        }
        return ctx as never;
      });
      restoreGetContext = () => getContext.mockImplementation(previous ?? (() => null));
      strata = new Map();
      vi.mocked(deps.hybridSurface.getContext).mockImplementation((order: number) => {
        let ctx = strata.get(order);
        if (!ctx) {
          ctx = mockCtx();
          strata.set(order, ctx);
        }
        return ctx;
      });
      store = new RealElementStore();
      layers = new RealLayerManager(store);
      const bottomLayer = layers.activeLayerId;
      runLayer = layers.createLayer().id;
      cache = new RealLayerCache(deps.marginViewport);
      renderLoop = new RenderLoop({ ...deps, store, layerManager: layers, layerCache: cache });
      store.on('update', ({ previous: before, current }) =>
        renderLoop.noteElementUpdate(before, current),
      );
      store.add(shape('bottom', 0, bottomLayer));
    });

    afterEach(() => {
      vi.mocked(performance.now).mockRestore();
      vi.unstubAllGlobals();
      if (vi.isMockFunction(document.createElement))
        vi.mocked(document.createElement).mockRestore();
      restoreGetContext();
    });

    function shape(id: string, z: number, onLayer = runLayer) {
      return {
        ...createShape({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId: onLayer,
          index: `a${String(z).padStart(4, '0')}`,
        }),
        id,
      };
    }

    function note(id: string, z: number) {
      return {
        ...createNote({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId: runLayer,
          index: `a${String(z).padStart(4, '0')}`,
        }),
        id,
      };
    }

    /** A note followed by `count` shapes `r0..`, all on the run layer. */
    function addRun(count: number, prefix = 'r', from = 0): void {
      store.add(note(`${prefix}-note`, from));
      for (let i = 0; i < count; i++) store.add(shape(`${prefix}${i}`, from + i + 1));
    }

    /** Renders one frame; returns how many run members (`prefix` ids) were drawn. */
    function frame(prefix = 'r'): number {
      const render = vi.mocked(deps.renderer.renderCanvasElement);
      render.mockClear();
      renderLoop.requestRender();
      renderLoop.flush();
      return render.mock.calls.filter(
        ([, el]) => /^\D+\d+$/.test(el.id) && el.id.startsWith(prefix),
      ).length;
    }

    function runBlits(order = RUN_ORDER): unknown[][] {
      return vi.mocked(strata.get(order)?.drawImage ?? vi.fn()).mock.calls;
    }

    function createdCanvases(): () => number {
      const create = vi.spyOn(document, 'createElement');
      return () => create.mock.calls.filter(([tag]) => tag === 'canvas').length;
    }

    function camera(): { position: { x: number; y: number }; zoom: number } {
      return deps.camera as unknown as { position: { x: number; y: number }; zoom: number };
    }

    function viewportRetain(): void {
      cache.retain((id) => id.startsWith('\u0000') || layers.getLayer(id) !== undefined);
      renderLoop.markAllLayersDirty();
    }

    it('does not re-render a cached run on an unchanged frame', () => {
      addRun(200);
      expect(frame()).toBe(200);
      vi.mocked(strata.get(RUN_ORDER)?.drawImage ?? vi.fn()).mockClear();
      expect(frame()).toBe(0);
      expect(runBlits()).toHaveLength(1);
    });

    it('re-rasters once after an element in the run updates', () => {
      addRun(200);
      frame();
      now += 1000;
      store.update('r5', { position: { x: 1, y: 0 } });
      expect(frame()).toBe(200);
      expect(frame()).toBe(0);
    });

    it('leaves the run alone when another layer changes', () => {
      addRun(200);
      frame();
      store.update('bottom', { position: { x: 1, y: 0 } });
      expect(frame()).toBe(0);
    });

    it('blits at the new offset after a pan inside the margin', () => {
      vi.stubGlobal('devicePixelRatio', 2);
      addRun(200);
      frame();
      const before = runBlits().at(-1);
      camera().position = { x: 10, y: 0 };
      expect(frame()).toBe(0);
      const after = runBlits().at(-1);
      expect(Number(after?.[1]) - Number(before?.[1])).toBe(20);
      expect(after?.[2]).toBe(before?.[2]);
    });

    it('re-rasters after a pan past the margin', () => {
      addRun(200);
      frame();
      camera().position = { x: 300, y: 0 };
      expect(frame()).toBe(200);
      expect(frame()).toBe(0);
    });

    it('re-rasters after a zoom change', () => {
      addRun(200);
      frame();
      camera().zoom = 2;
      expect(frame()).toBe(200);
      expect(frame()).toBe(0);
    });

    it('draws a run under the threshold directly every frame', () => {
      addRun(199);
      expect(frame()).toBe(199);
      expect(frame()).toBe(199);
      expect(runBlits()).toEqual([]);
    });

    /** Two updates 16 ms apart, which puts `id` on the live path. */
    function drag(id: string): void {
      store.update(id, { position: { x: 1, y: 0 } });
      now += 16;
      store.update(id, { position: { x: 2, y: 0 } });
    }

    /** Renders one frame; returns the run stratum's clears, blits and direct draws in order. */
    function runPaints(): string[] {
      const run = strata.get(RUN_ORDER);
      if (!run) return [];
      vi.mocked(run.clearRect).mockClear();
      vi.mocked(run.drawImage).mockClear();
      frame();
      const render = vi.mocked(deps.renderer.renderCanvasElement).mock;
      const paints: [number, string][] = [
        ...vi
          .mocked(run.clearRect)
          .mock.invocationCallOrder.map((at): [number, string] => [at, 'clear']),
        ...vi
          .mocked(run.drawImage)
          .mock.invocationCallOrder.map((at): [number, string] => [at, 'blit']),
      ];
      render.calls.forEach(([ctx, el], i) => {
        if (ctx === run) paints.push([render.invocationCallOrder[i] ?? 0, el.id]);
      });
      return paints.sort(([a], [b]) => a - b).map(([, label]) => label);
    }

    const RUN_KEY = `\u0000run:${RUN_ORDER}`;

    it('blits under and over around a live member', () => {
      addRun(200);
      frame();
      drag('r100');
      expect(frame()).toBe(200);
      now += 16;
      expect(runPaints()).toEqual(['clear', 'blit', 'r100', 'blit']);
      expect(deps.renderer.renderCanvasElement).toHaveBeenCalledTimes(1);
    });

    it('skips the empty part when the live member is first', () => {
      addRun(200);
      frame();
      drag('r0');
      frame();
      expect(runPaints()).toEqual(['clear', 'r0', 'blit']);
    });

    it('skips the empty part when the live member is last', () => {
      addRun(200);
      frame();
      drag('r199');
      frame();
      expect(runPaints()).toEqual(['clear', 'blit', 'r199']);
    });

    it('draws everything between two live members directly, in rank order', () => {
      addRun(200);
      frame();
      drag('r50');
      drag('r150');
      frame();
      const span = Array.from({ length: 101 }, (_, i) => `r${50 + i}`);
      expect(runPaints()).toEqual(['clear', 'blit', ...span, 'blit']);
    });

    it('re-rasters both parts when a non-live member changes mid-drag', () => {
      addRun(200);
      frame();
      drag('r100');
      frame();
      now += 16;
      store.update('r10', { position: { x: 5, y: 0 } });
      expect(frame()).toBe(200);
      expect(frame()).toBe(1);
    });

    it('re-rasters parts when a second member goes live', () => {
      addRun(200);
      frame();
      drag('r100');
      frame();
      now += 16;
      store.update('r150', { position: { x: 1, y: 0 } });
      expect(frame()).toBe(200);
      now += 16;
      store.update('r150', { position: { x: 2, y: 0 } });
      expect(frame()).toBe(200);
      const over = vi
        .mocked(deps.renderer.renderCanvasElement)
        .mock.calls.filter(([ctx]) => ctx === cache.getContext(RUN_KEY, 'over'))
        .map(([, el]) => el.id);
      expect(over).toEqual(Array.from({ length: 49 }, (_, i) => `r${151 + i}`));
    });

    it('rasters the base once and frees the parts after expiry', () => {
      addRun(200);
      frame();
      drag('r100');
      frame();
      frame();
      now += 250;
      expect(frame()).toBe(200);
      expect(cache.isDirty(RUN_KEY, 'under')).toBe(true);
      expect(frame()).toBe(0);
      const canvases = createdCanvases();
      drag('r100');
      frame();
      expect(canvases()).toBe(2);
    });

    it('draws the whole run directly for a blended stroke in the live span', () => {
      addRun(200);
      store.add({
        ...createStroke({
          position: { x: 0, y: 0 },
          layerId: runLayer,
          index: 'a0100V',
          blendMode: 'multiply',
          points: [
            { x: 0, y: 0, pressure: 1 },
            { x: 10, y: 0, pressure: 1 },
          ],
        }),
        id: 'r900',
      });
      frame();
      vi.mocked(strata.get(RUN_ORDER)?.drawImage ?? vi.fn()).mockClear();
      drag('r50');
      drag('r150');
      renderLoop.setTheme(resolveTheme('dark'));
      expect(frame()).toBe(201);
      expect(frame()).toBe(201);
      expect(runBlits()).toEqual([]);
    });

    it('still draws directly for html on a faded layer while a member is live', () => {
      vi.mocked(deps.renderer.isDomElement).mockImplementation((el) => el.type === 'note');
      const fadedLayer = layers.createLayer().id;
      addRun(200);
      store.add({
        ...createHtmlElement({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId: fadedLayer,
          index: 'a0999',
        }),
        id: 'r999',
      });
      layers.setLayerOpacity(fadedLayer, 0.5);
      frame();
      drag('r100');
      expect(frame()).toBe(201);
      expect(frame()).toBe(201);
    });

    it('frees every run bitmap outside cachedRuns on a rebuild', () => {
      addRun(200);
      frame();
      cache.getCanvas('\u0000run:999');
      cache.markClean('\u0000run:999');
      renderLoop.markAllLayersDirty();
      frame();
      expect(cache.isDirty('\u0000run:999')).toBe(true);
      const canvases = createdCanvases();
      cache.getCanvas('\u0000run:999');
      expect(canvases()).toBe(1);
    });

    it('leaves no run bitmap outside cachedRuns after a nested rebuild from a hook', () => {
      const hooks = createRenderHooks();
      renderLoop = new RenderLoop({
        ...deps,
        store,
        layerManager: layers,
        layerCache: cache,
        hooks,
      });
      addRun(200);
      frame();
      let fired = false;
      hooks.viewport.register({
        afterLayer: () => {
          if (fired) return;
          fired = true;
          // One more bottom-layer shape shifts the run from order 3 to 4.
          store.add(shape('bottom2', 0, store.getById('bottom')?.layerId));
          renderLoop.requestRender();
          renderLoop.flush();
        },
      });
      frame();
      expect(cache.isDirty(RUN_KEY)).toBe(true);
      const canvases = createdCanvases();
      cache.getCanvas(RUN_KEY);
      expect(canvases()).toBe(1);
    });

    it('draws directly when the run holds html on a faded layer', () => {
      vi.mocked(deps.renderer.isDomElement).mockImplementation((el) => el.type === 'note');
      addRun(199);
      store.add({
        ...createHtmlElement({
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          layerId: runLayer,
          index: 'a0999',
        }),
        id: 'r999',
      });
      layers.setLayerOpacity(runLayer, 0.5);
      expect(frame()).toBe(200);
      expect(frame()).toBe(200);
    });

    it('frees the bitmap of a run that stops qualifying', () => {
      addRun(200);
      frame();
      const retain = vi.spyOn(cache, 'retain');
      store.remove('r199');
      frame();
      const keep = retain.mock.calls[0]?.[0];
      expect(keep?.(`\u0000run:${RUN_ORDER}`)).toBe(false);
      expect(keep?.(runLayer)).toBe(true);
      const canvases = createdCanvases();
      store.add(shape('r199', 200));
      expect(frame()).toBe(200);
      expect(canvases()).toBe(1);
    });

    it('never blits a bitmap rastered for a different run at the same order', () => {
      addRun(200, 'a', 0);
      addRun(200, 'b', 1000);
      frame('a');
      store.remove('a-note');
      for (let i = 0; i < 200; i++) store.remove(`a${i}`);
      // The b run now starts at the order the a run had.
      const raster = vi.spyOn(cache, 'markClean');
      expect(frame('b')).toBe(200);
      expect(raster).toHaveBeenCalledWith(`\u0000run:${RUN_ORDER}`);
    });

    it('re-rasters when a layer in the run changes opacity', () => {
      addRun(200);
      frame();
      layers.setLayerOpacity(runLayer, 0.5);
      viewportRetain();
      expect(frame()).toBe(200);
      expect(frame()).toBe(0);
    });

    it('re-rasters when a layer in the run is hidden and shown', () => {
      addRun(200);
      frame();
      layers.setLayerVisible(runLayer, false);
      viewportRetain();
      expect(frame()).toBe(0);
      layers.setLayerVisible(runLayer, true);
      viewportRetain();
      expect(frame()).toBe(200);
      expect(frame()).toBe(0);
    });

    it('keeps run bitmaps across a layer change', () => {
      addRun(200);
      frame();
      const canvases = createdCanvases();
      layers.setLayerOpacity(runLayer, 0.5);
      viewportRetain();
      expect(frame()).toBe(200);
      expect(canvases()).toBe(0);
    });

    it('counts run raster in layersMs and the blit in compositeMs', () => {
      addRun(200);
      vi.mocked(deps.renderer.renderCanvasElement).mockImplementation(() => {
        now += 1;
      });
      frame();
      vi.mocked(strata.get(RUN_ORDER)?.drawImage ?? vi.fn()).mockImplementation(() => {
        now += 5;
      });
      // The bottom-layer shape adds 1 ms of layer raster; the run adds 200.
      camera().zoom = 2;
      frame();
      expect(renderLoop.getStats()).toMatchObject({ layersMs: 201, compositeMs: 5 });
      frame();
      expect(renderLoop.getStats()).toMatchObject({ layersMs: 0, compositeMs: 5 });
    });
  });

  describe('render stats', () => {
    it('getStats returns a snapshot', () => {
      const stats = renderLoop.getStats();
      expect(stats).toHaveProperty('fps');
      expect(stats).toHaveProperty('avgFrameMs');
    });
  });

  describe('render hooks', () => {
    it('fires afterElements hooks during render', () => {
      const hooks: RenderHooks = createRenderHooks();
      const afterElements = vi.fn();
      const hookCtx = mockCtx();
      vi.mocked(deps.hybridSurface.getContext).mockReturnValue(hookCtx);
      hooks.viewport.register({ afterElements }, { slot: 'afterSceneBeforeOverlay' });

      const loopWithHooks = new RenderLoop({ ...deps, hooks });
      loopWithHooks.requestRender();
      loopWithHooks.flush();

      expect(afterElements).toHaveBeenCalledTimes(1);
      expect(afterElements).toHaveBeenCalledWith(
        hookCtx,
        deps.camera,
        expect.objectContaining({
          width: expect.any(Number),
          height: expect.any(Number),
          dpr: expect.any(Number),
        }),
      );
      expect(deps.hybridSurface.beginFrame).toHaveBeenCalledWith(new Set([3]), 300, 150);
      expect(deps.hybridSurface.getContext).toHaveBeenCalledWith(3);
    });

    it('places overlays above the afterElements privacy stratum', () => {
      const hooks: RenderHooks = createRenderHooks();
      hooks.viewport.register({ afterElements: vi.fn() });
      (deps.toolManager as { activeTool: unknown }).activeTool = { renderOverlay: vi.fn() };

      const loopWithHooks = new RenderLoop({ ...deps, hooks });
      loopWithHooks.requestRender();
      loopWithHooks.flush();

      expect(deps.hybridSurface.beginFrame).toHaveBeenCalledWith(new Set([3, 4]), 300, 150);
      expect(deps.hybridSurface.getContext).toHaveBeenNthCalledWith(1, 3);
      expect(deps.hybridSurface.getContext).toHaveBeenNthCalledWith(2, 4);
    });

    it('fires afterAll hooks during render', () => {
      const hooks: RenderHooks = createRenderHooks();
      const afterAll = vi.fn();
      hooks.viewport.register({ afterAll });

      const loopWithHooks = new RenderLoop({ ...deps, hooks });
      loopWithHooks.requestRender();
      loopWithHooks.flush();

      expect(afterAll).toHaveBeenCalledTimes(1);
    });

    it('fires afterElements before afterAll', () => {
      const hooks: RenderHooks = createRenderHooks();
      const order: string[] = [];
      hooks.viewport.register({
        afterElements: () => {
          order.push('afterElements');
        },
        afterAll: () => {
          order.push('afterAll');
        },
      });

      const loopWithHooks = new RenderLoop({ ...deps, hooks });
      loopWithHooks.requestRender();
      loopWithHooks.flush();

      expect(order).toEqual(['afterElements', 'afterAll']);
    });

    describe('afterLayer hook', () => {
      let store: RealElementStore;
      let layers: RealLayerManager;
      let hooks: RenderHooks;

      beforeEach(() => {
        Object.defineProperty(deps.canvasEl, 'clientWidth', { value: 800, configurable: true });
        Object.defineProperty(deps.canvasEl, 'clientHeight', { value: 600, configurable: true });
        store = new RealElementStore();
        layers = new RealLayerManager(store);
        hooks = createRenderHooks();
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      function frame(): void {
        const loop = new RenderLoop({ ...deps, store, layerManager: layers, hooks });
        loop.requestRender();
        loop.flush();
      }

      function shapeOn(id: string, layerId: string) {
        return {
          ...createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, layerId }),
          id,
        };
      }

      it('calls afterLayer after each visible layer in paint order, including empty layers', () => {
        const l1 = layers.activeLayerId;
        const l2 = layers.createLayer().id;
        const l3 = layers.createLayer().id;
        const l4 = layers.createLayer().id;
        layers.setLayerVisible(l3, false);
        store.add(shapeOn('a', l1));
        store.add(shapeOn('b', l2));
        store.add(shapeOn('hidden', l3));
        const events: string[] = [];
        vi.mocked(deps.renderer.renderCanvasElement).mockImplementation((_ctx, el) => {
          events.push(`draw ${el.id}`);
        });
        hooks.viewport.register({
          afterLayer: (_ctx, _camera, _dims, layerId) => {
            events.push(`hook ${layerId}`);
          },
        });

        frame();

        expect(events).toEqual(['draw a', `hook ${l1}`, 'draw b', `hook ${l2}`, `hook ${l4}`]);
      });

      it('draws elements on an unlisted layer before the first listed layer', () => {
        store.add(shapeOn('orphan', 'unknown-layer'));
        store.add(shapeOn('a', layers.activeLayerId));
        const drawn: string[] = [];
        vi.mocked(deps.renderer.renderCanvasElement).mockImplementation((_ctx, el) => {
          drawn.push(el.id);
        });

        frame();

        expect(drawn).toEqual(['orphan', 'a']);
      });

      it('afterLayer draws in screen space', () => {
        vi.stubGlobal('devicePixelRatio', 2);
        Object.assign(deps.camera, { position: { x: 30, y: 40 }, zoom: 3 });
        // Tracks an axis-aligned transform (scale a/d, translation e/f) through save/restore.
        let m = { a: 1, d: 1, e: 0, f: 0 };
        const stack: (typeof m)[] = [];
        const ctx = {
          ...mockCtx(),
          save: () => stack.push({ ...m }),
          restore: () => {
            m = stack.pop() ?? m;
          },
          scale: (x: number, y: number) => {
            m = { ...m, a: m.a * x, d: m.d * y };
          },
          translate: (x: number, y: number) => {
            m = { ...m, e: m.e + m.a * x, f: m.f + m.d * y };
          },
          setTransform: (a: number, _b: number, _c: number, d: number, e: number, f: number) => {
            m = { a, d, e, f };
          },
        } as unknown as CanvasRenderingContext2D;
        const getContextSpy = vi
          .spyOn(HTMLCanvasElement.prototype, 'getContext')
          .mockReturnValue(ctx as never);
        const seen: (typeof m)[] = [];
        hooks.viewport.register({ afterLayer: () => seen.push({ ...m }) });
        try {
          frame();
        } finally {
          getContextSpy.mockReturnValue(mockCtx() as never);
        }

        expect(seen).toEqual([{ a: 2, d: 2, e: 0, f: 0 }]);
      });

      it('a throwing afterLayer hook is quarantined and the base canvas is reset next frame', () => {
        vi.stubGlobal('reportError', vi.fn());
        const main = statefulCtx(deps.canvasEl);
        const getContextSpy = vi
          .spyOn(HTMLCanvasElement.prototype, 'getContext')
          .mockReturnValue(main.ctx as never);
        const afterLayer = vi.fn(clipThenThrow);
        hooks.viewport.register({ afterLayer });
        const loop = new RenderLoop({ ...deps, store, layerManager: layers, hooks });
        try {
          loop.requestRender();
          loop.flush();
          expect(main.resets()).toBe(0);
          loop.flush();
          expect(main.resets()).toBe(1);
          expect(afterLayer).toHaveBeenCalledTimes(1);
          expect(main.depth()).toBe(0);
        } finally {
          getContextSpy.mockReturnValue(mockCtx() as never);
        }
      });
    });

    it('does not fire hooks when no hooks provided', () => {
      const loop = new RenderLoop(deps);
      loop.requestRender();
      loop.flush();
      // No error thrown — hooks are optional
    });
  });
});
