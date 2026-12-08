import { describe, it, expect, vi } from 'vitest';
import { ArrowTool } from './arrow-tool';
import { ElementStore } from '../elements/element-store';
import { Camera } from '../canvas/camera';
import { createNote } from '../elements/element-factory';
import { ConstraintServiceProxy } from '../core/constraint-service';
import { snapPoint } from '../core/snap';
import type { ToolContext, PointerState } from './types';
import type { ArrowElement } from '../elements/types';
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

describe('ArrowTool', () => {
  it('has name "arrow"', () => {
    expect(new ArrowTool().name).toBe('arrow');
  });

  it('creates an arrow from drag start to end', () => {
    const tool = new ArrowTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(10, 20), ctx);
    tool.onPointerMove(pt(100, 200), ctx);
    tool.onPointerUp(pt(100, 200), ctx);

    expect(ctx.store.count).toBe(1);
    const arrow = ctx.store.getAll()[0] as ArrowElement;
    expect(arrow.type).toBe('arrow');
    expect(arrow.from).toEqual({ x: 10, y: 20 });
    expect(arrow.to).toEqual({ x: 100, y: 200 });
  });

  it('does not create arrow if start equals end', () => {
    const tool = new ArrowTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(50, 50), ctx);
    tool.onPointerUp(pt(50, 50), ctx);

    expect(ctx.store.count).toBe(0);
  });

  it('uses configured color and width', () => {
    const tool = new ArrowTool({ color: '#00ff00', width: 4 });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerUp(pt(100, 100), ctx);

    const arrow = ctx.store.getAll()[0] as ArrowElement;
    expect(arrow.color).toBe('#00ff00');
    expect(arrow.width).toBe(4);
  });

  it('updates color and width via setOptions', () => {
    const tool = new ArrowTool({ color: '#000000', width: 2 });
    const ctx = makeCtx();

    tool.setOptions({ color: '#ff0000', width: 5 });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerUp(pt(100, 100), ctx);

    const arrow = ctx.store.getAll()[0] as ArrowElement;
    expect(arrow.color).toBe('#ff0000');
    expect(arrow.width).toBe(5);
  });

  it('defaults strokeStyle to "solid"', () => {
    expect(new ArrowTool().getOptions().strokeStyle).toBe('solid');
  });

  it('applies strokeStyle from setOptions to newly created arrows', () => {
    const tool = new ArrowTool();
    const ctx = makeCtx();

    tool.setOptions({ strokeStyle: 'dotted' });
    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerUp(pt(100, 100), ctx);

    const arrow = ctx.store.getAll()[0] as ArrowElement;
    expect(arrow.strokeStyle).toBe('dotted');
  });

  it('creates elbow arrows from the routing option', () => {
    const tool = new ArrowTool({ routing: 'elbow' });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(100, 100), ctx);
    tool.onPointerUp(pt(100, 100), ctx);

    expect((ctx.store.getAll()[0] as ArrowElement).routing).toBe('elbow');
  });

  it('snaps start and end to grid when not binding', () => {
    const tool = new ArrowTool();
    const ctx = makeCtx();
    ctx.constraintService = makeSnapProxy(24);

    tool.onPointerDown(pt(10, 10), ctx);
    tool.onPointerMove(pt(110, 85), ctx);
    tool.onPointerUp(pt(110, 85), ctx);

    const arrows = ctx.store.getElementsByType('arrow');
    expect(arrows).toHaveLength(1);
    // snapPoint(10,24)=0, snapPoint(110,24)=120, snapPoint(85,24)=96
    expect(arrows[0]?.from).toEqual({ x: 0, y: 0 });
    expect(arrows[0]?.to).toEqual({ x: 120, y: 96 });
  });

  it('does not bind to elements on locked layers', () => {
    const store = new ElementStore();
    const note = createNote({
      position: { x: 0, y: 0 },
      size: { w: 100, h: 100 },
      layerId: 'locked-layer',
    });
    store.add(note);

    const tool = new ArrowTool();
    const ctx = makeCtx({
      store,
      activeLayerId: 'drawing-layer',
      isLayerLocked: (id: string) => id === 'locked-layer',
      isLayerVisible: () => true,
    });

    tool.onPointerDown(pt(55, 55), ctx);
    tool.onPointerMove(pt(300, 300), ctx);
    tool.onPointerUp(pt(300, 300), ctx);

    const arrows = store.getElementsByType('arrow');
    expect(arrows).toHaveLength(1);
    expect(arrows[0]?.fromBinding).toBeUndefined();
  });

  it('arrow with zero bend has control point at midpoint', () => {
    const tool = new ArrowTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(200, 100), ctx);
    tool.onPointerUp(pt(200, 100), ctx);

    const arrow = ctx.store.getAll()[0] as ArrowElement;
    expect(arrow.bend).toBe(0);
    expect(arrow.cachedControlPoint).toEqual({
      x: (arrow.from.x + arrow.to.x) / 2,
      y: (arrow.from.y + arrow.to.y) / 2,
    });
  });

  it('requests an overlay-only render during drag', () => {
    const tool = new ArrowTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(50, 50), ctx);

    expect(ctx.requestOverlayRender).toHaveBeenCalled();
    expect(ctx.requestRender).not.toHaveBeenCalled();
  });

  describe('renderOverlay', () => {
    function mockCanvas(): CanvasRenderingContext2D {
      return {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        closePath: vi.fn(),
        strokeStyle: '',
        lineWidth: 0,
        lineCap: '',
        globalAlpha: 1,
        fillStyle: '',
      } as unknown as CanvasRenderingContext2D;
    }

    it('renders preview line while dragging', () => {
      const tool = new ArrowTool();
      const ctx = makeCtx();
      const canvas = mockCanvas();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);
      tool.renderOverlay?.(canvas);

      expect(canvas.beginPath).toHaveBeenCalled();
      expect(canvas.moveTo).toHaveBeenCalled();
      expect(canvas.lineTo).toHaveBeenCalled();
      expect(canvas.stroke).toHaveBeenCalled();
    });

    it('renders an orthogonal elbow preview', () => {
      const tool = new ArrowTool({ routing: 'elbow' });
      const ctx = makeCtx();
      const canvas = mockCanvas();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);
      tool.renderOverlay?.(canvas);

      expect(canvas.lineTo).toHaveBeenNthCalledWith(1, 50, 0);
      expect(canvas.lineTo).toHaveBeenNthCalledWith(2, 50, 100);
      expect(canvas.lineTo).toHaveBeenNthCalledWith(3, 100, 100);
      expect(canvas.lineTo).toHaveBeenNthCalledWith(4, 89.60769515458674, 106);
      expect(canvas.lineTo).toHaveBeenNthCalledWith(5, 89.60769515458674, 94);
    });

    it('does not render a head for a collapsed elbow preview', () => {
      const tool = new ArrowTool({ routing: 'elbow' });
      const store = new ElementStore();
      const ctx = makeCtx({ store });
      const canvas = Object.assign(mockCanvas(), { strokeRect: vi.fn(), setLineDash: vi.fn() });
      store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }));

      tool.onPointerDown(pt(50, 50), ctx);
      tool.onPointerMove(pt(60, 50), ctx);
      tool.renderOverlay?.(canvas);

      expect(canvas.stroke).toHaveBeenCalledOnce();
      expect(canvas.fill).not.toHaveBeenCalled();
      expect(canvas.closePath).not.toHaveBeenCalled();
      expect(canvas.save).toHaveBeenCalledOnce();
      expect(canvas.restore).toHaveBeenCalledOnce();
    });

    it('does not render overlay when not drawing', () => {
      const tool = new ArrowTool();
      const canvas = mockCanvas();

      tool.renderOverlay?.(canvas);

      expect(canvas.beginPath).not.toHaveBeenCalled();
    });

    it('highlights both bind targets of the preview in the context selectionColor', () => {
      const tool = new ArrowTool();
      const ctx = makeCtx({ selectionColor: '#B8322A' });
      ctx.store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }));
      ctx.store.add(createNote({ position: { x: 300, y: 300 }, size: { w: 100, h: 100 } }));
      const styles: string[] = [];
      const canvas = Object.assign(mockCanvas(), { strokeRect: vi.fn(), setLineDash: vi.fn() });
      Object.defineProperty(canvas, 'strokeStyle', { set: (v: string) => styles.push(v) });

      tool.onPointerDown(pt(50, 50), ctx);
      tool.onPointerMove(pt(350, 350), ctx);
      tool.renderOverlay?.(canvas);

      expect(styles.filter((s) => s === '#B8322A')).toHaveLength(2);
      expect(styles).not.toContain('#2196F3');
    });

    it('uses dark ink for the line and head, and dark or explicit binding highlights', () => {
      const styles: string[] = [];
      const canvas = Object.assign(mockCanvas(), { strokeRect: vi.fn(), setLineDash: vi.fn() });
      Object.defineProperty(canvas, 'strokeStyle', { set: (value: string) => styles.push(value) });
      Object.defineProperty(canvas, 'fillStyle', { set: (value: string) => styles.push(value) });
      const tool = new ArrowTool({ color: '#000000' });
      const ctx = makeCtx({ theme: resolveTheme('dark') });
      ctx.store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }));
      ctx.store.add(createNote({ position: { x: 300, y: 300 }, size: { w: 100, h: 100 } }));
      tool.onPointerDown(pt(50, 50), ctx);
      tool.onPointerMove(pt(350, 350), ctx);
      tool.renderOverlay?.(canvas);
      expect(styles.filter((value) => value === '#ededed').length).toBeGreaterThanOrEqual(2);
      expect(styles.filter((value) => value === '#64b5f6')).toHaveLength(2);

      const explicit = makeCtx({ theme: resolveTheme('dark'), selectionColor: '#ff0000' });
      explicit.store.add(createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }));
      explicit.store.add(createNote({ position: { x: 300, y: 300 }, size: { w: 100, h: 100 } }));
      const explicitTool = new ArrowTool();
      explicitTool.onPointerDown(pt(50, 50), explicit);
      explicitTool.onPointerMove(pt(350, 350), explicit);
      explicitTool.renderOverlay?.(canvas);
      expect(styles.filter((value) => value === '#ff0000')).toHaveLength(2);
    });
  });
});

