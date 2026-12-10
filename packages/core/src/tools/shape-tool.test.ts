// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { ShapeTool } from './shape-tool';
import { ElementStore } from '../elements/element-store';
import { Camera } from '../canvas/camera';
import { ConstraintServiceProxy } from '../core/constraint-service';
import { snapPoint } from '../core/snap';
import type { ToolContext, PointerState } from './types';
import { resolveTheme } from '../canvas/theme';

function makeSnapProxy(gridSize: number): ConstraintServiceProxy {
  const proxy = new ConstraintServiceProxy();
  proxy.setImplementation({
    constrainPoint: (p) => snapPoint(p, gridSize),
    getConstraintInfo: () => ({
      type: 'square',
      cellSize: gridSize,
      snapStep: gridSize,
      nudgeStep: gridSize,
    }),
    hasCapability: () => true,
  });
  proxy.setActive(true);
  return proxy;
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    camera: new Camera(),
    store: new ElementStore(),
    requestRender: vi.fn(),
    requestOverlayRender: vi.fn(),
    switchTool: vi.fn(),
    ...overrides,
  };
}

function pt(x: number, y: number): PointerState {
  return { x, y, pressure: 0.5, pointerType: 'mouse', shiftKey: false };
}

describe('ShapeTool', () => {
  it('has name "shape"', () => {
    expect(new ShapeTool().name).toBe('shape');
  });

  it('creates a rectangle from drag', () => {
    const tool = new ShapeTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(10, 20), ctx);
    tool.onPointerMove(pt(110, 120), ctx);
    tool.onPointerUp(pt(110, 120), ctx);

    const shapes = ctx.store.getElementsByType('shape');
    expect(shapes).toHaveLength(1);
    expect(shapes[0]?.shape).toBe('rectangle');
    expect(shapes[0]?.position).toEqual({ x: 10, y: 20 });
    expect(shapes[0]?.size).toEqual({ w: 100, h: 100 });
  });

  it('creates an ellipse when shape option is set', () => {
    const tool = new ShapeTool({ shape: 'ellipse' });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(200, 100), ctx);
    tool.onPointerUp(pt(200, 100), ctx);

    const shapes = ctx.store.getElementsByType('shape');
    expect(shapes).toHaveLength(1);
    expect(shapes[0]?.shape).toBe('ellipse');
  });

  it('does not create shape on zero-drag', () => {
    const tool = new ShapeTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(50, 50), ctx);
    tool.onPointerUp(pt(50, 50), ctx);

    expect(ctx.store.getElementsByType('shape')).toHaveLength(0);
  });

  it('switches to select tool after creation', () => {
    const tool = new ShapeTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerUp(pt(100, 100), ctx);

    expect(ctx.switchTool).toHaveBeenCalledWith('select');
  });

  it('handles drag in any direction (normalizes negative width/height)', () => {
    const tool = new ShapeTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(200, 200), ctx);
    tool.onPointerMove(pt(100, 150), ctx);
    tool.onPointerUp(pt(100, 150), ctx);

    const shapes = ctx.store.getElementsByType('shape');
    expect(shapes).toHaveLength(1);
    expect(shapes[0]?.position).toEqual({ x: 100, y: 150 });
    expect(shapes[0]?.size).toEqual({ w: 100, h: 50 });
  });

  it('uses configured stroke and fill options', () => {
    const tool = new ShapeTool({
      strokeColor: '#ff0000',
      strokeWidth: 4,
      fillColor: '#0000ff',
    });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(50, 50), ctx);
    tool.onPointerUp(pt(50, 50), ctx);

    const shapes = ctx.store.getElementsByType('shape');
    expect(shapes[0]?.strokeColor).toBe('#ff0000');
    expect(shapes[0]?.strokeWidth).toBe(4);
    expect(shapes[0]?.fillColor).toBe('#0000ff');
  });

  it('updates shape kind via setOptions', () => {
    const tool = new ShapeTool();
    tool.setOptions({ shape: 'ellipse' });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerUp(pt(100, 100), ctx);

    const shapes = ctx.store.getElementsByType('shape');
    expect(shapes[0]?.shape).toBe('ellipse');
  });

  it('snaps start and end points to grid', () => {
    const tool = new ShapeTool();
    const ctx = makeCtx();
    ctx.constraintService = makeSnapProxy(24);

    tool.onPointerDown(pt(10, 10), ctx);
    tool.onPointerMove(pt(110, 85), ctx);
    tool.onPointerUp(pt(110, 85), ctx);

    const shapes = ctx.store.getElementsByType('shape');
    expect(shapes).toHaveLength(1);
    // snapPoint(10,24)=0, snapPoint(110,24)=120, snapPoint(85,24)=96
    expect(shapes[0]?.position).toEqual({ x: 0, y: 0 });
    expect(shapes[0]?.size).toEqual({ w: 120, h: 96 });
  });

  it('constrains to square when Shift is held', () => {
    const tool = new ShapeTool();
    const ctx = makeCtx();

    tool.onActivate(ctx);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(200, 100), ctx);
    tool.onPointerUp(pt(200, 100), ctx);

    const shapes = ctx.store.getElementsByType('shape');
    expect(shapes).toHaveLength(1);
    expect(shapes[0]?.size.w).toBe(shapes[0]?.size.h);
    expect(shapes[0]?.size.w).toBe(200);

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }));
    tool.onDeactivate(ctx);
  });

  it('creates a diamond from drag, squared by Shift', () => {
    const tool = new ShapeTool({ shape: 'diamond' });
    const ctx = makeCtx();
    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(80, 40), ctx);
    tool.onPointerUp(pt(80, 40), ctx);

    tool.onActivate(ctx);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
    tool.onPointerDown(pt(200, 0), ctx);
    tool.onPointerMove(pt(280, 40), ctx);
    tool.onPointerUp(pt(280, 40), ctx);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }));
    tool.onDeactivate(ctx);

    expect(
      ctx.store
        .getElementsByType('shape')
        .map(({ shape, position, size }) => ({ shape, position, size })),
    ).toEqual([
      { shape: 'diamond', position: { x: 0, y: 0 }, size: { w: 80, h: 40 } },
      { shape: 'diamond', position: { x: 200, y: 0 }, size: { w: 80, h: 80 } },
    ]);
  });

  describe('getOptions', () => {
    it('returns current options', () => {
      const tool = new ShapeTool({
        shape: 'ellipse',
        strokeColor: '#ff0000',
        strokeWidth: 3,
        fillColor: '#00ff00',
      });
      expect(tool.getOptions()).toEqual({
        shape: 'ellipse',
        strokeColor: '#ff0000',
        strokeWidth: 3,
        fillColor: '#00ff00',
      });
    });
  });

  describe('onOptionsChange', () => {
    it('fires listener when setOptions is called', () => {
      const tool = new ShapeTool();
      const listener = vi.fn();
      tool.onOptionsChange(listener);
      tool.setOptions({ fillColor: '#0000ff' });
      expect(listener).toHaveBeenCalledOnce();
    });

    it('returns unsubscribe function', () => {
      const tool = new ShapeTool();
      const listener = vi.fn();
      const unsub = tool.onOptionsChange(listener);
      unsub();
      tool.setOptions({ fillColor: '#0000ff' });
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('renderOverlay', () => {
    function mockCanvasCtx(): CanvasRenderingContext2D {
      return {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        ellipse: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        globalAlpha: 1,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 0,
        lineCap: 'butt',
      } as unknown as CanvasRenderingContext2D;
    }

    it('does not render when not drawing', () => {
      const tool = new ShapeTool();
      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);
      expect(canvas.save).not.toHaveBeenCalled();
    });

    it('does not render when size is zero', () => {
      const tool = new ShapeTool();
      const ctx = makeCtx();
      tool.onPointerDown(pt(50, 50), ctx);
      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);
      expect(canvas.save).not.toHaveBeenCalled();
    });

    it('renders rectangle preview during drag', () => {
      const tool = new ShapeTool({ shape: 'rectangle' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 80), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.save).toHaveBeenCalled();
      expect(canvas.strokeRect).toHaveBeenCalled();
      expect(canvas.restore).toHaveBeenCalled();
    });

    it('renders filled rectangle when fillColor is set', () => {
      const tool = new ShapeTool({ shape: 'rectangle', fillColor: '#ff0000' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 80), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.fillRect).toHaveBeenCalled();
      expect(canvas.strokeRect).toHaveBeenCalled();
    });

    it('does not fill rectangle when fillColor is "none"', () => {
      const tool = new ShapeTool({ shape: 'rectangle', fillColor: 'none' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 80), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.fillRect).not.toHaveBeenCalled();
      expect(canvas.strokeRect).toHaveBeenCalled();
    });

    it('does not assign a fill style or call fill for a none rectangle', () => {
      const tool = new ShapeTool({ shape: 'rectangle', fillColor: 'none' });
      const ctx = makeCtx({ theme: resolveTheme('dark') });
      const canvas = mockCanvasCtx();
      const fills: string[] = [];
      Object.defineProperty(canvas, 'fillStyle', { set: (value: string) => fills.push(value) });
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 80), ctx);
      tool.renderOverlay(canvas);
      expect(fills).toEqual([]);
      expect(canvas.fillRect).not.toHaveBeenCalled();
      expect(canvas.fill).not.toHaveBeenCalled();
    });

    it('renders ellipse preview during drag', () => {
      const tool = new ShapeTool({ shape: 'ellipse' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(200, 100), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.save).toHaveBeenCalled();
      expect(canvas.ellipse).toHaveBeenCalled();
      expect(canvas.stroke).toHaveBeenCalled();
      expect(canvas.restore).toHaveBeenCalled();
    });

    it('renders filled ellipse when fillColor is set', () => {
      const tool = new ShapeTool({ shape: 'ellipse', fillColor: '#0000ff' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(200, 100), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.fill).toHaveBeenCalled();
      expect(canvas.stroke).toHaveBeenCalled();
    });

    it('does not fill ellipse when fillColor is "none"', () => {
      const tool = new ShapeTool({ shape: 'ellipse', fillColor: 'none' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(200, 100), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.fill).not.toHaveBeenCalled();
      expect(canvas.stroke).toHaveBeenCalled();
    });

    it('renders line preview during drag', () => {
      const tool = new ShapeTool({ shape: 'line' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 50), ctx);
      tool.onPointerMove(pt(50, 0), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.save).toHaveBeenCalled();
      expect(canvas.beginPath).toHaveBeenCalled();
      expect(canvas.stroke).toHaveBeenCalled();
      expect(canvas.restore).toHaveBeenCalled();
    });

    it('previews a diamond as its closed outline', () => {
      const tool = new ShapeTool({ shape: 'diamond' });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(80, 40), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(vi.mocked(canvas.moveTo).mock.calls).toEqual([[40, 0]]);
      expect(vi.mocked(canvas.lineTo).mock.calls).toEqual([
        [80, 20],
        [40, 40],
        [0, 20],
      ]);
      expect(canvas.closePath).toHaveBeenCalledTimes(1);
      expect(canvas.stroke).toHaveBeenCalledTimes(1);
      expect(canvas.strokeRect).not.toHaveBeenCalled();
    });

    it('sets globalAlpha and style properties', () => {
      const tool = new ShapeTool({ strokeColor: '#ff0000', strokeWidth: 4 });
      const ctx = makeCtx();
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);

      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);

      expect(canvas.globalAlpha).toBe(0.5);
    });

    it('captures dark stroke and fill colours at pointer down', () => {
      const tool = new ShapeTool({ fillColor: '#ffeb3b' });
      const ctx = makeCtx({ theme: resolveTheme('dark') });
      tool.onPointerDown(pt(0, 0), ctx);
      ctx.theme = resolveTheme('light');
      tool.onPointerMove(pt(10, 10), ctx);
      const canvas = mockCanvasCtx();
      tool.renderOverlay(canvas);
      expect(canvas.strokeStyle).toBe('#ededed');
      expect(canvas.fillStyle).toBe('#5c540d');
    });
  });

  describe('line shape', () => {
    it('records flip from drag direction for a line', () => {
      const tool = new ShapeTool({ shape: 'line' });
      const ctx = makeCtx();
      // bottom-left → top-right (anti-diagonal): start (0,50) → end (50,0)
      tool.onPointerDown({ x: 0, y: 50, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      tool.onPointerMove({ x: 50, y: 0, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      tool.onPointerUp({ x: 50, y: 0, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      const line = ctx.store.getAll().find((e) => e.type === 'shape');
      expect(line).toMatchObject({
        shape: 'line',
        flip: true,
        position: { x: 0, y: 0 },
        size: { w: 50, h: 50 },
      });
    });

    it('keeps a horizontal line (relaxed zero-area guard)', () => {
      const tool = new ShapeTool({ shape: 'line' });
      const ctx = makeCtx();
      tool.onPointerDown({ x: 0, y: 0, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      tool.onPointerMove({ x: 80, y: 0, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      tool.onPointerUp({ x: 80, y: 0, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      expect(ctx.store.getAll().filter((e) => e.type === 'shape')).toHaveLength(1);
    });

    it('drops a zero-length line', () => {
      const tool = new ShapeTool({ shape: 'line' });
      const ctx = makeCtx();
      tool.onPointerDown({ x: 5, y: 5, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      tool.onPointerUp({ x: 5, y: 5, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      expect(ctx.store.getAll().filter((e) => e.type === 'shape')).toHaveLength(0);
    });

    it('snaps a line to 45° when Shift is held', () => {
      const tool = new ShapeTool({ shape: 'line' });
      const ctx = makeCtx();
      (tool as unknown as { shiftHeld: boolean }).shiftHeld = true;
      tool.onPointerDown({ x: 0, y: 0, pressure: 1, pointerType: 'mouse', shiftKey: true }, ctx);
      // drag to (100, 10): nearest 45° is 0° → end snaps horizontal → h ≈ 0
      tool.onPointerMove({ x: 100, y: 10, pressure: 1, pointerType: 'mouse', shiftKey: true }, ctx);
      tool.onPointerUp({ x: 100, y: 10, pressure: 1, pointerType: 'mouse', shiftKey: true }, ctx);
      const line = ctx.store.getAll().find((e) => e.type === 'shape');
      expect((line as { size: { h: number } }).size.h).toBeCloseTo(0, 4);
    });
  });

  it('discards the in-progress shape on pointer cancel', () => {
    const tool = new ShapeTool();
    const switchTool = vi.fn();
    const ctx = makeCtx({ switchTool });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerCancel?.(pt(100, 100), ctx);

    expect(ctx.store.count).toBe(0);
    expect(switchTool).not.toHaveBeenCalled();
    tool.onPointerUp(pt(120, 120), ctx);
    expect(ctx.store.count).toBe(0);
  });
});

describe('ShapeTool style', () => {
  it('maps style keys onto its own options', () => {
    const tool = new ShapeTool();
    const changed = vi.fn();
    tool.onOptionsChange(changed);
    tool.setStyle({ color: '#ff0000', fillColor: '#00ff00', strokeWidth: 7, fontSize: 40 });
    expect(tool.getOptions()).toMatchObject({
      strokeColor: '#ff0000',
      fillColor: '#00ff00',
      strokeWidth: 7,
    });
    expect(tool.getStyle()).toEqual({ color: '#ff0000', fillColor: '#00ff00', strokeWidth: 7 });
    expect(changed).toHaveBeenCalledTimes(1);
    tool.setStyle({ fontSize: 40 });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
