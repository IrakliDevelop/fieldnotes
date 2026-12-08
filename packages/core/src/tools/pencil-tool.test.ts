import { describe, it, expect, vi } from 'vitest';
import { PencilTool } from './pencil-tool';
import type { StrokePreview } from './pencil-tool';
import { toStrokePreviewPresence } from '../canvas/remote-stroke-overlay';
import { ElementStore } from '../elements/element-store';
import { Camera } from '../canvas/camera';
import type { ToolContext, PointerState } from './types';
import type { StrokeElement } from '../elements/types';
import * as strokeCache from '../elements/stroke-cache';
import { resolveTheme } from '../canvas/theme';

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    camera: new Camera(),
    store: new ElementStore(),
    requestRender: vi.fn(),
    requestOverlayRender: vi.fn(),
    ...overrides,
  };
}

function pt(x: number, y: number, pressure = 0.5): PointerState {
  return { x, y, pressure, pointerType: 'mouse', shiftKey: false };
}

describe('PencilTool', () => {
  it('captures the dark theme for its in-progress preview', () => {
    const tool = new PencilTool({ color: '#000000' });
    const ctx = makeCtx({ theme: resolveTheme('dark') });
    const styles: string[] = [];
    const canvas = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      stroke: vi.fn(),
      set strokeStyle(style: string) {
        styles.push(style);
      },
    } as unknown as CanvasRenderingContext2D;

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(10, 10), ctx);
    tool.renderOverlay(canvas);

    expect(styles).toContain('#ededed');
  });

  it('keeps the pointer-down theme and preserves highlighter ink on dark', () => {
    const styles: string[] = [];
    const composites: string[] = [];
    const canvas = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      stroke: vi.fn(),
      set strokeStyle(style: string) {
        styles.push(style);
      },
      set globalCompositeOperation(operation: string) {
        composites.push(operation);
      },
    } as unknown as CanvasRenderingContext2D;
    const dark = resolveTheme('dark');
    const darkTool = new PencilTool({ color: '#ffeb3b', blendMode: 'multiply' });
    const darkCtx = makeCtx({ theme: dark });

    darkTool.onPointerDown(pt(0, 0), darkCtx);
    darkCtx.theme = resolveTheme('light');
    darkTool.onPointerMove(pt(10, 10), darkCtx);
    darkTool.renderOverlay(canvas);

    expect(styles).toContain('#ffeb3b');
    expect(composites).toContain('screen');

    for (const theme of [resolveTheme('light'), undefined]) {
      const tool = new PencilTool({ color: '#000000', blendMode: 'multiply' });
      const ctx = makeCtx({ theme });
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      tool.renderOverlay(canvas);
    }

    expect(styles.filter((style) => style === '#000000')).toHaveLength(2);
    expect(composites.filter((operation) => operation === 'multiply')).toHaveLength(2);
  });

  it('has name "pencil"', () => {
    const tool = new PencilTool();
    expect(tool.name).toBe('pencil');
  });

  it('pointer move during a stroke requests an overlay-only render', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();
    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(10, 10), ctx);
    expect(ctx.requestOverlayRender).toHaveBeenCalledTimes(1);
    expect(ctx.requestRender).not.toHaveBeenCalled();
  });

  it('uses a configurable name', () => {
    expect(new PencilTool({ name: 'highlighter' }).name).toBe('highlighter');
    expect(new PencilTool().name).toBe('pencil');
  });

  it('creates strokes with configured opacity and blendMode', () => {
    const tool = new PencilTool({
      name: 'highlighter',
      width: 12,
      opacity: 0.4,
      blendMode: 'multiply',
    });
    const ctx = makeCtx();
    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(10, 10), ctx);
    tool.onPointerMove(pt(20, 20), ctx);
    tool.onPointerUp(pt(20, 20), ctx);
    const stroke = ctx.store.getAll()[0] as StrokeElement;
    expect(stroke.opacity).toBe(0.4);
    expect(stroke.blendMode).toBe('multiply');
  });

  it('warms the segment cache of the stored stroke on commit', () => {
    const spy = vi.spyOn(strokeCache, 'computeStrokeSegments');
    const tool = new PencilTool();
    const ctx = makeCtx();
    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(10, 10), ctx);
    tool.onPointerMove(pt(20, 20), ctx);
    tool.onPointerUp(pt(20, 20), ctx);
    const warmed = spy.mock.calls.map((call) => call[0]);
    spy.mockRestore();
    expect(warmed).toEqual([ctx.store.getAll()[0]]);
    expect(warmed[0]).toBe(ctx.store.getAll()[0]);
  });

  it('default pencil strokes have opacity 1 and no blendMode', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();
    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(10, 10), ctx);
    tool.onPointerMove(pt(20, 20), ctx);
    tool.onPointerUp(pt(20, 20), ctx);
    const stroke = ctx.store.getAll()[0] as StrokeElement;
    expect(stroke.opacity).toBe(1);
    expect(stroke.blendMode).toBeUndefined();
  });

  it('creates a stroke element on pointer down + move + up', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(10, 20), ctx);
    tool.onPointerMove(pt(15, 25), ctx);
    tool.onPointerMove(pt(20, 30), ctx);
    tool.onPointerUp(pt(20, 30), ctx);

    expect(ctx.store.count).toBe(1);
    const stroke = ctx.store.getAll()[0] as StrokeElement;
    expect(stroke.type).toBe('stroke');
    expect(stroke.points.length).toBeGreaterThanOrEqual(2);
  });

  it('does not create a stroke if no movement', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(10, 20), ctx);
    tool.onPointerUp(pt(10, 20), ctx);

    expect(ctx.store.count).toBe(0);
  });

  it('converts screen coords to world coords', () => {
    const tool = new PencilTool();
    const camera = new Camera();
    camera.pan(-100, -100);
    const ctx = makeCtx({ camera });

    tool.onPointerDown(pt(50, 50), ctx);
    tool.onPointerMove(pt(60, 60), ctx);
    tool.onPointerUp(pt(60, 60), ctx);

    const stroke = ctx.store.getAll()[0] as StrokeElement;
    expect(stroke.points[0]?.x).not.toBe(50);
  });

  it('uses configured color and width', () => {
    const tool = new PencilTool({ color: '#ff0000', width: 5 });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(10, 10), ctx);
    tool.onPointerUp(pt(10, 10), ctx);

    const stroke = ctx.store.getAll()[0] as StrokeElement;
    expect(stroke.color).toBe('#ff0000');
    expect(stroke.width).toBe(5);
  });

  it('captures pressure data in stroke points', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0, 0.3), ctx);
    tool.onPointerMove(pt(10, 10, 0.7), ctx);
    tool.onPointerMove(pt(20, 20, 1.0), ctx);
    tool.onPointerUp(pt(20, 20, 1.0), ctx);

    const stroke = ctx.store.getAll()[0] as StrokeElement;
    for (const p of stroke.points) {
      expect(p.pressure).toBeGreaterThan(0);
    }
  });

  it('defaults pressure to 0.5 when reported as 0', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0, 0), ctx);
    tool.onPointerMove(pt(10, 10, 0), ctx);
    tool.onPointerUp(pt(10, 10, 0), ctx);

    const stroke = ctx.store.getAll()[0] as StrokeElement;
    for (const p of stroke.points) {
      expect(p.pressure).toBe(0.5);
    }
  });

  it('simplifies points on commit', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    for (let i = 1; i <= 20; i++) {
      tool.onPointerMove(pt(i, i), ctx);
    }
    tool.onPointerUp(pt(20, 20), ctx);

    const stroke = ctx.store.getAll()[0] as StrokeElement;
    expect(stroke.points.length).toBeLessThan(21);
  });

  it('ignores pointer move when not drawing', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();

    tool.onPointerMove(pt(10, 10), ctx);
    expect(ctx.requestRender).not.toHaveBeenCalled();
  });

  describe('getOptions', () => {
    it('returns current options', () => {
      const tool = new PencilTool({ color: '#ff0000', width: 5, smoothing: 2 });
      const opts = tool.getOptions();
      expect(opts.color).toBe('#ff0000');
      expect(opts.width).toBe(5);
      expect(opts.smoothing).toBe(2);
    });

    it('reflects changes from setOptions', () => {
      const tool = new PencilTool();
      tool.setOptions({ color: '#00ff00' });
      const opts = tool.getOptions();
      expect(opts.color).toBe('#00ff00');
      expect(opts.width).toBe(2);
      expect(opts.smoothing).toBe(1.5);
    });
  });

  describe('point subsampling', () => {
    it('skips points closer than minPointDistance', () => {
      const tool = new PencilTool({ minPointDistance: 5 });
      const ctx = makeCtx();

      tool.onPointerDown(pt(0, 0), ctx);
      // Move only 1 pixel — should be skipped
      tool.onPointerMove(pt(1, 0), ctx);
      // Move 10 pixels — should be added
      tool.onPointerMove(pt(10, 0), ctx);
      tool.onPointerUp(pt(10, 0), ctx);

      // Should have 2 points (start + the 10px move), not 3
      const added = ctx.store.getAll();
      expect(added.length).toBe(1);
      const stroke = added[0];
      if (!stroke || stroke.type !== 'stroke') throw new Error('expected stroke');
      expect(stroke.points.length).toBe(2);
    });

    it('always accepts the first point', () => {
      const tool = new PencilTool({ minPointDistance: 100 });
      const ctx = makeCtx();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerUp(pt(0, 0), ctx);
      // Too few points for a stroke — nothing added, but no error
      expect(ctx.store.count).toBe(0);
    });

    it('exposes minPointDistance and progressiveSimplifyThreshold via getOptions', () => {
      const tool = new PencilTool({ minPointDistance: 10, progressiveSimplifyThreshold: 500 });
      const opts = tool.getOptions();
      expect(opts.minPointDistance).toBe(10);
      expect(opts.progressiveSimplifyThreshold).toBe(500);
    });

    it('updates minPointDistance via setOptions', () => {
      const tool = new PencilTool();
      tool.setOptions({ minPointDistance: 20 });
      expect(tool.getOptions().minPointDistance).toBe(20);
    });

    it('progressively simplifies long strokes to stay bounded', () => {
      const tool = new PencilTool({
        minPointDistance: 0,
        progressiveSimplifyThreshold: 20,
      });
      const ctx = makeCtx();

      tool.onPointerDown(pt(0, 0), ctx);
      for (let i = 1; i <= 50; i++) {
        tool.onPointerMove(pt(i * 10, i % 5), ctx);
      }
      tool.onPointerUp(pt(500, 0), ctx);

      const stroke = ctx.store.getAll()[0];
      if (!stroke || stroke.type !== 'stroke') throw new Error('expected stroke');
      // With threshold 20 and 51 raw points, simplification should have reduced the count
      expect(stroke.points.length).toBeLessThan(51);
      expect(stroke.points.length).toBeGreaterThan(2);
    });
  });

  it('succeeds with many intermediate points (20+)', () => {
    const tool = new PencilTool({ minPointDistance: 0 });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    for (let i = 1; i <= 25; i++) {
      tool.onPointerMove(pt(i * 10, i * 5), ctx);
    }
    tool.onPointerUp(pt(250, 125), ctx);

    expect(ctx.store.count).toBe(1);
    const stroke = ctx.store.getAll()[0] as StrokeElement;
    expect(stroke.type).toBe('stroke');
    expect(stroke.points.length).toBeGreaterThanOrEqual(2);
  });

  it('stores distinct pressure values on stroke points', () => {
    const tool = new PencilTool({ minPointDistance: 0 });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0, 0.2), ctx);
    tool.onPointerMove(pt(10, 10, 0.4), ctx);
    tool.onPointerMove(pt(20, 20, 0.6), ctx);
    tool.onPointerMove(pt(30, 30, 0.8), ctx);
    tool.onPointerUp(pt(40, 40, 1.0), ctx);

    const stroke = ctx.store.getAll()[0] as StrokeElement;
    const pressures = stroke.points.map((p) => p.pressure);
    const uniquePressures = new Set(pressures);
    expect(uniquePressures.size).toBeGreaterThan(1);
  });

  describe('onOptionsChange', () => {
    it('fires listener when setOptions is called', () => {
      const tool = new PencilTool();
      const listener = vi.fn();
      tool.onOptionsChange(listener);
      tool.setOptions({ color: '#ff0000' });
      expect(listener).toHaveBeenCalledOnce();
    });

    it('returns unsubscribe function', () => {
      const tool = new PencilTool();
      const listener = vi.fn();
      const unsub = tool.onOptionsChange(listener);
      unsub();
      tool.setOptions({ color: '#ff0000' });
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('renderOverlay', () => {
    function mockCanvas(): CanvasRenderingContext2D {
      return {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        bezierCurveTo: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        lineWidth: 0,
        lineCap: '',
        lineJoin: '',
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
      } as unknown as CanvasRenderingContext2D;
    }

    it('renders in-progress stroke while drawing', () => {
      const tool = new PencilTool();
      const ctx = makeCtx();
      const canvas = mockCanvas();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      tool.renderOverlay?.(canvas);

      expect(canvas.beginPath).toHaveBeenCalled();
      expect(canvas.stroke).toHaveBeenCalled();
    });

    it('does not render overlay when not drawing', () => {
      const tool = new PencilTool();
      const canvas = mockCanvas();

      tool.renderOverlay?.(canvas);

      expect(canvas.beginPath).not.toHaveBeenCalled();
    });

    it('previews a highlighter with its blend + opacity (no commit snap)', () => {
      const tool = new PencilTool({ blendMode: 'multiply', opacity: 0.4 });
      const ctx = makeCtx();
      const canvas = mockCanvas();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      tool.renderOverlay?.(canvas);

      expect(canvas.globalCompositeOperation).toBe('multiply');
      expect(canvas.globalAlpha).toBe(0.4);
    });

    it('previews a normal pencil at the 0.8 affordance, no blend', () => {
      const tool = new PencilTool();
      const ctx = makeCtx();
      const canvas = mockCanvas();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      tool.renderOverlay?.(canvas);

      expect(canvas.globalAlpha).toBe(0.8);
      expect(canvas.globalCompositeOperation).toBe('source-over');
    });
  });

  it('discards the in-progress stroke on pointer cancel (pinch takeover)', () => {
    const tool = new PencilTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(10, 10), ctx);
    tool.onPointerMove(pt(20, 20), ctx);
    tool.onPointerCancel?.(pt(20, 20), ctx);

    expect(ctx.store.count).toBe(0);
    // A later move must not resurrect the cancelled stroke.
    tool.onPointerMove(pt(30, 30), ctx);
    tool.onPointerUp(pt(30, 30), ctx);
    expect(ctx.store.count).toBe(0);
  });

  describe('onPreview', () => {
    function record(tool: PencilTool): StrokePreview[] {
      const previews: StrokePreview[] = [];
      tool.onPreview((preview) => previews.push(preview));
      return previews;
    }

    function at(ms: number): void {
      vi.spyOn(performance, 'now').mockReturnValue(ms);
    }

    it('emits at most once per 50 ms with the id the committed stroke gets', () => {
      const tool = new PencilTool({ color: '#ff0000', width: 4 });
      const ctx = makeCtx();
      const previews = record(tool);
      at(1000);
      tool.onPointerDown(pt(0, 0), ctx);
      expect(previews).toEqual([]);
      tool.onPointerMove(pt(10, 10), ctx);
      at(1020);
      tool.onPointerMove(pt(20, 20), ctx);
      at(1050);
      tool.onPointerMove(pt(30, 30), ctx);
      tool.onPointerUp(pt(30, 30), ctx);
      vi.restoreAllMocks();

      expect(previews).toHaveLength(2);
      const [first, second] = previews;
      expect(first).toEqual({
        id: expect.any(String),
        points: [
          [0, 0, 0.5],
          [10, 10, 0.5],
        ],
        color: '#ff0000',
        width: 4,
        opacity: 1,
      });
      expect(second && 'points' in second ? second.points : []).toHaveLength(4);
      expect(second?.id).toBe(first?.id);
      expect(ctx.store.getAll().map((el) => el.id)).toEqual([first?.id]);
    });

    it('uses a fresh id for each stroke', () => {
      const tool = new PencilTool();
      const ctx = makeCtx();
      const previews = record(tool);
      for (const t of [0, 100]) {
        at(t);
        tool.onPointerDown(pt(0, 0), ctx);
        tool.onPointerMove(pt(10, 10), ctx);
        tool.onPointerUp(pt(10, 10), ctx);
      }
      vi.restoreAllMocks();
      expect(previews).toHaveLength(2);
      expect(previews[0]?.id).not.toBe(previews[1]?.id);
    });

    it('quantises to 0.1 world units and windows the last 120 points', () => {
      const tool = new PencilTool({ minPointDistance: 0 });
      const ctx = makeCtx();
      const previews = record(tool);
      at(0);
      tool.onPointerDown(pt(0.04, 0.06, 0.123), ctx);
      for (let i = 1; i <= 150; i++) tool.onPointerMove(pt(i + 0.04, i * 2 + 0.06, 0.123), ctx);
      at(100);
      tool.onPointerMove(pt(151.04, 302.06, 0.123), ctx);
      vi.restoreAllMocks();

      const last = previews[previews.length - 1];
      const points = last && 'points' in last ? last.points : [];
      expect(points).toHaveLength(120);
      expect(points[0]).toEqual([32, 64.1, 0.12]);
      expect(points[119]).toEqual([151, 302.1, 0.12]);
    });

    it('keeps a long pressure stroke payload under 4096 bytes', () => {
      const tool = new PencilTool({ minPointDistance: 0, progressiveSimplifyThreshold: 100000 });
      const ctx = makeCtx();
      const previews = record(tool);
      at(0);
      tool.onPointerDown(pt(-12345.678, -12345.678, 0.987654), ctx);
      for (let i = 1; i <= 1000; i++) {
        at(i * 60);
        tool.onPointerMove(
          pt(-12345.678 - i * 3.33, -12345.678 - i * 7.77, 0.123456 + i / 2000),
          ctx,
        );
      }
      vi.restoreAllMocks();

      const last = previews[previews.length - 1];
      expect(last && 'points' in last ? last.points : []).toHaveLength(120);
      for (const preview of previews) {
        expect(JSON.stringify(toStrokePreviewPresence(preview)).length).toBeLessThan(4096);
      }
    });

    it('carries the highlighter blend mode and opacity', () => {
      const tool = new PencilTool({ name: 'highlighter', opacity: 0.4, blendMode: 'multiply' });
      const ctx = makeCtx();
      const previews = record(tool);
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      expect(previews[0]).toMatchObject({ opacity: 0.4, blendMode: 'multiply' });
    });

    it('emits cleared on cancel and never on pointer up', () => {
      const tool = new PencilTool();
      const ctx = makeCtx();
      const previews = record(tool);
      at(0);
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      tool.onPointerUp(pt(10, 10), ctx);
      expect(previews.some((preview) => 'cleared' in preview)).toBe(false);

      at(100);
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      tool.onPointerCancel?.(pt(10, 10), ctx);
      vi.restoreAllMocks();
      const cancelledId = previews[previews.length - 2]?.id;
      expect(previews[previews.length - 1]).toEqual({ id: cancelledId, cleared: true });
      expect(ctx.store.count).toBe(1);
    });

    it('stops emitting after unsubscribe', () => {
      const tool = new PencilTool();
      const ctx = makeCtx();
      const previews: StrokePreview[] = [];
      const off = tool.onPreview((preview) => previews.push(preview));
      off();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 10), ctx);
      expect(previews).toEqual([]);
    });
  });
});

describe('PencilTool style and face', () => {
  it('maps style keys onto its own options', () => {
    const tool = new PencilTool();
    const changed = vi.fn();
    tool.onOptionsChange(changed);
    tool.setStyle({ color: '#ff0000', strokeWidth: 9, opacity: 0.4, fontSize: 40 });
    expect(tool.getOptions()).toMatchObject({ color: '#ff0000', width: 9, opacity: 0.4 });
    expect(tool.getStyle()).toEqual({ color: '#ff0000', strokeWidth: 9, opacity: 0.4 });
    expect(changed).toHaveBeenCalledTimes(1);
    tool.setStyle({ fillColor: '#00ff00' });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('derives its label and icon from the name unless given, and keeps them out of options', () => {
    const named = new PencilTool({ name: 'highlighter' });
    expect([named.label, named.icon]).toEqual(['Highlighter tool', 'highlighter']);
    const faced = new PencilTool({ name: 'highlighter', label: 'Highlighter', icon: 'marker' });
    expect([faced.label, faced.icon]).toEqual(['Highlighter', 'marker']);
    expect(faced.getOptions()).not.toHaveProperty('label');
    expect(faced.getOptions()).not.toHaveProperty('icon');
  });
});