describe('ArrowTool getOptions/onOptionsChange', () => {
  it('returns current options', () => {
    const tool = new ArrowTool({ color: '#ff0000', width: 4 });
    expect(tool.getOptions()).toEqual({
      color: '#ff0000',
      width: 4,
      strokeStyle: 'solid',
      routing: 'bezier',
    });
  });

  it('updates routing and notifies option listeners', () => {
    const tool = new ArrowTool();
    const listener = vi.fn();
    tool.onOptionsChange(listener);

    tool.setOptions({ routing: 'elbow' });

    expect(tool.getOptions().routing).toBe('elbow');
    expect(listener).toHaveBeenCalledOnce();
  });

  it('rejects invalid routing before a gesture starts', () => {
    const invalidOptions: unknown = { routing: 'spline' };
    const tool = new ArrowTool();

    expect(() => Reflect.construct(ArrowTool, [invalidOptions])).toThrow('Invalid arrow routing');
    expect(() => Reflect.apply(tool.setOptions, tool, [invalidOptions])).toThrow(
      'Invalid arrow routing',
    );
  });

  it('leaves every option unchanged when mixed options include invalid routing', () => {
    const tool = new ArrowTool({ color: '#000000', width: 2, strokeStyle: 'solid' });
    const listener = vi.fn();
    const invalidOptions: unknown = {
      color: '#ff0000',
      width: 5,
      strokeStyle: 'dotted',
      routing: 'spline',
    };
    tool.onOptionsChange(listener);

    expect(() => Reflect.apply(tool.setOptions, tool, [invalidOptions])).toThrow(
      'Invalid arrow routing',
    );
    expect(tool.getOptions()).toEqual({
      color: '#000000',
      width: 2,
      strokeStyle: 'solid',
      routing: 'bezier',
    });
    expect(listener).not.toHaveBeenCalled();
  });

  it('fires listener when setOptions is called', () => {
    const tool = new ArrowTool();
    const listener = vi.fn();
    tool.onOptionsChange(listener);
    tool.setOptions({ color: '#ff0000' });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('returns unsubscribe function', () => {
    const tool = new ArrowTool();
    const listener = vi.fn();
    const unsub = tool.onOptionsChange(listener);
    unsub();
    tool.setOptions({ color: '#ff0000' });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('ArrowTool binding', () => {
  function makeBindCtx(store: ElementStore): ToolContext {
    return {
      camera: new Camera(),
      store,
      requestRender: vi.fn(),
      requestOverlayRender: vi.fn(),
      switchTool: vi.fn(),
      editElement: vi.fn(),
      setCursor: vi.fn(),
    };
  }

  it('creates arrow with fromBinding when starting near an element', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
    store.add(note);

    const tool = new ArrowTool();
    const ctx = makeBindCtx(store);

    tool.onPointerDown({ x: 55, y: 55, pressure: 0.5, pointerType: 'mouse', shiftKey: false }, ctx);
    tool.onPointerMove(
      { x: 300, y: 300, pressure: 0.5, pointerType: 'mouse', shiftKey: false },
      ctx,
    );
    tool.onPointerUp({ x: 300, y: 300, pressure: 0.5, pointerType: 'mouse', shiftKey: false }, ctx);

    const arrows = store.getElementsByType('arrow');
    expect(arrows).toHaveLength(1);
    expect(arrows[0]?.fromBinding?.elementId).toBe(note.id);
    expect(arrows[0]?.toBinding).toBeUndefined();
  });

  it('creates arrow with toBinding when ending near an element', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 200, y: 200 }, size: { w: 100, h: 100 } });
    store.add(note);

    const tool = new ArrowTool();
    const ctx = makeBindCtx(store);

    tool.onPointerDown({ x: 0, y: 0, pressure: 0.5, pointerType: 'mouse', shiftKey: false }, ctx);
    tool.onPointerMove(
      { x: 255, y: 255, pressure: 0.5, pointerType: 'mouse', shiftKey: false },
      ctx,
    );
    tool.onPointerUp({ x: 255, y: 255, pressure: 0.5, pointerType: 'mouse', shiftKey: false }, ctx);

    const arrows = store.getElementsByType('arrow');
    expect(arrows).toHaveLength(1);
    expect(arrows[0]?.toBinding?.elementId).toBe(note.id);
    expect(arrows[0]?.from).toEqual({ x: 0, y: 0 });
  });

  it('prevents self-binding (same element at both ends)', () => {
    const store = new ElementStore();
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 200, h: 200 } });
    store.add(note);

    const tool = new ArrowTool();
    const ctx = makeBindCtx(store);

    tool.onPointerDown({ x: 50, y: 50, pressure: 0.5, pointerType: 'mouse', shiftKey: false }, ctx);
    tool.onPointerMove(
      { x: 150, y: 150, pressure: 0.5, pointerType: 'mouse', shiftKey: false },
      ctx,
    );
    tool.onPointerUp({ x: 150, y: 150, pressure: 0.5, pointerType: 'mouse', shiftKey: false }, ctx);

    const arrows = store.getElementsByType('arrow');
    expect(arrows).toHaveLength(1);
    expect(arrows[0]?.fromBinding?.elementId).toBe(note.id);
    expect(arrows[0]?.toBinding).toBeUndefined();
  });

  it('discards the in-progress arrow on pointer cancel', () => {
    const tool = new ArrowTool();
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

describe('ArrowTool style', () => {
  it('maps style keys onto its own options', () => {
    const tool = new ArrowTool();
    const changed = vi.fn();
    tool.onOptionsChange(changed);
    tool.setStyle({ color: '#ff0000', strokeWidth: 5, strokeStyle: 'dashed', opacity: 0.3 });
    expect(tool.getOptions()).toMatchObject({ color: '#ff0000', width: 5, strokeStyle: 'dashed' });
    expect(tool.getStyle()).toEqual({ color: '#ff0000', strokeWidth: 5, strokeStyle: 'dashed' });
    expect(changed).toHaveBeenCalledTimes(1);
    tool.setStyle({ opacity: 0.3 });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
