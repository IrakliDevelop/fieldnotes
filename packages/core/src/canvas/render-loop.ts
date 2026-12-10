import type { Camera } from './camera';
import type { Background } from './background';
import type { ElementStore } from '../elements/element-store';
import type { ElementRenderer } from '../elements/element-renderer';
import type { ToolManager } from '../tools/tool-manager';
import type { LayerManager } from '../layers/layer-manager';
import type { DomNodeManager } from './dom-node-manager';
import type { LayerCache, LayerCachePart } from './layer-cache';
import type { MarginViewport } from './margin-viewport';
import type { Bounds } from '../core/types';
import type { CanvasElement } from '../elements/types';
import { getElementVisualBounds, boundsIntersect } from '../elements/element-bounds';
import { RenderStats } from './render-stats';
import type { RenderStatsSnapshot } from './render-stats';
import type { HybridRenderSurface } from './hybrid-render-surface';
import type { RenderHooks } from './render-hooks';
import { reportFailure } from '../core/report-failure';
import { takeAffectedElbowLayers } from '../elements/elbow-cache';
import type { ResolvedTheme } from './theme';
import { buildFrameStructure } from './frame-structure';
import type { FrameStructure } from './frame-structure';

/**
 * A world-space draw callback rendered above elements on every frame,
 * regardless of which tool is active. The context arrives with the camera
 * transform applied; implementations must not assume exclusive context state
 * (each renderer is wrapped in save/restore). A throwing renderer is isolated
 * per frame and must not break the render loop.
 */
export type OverlayRenderer = (ctx: CanvasRenderingContext2D) => void;

// An element updated again within this window is drawn live instead of re-rasterising its layer.
const LIVE_IDLE_MS = 250;

function intersection(a: Bounds, b: Bounds): Bounds | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return x <= right && y <= bottom ? { x, y, w: right - x, h: bottom - y } : null;
}

// The NUL prefix keeps run bitmaps apart from layer ids in the shared LayerCache.
const RUN_KEY_PREFIX = '\u0000run:';

function runCacheKey(order: number): string {
  return `${RUN_KEY_PREFIX}${order}`;
}

/** The save/restore surface shared by on-screen and offscreen 2d contexts. */
interface SavableContext {
  save(): void;
  restore(): void;
}

interface FrameTimers {
  layersMs: number;
  compositeMs: number;
}

/** Reassigning width clears the pixels and drops the whole save, clip and transform stack. */
function resetCanvas(canvas: HTMLCanvasElement): void {
  const { width } = canvas;
  canvas.width = width;
}

export interface RenderLoopDeps {
  canvasEl: HTMLCanvasElement;
  camera: Camera;
  background: Background;
  store: ElementStore;
  renderer: ElementRenderer;
  toolManager: ToolManager;
  layerManager: LayerManager;
  domNodeManager: DomNodeManager;
  layerCache: LayerCache;
  marginViewport: MarginViewport;
  hybridSurface: HybridRenderSurface;
  hooks?: RenderHooks;
  onFullFrame?: () => void;
}

export class RenderLoop {
  private needsRender = false;
  private needsOverlayRender = false;
  private animFrameId = 0;
  private readonly canvasEl: HTMLCanvasElement;
  private readonly camera: Camera;
  private readonly background: Background;
  private readonly store: ElementStore;
  private readonly renderer: ElementRenderer;
  private readonly toolManager: ToolManager;
  private readonly layerManager: LayerManager;
  private readonly domNodeManager: DomNodeManager;
  private readonly layerCache: LayerCache;
  private readonly marginViewport: MarginViewport;
  private readonly hybridSurface: HybridRenderSurface;
  private readonly hooks?: RenderHooks;
  private readonly onFullFrame?: () => void;
  private readonly stats = new RenderStats();
  private htmlScratchCanvas: HTMLCanvasElement | null = null;
  private htmlScratchCtx: CanvasRenderingContext2D | null = null;
  private renderErrorReported = false;
  private readonly savedContexts: SavableContext[] = [];
  // Canvases a throwing hook left with stray clips or saves; reset before the next frame.
  private readonly staleCanvases: HTMLCanvasElement[] = [];
  private readonly layerOpacities = new Map<string, number>();
  // Frame structure, recomputed only when the store array or layer state changes.
  private structureSource: readonly CanvasElement[] | null = null;
  private structureDirty = true;
  private structure: FrameStructure | null = null;
  // Overlay stratum and mask state of the last full frame, reused by overlay-only frames.
  private lastOverlayOrder: number | null = null;
  private lastFrameMasked = false;
  // id -> last update time: `warm` saw one recent update, `live` is drawn outside the layer cache.
  private readonly warm = new Map<string, number>();
  private readonly live = new Map<string, number>();
  private blendedNeverLive = false;
  // The last span liveSpan() found, as indexes into its ranks; fields keep it allocation-free.
  private spanLo = 0;
  private spanHi = 0;
  // Time spent in frames that followed an update; the live window does not count it.
  private renderMs = 0;
  private renderDepth = 0;
  private frameStart = 0;
  private updatedSinceFrame = false;

