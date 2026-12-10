// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ElementStore,
  Camera,
  ConstraintServiceProxy,
  Viewport,
  resolveBoardStrings,
} from '@fieldnotes/core';
import type { ToolContext, PointerState } from '@fieldnotes/core';
import { MeasureTool } from './measure-tool';
import type { MeasureEmission } from './measure-tool';
import type { HexOrientation } from './elements/types';
import { snapPoint, snapToHexCenter } from './grid/snap';

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    camera: new Camera(),
    store: new ElementStore(),
    requestRender: vi.fn(),
    requestOverlayRender: vi.fn(),
    ...overrides,
  };
}

function pt(x: number, y: number): PointerState {
  return { x, y, pressure: 0.5, pointerType: 'mouse', shiftKey: false };
}

function makeGridProxy(
  gridSize: number,
  gridType: 'square' | 'hex' = 'square',
  hexOrientation?: HexOrientation,
): ConstraintServiceProxy {
  const proxy = new ConstraintServiceProxy();
  proxy.setImplementation({
    constrainPoint: (point) => {
      if (gridSize <= 0) return point;
      if (gridType === 'hex' && hexOrientation) {
        return snapToHexCenter(point, gridSize, hexOrientation);
      }
      return snapPoint(point, gridSize);
    },
    getConstraintInfo: () => ({ type: gridType, gridType, cellSize: gridSize, hexOrientation }),
    hasCapability: () => true,
  });
  proxy.setActive(true);
  return proxy;
}

