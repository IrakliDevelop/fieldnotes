import { afterEach, describe, expect, it, vi } from 'vitest';
import { Viewport } from '@fieldnotes/core';
import type { PluginConfigureContext, PluginStartContext } from '@fieldnotes/core';
import { createFogPlugin, FogManagerKey } from './fog-plugin';
import type { FogPlugin } from './fog-plugin';
import { FogManager } from './fog-manager';
import { FogRenderer } from './fog-renderer';

function configureContext() {
  const registrations = {
    viewport: vi.fn(),
    minimap: vi.fn(),
    imageExport: vi.fn(),
    svgExport: vi.fn(),
  };
  const context = {
    elementRegistry: {},
    toolManager: {},
    registerElementType: vi.fn(),
    registerTool: vi.fn(),
    registerViewportHooks: registrations.viewport,
    registerMinimapHooks: registrations.minimap,
    registerImageExportHooks: registrations.imageExport,
    registerSvgExportHooks: registrations.svgExport,
  } as unknown as PluginConfigureContext;
  return { context, registrations };
}

function startContext() {
  const disposers: (() => void)[] = [];
  const context = {
    viewport: {},
    store: {},
    pushHistory: vi.fn(),
    requestRender: vi.fn(),
    invalidateMinimap: vi.fn(),
    registerService: vi.fn(),
    addDisposer: (dispose: () => void) => disposers.push(dispose),
    registerExtraBounds: vi.fn(() => vi.fn()),
    onChange: vi.fn(() => vi.fn()),
    notifyChange: vi.fn(),
  } as unknown as PluginStartContext;
  return { context, disposers };
}

describe('createFogPlugin', () => {
  it('declares privacy-first lifecycle metadata', () => {
    const plugin = createFogPlugin();
    expect(plugin).toMatchObject({ name: 'fog', priority: -100, required: true });
    expect(plugin.manager).toBeInstanceOf(FogManager);
  });

  it('registers required fog capabilities on every render surface during configure', () => {
    const plugin = createFogPlugin();
    const { context, registrations } = configureContext();
    plugin.configure?.(context);
    for (const register of [
      registrations.minimap,
      registrations.imageExport,
      registrations.svgExport,
    ]) {
      expect(register).toHaveBeenCalledOnce();
      expect(register.mock.calls[0]?.[1]).toMatchObject({
        required: true,
        satisfies: ['vtt:fog'],
      });
    }
    const viewportCalls = registrations.viewport.mock.calls;
    expect(viewportCalls).toHaveLength(2);
    const satisfier = viewportCalls.find((call) => call[1]?.satisfies !== undefined);
    const draw = viewportCalls.find((call) => call[0]?.afterElements !== undefined);
    expect(satisfier?.[1]).toMatchObject({ required: true, satisfies: ['vtt:fog'] });
    expect(draw?.[1]).toMatchObject({ required: true });
    expect(draw?.[1]).not.toHaveProperty('satisfies');
  });

  it('registers the typed manager service and a per-instance state handle during start', () => {
    const manager = new FogManager();
    const plugin = createFogPlugin({ manager });
    const configured = configureContext();
    const started = startContext();
    plugin.configure?.(configured.context);
    const handle = plugin.start?.(started.context);
    expect(started.context.registerService).toHaveBeenCalledWith(FogManagerKey, manager);
    expect(handle?.exportState?.()).toBeNull();
    handle?.dispose();
    for (const dispose of started.disposers.reverse()) dispose();
  });

  it('manager changes invalidate both viewport and minimap and emit plugin change', () => {
    const plugin = createFogPlugin();
    const configured = configureContext();
    const started = startContext();
    plugin.configure?.(configured.context);
    const handle = plugin.start?.(started.context);
    plugin.manager.initialize({ bounds: { x: 0, y: 0, w: 128, h: 128 }, cellSize: 1 });
    expect(started.context.requestRender).toHaveBeenCalled();
    expect(started.context.invalidateMinimap).toHaveBeenCalled();
    expect(started.context.notifyChange).toHaveBeenCalled();
    handle?.dispose();
    for (const dispose of started.disposers.reverse()) dispose();
  });

  it('satisfies vtt:fog only while the instance is started, whether or not fog is visible', () => {
    const plugin = createFogPlugin();
    const configured = configureContext();
    const started = startContext();
    plugin.configure?.(configured.context);
    const calls = configured.registrations.viewport.mock.calls;
    const satisfier: { enabled?: () => boolean } | undefined = calls.find(
      (call) => call[1]?.satisfies !== undefined,
    )?.[1];
    const draw: { enabled?: () => boolean } | undefined = calls.find(
      (call) => call[0]?.afterElements !== undefined,
    )?.[1];
    expect(satisfier?.enabled?.()).toBe(false);
    const handle = plugin.start?.(started.context);
    expect(satisfier?.enabled?.()).toBe(true);
    plugin.manager.initialize({ bounds: { x: 0, y: 0, w: 128, h: 128 }, cellSize: 1 });
    plugin.manager.setViewMode('off');
    expect(satisfier?.enabled?.()).toBe(true);
    expect(draw?.enabled?.()).toBe(false);
    plugin.manager.setViewMode('player');
    expect(draw?.enabled?.()).toBe(true);
    handle?.dispose();
    expect(satisfier?.enabled?.()).toBe(false);
    for (const dispose of started.disposers.reverse()) dispose();
  });

  it('returns independent renderer handles when the definition is configured twice', () => {
    const plugin = createFogPlugin();
    const firstConfigure = configureContext();
    const secondConfigure = configureContext();
    plugin.configure?.(firstConfigure.context);
    plugin.configure?.(secondConfigure.context);
    const first = startContext();
    const second = startContext();
    const firstHandle = plugin.start?.(first.context);
    const secondHandle = plugin.start?.(second.context);
    expect(firstHandle).not.toBe(secondHandle);
    firstHandle?.dispose();
    secondHandle?.dispose();
    for (const dispose of [...first.disposers, ...second.disposers].reverse()) dispose();
  });
});