  constructor(deps: RenderLoopDeps) {
    this.canvasEl = deps.canvasEl;
    this.camera = deps.camera;
    this.background = deps.background;
    this.store = deps.store;
    this.renderer = deps.renderer;
    this.toolManager = deps.toolManager;
    this.layerManager = deps.layerManager;
    this.domNodeManager = deps.domNodeManager;
    this.layerCache = deps.layerCache;
    this.marginViewport = deps.marginViewport;
    this.hybridSurface = deps.hybridSurface;
    this.hooks = deps.hooks;
    this.onFullFrame = deps.onFullFrame;
  }

  requestRender(): void {
    this.needsRender = true;
  }

  requestOverlayRender(): void {
    this.needsOverlayRender = true;
  }

  setTheme(theme: ResolvedTheme): void {
    this.blendedNeverLive = theme.base === 'dark';
  }

  flush(): void {
    if (this.needsRender) {
      this.needsRender = false;
      this.needsOverlayRender = false;
      this.render(false);
    } else if (this.needsOverlayRender) {
      this.needsOverlayRender = false;
      this.render(true);
    }
  }

  start(): void {
    const loop = (): void => {
      // A throwing frame must not end the loop: rAF only continues if we reschedule.
      try {
        if (this.needsRender || this.needsOverlayRender) {
          try {
            this.flush();
            this.renderErrorReported = false;
          } catch (error) {
            // Report the first failure of a streak instead of spamming every frame.
            if (!this.renderErrorReported) {
              this.renderErrorReported = true;
              reportFailure(error, 'render failed');
            }
          }
        }
      } finally {
        this.animFrameId = requestAnimationFrame(loop);
      }
    };
    this.animFrameId = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.animFrameId);
  }

  setCanvasSize(width: number, height: number): void {
    // A zero-dimension canvas throws InvalidStateError when used as a drawImage source,
    // and a hidden or collapsed container reports 0; keep the buffer at least 1x1.
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    this.canvasEl.width = w;
    this.canvasEl.height = h;
    const dpr = typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1;
    this.marginViewport.setViewport(w / dpr, h / dpr, dpr);
    this.layerCache.resize();
  }

  markLayerDirty(layerId: string): void {
    this.structureDirty = true;
    this.layerCache.markDirty(layerId);
  }

  markAllLayersDirty(): void {
    this.structureDirty = true;
    this.layerCache.markAllDirty();
  }

  // Pixels changed, structure did not.
  private markLayerCacheDirty(layerId: string): void {
    this.layerCache.markDirty(layerId);
    const runLayers = this.structure?.runLayers;
    if (!runLayers) return;
    for (const [order, layers] of runLayers) {
      if (layers.has(layerId)) this.layerCache.markDirty(runCacheKey(order));
    }
  }

  // Frozen during a frame so a read from a hook is never later than a read after the frame.
  private liveClock(): number {
    return (this.renderDepth > 0 ? this.frameStart : performance.now()) - this.renderMs;
  }

  noteElementUpdate(previous: CanvasElement, current: CanvasElement): void {
    this.updatedSinceFrame = true;
    const { id } = current;
    const moved = previous.layerId !== current.layerId || previous.index !== current.index;
    // A routing flip to canvas takes the warm path below, so the check covers both paths.
    if (
      moved ||
      this.renderer.isDomElement(previous) !== this.renderer.isDomElement(current) ||
      this.renderer.isFullCanvasElement(previous) !== this.renderer.isFullCanvasElement(current)
    ) {
      this.structureDirty = true;
    }
    if (
      moved ||
      this.renderer.isDomElement(current) ||
      this.renderer.isFullCanvasElement(current) ||
      (this.blendedNeverLive && current.type === 'stroke' && current.blendMode !== undefined) ||
      (current.type === 'extension' &&
        this.store.getChildren(id).length > 0 &&
        this.store.elementRegistry.getAdapter(current.extensionType)?.clipBounds !== undefined) ||
      (this.layerManager.getLayer(current.layerId)?.opacity ?? 1) !== 1
    ) {
      this.live.delete(id);
      this.markLayerCacheDirty(previous.layerId);
      this.markLayerCacheDirty(current.layerId);
      return;
    }
    const now = this.liveClock();
    if (this.live.has(id)) {
      this.live.set(id, now);
      return;
    }
    const warmAt = this.warm.get(id);
    if (warmAt !== undefined && now - warmAt < LIVE_IDLE_MS) {
      this.warm.delete(id);
      this.live.set(id, now);
    } else {
      this.warm.set(id, now);
    }
    this.markLayerCacheDirty(current.layerId);
  }

  forgetElement(id: string, layerId: string): void {
    this.warm.delete(id);
    if (this.live.delete(id)) this.markLayerCacheDirty(layerId);
  }

  clearLive(): void {
    this.warm.clear();
    this.live.clear();
  }

  getStats(): RenderStatsSnapshot {
    return this.stats.getSnapshot();
  }

  private hasOverlay(): boolean {
    return (
      this.toolManager.activeTool?.renderOverlay !== undefined ||
      (this.hooks?.viewport.has('overlay') ?? false)
    );
  }

  /** Repaints the overlay stratum: `overlay` hooks, then the active tool's overlay, in world space. */
  private drawOverlayStratum(
    order: number,
    dpr: number,
    cssWidth: number,
    cssHeight: number,
  ): void {
    const ctx = this.hybridSurface.getContext(order);
    if (!ctx) return;
    ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    this.saveTracked(ctx);
    ctx.scale(dpr, dpr);
    ctx.translate(this.camera.position.x, this.camera.position.y);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    const dimensions = { width: cssWidth, height: cssHeight, dpr };
    if (this.hooks?.viewport.call('overlay', ctx, this.camera, dimensions)) {
      this.staleCanvases.push(ctx.canvas);
    }
    this.toolManager.activeTool?.renderOverlay?.(ctx);
    this.restoreTracked(ctx);
  }

  /** Redraws only the overlay stratum, or a full frame when the last one left no stratum. */
  private renderOverlayOnly(): void {
    const order = this.lastOverlayOrder;
    // Stale canvases from an aborted frame need the full frame's reset and repaint.
    if (order === null || this.staleCanvases.length > 0 || !this.hasOverlay()) {
      this.renderFrame();
      return;
    }
    const t0 = performance.now();
    const dpr = typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1;
    this.drawOverlayStratum(order, dpr, this.canvasEl.clientWidth, this.canvasEl.clientHeight);
    if (
      (!this.lastFrameMasked && this.hooks?.viewport.isFailClosed()) ||
      this.staleCanvases.length > 0
    ) {
      this.requestRender();
    }
    const overlayMs = performance.now() - t0;
    this.stats.recordFrame(overlayMs, {
      layersMs: 0,
      backgroundMs: 0,
      compositeMs: 0,
      overlayMs,
    });
  }

  private compositeLayerCache(
    ctx: CanvasRenderingContext2D,
    cached: HTMLCanvasElement | OffscreenCanvas,
    opacity: number,
  ): void {
    const offset = this.marginViewport.compositeOffset(
      this.camera.position.x,
      this.camera.position.y,
    );
    this.saveTracked(ctx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = opacity;
    ctx.drawImage(cached as CanvasImageSource, offset.x, offset.y);
    this.restoreTracked(ctx);
  }

  /** Rasters `ranks[start..end)` into a dirty part, then blits it; false without a context. */
  private drawLayerPart(
    ctx: CanvasRenderingContext2D,
    key: string,
    part: LayerCachePart,
    ranks: readonly number[],
    elements: readonly CanvasElement[],
    start: number,
    end: number,
    cullingRect: Bounds,
    dpr: number,
  ): boolean {
    if (start >= end) return true;
    if (this.layerCache.isDirty(key, part)) {
      const offCtx = this.layerCache.getContext(key, part);
      if (!offCtx) return false;
      const offCanvas = this.layerCache.getCanvas(key, part);
      offCtx.clearRect(0, 0, offCanvas.width, offCanvas.height);
      this.saveTracked(offCtx);
      this.marginViewport.applyRenderTransform(offCtx);
      this.drawRunElements(
        offCtx as CanvasRenderingContext2D,
        ranks,
        elements,
        cullingRect,
        dpr,
        start,
        end,
      );
      this.restoreTracked(offCtx);
      this.layerCache.markClean(key, part);
    }
    this.compositeLayerCache(ctx, this.layerCache.getCanvas(key, part), 1);
    return true;
  }

  /** Sets `spanLo`/`spanHi` to the live span; 'blended' when it holds a never-live stroke. */
  private liveSpan(
    ranks: readonly number[],
    elements: readonly CanvasElement[],
  ): 'none' | 'blended' | 'span' {
    if (this.live.size === 0) return 'none';
    let lo = -1;
    let hi = -1;
    for (let i = 0; i < ranks.length; i++) {
      const element = elements[ranks[i] ?? -1];
      if (!element || !this.live.has(element.id)) continue;
      if (lo < 0) lo = i;
      hi = i;
    }
    if (lo < 0) return 'none';
    if (this.blendedNeverLive) {
      for (let i = lo; i <= hi; i++) {
        const element = elements[ranks[i] ?? -1];
        if (element?.type === 'stroke' && element.blendMode !== undefined) return 'blended';
      }
    }
    this.spanLo = lo;
    this.spanHi = hi;
    return 'span';
  }

  /** Blits part 'under', draws the live span on world-space `ctx`, then blits part 'over'. */
  private drawSplit(
    ctx: CanvasRenderingContext2D,
    key: string,
    ranks: readonly number[],
    elements: readonly CanvasElement[],
    cullingRect: Bounds,
    dpr: number,
  ): boolean {
    const { spanLo: lo, spanHi: hi } = this;
    const under = this.drawLayerPart(ctx, key, 'under', ranks, elements, 0, lo, cullingRect, dpr);
    this.drawRunElements(ctx, ranks, elements, cullingRect, dpr, lo, hi + 1);
    const end = ranks.length;
    return (
      this.drawLayerPart(ctx, key, 'over', ranks, elements, hi + 1, end, cullingRect, dpr) && under
    );
  }

  /** Draws one layer's base-pass group: its cache, or a split cache around live elements. */
  private drawLayerGroup(
    ctx: CanvasRenderingContext2D,
    layerId: string,
    ranks: readonly number[],
    elements: readonly CanvasElement[],
    cullingRect: Bounds,
    dpr: number,
    timers: FrameTimers,
  ): void {
    const layerOpacity = this.layerOpacities.get(layerId) ?? 1;

    // Opacity is re-checked here because it can drop below 1 while an element is still live.
    const span = layerOpacity === 1 ? this.liveSpan(ranks, elements) : 'none';
    if (span === 'blended') this.layerCache.markDirty(layerId);
    if (span === 'span') {
      const layerT0 = performance.now();
      this.drawSplit(ctx, layerId, ranks, elements, cullingRect, dpr);
      timers.layersMs += performance.now() - layerT0;
      return;
    }

    if (!this.layerCache.isDirty(layerId)) {
      const compT0 = performance.now();
      this.compositeLayerCache(ctx, this.layerCache.getCanvas(layerId), layerOpacity);
      timers.compositeMs += performance.now() - compT0;
      return;
    }

    const offCtx = this.layerCache.getContext(layerId);
    if (offCtx) {
      const layerT0 = performance.now();
      const offCanvas = this.layerCache.getCanvas(layerId);
      offCtx.clearRect(0, 0, offCanvas.width, offCanvas.height);
      this.saveTracked(offCtx);
      this.marginViewport.applyRenderTransform(offCtx);
      for (const rank of ranks) {
        const element = elements[rank];
        if (element) this.renderCulled(offCtx as CanvasRenderingContext2D, element, cullingRect);
      }
      this.restoreTracked(offCtx);
      this.layerCache.markClean(layerId);
      timers.layersMs += performance.now() - layerT0;

      const compT0 = performance.now();
      this.compositeLayerCache(ctx, offCanvas, layerOpacity);
      timers.compositeMs += performance.now() - compT0;
    }
  }

  private renderCulled(
    ctx: CanvasRenderingContext2D,
    element: CanvasElement,
    cullingRect: Bounds,
  ): void {
    const elBounds = getElementVisualBounds(element, this.store.elementRegistry);
    if (elBounds && !boundsIntersect(elBounds, cullingRect)) return;
    this.renderClipped(ctx, element, cullingRect);
  }

  private renderClipped(
    ctx: CanvasRenderingContext2D,
    element: CanvasElement,
    cullingRect: Bounds,
  ): void {
    const clip = this.effectiveClip(element.id);
    if (clip === undefined) return;
    if (clip) {
      const bounds = getElementVisualBounds(element, this.store.elementRegistry);
      const visible = bounds ? intersection(bounds, clip) : clip;
      if (!visible || !intersection(visible, cullingRect)) return;
      this.saveTracked(ctx);
      try {
        ctx.beginPath();
        ctx.rect(clip.x, clip.y, clip.w, clip.h);
        ctx.clip();
        this.renderer.renderCanvasElement(ctx, element);
      } finally {
        this.restoreTracked(ctx);
      }
      return;
    }
    this.renderer.renderCanvasElement(ctx, element);
  }

  private effectiveClip(id: string): Bounds | null | undefined {
    return this.store.getEffectiveClip(id);
  }

  /**
   * Lazily allocated, and only ever touched by the translucent-layer html branch below.
   * Grow-only: the branch runs once per element per frame, and reassigning `width` or
   * `height` reallocates the backing store, so shrinking to each element in turn would
   * thrash. The requested size is always clipped to the visible canvas by
   * `htmlScratchRect`, so this stays bounded by the canvas itself.
   */
  private ensureHtmlScratch(w: number, h: number): CanvasRenderingContext2D | null {
    if (this.htmlScratchCanvas === null || this.htmlScratchCtx === null) {
      if (typeof OffscreenCanvas !== 'undefined') {
        this.htmlScratchCanvas = new OffscreenCanvas(w, h) as unknown as HTMLCanvasElement;
      } else if (typeof document !== 'undefined') {
        this.htmlScratchCanvas = document.createElement('canvas');
      } else {
        return null;
      }
      this.htmlScratchCtx = this.htmlScratchCanvas.getContext(
        '2d',
      ) as CanvasRenderingContext2D | null;
      if (this.htmlScratchCtx === null) {
        this.htmlScratchCanvas = null;
        return null;
      }
    }
    if (this.htmlScratchCanvas.width < w) this.htmlScratchCanvas.width = w;
    if (this.htmlScratchCanvas.height < h) this.htmlScratchCanvas.height = h;
    return this.htmlScratchCtx;
  }

  /**
   * The device-pixel footprint an element occupies on the hybrid surface: its world
   * bounds mapped through the same `scale(dpr) -> translate(cam) -> scale(zoom)` chain
   * the hybrid context uses, snapped OUT to whole pixels (so the clip edge's antialiased
   * pixel is included) and intersected with the surface.
   *
   * Null when nothing of the element lands on the surface. `setCanvasSize` keeps the
   * buffer at least 1x1, but a host can still assign `canvasEl.width`/`height` directly,
   * and a zero-dimension scratch canvas throws `InvalidStateError` when used as a
   * `drawImage` SOURCE, so the surface is not trusted to have pixels here. Non-finite
   * bounds fail the same `>= 1` test and are rejected too.
   */
  private htmlScratchRect(bounds: Bounds | null, dpr: number): Bounds | null {
    let left = 0;
    let top = 0;
    let right = this.canvasEl.width;
    let bottom = this.canvasEl.height;
    if (bounds) {
      const zoom = this.camera.zoom;
      const camX = this.camera.position.x;
      const camY = this.camera.position.y;
      left = Math.max(left, Math.floor((bounds.x * zoom + camX) * dpr));
      top = Math.max(top, Math.floor((bounds.y * zoom + camY) * dpr));
      right = Math.min(right, Math.ceil(((bounds.x + bounds.w) * zoom + camX) * dpr));
      bottom = Math.min(bottom, Math.ceil(((bounds.y + bounds.h) * zoom + camY) * dpr));
    }
    const w = right - left;
    const h = bottom - top;
    if (!(w >= 1) || !(h >= 1)) return null;
    return { x: left, y: top, w, h };
  }

  /**
   * Draws one canvas-routed html element on the hybrid stratum with the layer-opacity
   * boundary the painter contract requires: paint at `globalAlpha === 1` into a scratch
   * surface, then composite that raster at the layer's opacity. Mirrors `exportImage`'s
   * per-layer temp canvas and the minimap's layer composite.
   *
   * The scratch covers only the element's own device-pixel rect, the way
   * `rasterizeCanvasRoutedHtml` sizes its offscreen to the element rather than the export
   * bounds. That is exact rather than approximate because `paintHtmlElement` clips every
   * painter to the element's (rotated) rect, so nothing can land outside those bounds.
   * The offset is whole device pixels and the blit is 1:1, so the element occupies
   * exactly the pixels a full-canvas scratch would have given it.
   */
  private paintHybridHtmlAtLayerOpacity(
    hybridCtx: CanvasRenderingContext2D,
    element: CanvasElement,
    elementBounds: Bounds | null,
    layerOpacity: number,
    dpr: number,
    cullingRect: Bounds,
  ): void {
    const rect = this.htmlScratchRect(elementBounds, dpr);
    if (!rect) return; // no pixels to paint into, and no degenerate drawImage source
    const scratchCtx = this.ensureHtmlScratch(rect.w, rect.h);
    const scratchCanvas = this.htmlScratchCanvas;
    if (!scratchCtx || !scratchCanvas) {
      // No scratch surface available: drawing the element pre-multiplied still beats
      // dropping it, and this is the same fallback shape the grid cache uses.
      this.saveTracked(hybridCtx);
      hybridCtx.globalAlpha = layerOpacity;
      this.renderClipped(hybridCtx, element, cullingRect);
      this.restoreTracked(hybridCtx);
      return;
    }

    scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
    scratchCtx.clearRect(0, 0, rect.w, rect.h);
    this.saveTracked(scratchCtx);
    scratchCtx.globalAlpha = 1;
    scratchCtx.translate(-rect.x, -rect.y);
    scratchCtx.scale(dpr, dpr);
    scratchCtx.translate(this.camera.position.x, this.camera.position.y);
    scratchCtx.scale(this.camera.zoom, this.camera.zoom);
    this.renderClipped(scratchCtx, element, cullingRect);
    this.restoreTracked(scratchCtx);

    this.saveTracked(hybridCtx);
    hybridCtx.setTransform(1, 0, 0, 1, 0, 0);
    hybridCtx.globalAlpha = layerOpacity;
    hybridCtx.drawImage(
      scratchCanvas as CanvasImageSource,
      0,
      0,
      rect.w,
      rect.h,
      rect.x,
      rect.y,
      rect.w,
      rect.h,
    );
    this.restoreTracked(hybridCtx);
  }

  /** Draws the elements at `ranks[start..end)` onto `ctx`, which carries the world transform. */
  private drawRunElements(
    ctx: CanvasRenderingContext2D,
    ranks: readonly number[],
    elements: readonly CanvasElement[],
    cullingRect: Bounds,
    dpr: number,
    start = 0,
    end = ranks.length,
  ): void {
    const registry = this.store.elementRegistry;
    for (let i = start; i < end; i++) {
      const element = elements[ranks[i] ?? -1];
      if (!element) continue;
      const elBounds = getElementVisualBounds(element, registry);
      if (elBounds && !boundsIntersect(elBounds, cullingRect)) continue;
      const layerOpacity = this.layerOpacities.get(element.layerId) ?? 1;
      // Canvas-routed html gets the painter's ALPHA BOUNDARY that every other surface
      // honours (cached-layer composite, minimap, image export, svg export): the painter
      // is handed globalAlpha 1 and layer opacity is applied to the painted RESULT.
      // Pre-multiplying here — which is the right thing for every other element type,
      // and stays that way — would let a painter that assigns globalAlpha wipe the
      // layer's opacity out, so a marker's on-screen opacity would change the moment an
      // unrelated note pushed the frame onto this hybrid path.
      //
      // The COMPOSITING GRANULARITY still differs from those surfaces, and deliberately
      // so: they composite once per layer, this composites once per element. Two
      // overlapping elements on a layer at opacity 0.5 therefore reach ~0.75 effective
      // coverage here versus 0.5 there. That is pre-existing on this path — it held for
      // every element type before the alpha boundary was fixed — and closing it means
      // grouping the hybrid run by layer and compositing once, which is a restructuring
      // this fix deliberately does not attempt.
      if (element.type === 'html' && layerOpacity < 1) {
        this.paintHybridHtmlAtLayerOpacity(ctx, element, elBounds, layerOpacity, dpr, cullingRect);
        continue;
      }
      // html only reaches here with layerOpacity >= 1, so this is the pre-multiplied
      // path for every other element type and a no-op assignment for html.
      this.saveTracked(ctx);
      ctx.globalAlpha = layerOpacity;
      this.renderClipped(ctx, element, cullingRect);
      this.restoreTracked(ctx);
    }
  }

  /** Blits a cached run, split around live members; false when it must draw directly. */
  private drawCachedRun(
    hybridCtx: CanvasRenderingContext2D,
    order: number,
    ranks: readonly number[],
    runLayers: ReadonlySet<string> | undefined,
    elements: readonly CanvasElement[],
    cullingRect: Bounds,
    dpr: number,
    timers: FrameTimers,
  ): boolean {
    const key = runCacheKey(order);
    let faded = false;
    if (runLayers) {
      for (const layerId of runLayers) {
        if ((this.layerOpacities.get(layerId) ?? 1) < 1) {
          faded = true;
          break;
        }
      }
    }
    // Faded html needs the screen transform.
    if (faded) {
      for (const rank of ranks) {
        const element = elements[rank];
        if (element?.type === 'html' && (this.layerOpacities.get(element.layerId) ?? 1) < 1) {
          this.layerCache.markDirty(key);
          return false;
        }
      }
    }
    const span = this.liveSpan(ranks, elements);
    if (span !== 'none') {
      let drawn = false;
      if (span === 'span') {
        const splitT0 = performance.now();
        hybridCtx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
        this.saveTracked(hybridCtx);
        hybridCtx.scale(dpr, dpr);
        hybridCtx.translate(this.camera.position.x, this.camera.position.y);
        hybridCtx.scale(this.camera.zoom, this.camera.zoom);
        drawn = this.drawSplit(hybridCtx, key, ranks, elements, cullingRect, dpr);
        this.restoreTracked(hybridCtx);
        timers.layersMs += performance.now() - splitT0;
      }
      if (!drawn) this.layerCache.markDirty(key);
      return drawn;
    }
    if (this.layerCache.isDirty(key)) {
      const cacheCtx = this.layerCache.getContext(key);
      if (!cacheCtx) return false;
      const rasterT0 = performance.now();
      const cacheCanvas = this.layerCache.getCanvas(key);
      cacheCtx.clearRect(0, 0, cacheCanvas.width, cacheCanvas.height);
      this.saveTracked(cacheCtx);
      this.marginViewport.applyRenderTransform(cacheCtx);
      this.drawRunElements(cacheCtx as CanvasRenderingContext2D, ranks, elements, cullingRect, dpr);
      this.restoreTracked(cacheCtx);
      this.layerCache.markClean(key);
      timers.layersMs += performance.now() - rasterT0;
    }
    const compT0 = performance.now();
    hybridCtx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    this.compositeLayerCache(hybridCtx, this.layerCache.getCanvas(key), 1);
    timers.compositeMs += performance.now() - compT0;
    return true;
  }

  /**
   * Renders one frame and guarantees every context save the frame took is restored, even
   * when a hook, tool overlay, extension, or painter throws mid-frame. Without this a
   * caught throw leaves the main and stratum contexts with stacked transforms, so every
   * later frame draws with compounded scale and translation.
   */
  private render(overlayOnly: boolean): void {
    // A hook can re-enter via flush(); unwind only the saves this call took.
    const depth = this.savedContexts.length;
    if (this.renderDepth === 0) this.frameStart = performance.now();
    this.renderDepth++;
    try {
      if (overlayOnly) this.renderOverlayOnly();
      else this.renderFrame();
    } finally {
      this.unwindSavedContexts(depth);
      this.renderDepth--;
      if (this.renderDepth === 0) {
        if (this.updatedSinceFrame) this.renderMs += performance.now() - this.frameStart;
        this.updatedSinceFrame = false;
      }
    }
  }

  private saveTracked(ctx: SavableContext): void {
    ctx.save();
    this.savedContexts.push(ctx);
  }

  private restoreTracked(ctx: SavableContext): void {
    this.savedContexts.pop();
    ctx.restore();
  }

  /**
   * Restores, innermost first, the saves an aborted frame left open above `depth`.
   * No-op after a clean frame.
   */
  private unwindSavedContexts(depth: number): void {
    while (this.savedContexts.length > depth) {
      this.savedContexts.pop()?.restore();
    }
  }

  private renderFrame(): void {
    const t0 = performance.now();
    const liveNow = this.liveClock();
    // Size guards: iterating even an empty Map allocates an iterator every frame.
    if (this.warm.size > 0) {
      for (const [id, at] of this.warm) {
        if (liveNow - at >= LIVE_IDLE_MS) this.warm.delete(id);
      }
    }
    if (this.live.size > 0) {
      for (const [id, at] of this.live) {
        if (liveNow - at < LIVE_IDLE_MS) continue;
        this.live.delete(id);
        const element = this.store.getById(id);
        if (element) this.markLayerCacheDirty(element.layerId);
      }
    }
    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    for (const layerId of takeAffectedElbowLayers(this.store)) this.markLayerCacheDirty(layerId);
    for (const canvas of this.staleCanvases) resetCanvas(canvas);
    this.staleCanvases.length = 0;

    // Frame-local so a reentrant flush() from a hook cannot reset this frame's timers.
    const timers: FrameTimers = { layersMs: 0, compositeMs: 0 };

    const dpr = typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1;
    const cssWidth = this.canvasEl.clientWidth;
    const cssHeight = this.canvasEl.clientHeight;

    // idempotent; catches resizes that bypass setCanvasSize
    this.marginViewport.setViewport(cssWidth, cssHeight, dpr);

    const currentZoom = this.camera.zoom;
    const currentCamX = this.camera.position.x;
    const currentCamY = this.camera.position.y;
    if (this.marginViewport.needsRecenter(currentCamX, currentCamY, currentZoom)) {
      this.marginViewport.recenter(currentCamX, currentCamY, currentZoom);
      this.layerCache.markAllDirty();
    }

    this.saveTracked(ctx);
    ctx.scale(dpr, dpr);

    this.renderer.setCanvasSize(cssWidth, cssHeight);
    const bgT0 = performance.now();
    this.background.render(ctx, this.camera);
    const backgroundMs = performance.now() - bgT0;

    if (this.hooks) {
      this.saveTracked(ctx);
      const failed = this.hooks.viewport.call('beforeElements', ctx, this.camera, {
        width: cssWidth,
        height: cssHeight,
        dpr,
      });
      this.restoreTracked(ctx);
      if (failed) this.staleCanvases.push(this.canvasEl);
    }

    this.saveTracked(ctx);
    ctx.translate(this.camera.position.x, this.camera.position.y);
    ctx.scale(this.camera.zoom, this.camera.zoom);

    const cullBounds = this.marginViewport.cachedWorldBounds();
    const cullPad = Math.max(cullBounds.w, cullBounds.h) * 0.05;
    const cullingRect: Bounds = {
      x: cullBounds.x - cullPad,
      y: cullBounds.y - cullPad,
      w: cullBounds.w + cullPad * 2,
      h: cullBounds.h + cullPad * 2,
    };
    const registry = this.store.elementRegistry;

    const allElements = this.store.getAll();
    let structure = this.structure;
    if (!structure || allElements !== this.structureSource || this.structureDirty) {
      structure = buildFrameStructure(
        allElements,
        (layerId) => this.layerManager.isLayerVisible(layerId),
        (element) => this.renderer.isDomElement(element),
        (element) => this.renderer.isFullCanvasElement(element),
      );
      // Paint orders shift on a rebuild, so no run bitmap can be trusted for its order.
      const keep = new Set<string>();
      for (const order of structure.cachedRuns) {
        const key = runCacheKey(order);
        keep.add(key);
        this.layerCache.markDirty(key);
      }
      this.layerCache.retain((id) => !id.startsWith(RUN_KEY_PREFIX) || keep.has(id));
      this.structure = structure;
      this.structureSource = allElements;
      this.structureDirty = false;
    }
    this.layerOpacities.clear();
    const layers = this.layerManager.getLayers();
    for (const layer of layers) {
      this.layerOpacities.set(layer.id, layer.opacity);
    }
    let orphanGroups = 0;
    for (const layerId of structure.layerGroups.keys()) {
      if (!this.layerOpacities.has(layerId)) orphanGroups++;
    }

    for (const rank of structure.hiddenDom) {
      const element = allElements[rank];
      if (element) this.domNodeManager.hideDomNode(element.id);
    }
    for (const { rank, order } of structure.dom) {
      const element = allElements[rank];
      if (!element) continue;
      const layerOpacity = this.layerOpacities.get(element.layerId) ?? 1;
      const elBounds = getElementVisualBounds(element, registry);
      if (elBounds && !boundsIntersect(elBounds, cullingRect)) {
        this.domNodeManager.hideDomNode(element.id);
        continue;
      }
      const clip = this.effectiveClip(element.id);
      const visible = clip && elBounds ? intersection(elBounds, clip) : elBounds;
      if (clip === undefined || (clip && (!visible || !intersection(visible, cullingRect)))) {
        this.domNodeManager.hideDomNode(element.id);
      } else {
        this.domNodeManager.syncDomNode(element, order, layerOpacity, clip);
      }
    }

    const hasAfterElementsHook = this.hooks?.viewport.has('afterElements') ?? false;
    const hasAfterAllHook = this.hooks?.viewport.has('afterAll') ?? false;
    const masked = this.hooks?.viewport.isFailClosed() ?? false;
    const hasAfterElementsStratum = hasAfterElementsHook || masked;
    const afterElementsOrder = structure.visibleCount + 1;
    const overlayOrder = afterElementsOrder + (hasAfterElementsStratum ? 1 : 0);
    const afterAllOrder = overlayOrder + 1;
    const hasOverlay = this.hasOverlay();
    const hybridOrders = new Set(structure.hybridOrders);
    if (hasAfterElementsStratum) hybridOrders.add(afterElementsOrder);
    if (hasOverlay) hybridOrders.add(overlayOrder);
    if (hasAfterAllHook) hybridOrders.add(afterAllOrder);
    this.hybridSurface.beginFrame(hybridOrders, this.canvasEl.width, this.canvasEl.height);
    this.lastOverlayOrder = hasOverlay ? overlayOrder : null;
    this.lastFrameMasked = masked;

    const hasAfterLayerHook = this.hooks?.viewport.has('afterLayer') ?? false;
    // Unlisted layers sort as order 0 in the store, so their groups paint first.
    if (orphanGroups > 0) {
      for (const [layerId, ranks] of structure.layerGroups) {
        if (!this.layerOpacities.has(layerId)) {
          this.drawLayerGroup(ctx, layerId, ranks, allElements, cullingRect, dpr, timers);
        }
      }
    }
    for (const layer of layers) {
      const ranks = structure.layerGroups.get(layer.id);
      if (ranks) this.drawLayerGroup(ctx, layer.id, ranks, allElements, cullingRect, dpr, timers);
      if (!this.hooks || !hasAfterLayerHook || !layer.visible) continue;
      this.saveTracked(ctx);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const failed = this.hooks.viewport.call(
        'afterLayer',
        ctx,
        this.camera,
        { width: cssWidth, height: cssHeight, dpr },
        layer.id,
      );
      this.restoreTracked(ctx);
      if (failed) this.staleCanvases.push(this.canvasEl);
    }

    // Render full-canvas extensions (e.g. grids) with explicit world bounds.
    // These render after layer elements but before hybrid canvas runs.
    if (structure.fullCanvas.length > 0) {
      const cb = this.marginViewport.cachedWorldBounds();
      const worldBounds = {
        minX: cb.x,
        minY: cb.y,
        maxX: cb.x + cb.w,
        maxY: cb.y + cb.h,
      };
      for (const rank of structure.fullCanvas) {
        const el = allElements[rank];
        if (!el) continue;
        this.saveTracked(ctx);
        ctx.globalAlpha = this.layerOpacities.get(el.layerId) ?? 1;
        this.renderer.renderExtensionWithBounds(ctx, el, worldBounds, allElements);
        this.restoreTracked(ctx);
      }
    }

    for (const [order, ranks] of structure.hybridRuns) {
      const hybridCtx = this.hybridSurface.getContext(order);
      if (!hybridCtx) continue;
      // A hook's nested flush() may have rebuilt the structure; a stale frame must not repopulate the cache.
      if (
        structure === this.structure &&
        structure.cachedRuns.has(order) &&
        this.drawCachedRun(
          hybridCtx,
          order,
          ranks,
          structure.runLayers.get(order),
          allElements,
          cullingRect,
          dpr,
          timers,
        )
      ) {
        continue;
      }
      const runT0 = performance.now();
      hybridCtx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
      this.saveTracked(hybridCtx);
      hybridCtx.scale(dpr, dpr);
      hybridCtx.translate(this.camera.position.x, this.camera.position.y);
      hybridCtx.scale(this.camera.zoom, this.camera.zoom);
      this.drawRunElements(hybridCtx, ranks, allElements, cullingRect, dpr);
      this.restoreTracked(hybridCtx);
      timers.layersMs += performance.now() - runT0;
    }

    // Post-scene surfaces must live above every canvas and DOM paint stratum. The
    // base canvas is below the DOM stack, so drawing privacy surfaces such as fog
    // there would expose DOM-backed notes and interleaved hybrid elements.
    if (this.hooks && hasAfterElementsStratum) {
      const hookCtx = this.hybridSurface.getContext(afterElementsOrder);
      if (hookCtx) {
        hookCtx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
        this.saveTracked(hookCtx);
        hookCtx.scale(dpr, dpr);
        const failed = this.hooks.viewport.call('afterElements', hookCtx, this.camera, {
          width: cssWidth,
          height: cssHeight,
          dpr,
        });
        this.restoreTracked(hookCtx);
        // Re-checked so the frame in which a satisfying hook throws is masked too.
        if (masked || this.hooks.viewport.isFailClosed()) {
          // A thrower may leave clips and saves the bracket cannot undo.
          if (failed) resetCanvas(hookCtx.canvas);
          hookCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          hookCtx.fillStyle = '#000';
          hookCtx.fillRect(0, 0, cssWidth, cssHeight);
          hookCtx.setTransform(1, 0, 0, 1, 0, 0);
        } else if (failed) {
          // Resetting now would erase sibling hooks' pixels (fog) for this frame.
          this.staleCanvases.push(hookCtx.canvas);
        }
      }
    }

    const overlayT0 = performance.now();
    if (hasOverlay) this.drawOverlayStratum(overlayOrder, dpr, cssWidth, cssHeight);

    if (this.hooks && hasAfterAllHook) {
      const hookCtx = this.hybridSurface.getContext(afterAllOrder);
      if (hookCtx) {
        hookCtx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
        this.saveTracked(hookCtx);
        hookCtx.scale(dpr, dpr);
        const failed = this.hooks.viewport.call('afterAll', hookCtx, this.camera, {
          width: cssWidth,
          height: cssHeight,
          dpr,
        });
        this.restoreTracked(hookCtx);
        if (failed) this.staleCanvases.push(hookCtx.canvas);
      }
    }

    const overlayMs = performance.now() - overlayT0;

    this.restoreTracked(ctx);
    this.restoreTracked(ctx);
    // A hook that failed mid-frame needs a masked or reset frame without waiting for input.
    // Live elements must cool back into their layer cache without waiting for input.
    if (
      (!masked && this.hooks?.viewport.isFailClosed()) ||
      this.staleCanvases.length > 0 ||
      this.live.size > 0
    ) {
      this.requestRender();
    }

    this.stats.recordFrame(performance.now() - t0, {
      layersMs: timers.layersMs,
      backgroundMs,
      compositeMs: timers.compositeMs,
      overlayMs,
    });
    this.onFullFrame?.();
  }
}