describe('MeasureTool', () => {
  it('has name "measure"', () => {
    expect(new MeasureTool().name).toBe('measure');
  });

  it('computes distance in feet correctly', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(150, 0), ctx);

    const m = tool.getMeasurement();
    expect(m).not.toBeNull();
    expect(m?.worldDistance).toBe(150);
    expect(m?.cells).toBe(3);
    expect(m?.feet).toBe(15);
  });

  it('uses custom feetPerCell', () => {
    const tool = new MeasureTool({ feetPerCell: 10 });
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 0), ctx);

    const m = tool.getMeasurement();
    expect(m?.cells).toBe(2);
    expect(m?.feet).toBe(20);
  });

  it('clears measurement on pointer up', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 0), ctx);
    expect(tool.getMeasurement()).not.toBeNull();

    tool.onPointerUp(pt(100, 0), ctx);
    expect(tool.getMeasurement()).toBeNull();
  });

  it('requests render on pointer move', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(50, 50), ctx);

    expect(ctx.requestRender).toHaveBeenCalled();
  });

  it('snaps when snapToGrid is true', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(10, 10), ctx);
    tool.onPointerMove(pt(110, 10), ctx);

    const m = tool.getMeasurement();
    expect(m?.start).toEqual({ x: 0, y: 0 });
    expect(m?.end).toEqual({ x: 100, y: 0 });
    expect(m?.worldDistance).toBe(100);
    expect(m?.cells).toBe(2);
    expect(m?.feet).toBe(10);
  });

  it('does not snap when snapToGrid is false', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(10, 10), ctx);
    tool.onPointerMove(pt(110, 10), ctx);

    const m = tool.getMeasurement();
    expect(m?.start).toEqual({ x: 10, y: 10 });
    expect(m?.end).toEqual({ x: 110, y: 10 });
  });

  it('uses a custom active constraint service for both measurement endpoints', () => {
    const proxy = new ConstraintServiceProxy();
    proxy.setImplementation({
      constrainPoint: (point) => ({ x: point.x + 101, y: point.y - 47 }),
      getConstraintInfo: () => ({ type: 'custom' }),
      hasCapability: () => false,
    });
    proxy.setActive(true);
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: proxy });

    tool.onPointerDown(pt(10, 20), ctx);
    tool.onPointerMove(pt(30, 40), ctx);

    const measurement = tool.getMeasurement();
    expect(measurement?.start).toEqual({ x: 111, y: -27 });
    expect(measurement?.end).toEqual({ x: 131, y: -7 });
  });

  it('setOptions updates feetPerCell', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.setOptions({ feetPerCell: 10 });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 0), ctx);

    const m = tool.getMeasurement();
    expect(m?.feet).toBe(20);
  });

  it('getOptions returns current feetPerCell', () => {
    const tool = new MeasureTool({ feetPerCell: 10 });
    expect(tool.getOptions()).toEqual({ feetPerCell: 10, color: '#FF5722' });
  });

  it('fires options change listener on setOptions', () => {
    const tool = new MeasureTool();
    const listener = vi.fn();
    tool.onOptionsChange(listener);
    tool.setOptions({ feetPerCell: 10 });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('returns unsubscribe from onOptionsChange', () => {
    const tool = new MeasureTool();
    const listener = vi.fn();
    const unsub = tool.onOptionsChange(listener);
    unsub();
    tool.setOptions({ feetPerCell: 10 });
    expect(listener).not.toHaveBeenCalled();
  });

  it('returns null from getMeasurement before any interaction', () => {
    const tool = new MeasureTool();
    expect(tool.getMeasurement()).toBeNull();
  });

  it('computes diagonal distance correctly', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(300, 400), ctx);

    const m = tool.getMeasurement();
    expect(m?.worldDistance).toBe(500);
    expect(m?.cells).toBe(10);
    expect(m?.feet).toBe(50);
  });

  it('does not create any elements', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerUp(pt(100, 100), ctx);

    expect(ctx.store.getAll()).toHaveLength(0);
  });

  it('defaults to the 24-unit fallback cell size when no constraint service is active', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(120, 0), ctx);

    const m = tool.getMeasurement();
    expect(m?.worldDistance).toBe(120);
    expect(m?.cells).toBe(5);
    expect(m?.feet).toBe(25);
  });

  it('clears measurement on deactivate (mid-drag tool switch)', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(40) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(80, 0), ctx);
    expect(tool.getMeasurement()).not.toBeNull();

    tool.onDeactivate(ctx);
    expect(tool.getMeasurement()).toBeNull();
  });

  it('requests render on pointer up to clear overlay', () => {
    const tool = new MeasureTool();
    const ctx = makeCtx({ constraintService: makeGridProxy(50) });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 0), ctx);
    (ctx.requestRender as ReturnType<typeof vi.fn>).mockClear();

    tool.onPointerUp(pt(100, 0), ctx);
    expect(ctx.requestRender).toHaveBeenCalled();
  });

  it('uses hex center-to-center spacing for cell count on hex grids', () => {
    const tool = new MeasureTool();
    const cellSize = 40;
    const hexSpacing = Math.sqrt(3) * cellSize;
    const ctx = makeCtx({ constraintService: makeGridProxy(cellSize, 'hex', 'pointy') });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(Math.round(hexSpacing), 0), ctx);

    const m = tool.getMeasurement();
    expect(m?.cells).toBe(1);
    expect(m?.feet).toBe(5);
  });

  describe('renderOverlay', () => {
    function mockCanvasCtx(): CanvasRenderingContext2D {
      return {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        fillText: vi.fn(),
        measureText: vi.fn(() => ({ width: 30 })),
        roundRect: vi.fn(),
        globalAlpha: 1,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 0,
        font: '',
        textAlign: '',
        textBaseline: '',
        setLineDash: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    }

    it('does not render when no measurement is active', () => {
      const tool = new MeasureTool();
      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);
      expect(canvas.save).not.toHaveBeenCalled();
    });

    it('renders measurement line and dots during drag', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx({ constraintService: makeGridProxy(50) });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 0), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.save).toHaveBeenCalled();
      expect(canvas.setLineDash).toHaveBeenCalledWith([8, 4]);
      expect(canvas.moveTo).toHaveBeenCalled();
      expect(canvas.lineTo).toHaveBeenCalled();
      expect(canvas.stroke).toHaveBeenCalled();
    });

    it("draws the label from the context's board strings", () => {
      const tool = new MeasureTool();
      const strings = resolveBoardStrings({ extra: { 'vtt.distance': '{feet} pi' } });
      const ctx = makeCtx({ constraintService: makeGridProxy(50), getStrings: () => strings });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 0), ctx);
      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.fillText).toHaveBeenCalledWith('10 pi', expect.any(Number), expect.any(Number));
    });

    it('renders start and end dots', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx({ constraintService: makeGridProxy(50) });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 0), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      const arcCalls = (canvas.arc as ReturnType<typeof vi.fn>).mock.calls;
      expect(arcCalls.length).toBe(2);
    });

    it('renders distance label with background pill', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx({ constraintService: makeGridProxy(50) });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 0), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.measureText).toHaveBeenCalled();
      expect(canvas.roundRect).toHaveBeenCalled();
      expect(canvas.fillText).toHaveBeenCalled();
      expect(canvas.restore).toHaveBeenCalled();
    });

    it('renders correct feet label text', () => {
      const tool = new MeasureTool({ feetPerCell: 5 });
      const ctx = makeCtx({ constraintService: makeGridProxy(50) });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 0), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      const fillTextCalls = (canvas.fillText as ReturnType<typeof vi.fn>).mock.calls;
      expect(fillTextCalls.length).toBe(1);
      const firstCall = fillTextCalls[0];
      if (!firstCall) throw new Error('fillText was never called');
      expect(firstCall[0]).toBe('10 ft');
    });

    it('clears line dash after drawing the line', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx({ constraintService: makeGridProxy(50) });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 0), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      const setLineDashCalls = (canvas.setLineDash as ReturnType<typeof vi.fn>).mock.calls;
      expect(setLineDashCalls).toContainEqual([[8, 4]]);
      expect(setLineDashCalls).toContainEqual([[]]);
    });
  });

  describe('snapToGrid', () => {
    it('snaps to square grid centers on square grid type', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx({ constraintService: makeGridProxy(50) });

      tool.onPointerDown(pt(23, 27), ctx);
      tool.onPointerMove(pt(110, 10), ctx);

      const m = tool.getMeasurement();
      expect(m?.start).toEqual({ x: 0, y: 50 });
      expect(m?.end).toEqual({ x: 100, y: 0 });
    });

    it('snaps to hex centers on hex grid type', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx({ constraintService: makeGridProxy(40, 'hex', 'pointy') });

      tool.onPointerDown(pt(10, 10), ctx);

      const m = tool.getMeasurement();
      expect(m?.start.x).not.toBe(10);
      expect(m?.start.y).not.toBe(10);
    });

    it('does not snap when gridSize is zero', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx({ constraintService: makeGridProxy(0) });

      tool.onPointerDown(pt(13, 17), ctx);
      tool.onPointerMove(pt(113, 117), ctx);

      const m = tool.getMeasurement();
      expect(m?.start).toEqual({ x: 13, y: 17 });
    });
  });

  describe('color option', () => {
    it('defaults to #FF5722 and round-trips through setOptions', () => {
      const tool = new MeasureTool();
      expect(tool.getOptions().color).toBe('#FF5722');
      tool.setOptions({ color: '#00FF00' });
      expect(tool.getOptions().color).toBe('#00FF00');
    });

    it('notifies option listeners when color changes', () => {
      const tool = new MeasureTool();
      const listener = vi.fn();
      tool.onOptionsChange(listener);
      tool.setOptions({ color: '#123456' });
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('accepts color in the constructor', () => {
      const tool = new MeasureTool({ color: '#ABCDEF' });
      expect(tool.getOptions().color).toBe('#ABCDEF');
    });
  });

  describe('onMeasurement emissions', () => {
    let rafCallbacks: FrameRequestCallback[];
    beforeEach(() => {
      rafCallbacks = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
      vi.stubGlobal('cancelAnimationFrame', (id: number) => {
        rafCallbacks[id - 1] = () => undefined;
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    const flushFrame = () => {
      const pending = rafCallbacks.splice(0);
      for (const cb of pending) cb(0);
    };

    it('coalesces moves into one snapshot per frame with the latest state', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx();
      const emissions: (MeasureEmission | null)[] = [];
      tool.onMeasurement((e) => emissions.push(e));
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 0), ctx);
      tool.onPointerMove(pt(20, 0), ctx);
      expect(emissions).toHaveLength(0); // nothing before the frame
      flushFrame();
      expect(emissions).toHaveLength(1);
      expect(emissions[0]?.end.x).toBe(20); // latest state, not intermediate
      expect(emissions[0]?.color).toBe('#FF5722');
    });

    it('schedules no raf when there are no listeners', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 0), ctx);
      expect(rafCallbacks).toHaveLength(0);
    });

    it('emits null synchronously on pointer-up and cancels the pending snapshot', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx();
      const emissions: (MeasureEmission | null)[] = [];
      tool.onMeasurement((e) => emissions.push(e));
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 0), ctx);
      tool.onPointerUp(pt(10, 0), ctx);
      expect(emissions).toEqual([null]); // clear arrived without a frame
      flushFrame();
      expect(emissions).toEqual([null]); // stale snapshot never fires
    });

    it('emits null on deactivate only when a measurement was active', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx();
      const emissions: (MeasureEmission | null)[] = [];
      tool.onMeasurement((e) => emissions.push(e));
      tool.onDeactivate(ctx);
      expect(emissions).toHaveLength(0);
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onDeactivate(ctx);
      expect(emissions).toEqual([null]);
    });

    it('isolates throwing listeners and keeps others working', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx();
      const seen: (MeasureEmission | null)[] = [];
      tool.onMeasurement(() => {
        throw new Error('boom');
      });
      tool.onMeasurement((e) => seen.push(e));
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 0), ctx);
      flushFrame();
      expect(seen).toHaveLength(1);
    });

    it('unsubscribe is idempotent and stops emissions', () => {
      const tool = new MeasureTool();
      const ctx = makeCtx();
      const emissions: (MeasureEmission | null)[] = [];
      const unsubscribe = tool.onMeasurement((e) => emissions.push(e));
      unsubscribe();
      unsubscribe();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(10, 0), ctx);
      flushFrame();
      tool.onPointerUp(pt(10, 0), ctx);
      expect(emissions).toHaveLength(0);
    });
  });
});