describe('vtt:fog capability with a real viewport', () => {
  const viewports: Viewport[] = [];
  const containers: HTMLDivElement[] = [];
  const size = { width: 800, height: 600, dpr: 1 };
  const ctx = {} as CanvasRenderingContext2D;

  afterEach(() => {
    for (const viewport of viewports.splice(0)) viewport.destroy();
    for (const container of containers.splice(0)) container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function mount(): { viewport: Viewport; plugin: FogPlugin } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const plugin = createFogPlugin();
    const viewport = new Viewport(container, {
      plugins: [plugin],
      requiredCapabilities: { viewport: ['vtt:fog'], minimap: ['vtt:fog'] },
    });
    viewports.push(viewport);
    return { viewport, plugin };
  }

  it('is satisfied on viewport and minimap when no fog state exists', () => {
    const { viewport } = mount();
    expect(viewport.renderHooks.viewport.isFailClosed()).toBe(false);
    expect(viewport.renderHooks.minimap.isFailClosed()).toBe(false);
    expect(viewport.renderHooks.viewport.has('afterElements')).toBe(false);
  });

  it('is satisfied when fog is initialized but the view mode is off', () => {
    const { viewport, plugin } = mount();
    plugin.manager.initialize({ bounds: { x: 0, y: 0, w: 128, h: 128 }, cellSize: 1 });
    plugin.manager.setViewMode('off');
    expect(viewport.renderHooks.viewport.isFailClosed()).toBe(false);
    expect(viewport.renderHooks.viewport.has('afterElements')).toBe(false);
  });

  it('is satisfied and draws fog in player view', () => {
    const render = vi.spyOn(FogRenderer.prototype, 'render').mockImplementation(() => undefined);
    const { viewport, plugin } = mount();
    plugin.manager.initialize({ bounds: { x: 0, y: 0, w: 128, h: 128 }, cellSize: 1 });
    plugin.manager.setViewMode('player');
    expect(viewport.renderHooks.viewport.isFailClosed()).toBe(false);
    viewport.renderHooks.viewport.call('afterElements', ctx, viewport.camera, size);
    expect(render).toHaveBeenCalledWith(ctx, viewport.camera, 800, 600, 1);
  });

  it('fails closed after the fog render throws', () => {
    vi.stubGlobal('reportError', vi.fn());
    vi.spyOn(FogRenderer.prototype, 'render').mockImplementation(() => {
      throw new Error('fog failed');
    });
    const { viewport, plugin } = mount();
    plugin.manager.initialize({ bounds: { x: 0, y: 0, w: 128, h: 128 }, cellSize: 1 });
    plugin.manager.setViewMode('player');
    expect(viewport.renderHooks.viewport.call('afterElements', ctx, viewport.camera, size)).toBe(
      true,
    );
    expect(viewport.renderHooks.viewport.isFailClosed()).toBe(true);
  });

  it('is not satisfied once the fog plugin is disposed', () => {
    const { viewport } = mount();
    viewport.destroy();
    expect(viewport.renderHooks.viewport.isFailClosed()).toBe(true);
    expect(viewport.renderHooks.minimap.isFailClosed()).toBe(true);
  });
});

describe('fog export hooks', () => {
  const bounds = { x: 0, y: 0, w: 128, h: 128 };
  // Default solid styles: player fog is opaque, editor fog lets the DM see through.
  const fogColor = { player: '#0b1020', editor: 'rgba(30, 40, 60, 0.45)' };

  afterEach(() => vi.restoreAllMocks());

  function recordingContext() {
    const fills: { style: unknown; rect: number[] }[] = [];
    const ctx = {
      fillStyle: '' as unknown,
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      fillRect(...rect: number[]) {
        fills.push({ style: this.fillStyle, rect });
      },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, raw: ctx };
  }

  function hooks(mode?: 'off' | 'editor' | 'player') {
    const plugin = createFogPlugin();
    const configured = configureContext();
    const started = startContext();
    plugin.configure?.(configured.context);
    plugin.start?.(started.context);
    if (mode) {
      plugin.manager.initialize({ bounds, cellSize: 1 });
      plugin.manager.setViewMode(mode);
    }
    const hook = (register: typeof configured.registrations.minimap) =>
      register.mock.calls[0]?.[0]?.afterElements as (mapping: unknown) => void;
    const { minimap, imageExport, svgExport } = configured.registrations;
    return { minimap: hook(minimap), image: hook(imageExport), svg: hook(svgExport) };
  }

  function exportSvg(draw: (mapping: unknown) => void) {
    const target = recordingContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(target.ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA');
    const fragments: string[] = [];
    const viewBox = { x: -10, y: -20, w: 300, h: 200 };
    draw({ appendSvg: (fragment: string) => fragments.push(fragment), viewBox, rasterScale: 0.5 });
    return { fills: target.fills, fragments, raw: target.raw };
  }

  it.each(['player', 'editor'] as const)(
    'covers the hidden area with %s fog on the minimap, image and SVG',
    (mode) => {
      const drawn = hooks(mode);
      const covered = [{ style: fogColor[mode], rect: [0, 0, 128, 128] }];

      const minimap = recordingContext();
      drawn.minimap({ ctx: minimap.ctx, scale: 0.25, offsetX: 3, offsetY: 4 });
      expect(minimap.fills).toEqual(covered);
      const dpr = devicePixelRatio;
      expect(minimap.raw.setTransform).toHaveBeenCalledWith(
        dpr * 0.25,
        0,
        0,
        dpr * 0.25,
        dpr * 3,
        dpr * 4,
      );
      expect(minimap.raw.restore).toHaveBeenCalledOnce();

      const image = recordingContext();
      drawn.image({ ctx: image.ctx });
      expect(image.fills).toEqual(covered);

      const svg = exportSvg(drawn.svg);
      expect(svg.fills).toEqual(covered);
      expect(svg.raw.scale).toHaveBeenCalledWith(0.5, 0.5);
      expect(svg.raw.translate).toHaveBeenCalledWith(10, 20);
      expect(svg.fragments).toEqual([
        '<image href="data:image/png;base64,AA" x="-10" y="-20" width="300" height="200" />',
      ]);
    },
  );

  it.each([
    ['fog is off', 'off' as const],
    ['no fog exists', undefined],
  ])('draws nothing when %s', (_name, mode) => {
    const drawn = hooks(mode);
    const minimap = recordingContext();
    drawn.minimap({ ctx: minimap.ctx, scale: 1, offsetX: 0, offsetY: 0 });
    const image = recordingContext();
    drawn.image({ ctx: image.ctx });
    const svg = exportSvg(drawn.svg);
    expect([minimap.fills, image.fills, svg.fills, svg.fragments]).toEqual([[], [], [], []]);
  });

  it.each([
    [
      'throws',
      () =>
        vi.fn(() => {
          throw new Error('tainted');
        }),
    ],
    // A non-data href would let the export load or run something other than the raster.
    ['returns a non-data URL', () => vi.fn(() => 'javascript:alert(1)')],
  ])('leaves the SVG without fog, and does not throw, when the canvas %s', (_name, make) => {
    const drawn = hooks('player');
    const fragments: string[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(recordingContext().ctx);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(make());
    drawn.svg({
      appendSvg: (fragment: string) => fragments.push(fragment),
      viewBox: { x: 0, y: 0, w: 1, h: 1 },
      rasterScale: 1,
    });
    expect(fragments).toEqual([]);
  });
});
