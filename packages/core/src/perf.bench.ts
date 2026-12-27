import { test } from 'vitest';
import { ElementStore } from './elements/element-store';
import { LayerManager } from './layers/layer-manager';
import { RenderLoop } from './canvas/render-loop';
import { MarginViewport } from './canvas/margin-viewport';
import { LayerCache } from './canvas/layer-cache';
import type { RenderLoopDeps } from './canvas/render-loop';
import { createStroke, createNote, createArrow, createShape } from './elements/element-factory';
import { getElementBounds, boundsIntersect } from './elements/element-bounds';
import type { Bounds } from './core/types';
import {
  getElbowRoute,
  setElbowVisibleLayers,
  takeAffectedElbowLayers,
} from './elements/elbow-cache';
import type { CanvasElement } from './elements/types';

function randomPoint(range: number) {
  return { x: Math.random() * range - range / 2, y: Math.random() * range - range / 2 };
}

function randomStrokePoints(count: number, _origin: { x: number; y: number }) {
  const points = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < count; i++) {
    x += Math.random() * 10 - 5;
    y += Math.random() * 10 - 5;
    points.push({ x, y, pressure: 0.5 });
  }
  return points;
}

function populateStore(store: ElementStore, count: number, layerIds: readonly string[] = []) {
  const range = 5000;
  for (let i = 0; i < count; i++) {
    const kind = i % 4;
    const pos = randomPoint(range);
    const layerId = layerIds[i % Math.max(1, layerIds.length)];
    if (kind === 0) {
      store.add(createNote({ position: pos, size: { w: 200, h: 100 }, layerId }));
    } else if (kind === 1) {
      const origin = randomPoint(range);
      store.add(
        createStroke({ points: randomStrokePoints(30, origin), position: origin, layerId }),
      );
    } else if (kind === 2) {
      store.add(createArrow({ from: randomPoint(range), to: randomPoint(range), layerId }));
    } else {
      store.add(
        createShape({ position: pos, size: { w: 80, h: 60 }, shape: 'rectangle', layerId }),
      );
    }
  }
}

const noop = (): void => undefined;

function stubCtx(): CanvasRenderingContext2D {
  return {
    save: noop,
    restore: noop,
    scale: noop,
    translate: noop,
    clearRect: noop,
    drawImage: noop,
    setTransform: noop,
  } as unknown as CanvasRenderingContext2D;
}

function createFrameLoop(elementCount: number, { dom = true } = {}): RenderLoop {
  const store = new ElementStore();
  const layerManager = new LayerManager(store);
  const layerIds = [
    layerManager.activeLayerId,
    layerManager.createLayer().id,
    layerManager.createLayer().id,
    layerManager.createLayer().id,
  ];
  populateStore(store, elementCount, layerIds);

  const ctx = stubCtx();
  const canvasEl = document.createElement('canvas');
  canvasEl.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext'];
  const marginViewport = new MarginViewport(256);
  marginViewport.setViewport(800, 600, 1);
  const offCanvas = document.createElement('canvas');

  const deps: RenderLoopDeps = {
    canvasEl,
    camera: { position: { x: 0, y: 0 }, zoom: 1 } as unknown as RenderLoopDeps['camera'],
    background: { render: noop } as unknown as RenderLoopDeps['background'],
    store,
    renderer: {
      setCanvasSize: noop,
      isDomElement: (el: { type: string }) => dom && el.type === 'note',
      isFullCanvasElement: () => false,
      renderCanvasElement: noop,
    } as unknown as RenderLoopDeps['renderer'],
    toolManager: { activeTool: null } as unknown as RenderLoopDeps['toolManager'],
    layerManager,
    domNodeManager: {
      syncDomNode: noop,
      hideDomNode: noop,
    } as unknown as RenderLoopDeps['domNodeManager'],
    layerCache: {
      isDirty: () => false,
      markDirty: noop,
      markAllDirty: noop,
      retain: noop,
      getCanvas: () => offCanvas,
    } as unknown as RenderLoopDeps['layerCache'],
    marginViewport,
    hybridSurface: {
      beginFrame: noop,
      getContext: () => ctx,
    } as unknown as RenderLoopDeps['hybridSurface'],
  };
  return new RenderLoop(deps);
}

