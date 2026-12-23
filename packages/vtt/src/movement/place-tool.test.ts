import { describe, it, expect, afterEach } from 'vitest';
import {
  ElementRegistry,
  SelectTool,
  Viewport,
  createArrow,
  createFrame,
  createShape,
} from '@fieldnotes/core';
import type { Point, PointerState } from '@fieldnotes/core';
import { registerVttElementTypes } from '../register';
import { GridController } from '../grid/grid-controller';
import { MovementTracker } from './movement-tracker';
import type { MovementPlacementResult, MovementTrackerOptions } from './movement-tracker';
import type { MovementKind } from './movement-types';

const TELEPORT: MovementKind = {
  id: 'teleport',
  label: 'Teleport',
  counts: false,
  maxFeet: 30,
};
const WALK: MovementKind = { id: 'walk', counts: true };
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Records every 2D-context method call by name; jsdom has no real context. */
function recordingCtx(): { ctx: CanvasRenderingContext2D; calls: [string, ...unknown[]][] } {
  const calls: [string, ...unknown[]][] = [];
  const target: Record<string, unknown> = {
    measureText: () => ({ width: 40 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  const ctx = new Proxy(target, {
    get: (t, name: string) => t[name] ?? ((...args: unknown[]) => void calls.push([name, ...args])),
    set: (_t, name: string, value: unknown) => {
      if (name === 'lineWidth') calls.push(['lineWidth', value]);
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

/** Each `moveTo` followed by a `lineTo` is one outline edge. */
function edgesOf(calls: readonly [string, ...unknown[]][]): [Point, Point][] {
  const edges: [Point, Point][] = [];
  calls.forEach((call, i) => {
    const prev = calls[i - 1];
    if (call[0] !== 'lineTo' || prev?.[0] !== 'moveTo') return;
    edges.push([
      { x: Number(prev[1]), y: Number(prev[2]) },
      { x: Number(call[1]), y: Number(call[2]) },
    ]);
  });
  return edges;
}

function hasEdge(edges: readonly [Point, Point][], a: Point, b: Point): boolean {
  const near = (p: Point, q: Point) => Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6;
  return edges.some(([p, q]) => (near(p, a) && near(q, b)) || (near(p, b) && near(q, a)));
}

function setup(gridType: 'square' | 'hex' = 'square', options?: MovementTrackerOptions) {
  const registry = new ElementRegistry();
  registerVttElementTypes(registry);
  const vp = new Viewport(document.createElement('div'), {
    elementRegistry: registry,
    tools: [new SelectTool()],
  });
  new GridController({
    store: vp.store,
    recorder: vp.historyRecorder,
    requestRender: () => vp.requestRender(),
    getActiveLayerId: () => vp.layerManager.activeLayerId,
    toolContext: vp.toolContext,
    defaultGridSize: 40,
    elementRegistry: registry,
    constraintService: vp.constraintProxy,
  }).add({ gridType, cellSize: 40 });
  vp.setSnapToGrid(true);
  vp.setTool('select');
  const tracker = new MovementTracker(vp, options);
  cleanups.push(() => {
    tracker.dispose();
    vp.destroy();
  });

  const select = vp.toolManager.getTool('select');
  if (!(select instanceof SelectTool)) throw new Error('select tool missing');

  const token = (x: number, y: number, locked = false): string => {
    const shape = createShape({
      position: { x, y },
      size: { w: 40, h: 40 },
      layerId: vp.layerManager.activeLayerId,
      locked,
    });
    vp.store.add(shape);
    return shape.id;
  };

  // Mirrors InputHandler: one history transaction from pointerdown to pointerup.
  const gesture = (
    points: readonly [number, number][],
    pointerType: PointerState['pointerType'] = 'mouse',
  ): void => {
    const [first, ...moves] = points;
    if (first === undefined) throw new Error('empty gesture');
    const pt = (x: number, y: number): PointerState => ({
      x,
      y,
      pressure: 0.5,
      pointerType,
      shiftKey: false,
    });
    const ctx = vp.toolContext;
    vp.historyRecorder.begin();
    vp.toolManager.handlePointerDown(pt(...first), ctx);
    for (const p of moves) vp.toolManager.handlePointerMove(pt(...p), ctx);
    vp.toolManager.handlePointerUp(pt(...(moves.at(-1) ?? first)), ctx);
    vp.historyRecorder.commit();
  };
  const click = (x: number, y: number, pointerType: PointerState['pointerType'] = 'mouse') =>
    gesture([[x, y]], pointerType);

  const key = (key: string): boolean =>
    vp.toolManager.activeTool?.onKeyDown?.(new KeyboardEvent('keydown', { key }), vp.toolContext) ??
    false;

  const toolName = () => vp.toolManager.activeTool?.name;
  const record = (id: string) => vp.store.getById(`vtt-movement:${id}`);
  const position = (id: string) => vp.store.getById(id)?.position;
  const track = (id: string) => tracker.track(id, { epoch: 'e1', bands: [], visibility: 'all' });
  const ends: MovementPlacementResult[] = [];
  tracker.onPlacementEnd((result) => ends.push(result));

  return {
    vp,
    tracker,
    select,
    token,
    gesture,
    click,
    key,
    toolName,
    record,
    position,
    track,
    ends,
  };
}

describe('MovementTracker placement', () => {
  it('in-range click moves the element, keeps feet, and starts a new trail run', () => {
    const { tracker, token, gesture, click, toolName, record, position, track, ends } = setup();
    const a = token(0, 0);
    track(a);
    gesture([
      [25, 25],
      [145, 25],
    ]);

    expect(tracker.startPlacement(a, TELEPORT)).toBe(true);
    expect(toolName()).toBe('vtt-place');
    click(285, 105);

    expect(position(a)).toEqual({ x: 280, y: 80 });
    expect(tracker.getMovement(a)?.feet).toBe(15);
    expect(record(a)).toMatchObject({
      data: {
        feet: 15,
        diagonals: 0,
        trail: [
          [
            { x: 20, y: 20 },
            { x: 140, y: 20 },
          ],
          [{ x: 300, y: 100 }],
        ],
      },
    });
    expect(toolName()).toBe('select');
    expect(ends).toEqual([
      {
        elementId: a,
        kind: TELEPORT,
        placed: true,
        travel: { from: { x: 140, y: 20 }, to: { x: 300, y: 100 } },
      },
    ]);
  });

  it('untracked placement reports travel from the original center to the snapped center', () => {
    const { tracker, token, click, ends } = setup();
    const a = token(0, 0);
    tracker.startPlacement(a, TELEPORT);

    click(105, 25);

    expect(ends[0]?.travel).toEqual({ from: { x: 20, y: 20 }, to: { x: 100, y: 20 } });
  });

  it('travel ends at the hex-constrained centre on a hex grid', () => {
    const { tracker, token, click, ends } = setup('hex');
    const a = token(0, 0);
    tracker.startPlacement(a, TELEPORT);

    click(75, 5);

    // A pointy hex of radius 40 is 40√3 wide, so the next centre along row 0 is (40√3, 0).
    const to = ends[0]?.travel?.to;
    expect(to?.x).toBeCloseTo(40 * Math.sqrt(3));
    expect(to?.y).toBeCloseTo(0);
  });

  it('travel starts from where the token is at acceptance, not at startPlacement', () => {
    const { vp, tracker, token, click, ends } = setup();
    const a = token(0, 0);
    tracker.startPlacement(a, TELEPORT);
    vp.store.update(a, { position: { x: 40, y: 0 } });

    click(105, 25);

    expect(ends[0]?.travel?.from).toEqual({ x: 60, y: 20 });
  });

  it('travel points are copies that do not alias the store', () => {
    const { tracker, token, click, record, position, track, ends } = setup();
    const a = token(0, 0);
    track(a);
    tracker.startPlacement(a, TELEPORT);
    click(105, 25);
    const travel = ends[0]?.travel;
    if (!travel) throw new Error('no travel');

    Object.assign(travel.from, { x: 999 });
    Object.assign(travel.to, { x: 999 });

    expect(position(a)).toEqual({ x: 80, y: 0 });
    expect(record(a)).toMatchObject({ data: { trail: [[{ x: 100, y: 20 }]] } });
  });

  it('out-of-range click does nothing and the tool stays active', () => {
    const { vp, tracker, token, click, toolName, position, track, ends } = setup();
    const a = token(0, 0);
    track(a);
    tracker.startPlacement(a, TELEPORT);
    const before = vp.store.getAll();

    click(305, 25);

    expect(position(a)).toEqual({ x: 0, y: 0 });
    expect(vp.store.getAll()).toEqual(before);
    expect(toolName()).toBe('vtt-place');
    expect(ends).toEqual([]);
  });

  it('counts:true adds the straight grid distance', () => {
    const { tracker, token, click, record, track } = setup();
    const a = token(0, 0);
    track(a);
    tracker.startPlacement(a, WALK);

    click(185, 105);

    expect(tracker.getMovement(a)?.feet).toBe(20);
    expect(record(a)).toMatchObject({
      data: {
        trail: [
          [
            { x: 20, y: 20 },
            { x: 180, y: 100 },
          ],
        ],
      },
    });
  });

  it('Escape restores the previous tool and selection without a store change', () => {
    const { vp, tracker, select, token, key, toolName, track, ends } = setup();
    const a = token(0, 0);
    track(a);
    select.setSelection([a]);
    const before = vp.store.getAll();
    tracker.startPlacement(a, TELEPORT);

    expect(key('Escape')).toBe(true);

    expect(toolName()).toBe('select');
    expect(select.selectedIds).toEqual([a]);
    expect(vp.store.getAll()).toEqual(before);
    expect(ends).toEqual([{ elementId: a, kind: TELEPORT, placed: false }]);
  });

  it('cancelPlacement ends the placement like Escape', () => {
    const { tracker, token, toolName, ends } = setup();
    const a = token(0, 0);
    tracker.startPlacement(a, TELEPORT);

    tracker.cancelPlacement();

    expect(toolName()).toBe('select');
    expect(ends).toEqual([{ elementId: a, kind: TELEPORT, placed: false }]);
  });

  it('a placement restores the selection that was active before it', () => {
    const { tracker, select, token, click } = setup();
    const a = token(0, 0);
    select.setSelection([a]);
    tracker.startPlacement(a, TELEPORT);

    click(105, 25);

    expect(select.selectedIds).toEqual([a]);
  });

  it('one undo reverts the placement and its record', () => {
    const { vp, tracker, token, gesture, click, position, track } = setup();
    const a = token(0, 0);
    track(a);
    gesture([
      [25, 25],
      [145, 25],
    ]);
    tracker.startPlacement(a, WALK);
    click(145, 105);
    expect(tracker.getMovement(a)?.feet).toBe(25);

    vp.undo();

    expect(position(a)).toEqual({ x: 120, y: 0 });
    expect(tracker.getMovement(a)?.feet).toBe(15);
  });

  it('untracked element placement moves it without creating a record', () => {
    const { tracker, token, click, record, position } = setup();
    const a = token(0, 0);
    tracker.startPlacement(a, TELEPORT);

    click(105, 25);

    expect(position(a)).toEqual({ x: 80, y: 0 });
    expect(record(a)).toBeUndefined();
  });

  it('touch tap places', () => {
    const { tracker, token, click, position, track } = setup();
    const a = token(0, 0);
    track(a);
    tracker.startPlacement(a, TELEPORT);

    click(105, 25, 'touch');

    expect(position(a)).toEqual({ x: 80, y: 0 });
    expect(tracker.getMovement(a)?.feet).toBe(0);
  });

  it('refuses a missing or locked element', () => {
    const { tracker, token, toolName } = setup();

    expect(tracker.startPlacement('missing', TELEPORT)).toBe(false);
    expect(tracker.startPlacement(token(0, 0, true), TELEPORT)).toBe(false);
    expect(toolName()).toBe('select');
  });

  it('refuses an element without a size', () => {
    const { vp, tracker, toolName } = setup();
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 80, y: 0 },
      layerId: vp.layerManager.activeLayerId,
    });
    vp.store.add(arrow);

    expect(tracker.startPlacement(arrow.id, TELEPORT)).toBe(false);
    expect(toolName()).toBe('select');
  });

  it('a teleport drags the bound arrow end along and one undo restores token, arrow and record', () => {
    const { vp, tracker, token, click, record, position, track } = setup();
    const a = token(0, 0);
    track(a);
    const arrow = createArrow({
      from: { x: 20, y: 20 },
      to: { x: 300, y: 300 },
      fromBinding: { elementId: a },
      layerId: vp.layerManager.activeLayerId,
    });
    vp.store.add(arrow);
    tracker.startPlacement(a, TELEPORT);

    click(105, 25);

    expect(position(a)).toEqual({ x: 80, y: 0 });
    expect(vp.store.getById(arrow.id)).toMatchObject({ from: { x: 100, y: 20 } });
    expect(record(a)).toBeDefined();

    vp.undo();

    expect(position(a)).toEqual({ x: 0, y: 0 });
    expect(vp.store.getById(arrow.id)).toMatchObject({ from: { x: 20, y: 20 } });
    expect(record(a)).toBeUndefined();
  });

  it('a teleported frame carries its child by the same delta and one undo restores both', () => {
    const { vp, tracker, position, click, ends } = setup();
    const layerId = vp.layerManager.activeLayerId;
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 80, h: 80 }, layerId });
    vp.store.add(frame);
    const child = createShape({
      position: { x: 20, y: 20 },
      size: { w: 40, h: 40 },
      layerId,
      parentId: frame.id,
    });
    vp.store.add(child);
    tracker.startPlacement(frame.id, TELEPORT);

    click(125, 45);

    expect(position(frame.id)).toEqual({ x: 80, y: 0 });
    expect(position(child.id)).toEqual({ x: 100, y: 20 });
    expect(ends[0]?.travel).toEqual({ from: { x: 40, y: 40 }, to: { x: 120, y: 40 } });

    vp.undo();

    expect(position(frame.id)).toEqual({ x: 0, y: 0 });
    expect(position(child.id)).toEqual({ x: 20, y: 20 });
  });

  it('refuses a token on a locked layer', () => {
    const { vp, tracker, token, toolName } = setup();
    const a = token(0, 0);
    const layerId = vp.layerManager.activeLayerId;
    vp.layerManager.createLayer();
    vp.layerManager.setLayerLocked(layerId, true);

    expect(tracker.startPlacement(a, TELEPORT)).toBe(false);
    expect(toolName()).toBe('select');
  });

  it('a layer locked mid-placement leaves the token and ends the placement unplaced', () => {
    const { vp, tracker, token, click, position, ends } = setup();
    const a = token(0, 0);
    tracker.startPlacement(a, TELEPORT);
    const layerId = vp.layerManager.activeLayerId;
    vp.layerManager.createLayer();
    vp.layerManager.setLayerLocked(layerId, true);

    click(105, 25);

    expect(position(a)).toEqual({ x: 0, y: 0 });
    expect(ends).toEqual([{ elementId: a, kind: TELEPORT, placed: false }]);
  });

  it('with smart guides on, centers on the grid point nearest the pointer', () => {
    const { vp, tracker, token, click, position } = setup();
    const a = token(0, 0);
    vp.setSmartGuides(true);
    tracker.startPlacement(a, TELEPORT);

    click(105, 25);

    expect(position(a)).toEqual({ x: 100, y: 20 });
  });

  it('centers a sized extension on the grid point nearest the pointer', () => {
    const { vp, tracker, click, position } = setup();
    vp.store.add({
      id: 'box',
      type: 'extension',
      extensionType: 'test:box',
      position: { x: 0, y: 0 },
      index: '',
      version: 1,
      locked: false,
      layerId: vp.layerManager.activeLayerId,
      data: {},
      size: { w: 40, h: 40 },
    });
    expect(tracker.startPlacement('box', TELEPORT)).toBe(true);

    click(105, 25);

    expect(position('box')).toEqual({ x: 100, y: 20 });
  });

  it.each(['placed', 'cancelled'] as const)('with no previous tool, %s ends on select', (end) => {
    const vp = new Viewport(document.createElement('div'));
    const tracker = new MovementTracker(vp);
    cleanups.push(() => {
      tracker.dispose();
      vp.destroy();
    });
    vp.toolManager.register(new SelectTool());
    const shape = createShape({
      position: { x: 0, y: 0 },
      size: { w: 40, h: 40 },
      layerId: vp.layerManager.activeLayerId,
    });
    vp.store.add(shape);
    expect(vp.toolManager.activeTool).toBeNull();

    tracker.startPlacement(shape.id, TELEPORT);
    if (end === 'placed') {
      const up: PointerState = {
        x: 105,
        y: 25,
        pressure: 0.5,
        pointerType: 'mouse',
        shiftKey: false,
      };
      vp.toolManager.handlePointerUp(up, vp.toolContext);
    } else {
      tracker.cancelPlacement();
    }

    expect(vp.toolManager.activeTool?.name).toBe('select');
  });

  it('draws a 2 CSS px range outline and the hint near the pointer', () => {
    const { vp, tracker, token } = setup();
    const a = token(0, 0);
    tracker.startPlacement(a, TELEPORT);
    vp.toolManager.activeTool?.onHover?.(
      { x: 105, y: 65, pressure: 0, pointerType: 'mouse', shiftKey: false },
      vp.toolContext,
    );
    const { ctx, calls } = recordingCtx();

    vp.toolManager.activeTool?.renderOverlay?.(ctx);

    expect(calls.some((call) => call[0] === 'lineTo')).toBe(true);
    expect(calls.some((call) => call[0] === 'arc')).toBe(false);
    expect(calls).toContainEqual(['lineWidth', 2]);
    expect(calls).toContainEqual(['fillText', 'Click where to appear', 105, expect.any(Number)]);
  });

  it('hex range outlines the radius-6 hex region instead of a circle', () => {
    const { vp, tracker, token } = setup('hex');
    tracker.startPlacement(token(-20, -20), TELEPORT);
    const { ctx, calls } = recordingCtx();

    vp.toolManager.activeTool?.renderOverlay?.(ctx);

    const edges = edgesOf(calls);
    const right = 6.5 * Math.sqrt(3) * 40;
    expect(calls.some((call) => call[0] === 'arc')).toBe(false);
    expect(edges).toHaveLength(78);
    expect(hasEdge(edges, { x: right, y: -20 }, { x: right, y: 20 })).toBe(true);
    expect(edges.every(([p, q]) => p.x <= right + 1e-6 && q.x <= right + 1e-6)).toBe(true);
  });

  it('square chebyshev range outlines the 13 by 13 cell square', () => {
    const { vp, tracker, token } = setup();
    tracker.startPlacement(token(0, 0), TELEPORT);
    const { ctx, calls } = recordingCtx();

    vp.toolManager.activeTool?.renderOverlay?.(ctx);

    const edges = edgesOf(calls);
    const half = 6.5 * 40;
    const onBoundary = (p: Point) =>
      Math.abs(Math.abs(p.x - 20) - half) < 1e-6 || Math.abs(Math.abs(p.y - 20) - half) < 1e-6;
    expect(edges).toHaveLength(52);
    expect(edges.every(([p, q]) => onBoundary(p) && onBoundary(q))).toBe(true);
  });

  it('square manhattan range outlines a diamond of cells', () => {
    const { vp, tracker, token } = setup('square', { diagonalRule: 'manhattan' });
    tracker.startPlacement(token(0, 0), TELEPORT);
    const { ctx, calls } = recordingCtx();

    vp.toolManager.activeTool?.renderOverlay?.(ctx);

    const edges = edgesOf(calls);
    const within = (p: Point) => Math.abs(p.x - 20) + Math.abs(p.y - 20) <= 7 * 40 + 1e-6;
    expect(edges.every(([p, q]) => within(p) && within(q))).toBe(true);
    const x = 20 + 6.5 * 40;
    expect(hasEdge(edges, { x, y: 0 }, { x, y: 40 })).toBe(true);
    // The diamond |i| + |j| <= 6 has 8 * 6 + 4 boundary edges.
    expect(edges).toHaveLength(52);
  });

  it('turning smart guides on mid-placement re-outlines around grid intersections', () => {
    const { vp, tracker, token } = setup();
    tracker.startPlacement(token(0, 0), TELEPORT);
    const render = () => {
      const { ctx, calls } = recordingCtx();
      vp.toolManager.activeTool?.renderOverlay?.(ctx);
      return edgesOf(calls).flatMap(([p, q]) => [p.x, q.x]);
    };
    // Cell centres sit at 20 + 40k, so cell sides lie on multiples of 40.
    expect(render().every((x) => x % 40 === 0)).toBe(true);

    vp.setSmartGuides(true);

    // Smart guides snap centres to intersections (multiples of 40), so sides move to 20 + 40k.
    const xs = render();
    expect(xs.length).toBeGreaterThan(0);
    expect(xs.every((x) => (((x - 20) % 40) + 40) % 40 === 0)).toBe(true);
  });

  it('beyond 30 cells the range falls back to a circle', () => {
    const { vp, tracker, token } = setup('hex');
    tracker.startPlacement(token(-20, -20), { ...TELEPORT, maxFeet: 31 * 5 });
    const { ctx, calls } = recordingCtx();

    vp.toolManager.activeTool?.renderOverlay?.(ctx);

    expect(calls.filter((call) => call[0] === 'arc')).toEqual([
      ['arc', 0, 0, 31 * Math.sqrt(3) * 40, 0, Math.PI * 2],
    ]);
  });

  it('gridless range is a circle of 6 fallback cells', () => {
    const { vp, tracker, token } = setup();
    vp.setSnapToGrid(false);
    tracker.startPlacement(token(0, 0), TELEPORT);
    const { ctx, calls } = recordingCtx();

    vp.toolManager.activeTool?.renderOverlay?.(ctx);

    // 6 cells of the 24-unit gridless fallback cell.
    expect(calls.filter((call) => call[0] === 'arc')).toEqual([
      ['arc', 20, 20, 144, 0, Math.PI * 2],
    ]);
  });

  it('a kind without maxFeet draws no range', () => {
    const { vp, tracker, token } = setup('hex');
    tracker.startPlacement(token(-20, -20), { id: 'blink', counts: false });
    const { ctx, calls } = recordingCtx();

    vp.toolManager.activeTool?.renderOverlay?.(ctx);

    expect(calls.some((call) => call[0] === 'arc')).toBe(false);
    expect(calls.some((call) => call[0] === 'lineTo')).toBe(false);
  });

  it('hex placement accepts the hex 6 steps along a row, inside the outline', () => {
    const { vp, tracker, token, click, position, ends } = setup('hex');
    // Centre (0, 0) is a hex centre; neighbours along the row are 40√3 apart.
    const a = token(-20, -20);
    tracker.startPlacement(a, TELEPORT);
    const { ctx, calls } = recordingCtx();
    vp.toolManager.activeTool?.renderOverlay?.(ctx);
    const maxX = Math.max(...edgesOf(calls).flatMap(([p, q]) => [p.x, q.x]));
    const x = 6 * Math.sqrt(3) * 40;

    expect(x).toBeLessThan(maxX);
    click(x, 0);

    expect(position(a)?.x).toBeCloseTo(x - 20);
    expect(position(a)?.y).toBeCloseTo(-20);
    expect(ends[0]?.placed).toBe(true);
  });

  it('hex placement refuses the hex 7 steps along a row, beyond the outline', () => {
    const { vp, tracker, token, click, position, toolName, ends } = setup('hex');
    const a = token(-20, -20);
    tracker.startPlacement(a, TELEPORT);
    const { ctx, calls } = recordingCtx();
    vp.toolManager.activeTool?.renderOverlay?.(ctx);
    const x = 7 * Math.sqrt(3) * 40;

    expect(edgesOf(calls).every(([p, q]) => x > p.x && x > q.x)).toBe(true);
    click(x, 0);

    expect(position(a)).toEqual({ x: -20, y: -20 });
    expect(toolName()).toBe('vtt-place');
    expect(ends).toEqual([]);
  });

  // Axial (q, r) around (0, 0): axes and between-axes, alternating 6 and 7 steps.
  it.each([
    [6, 0],
    [0, 7],
    [-6, 6],
    [-7, 0],
    [0, -6],
    [7, -7],
    [3, 3],
    [-3, 7],
    [-6, 3],
    [-4, -3],
    [3, -6],
    [7, -4],
  ])('hex placement at axial (%i, %i) is accepted iff within 6 steps', (q, r) => {
    const { tracker, token, click, ends } = setup('hex');
    tracker.startPlacement(token(-20, -20), TELEPORT);

    click(Math.sqrt(3) * 40 * (q + r / 2), 1.5 * 40 * r);

    const inside = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) <= 6;
    expect(ends.length === 1 && ends[0]?.placed === true).toBe(inside);
  });
});
