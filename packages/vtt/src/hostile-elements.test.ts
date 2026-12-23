import { describe, expect, it, vi } from 'vitest';
import {
  CANVAS_STATE_VERSION,
  ElementRegistry,
  ElementStore,
  exportSvg,
  readSceneFile,
} from '@fieldnotes/core';
import { SyncClient, createCurrentCapabilities } from '@fieldnotes/sync';
import type { SyncTransport } from '@fieldnotes/sync';
import type { GridElement } from './elements/types';
import { registerVttElementTypes } from './register';

const LAYER = 'default-layer';

type Grid = Pick<GridElement, 'gridType' | 'hexOrientation'>;

function hostileElements(grid: Grid): Record<string, unknown>[] {
  const base = { version: 1, layerId: LAYER, position: { x: 0, y: 0 } };
  return [
    {
      ...base,
      id: 'grid',
      type: 'extension',
      extensionType: 'vtt:grid',
      index: 'a0',
      locked: true,
      data: {
        ...grid,
        cellSize: 1e-300,
        strokeColor: '#cccccc',
        strokeWidth: 1,
        opacity: 0.5,
      },
    },
    {
      ...base,
      id: 'template',
      type: 'extension',
      extensionType: 'vtt:template',
      index: 'a1',
      locked: false,
      data: {
        templateShape: 'circle',
        radius: 1e308,
        angle: 0,
        fillColor: 'rgba(255, 87, 34, 0.2)',
        strokeColor: '#FF5722',
        strokeWidth: 2,
        opacity: 0.6,
      },
    },
    {
      ...base,
      id: 'box',
      type: 'shape',
      position: { x: 500, y: 500 },
      index: 'a2',
      locked: false,
      shape: 'rectangle',
      size: { w: 100, h: 100 },
      strokeColor: '#000000',
      strokeWidth: 2,
      fillColor: 'none',
    },
  ];
}

function vttRegistry(): ElementRegistry {
  const registry = new ElementRegistry();
  registerVttElementTypes(registry);
  return registry;
}

async function loadFile(grid: Grid): Promise<ElementStore> {
  const registry = vttRegistry();
  const json = JSON.stringify({
    version: CANVAS_STATE_VERSION,
    camera: { position: { x: 0, y: 0 }, zoom: 1 },
    layers: [{ id: LAYER, name: 'Layer 1', visible: true, locked: false, order: 0, opacity: 1 }],
    elements: hostileElements(grid),
  });
  // A board file goes through parseState with the given registry.
  const state = await readSceneFile(new Blob([json], { type: 'application/json' }), registry);
  if (!state) throw new Error('the file was refused');
  const store = new ElementStore(registry);
  store.loadSnapshot(state.elements);
  return store;
}

async function loadSnapshot(grid: Grid): Promise<ElementStore> {
  const registry = vttRegistry();
  const store = new ElementStore(registry);
  let receive: (message: string) => void = () => undefined;
  let requested = false;
  const transport: SyncTransport = {
    send(message) {
      const { op } = JSON.parse(message) as { op: { kind: string } };
      if (op.kind === 'capabilities') {
        receive(
          JSON.stringify({
            from: 'peer',
            op: { kind: 'capabilities', capabilities: createCurrentCapabilities([]) },
          }),
        );
      }
      if (op.kind === 'request-snapshot') requested = true;
    },
    onMessage(handler) {
      receive = handler;
      return () => undefined;
    },
    close: vi.fn(),
  };
  const client = new SyncClient({ store, transport, clientId: 'a', flushIntervalMs: 0 });
  client.start();
  await vi.waitFor(() => expect(requested).toBe(true));
  receive(
    JSON.stringify({
      from: 'hub',
      op: { kind: 'snapshot', to: 'a', elements: hostileElements(grid) },
    }),
  );
  client.stop();
  return store;
}

function canvasStub(): CanvasRenderingContext2D {
  const noop = (): void => undefined;
  return {
    ...Object.fromEntries(
      [
        'save',
        'restore',
        'beginPath',
        'moveTo',
        'lineTo',
        'closePath',
        'fill',
        'stroke',
        'fillRect',
        'strokeRect',
        'setLineDash',
        'roundRect',
        'fillText',
        'drawImage',
      ].map((name) => [name, noop]),
    ),
    arc: (_x: number, _y: number, r: number): void => {
      if (r < 0) throw new RangeError('negative radius');
    },
    measureText: () => ({ width: 30 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
}

describe.each([
  ['a saved file', loadFile],
  ['a remote snapshot', loadSnapshot],
] as const)('%s with a 1e-300 cell grid and a 1e308 radius template', (_source, load) => {
  it.each([
    ['square', 'pointy'],
    ['hex', 'pointy'],
    ['hex', 'flat'],
  ] as const)('loads, renders and exports on a %s grid (%s)', async (gridType, hexOrientation) => {
    const store = await load({ gridType, hexOrientation });

    expect(store.getAll().map((el) => el.id)).toEqual(['grid', 'template', 'box']);
    expect(store.queryRect({ x: 450, y: 450, w: 200, h: 200 }).map((el) => el.id)).toContain('box');

    const all = store.getAll();
    for (const el of all) {
      if (el.type !== 'extension') continue;
      const adapter = store.elementRegistry.getAdapter(el.extensionType);
      if (!adapter?.render || !adapter.emitSvg) throw new Error(`no drawing for ${el.id}`);
      adapter.render(canvasStub(), el, all);
      adapter.render(canvasStub(), el, all, { minX: 0, minY: 0, maxX: 1920, maxY: 1080 });
      expect(adapter.emitSvg(el, all, { x: 0, y: 0, w: 1920, h: 1080 })).toMatch(/^<(path|circle)/);
    }
    const elementRegistry = store.elementRegistry;
    const withoutTemplate = await exportSvg(store, {
      elementRegistry,
      filter: (el) => el.id !== 'template',
    });
    expect(withoutTemplate).toContain('<svg');
    // The clamped 2e9 template is still past core's export size limit, which refuses it.
    await expect(exportSvg(store, { elementRegistry })).rejects.toThrow(/exceed the maximum/);
  });
});
