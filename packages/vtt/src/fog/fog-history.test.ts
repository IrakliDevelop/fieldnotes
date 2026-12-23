import { afterEach, describe, expect, it, vi } from 'vitest';
import { Viewport, createShape } from '@fieldnotes/core';
import type { Command, PointerState } from '@fieldnotes/core';
import type { SyncOp } from '@fieldnotes/sync';
import { createFogPlugin } from './fog-plugin';
import { FogManager } from './fog-manager';
import { FogTool } from './fog-tool';
import { decodeBase64, validateFogState } from './tile-codec';
import type { FogChangeEvent, FogRegion, FogStateV1 } from './types';
import { createFogClientPlugin } from '../sync';

function getBit(bytes: Uint8Array, col: number, row: number): boolean {
  const index = row * 128 + col;
  return (((bytes[index >> 3] ?? 0) >> (7 - (index & 7))) & 1) === 1;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const P: FogRegion = { kind: 'rectangle', from: { x: 10, y: 10 }, to: { x: 20, y: 20 } };
const Q: FogRegion = { kind: 'rectangle', from: { x: 40, y: 10 }, to: { x: 50, y: 20 } };
const OTHER_TILE: FogRegion = {
  kind: 'rectangle',
  from: { x: 140, y: 10 },
  to: { x: 150, y: 20 },
};

function setup(options: { onCommand?: (command: Command) => void; init?: boolean } = {}) {
  const manager = new FogManager({ onCommand: options.onCommand });
  if (options.init !== false) {
    manager.initialize({ bounds: { x: 0, y: 0, w: 256, h: 128 }, cellSize: 1 });
  }
  const vp = new Viewport(document.createElement('div'), {
    tools: [new FogTool(manager, { radius: 4 })],
    plugins: [createFogPlugin({ manager })],
  });
  cleanups.push(() => vp.destroy());
  vp.setTool('fog');

  const pt = (x: number, y: number): PointerState => ({
    x,
    y,
    pressure: 0.5,
    pointerType: 'mouse',
    shiftKey: false,
  });

  // Mirrors InputHandler: one history transaction from pointerdown to pointerup or cancel.
  const brush = (points: readonly [number, number][], end: 'up' | 'cancel' = 'up'): void => {
    const [first, ...moves] = points;
    if (first === undefined) throw new Error('empty gesture');
    const ctx = vp.toolContext;
    vp.historyRecorder.begin();
    vp.toolManager.handlePointerDown(pt(...first), ctx);
    for (const p of moves) vp.toolManager.handlePointerMove(pt(...p), ctx);
    const last = pt(...(moves.at(-1) ?? first));
    if (end === 'up') vp.toolManager.handlePointerUp(last, ctx);
    else vp.toolManager.handlePointerCancel(last, ctx);
    vp.historyRecorder.commit();
  };

  // Another GM's edit arrives as a whole remote state, as the sync controller loads it.
  const gm2 = (edit: (other: FogManager) => void): void => {
    const other = new FogManager();
    other.loadState(manager.getState(), { origin: 'remote' });
    edit(other);
    manager.loadState(other.getState(), { origin: 'remote' });
  };

  const revealed = (x: number, y: number): boolean => {
    const state = manager.getState();
    if (!state) throw new Error('no fog');
    const tx = Math.floor(x / 128);
    const ty = Math.floor(y / 128);
    const tile = state.tiles.find((t) => t.x === tx && t.y === ty);
    if (!tile) return state.definition.base === 'revealed';
    return getBit(decodeBase64(tile.data), x - tx * 128, y - ty * 128);
  };

  return { manager, vp, brush, gm2, revealed };
}

function requireState(manager: FogManager): FogStateV1 {
  const state = manager.getState();
  if (!state) throw new Error('no fog');
  return state;
}

describe('fog edits in the viewport history', () => {
  it('one brush gesture is one undo step that keeps other elements', () => {
    const { vp, brush, revealed } = setup();
    const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } });
    vp.store.add(shape);
    const steps = vp.history.undoCount;

    brush([
      [30, 30],
      [40, 30],
      [50, 30],
      [60, 30],
    ]);

    expect(vp.history.undoCount).toBe(steps + 1);
    expect(revealed(45, 30)).toBe(true);
    vp.undo();
    expect(revealed(45, 30)).toBe(false);
    expect(vp.store.getById(shape.id)).toBeDefined();
    vp.redo();
    expect(revealed(45, 30)).toBe(true);
  });

  it('a cancelled gesture adds no step', () => {
    const { vp, brush, revealed } = setup();
    const steps = vp.history.undoCount;
    brush(
      [
        [30, 30],
        [60, 30],
      ],
      'cancel',
    );
    expect(vp.history.undoCount).toBe(steps);
    expect(revealed(45, 30)).toBe(false);
  });

  it('undo and redo do nothing after another GM replaces the fog', () => {
    const { manager, vp, gm2 } = setup();
    manager.applyRegion(P, 'reveal');
    gm2((other) => other.reset('revealed'));
    const replaced = manager.getState();
    const events: FogChangeEvent[] = [];
    manager.on('change', (event) => events.push(event));

    vp.undo();
    vp.redo();

    expect(manager.getState()).toEqual(replaced);
    expect(events).toEqual([]);
  });

  it('undo steps back through a reset and redo replays it', () => {
    const { manager, vp, revealed } = setup();
    manager.applyRegion(P, 'reveal');
    manager.reset('covered');

    vp.undo();
    expect(revealed(15, 15)).toBe(true);
    vp.undo();
    expect(revealed(15, 15)).toBe(false);
    expect(requireState(manager).tiles).toEqual([]);

    vp.redo();
    vp.redo();
    expect(requireState(manager).definition.base).toBe('covered');
    expect(requireState(manager).tiles).toEqual([]);
  });

  it('undo writes only its own cells into a tile another GM changed', () => {
    const { manager, vp, gm2, revealed } = setup();
    manager.applyRegion(Q, 'reveal');
    manager.applyRegion(P, 'reveal');
    gm2((other) => other.applyRegion(Q, 'conceal'));

    vp.undo();

    expect(revealed(15, 15)).toBe(false);
    expect(revealed(45, 15)).toBe(false);
  });

  it('a cell another GM concealed after a reveal stays concealed through undo and redo', () => {
    const { manager, vp, gm2, revealed } = setup();
    manager.applyRegion(P, 'reveal');
    gm2((other) => other.applyRegion(P, 'conceal'));

    vp.undo();
    expect(revealed(15, 15)).toBe(false);
    vp.redo();
    expect(revealed(15, 15)).toBe(false);
  });

  it('older commands do not reveal a cell another GM concealed later', () => {
    const { manager, vp, gm2, revealed } = setup();
    gm2((other) => other.applyRegion(P, 'reveal'));
    manager.applyRegion(P, 'conceal');
    manager.applyRegion(P, 'reveal');
    gm2((other) => other.applyRegion(P, 'conceal'));

    vp.undo();
    vp.undo();

    expect(revealed(15, 15)).toBe(false);
  });

  it('a reset is not undone over another GM conceal', () => {
    const { manager, vp, gm2, revealed } = setup();
    gm2((other) => other.applyRegion(P, 'reveal'));
    manager.reset('covered');
    manager.applyRegion(P, 'reveal');
    gm2((other) => other.applyRegion(P, 'conceal'));

    vp.undo();
    vp.undo();

    expect(revealed(15, 15)).toBe(false);
  });

  it('a refused reset undo kills the commands before it', () => {
    const { manager, vp, gm2, revealed } = setup();
    manager.applyRegion(P, 'reveal');
    manager.reset('covered');
    gm2((other) => other.applyRegion(Q, 'reveal'));

    vp.undo();
    vp.undo();
    vp.redo();
    vp.redo();

    expect(revealed(15, 15)).toBe(false);
    expect(revealed(45, 15)).toBe(true);
  });

  it('a replayed reveal is clipped to the current bounds', () => {
    const { manager, vp, gm2 } = setup();
    manager.setBounds({ x: 0, y: 0, w: 384, h: 128 });
    manager.applyRegion(
      { kind: 'rectangle', from: { x: 300, y: 10 }, to: { x: 310, y: 20 } },
      'reveal',
    );
    vp.undo();
    vp.undo();
    gm2((other) => other.applyRegion(OTHER_TILE, 'reveal'));

    vp.redo();
    vp.redo();

    const state = requireState(manager);
    expect(state.definition.bounds).toEqual({ x: 0, y: 0, w: 256, h: 128 });
    expect(() => validateFogState(state)).not.toThrow();
    expect(state.tiles.map((t) => t.x)).toEqual([1]);
  });

  it('an identical remote state keeps undo working', () => {
    const { manager, vp, gm2, revealed } = setup();
    manager.applyRegion(P, 'reveal');
    gm2(() => undefined);

    vp.undo();
    expect(revealed(15, 15)).toBe(false);
  });

  it('an edit made after another GM changed the same cells still undoes', () => {
    const { manager, vp, gm2, revealed } = setup();
    manager.applyRegion(Q, 'reveal');
    gm2((other) => other.applyRegion(P, 'reveal'));
    manager.applyRegion(P, 'conceal');

    vp.undo();
    expect(revealed(15, 15)).toBe(true);
  });

  it('setting up fog on a board without fog is not an undo step, and disable is', () => {
    const { manager, vp } = setup({ init: false });
    const steps = vp.history.undoCount;
    manager.initialize({ bounds: { x: 0, y: 0, w: 256, h: 128 }, cellSize: 1 });
    expect(vp.history.undoCount).toBe(steps);

    manager.applyRegion(P, 'reveal');
    const before = requireState(manager);
    manager.disable();
    vp.undo();

    const restored = requireState(manager);
    expect(restored.tiles).toEqual(before.tiles);
    expect(restored.definition.bounds).toEqual(before.definition.bounds);
  });

  it('a host onCommand receives the command instead of the viewport history', () => {
    const commands: Command[] = [];
    const { manager, vp } = setup({ onCommand: (command) => commands.push(command) });
    const steps = vp.history.undoCount;
    manager.applyRegion(P, 'reveal');
    expect(commands).toHaveLength(1);
    expect(vp.history.undoCount).toBe(steps);
  });

  it('undo of a reveal sends a fog patch that conceals it', () => {
    const { manager, vp } = setup();
    const plugin = createFogClientPlugin({ manager });
    const send = vi.fn<(op: SyncOp) => void>();
    plugin.start?.({ clientId: 'dm', send });
    manager.applyRegion(P, 'reveal');
    send.mockClear();

    vp.undo();

    const patches = send.mock.calls.map(([op]) => op).filter((op) => op.kind === 'fog-patch');
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ tiles: [{ x: 0, y: 0 }] });
    const tile = (patches[0] as { tiles: { data?: string }[] }).tiles[0];
    expect(tile?.data).toBeUndefined();
  });

  it('a patch whose tile differs only in encoding leaves an earlier reset undoable', () => {
    const { manager, vp, revealed } = setup();
    manager.applyRegion(Q, 'reveal');
    manager.reset('covered');
    manager.applyRegion(P, 'reveal');
    const tile = requireState(manager).tiles[0];
    if (!tile) throw new Error('no tile');
    // The last base64 group carries two ignored bits: same cells, different string.
    const data = `${tile.data.slice(0, -2)}B=`;
    expect(data).not.toBe(tile.data);
    expect(decodeBase64(data)).toEqual(decodeBase64(tile.data));

    manager.applyPatchDirect({ tiles: [{ x: tile.x, y: tile.y, data }] });
    vp.undo();
    vp.undo();

    expect(revealed(15, 15)).toBe(false);
    expect(revealed(45, 15)).toBe(true);
  });

  it('setBounds with the current bounds adds no step and emits no event', () => {
    const { manager, vp } = setup();
    const steps = vp.history.undoCount;
    const events: FogChangeEvent[] = [];
    manager.on('change', (event) => events.push(event));
    manager.setBounds({ x: 0, y: 0, w: 256, h: 128 });
    expect(vp.history.undoCount).toBe(steps);
    expect(events).toEqual([]);
  });
});