/** 10k strokes on one layer behind a real layer cache, wired to store updates like the viewport. */
function createDragFixture(): {
  loop: RenderLoop;
  drag: () => void;
  ctx: CanvasRenderingContext2D;
} {
  const store = new ElementStore();
  const layerManager = new LayerManager(store);
  const layerId = layerManager.activeLayerId;
  for (let i = 0; i < 10_000; i++) {
    const origin = randomPoint(5000);
    store.add(createStroke({ points: randomStrokePoints(30, origin), position: origin, layerId }));
  }
  const ctx = stubCtx();
  const marginViewport = new MarginViewport(256);
  marginViewport.setViewport(800, 600, 1);
  const loop = new RenderLoop({
    canvasEl: document.createElement('canvas'),
    camera: { position: { x: 0, y: 0 }, zoom: 1 } as unknown as RenderLoopDeps['camera'],
    background: { render: noop } as unknown as RenderLoopDeps['background'],
    store,
    renderer: {
      setCanvasSize: noop,
      isDomElement: () => false,
      isFullCanvasElement: () => false,
      renderCanvasElement: noop,
    } as unknown as RenderLoopDeps['renderer'],
    toolManager: { activeTool: null } as unknown as RenderLoopDeps['toolManager'],
    layerManager,
    domNodeManager: {
      syncDomNode: noop,
      hideDomNode: noop,
    } as unknown as RenderLoopDeps['domNodeManager'],
    layerCache: new LayerCache(marginViewport),
    marginViewport,
    hybridSurface: {
      beginFrame: noop,
      getContext: () => ctx,
    } as unknown as RenderLoopDeps['hybridSurface'],
  });
  store.on('update', ({ previous, current }) => loop.noteElementUpdate(previous, current));
  const dragged = store.getAll()[5_000];
  let x = 0;
  const drag = (): void => {
    if (dragged) store.update(dragged.id, { position: { x: x++, y: 0 } });
  };
  drag();
  drag();
  return { loop, drag, ctx };
}

test('ElementStore spatial queries', async ({ bench }) => {
  const store = new ElementStore();
  populateStore(store, 500);

  const viewportRect: Bounds = { x: -400, y: -300, w: 800, h: 600 };
  const point = { x: 0, y: 0 };

  await bench.compare(
    bench('queryRect (viewport-sized)', () => {
      store.queryRect(viewportRect);
    }),
    bench('queryPoint (single point)', () => {
      store.queryPoint(point);
    }),
    bench('getAll (baseline linear)', () => {
      store.getAll();
    }),
  );
});

test('getElementBounds', async ({ bench }) => {
  const note = createNote({ position: { x: 10, y: 20 }, size: { w: 100, h: 50 } });
  const stroke = createStroke({
    points: randomStrokePoints(50, { x: 0, y: 0 }),
    position: { x: 100, y: 100 },
  });
  const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 100 }, bend: 30 });

  await bench.compare(
    bench('bounds for note (sized element)', () => {
      getElementBounds(note);
    }),
    bench('bounds for stroke (cached)', () => {
      getElementBounds(stroke);
    }),
    bench('bounds for arrow (bezier)', () => {
      getElementBounds(arrow);
    }),
  );
});

test('boundsIntersect', async ({ bench }) => {
  const a: Bounds = { x: 0, y: 0, w: 100, h: 100 };
  const bHit: Bounds = { x: 50, y: 50, w: 100, h: 100 };
  const bMiss: Bounds = { x: 500, y: 500, w: 10, h: 10 };

  await bench.compare(
    bench('intersecting', () => {
      boundsIntersect(a, bHit);
    }),
    bench('non-intersecting', () => {
      boundsIntersect(a, bMiss);
    }),
  );
});

test('store mutations with spatial index', async ({ bench }) => {
  await bench.compare(
    bench('add 100 elements', () => {
      const store = new ElementStore();
      for (let i = 0; i < 100; i++) {
        store.add(createNote({ position: randomPoint(5000), size: { w: 200, h: 100 } }));
      }
    }),
    bench('loadSnapshot 500 elements', () => {
      const elements = [];
      for (let i = 0; i < 500; i++) {
        elements.push(createNote({ position: randomPoint(5000), size: { w: 200, h: 100 } }));
      }
      const store = new ElementStore();
      store.loadSnapshot(elements);
    }),
  );
});

test('warmed 10,000-element position update', async ({ bench }) => {
  const store = new ElementStore();
  store.loadSnapshot(
    Array.from({ length: 10_000 }, (_, index) => ({
      ...createNote({ position: { x: index, y: 0 }, size: { w: 10, h: 10 } }),
      id: `note-${index}`,
      index: index.toString().padStart(5, '0'),
    })),
  );
  store.getAll();
  let x = 0;

  await bench('move one element', () => {
    store.update('note-5000', { position: { x: x++, y: 0 } });
  }).run();
});