describe('MeasureTool style', () => {
  it('round-trips color and ignores strokeWidth', () => {
    const tool = new MeasureTool({ color: '#111111' });
    expect(tool.label).toBe('Measure tool');
    expect(tool.icon).toBe('measure');
    expect(tool.getStyle()).toEqual({ color: '#111111' });
    const changes = vi.fn();
    tool.onOptionsChange(changes);
    tool.setStyle({ color: '#e03131', strokeWidth: 6 });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(tool.getStyle()).toEqual({ color: '#e03131' });
    expect(tool.getOptions()).toEqual({ feetPerCell: 5, color: '#e03131' });
  });

  it('does not notify for a style patch with no supported key', () => {
    const tool = new MeasureTool();
    const changes = vi.fn();
    tool.onOptionsChange(changes);
    tool.setStyle({ strokeWidth: 6 });
    expect(changes).not.toHaveBeenCalled();
  });
});

describe('MeasureTool on a viewport', () => {
  it("is labelled from the board's tools section", () => {
    const viewport = new Viewport(document.createElement('div'), {
      tools: [new MeasureTool()],
      strings: { tools: { measure: 'Mesurer' } },
    });
    try {
      expect(viewport.actions.label('tool.measure')).toBe('Mesurer');
    } finally {
      viewport.destroy();
    }
  });
});