test('RenderLoop frame', async ({ bench }) => {
  const loop = createFrameLoop(10_000);
  const canvas10k = createFrameLoop(10_000, { dom: false });
  const canvas50k = createFrameLoop(50_000, { dom: false });
  const mixed50k = createFrameLoop(50_000);

  const dragFixture = createDragFixture();
  const getContext = HTMLCanvasElement.prototype.getContext;

  await bench.compare(
    bench('10,000 mixed elements over 4 layers', () => {
      loop.requestRender();
      loop.flush();
    }),
    bench('10,000 canvas elements over 4 layers', () => {
      canvas10k.requestRender();
      canvas10k.flush();
    }),
    bench('50,000 canvas elements over 4 layers', () => {
      canvas50k.requestRender();
      canvas50k.flush();
    }),
    bench('50,000 mixed elements over 4 layers', () => {
      mixed50k.requestRender();
      mixed50k.flush();
    }),
    bench(
      'drag one element in a 10k-element layer (per frame)',
      {
        // Skips tinybench's async-detection call, which would run before beforeAll installs the stub.
        async: false,
        // The cache allocates its own canvases, so every canvas gets the stub context while this runs.
        beforeAll: () => {
          HTMLCanvasElement.prototype.getContext = (() =>
            dragFixture.ctx) as unknown as HTMLCanvasElement['getContext'];
        },
        afterAll: () => {
          HTMLCanvasElement.prototype.getContext = getContext;
        },
      },
      () => {
        dragFixture.drag();
        dragFixture.loop.requestRender();
        dragFixture.loop.flush();
      },
    ),
  );
});

test('note creation', async ({ bench }) => {
  // A counter across iterations keeps every text distinct, so no input repeats.
  let seq = 0;

  await bench('createNote + store.add x100', () => {
    const store = new ElementStore();
    for (let i = 0; i < 100; i++) {
      const text = `<b>Session ${seq++}</b> notes <span style="font-size: 18px;">loot</span><div>next</div>`;
      store.add(createNote({ position: randomPoint(5000), size: { w: 200, h: 100 }, text }));
    }
  }).run();
});

/** n/2 boxes on a grid, with n elbow arrows linking boxes up to three columns and rows apart. */
function elbowBoard(count: number): CanvasElement[] {
  const nodes = count / 2;
  const columns = Math.ceil(Math.sqrt(nodes));
  const at = (i: number) => ({ x: (i % columns) * 200, y: Math.floor(i / columns) * 140 });
  const shapes = Array.from({ length: nodes }, (_, i) =>
    createShape({ position: at(i), size: { w: 120, h: 60 }, shape: 'rectangle' }),
  );
  const center = (i: number) => ({ x: at(i).x + 60, y: at(i).y + 30 });
  const arrows = Array.from({ length: count }, (_, i) => {
    const from = i % nodes;
    const column = from % columns;
    const row = Math.floor(from / columns);
    const dc = 1 + (i % 3);
    const dr = Math.floor(i / 3) % 4;
    const toColumn = column + dc < columns ? column + dc : column - dc;
    const toRow = (row + dr) * columns + toColumn < nodes ? row + dr : row - dr;
    const to = toRow * columns + toColumn;
    return createArrow({
      from: center(from),
      to: center(to),
      routing: 'elbow',
      fromBinding: { elementId: shapes[from]?.id ?? '' },
      toBinding: { elementId: shapes[to]?.id ?? '' },
    });
  });
  return [...shapes, ...arrows];
}

test('elbow arrows', async ({ bench }) => {
  const boards = [500, 1_000].map((count) => {
    const elements = elbowBoard(count);
    const store = new ElementStore();
    for (const element of elements) store.add(element);
    return { count, elements, store, arrows: store.getElementsByType('arrow') };
  });

  await bench.compare(
    ...boards.flatMap(({ count, elements, store, arrows }) => [
      bench(`create ${count}`, () => {
        const created = new ElementStore();
        setElbowVisibleLayers(created, () => true);
        // A viewport's first frame creates the route cache, which every later add then updates.
        takeAffectedElbowLayers(created);
        for (const element of elements) created.add(element);
      }),
      bench(`first routes ${count}`, () => {
        setElbowVisibleLayers(store, () => true);
        for (const arrow of arrows) getElbowRoute(store, arrow);
      }),
    ]),
  );
});
