import { afterEach, describe, expect, it, vi } from 'vitest';
import { ElementStore, createShape } from '@fieldnotes/core';
import type { Command } from '@fieldnotes/core';
import { SyncClient } from '@fieldnotes/sync';
import type { ClientSyncPlugin, SyncTransport } from '@fieldnotes/sync';
import { SyncHub } from '@fieldnotes/sync-server';
import type { ServerSyncPlugin } from '@fieldnotes/sync-server';
import { createFogClientPlugin } from '../sync';
import { createFogServerPlugin } from '../server';
import type { FogAuthorizationContext, FogOp, FogServerPluginOptions } from '../server';
import { FogManager } from './fog-manager';
import { createTileBytes, decodeBase64, encodeBase64, setBit } from './tile-codec';
import type { FogTileRecord } from './fog-sync-types';
import type { FogChangeEvent, FogRegion } from './types';

function getBit(bytes: Uint8Array, col: number, row: number): boolean {
  const index = row * 128 + col;
  return (((bytes[index >> 3] ?? 0) >> (7 - (index & 7))) & 1) === 1;
}

const KIND = 'vtt:fog-conceal';
const BOUNDS = { x: 0, y: 0, w: 256, h: 128 };
const rect = (x: number, y: number): FogRegion => ({
  kind: 'rectangle',
  from: { x, y },
  to: { x: x + 10, y: y + 10 },
});
/** Probe cells sit at the centre of each region; all lie in tile (0, 0). */
const A = rect(10, 10);
const B = rect(40, 10);
const C = rect(70, 10);
const D = rect(100, 10);
const AB: FogRegion = { kind: 'rectangle', from: { x: 10, y: 10 }, to: { x: 50, y: 20 } };
const AC: FogRegion = { kind: 'rectangle', from: { x: 10, y: 10 }, to: { x: 80, y: 20 } };
const at = { A: [15, 15], B: [45, 15], C: [75, 15], D: [105, 15] } as const;

const gmOnly: FogServerPluginOptions['authorize'] = ({ role }) => role === 'gm';

const hubs: SyncHub[] = [];
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.close();
  vi.unstubAllGlobals();
});

class Room {
  readonly hub: SyncHub;
  readonly outbox: { id: string; message: string }[] = [];

  constructor(plugin: ServerSyncPlugin) {
    this.hub = new SyncHub({
      plugins: [plugin],
      authorize: () => true,
      resolvePresenceAudience: () => undefined,
    });
    hubs.push(this.hub);
  }

  async settle(): Promise<void> {
    for (let next = this.outbox.shift(); next; next = this.outbox.shift()) {
      await this.hub.handleMessage(next.id, next.message);
    }
  }

  raw(id: string, op: unknown): void {
    this.outbox.push({ id, message: JSON.stringify({ from: id, op }) });
  }
}

interface PeerOptions {
  role?: string;
  manager?: FogManager;
  plugin?: (manager: FogManager) => ClientSyncPlugin;
  start?: boolean;
}

function peer(room: Room, id: string, options: PeerOptions = {}) {
  const done: Command[] = [];
  const undone: Command[] = [];
  const manager =
    options.manager ??
    new FogManager({
      onCommand: (command) => {
        done.push(command);
        undone.length = 0;
      },
    });
  const handlers = new Set<(message: string) => void>();
  const reconnects = new Set<() => void>();
  const closes = new Set<() => void>();
  const received: string[] = [];
  const sent: string[] = [];
  let up = false;
  const open = (): void => {
    up = true;
    room.hub.addConnection({
      id,
      room: 'R',
      userId: id,
      role: options.role ?? 'gm',
      send: (message) => {
        received.push(message);
        for (const handler of handlers) handler(message);
      },
    });
  };
  const subscribe = <T>(set: Set<T>, value: T) => {
    set.add(value);
    return () => {
      set.delete(value);
    };
  };
  const transport: SyncTransport = {
    send(message) {
      if (!up) return;
      sent.push(message);
      room.outbox.push({ id, message });
    },
    onMessage: (handler) => subscribe(handlers, handler),
    onReconnect: (handler) => subscribe(reconnects, handler),
    onClose: (handler) => subscribe(closes, handler),
    close: () => undefined,
  };
  const plugin = (options.plugin ?? ((m) => createFogClientPlugin({ manager: m })))(manager);
  const elements = new ElementStore();
  const client = new SyncClient({
    store: elements,
    transport,
    clientId: id,
    plugins: [plugin],
    flushIntervalMs: 0,
  });
  const store = new ElementStore();
  open();
  if (options.start !== false) client.start();
  return {
    manager,
    client,
    elements,
    received,
    sent,
    undo() {
      const command = done.pop();
      if (!command) throw new Error('nothing to undo');
      command.undo(store);
      undone.push(command);
    },
    redo() {
      const command = undone.pop();
      if (!command) throw new Error('nothing to redo');
      command.execute(store);
      done.push(command);
    },
    drop() {
      up = false;
      room.hub.removeConnection(id);
      for (let i = room.outbox.length - 1; i >= 0; i--) {
        if (room.outbox[i]?.id === id) room.outbox.splice(i, 1);
      }
      for (const handler of closes) handler();
    },
    reconnect() {
      open();
      for (const handler of reconnects) handler();
    },
    revealed(cell: readonly [number, number]): boolean {
      const state = manager.getState();
      if (!state) throw new Error('no fog');
      const [x, y] = cell;
      const tile = state.tiles.find((t) => t.x === Math.floor(x / 128) && t.y === 0);
      if (!tile) return state.definition.base === 'revealed';
      return getBit(decodeBase64(tile.data), x % 128, y);
    },
  };
}

type Peer = ReturnType<typeof peer>;

async function setup(
  options: {
    server?: FogServerPluginOptions;
    ids?: [string, string];
    fog?: Parameters<FogManager['initialize']>[0];
  } = {},
): Promise<{ room: Room; gm1: Peer; gm2: Peer; player: Peer; generation: string }> {
  const room = new Room(createFogServerPlugin(options.server ?? { authorize: gmOnly }));
  const [id1, id2] = options.ids ?? ['gm1', 'gm2'];
  const gm1 = peer(room, id1);
  const gm2 = peer(room, id2);
  const player = peer(room, 'p1', { role: 'player' });
  await room.settle();
  gm1.manager.initialize({ cellSize: 1, ...(options.fog ?? { bounds: BOUNDS }) });
  await room.settle();
  const generation = gm1.manager.getState()?.definition.generation;
  if (!generation) throw new Error('no fog');
  return { room, gm1, gm2, player, generation };
}

const conceals = (frames: readonly string[]) =>
  frames.filter(
    (f) => (JSON.parse(f) as { op: { extensionKind?: string } }).op.extensionKind === KIND,
  );

function mask(region: [number, number, number, number]): string {
  const bytes = createTileBytes(false);
  const [x0, y0, x1, y1] = region;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) setBit(bytes, x, y, true);
  return encodeBase64(bytes);
}

describe('a redo after another game master hid the same cells', () => {
  it('reveals nothing there for either game master or a player', async () => {
    const { room, gm1, gm2, player } = await setup();
    gm1.manager.applyRegion(A, 'reveal');
    await room.settle();
    gm1.undo();
    await room.settle();

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();
    gm1.redo();
    await room.settle();

    for (const p of [gm1, gm2, player]) expect(p.revealed(at.A)).toBe(false);
  });

  it('keeps cells hidden that both hid, and the undo still reveals the rest of the hide', async () => {
    const { room, gm1, gm2, player } = await setup();
    gm1.manager.applyRegion(AB, 'reveal');
    gm1.manager.applyRegion(AB, 'conceal');
    await room.settle();

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();
    gm1.undo();
    await room.settle();

    for (const p of [gm1, gm2, player]) {
      expect(p.revealed(at.A)).toBe(false);
      expect(p.revealed(at.B)).toBe(true);
    }
  });

  it('keeps a cell hidden after an undone reset when the other hid it again', async () => {
    const { room, gm1, gm2 } = await setup();
    gm1.manager.applyRegion(A, 'reveal');
    gm1.manager.applyRegion(A, 'conceal');
    gm1.manager.reset('covered');
    gm1.undo();
    await room.settle();

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();
    gm1.undo();
    await room.settle();

    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });

  it('counts an undo that changed nothing as a hide', async () => {
    const { room, gm1, gm2 } = await setup();
    gm2.manager.applyRegion(A, 'reveal');
    await room.settle();
    gm1.manager.applyRegion(A, 'conceal');
    await room.settle();

    gm2.undo();
    await room.settle();
    gm1.undo();
    await room.settle();

    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });

  it('re-sends no tile data, so a hide made at the same moment stays', async () => {
    const { room, gm1, gm2, player } = await setup();
    gm1.manager.applyRegion(B, 'reveal');
    await room.settle();
    gm2.sent.length = 0;

    gm2.manager.applyRegion(A, 'conceal');
    gm1.manager.applyRegion(B, 'conceal');
    await room.settle();

    for (const p of [gm1, gm2, player]) expect(p.revealed(at.B)).toBe(false);
    expect(gm2.sent.filter((f) => f.includes('fog-patch'))).toEqual([]);
    expect(conceals(gm2.sent)).toHaveLength(1);
  });

  it('lets a same-moment reveal win, then its undo covers and its redo reveals nothing', async () => {
    // GM 1's id sorts after GM 2's, so GM 1 wins a version tie.
    const { room, gm1, gm2, player } = await setup({ ids: ['gm-b', 'gm-a'] });
    gm1.manager.applyRegion(B, 'reveal');
    await room.settle();

    gm1.manager.applyRegion(A, 'reveal');
    gm2.manager.applyRegion(AB, 'conceal');
    await room.settle();
    for (const p of [gm1, gm2, player]) expect(p.revealed(at.A)).toBe(true);

    gm1.undo();
    await room.settle();
    for (const p of [gm1, gm2, player]) expect(p.revealed(at.A)).toBe(false);
    gm1.redo();
    await room.settle();
    for (const p of [gm1, gm2, player]) expect(p.revealed(at.A)).toBe(false);
  });

  it('fires no change or command event and sends nothing on receipt', async () => {
    const { room, gm1, gm2 } = await setup();
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();
    const events: (FogChangeEvent | Command)[] = [];
    gm1.manager.on('change', (event) => events.push(event));
    gm1.manager.on('command', (command) => events.push(command));
    gm1.sent.length = 0;
    gm1.received.length = 0;

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();

    expect(conceals(gm1.received)).toHaveLength(1);
    expect(events).toEqual([]);
    expect(gm1.sent).toEqual([]);
  });
});

describe('a hide sent while disconnected', () => {
  async function undoneReveal() {
    const context = await setup();
    context.gm1.manager.applyRegion(A, 'reveal');
    context.gm1.undo();
    await context.room.settle();
    return context;
  }

  it('reaches the other game master after a socket drop', async () => {
    const { room, gm1, gm2 } = await undoneReveal();
    gm2.drop();
    gm2.manager.applyRegion(A, 'conceal');
    gm2.reconnect();
    await room.settle();

    gm1.redo();
    await room.settle();

    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });

  it('reaches the other game master after the client was stopped and started', async () => {
    const { room, gm1, gm2 } = await undoneReveal();
    gm2.client.stop();
    gm2.drop();
    gm2.manager.applyRegion(A, 'conceal');
    gm2.reconnect();
    gm2.client.start();
    await room.settle();

    gm1.redo();
    await room.settle();

    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });

  it('reaches the other game master when made before the first start', async () => {
    const { room, gm1 } = await undoneReveal();
    const manager = new FogManager();
    manager.loadState(gm1.manager.getState());
    const late = peer(room, 'gm3', { manager, start: false });
    manager.applyRegion(A, 'conceal');
    late.client.start();
    await room.settle();
    expect(conceals(late.sent)).toHaveLength(1);

    gm1.redo();
    await room.settle();

    for (const p of [gm1, late]) expect(p.revealed(at.A)).toBe(false);
  });

  it('is dropped when the fog generation changed meanwhile', async () => {
    const { room, gm1, gm2 } = await undoneReveal();
    gm2.client.stop();
    gm2.drop();
    gm2.manager.applyRegion(A, 'conceal');
    gm1.manager.reset('covered');
    await room.settle();

    gm2.reconnect();
    gm2.client.start();
    await room.settle();

    expect(gm2.manager.getState()?.definition.generation).toBe(
      gm1.manager.getState()?.definition.generation,
    );
    expect(conceals(gm2.sent)).toEqual([]);
  });
});

describe('a hide made while this game master was away', () => {
  it('stops an old redo once a snapshot shows another editor', async () => {
    const { room, gm1, gm2 } = await setup();
    gm1.manager.applyRegion(C, 'reveal');
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();

    gm1.drop();
    gm2.manager.applyRegion(AC, 'conceal');
    await room.settle();
    gm1.reconnect();
    await room.settle();
    gm1.redo();
    await room.settle();

    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });

  it('stops an old redo when this game master wrote every record last but saw another edit', async () => {
    const { room, gm1, gm2 } = await setup();
    gm2.manager.applyRegion(D, 'reveal');
    await room.settle();
    gm1.manager.applyRegion(D, 'conceal');
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();

    gm1.drop();
    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();
    gm1.reconnect();
    await room.settle();
    gm1.redo();
    await room.settle();

    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });

  it('keeps undo and redo whole across a reconnect when nobody else edited', async () => {
    const { room, gm1, gm2 } = await setup();
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();

    gm1.drop();
    gm1.reconnect();
    await room.settle();
    gm1.redo();
    await room.settle();
    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(true);
    gm1.undo();
    await room.settle();
    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });
});

describe('the relay', () => {
  const hides = (op: FogOp, current: FogAuthorizationContext['current']) =>
    op.kind === 'fog-patch' &&
    op.tiles.some((tile) => {
      const before = current?.tiles.find((t) => t.x === tile.x && t.y === tile.y)?.data;
      if (!before) return false;
      const was = decodeBase64(before);
      const now = tile.data ? decodeBase64(tile.data) : createTileBytes(false);
      return was.some((byte, i) => (byte & ~(now[i] ?? 0)) !== 0);
    });

  it.each<[string, FogServerPluginOptions['authorize']]>([
    ['refuses the member', ({ role, userId }) => role === 'gm' && userId !== 'gm2'],
    [
      'allows the member only reveals',
      ({ role, userId, op, current }) => role === 'gm' && (userId === 'gm1' || !hides(op, current)),
    ],
  ])('drops a hide when authorize %s', async (_, authorize) => {
    const { room, gm1, gm2 } = await setup({ server: { authorize } });
    gm1.manager.applyRegion(A, 'reveal');
    await room.settle();
    gm1.received.length = 0;

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();
    gm1.undo();
    await room.settle();
    gm1.redo();
    await room.settle();

    expect(conceals(gm1.received)).toEqual([]);
    expect(gm1.revealed(at.A)).toBe(true);
  });

  it('drops a hide of covered cells from a member who may only reveal', async () => {
    const authorize: FogServerPluginOptions['authorize'] = ({ role, userId, op, current }) =>
      role === 'gm' && (userId === 'gm1' || !hides(op, current));
    const { room, gm1, gm2 } = await setup({ server: { authorize } });
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();
    gm1.received.length = 0;

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();
    expect(conceals(gm1.received)).toEqual([]);
    gm1.redo();
    await room.settle();
    expect(gm1.revealed(at.A)).toBe(true);

    gm1.manager.reset('covered');
    gm1.undo();
    await room.settle();
    expect(gm1.revealed(at.A)).toBe(true);

    gm1.drop();
    gm1.reconnect();
    await room.settle();
    gm1.undo();
    gm1.redo();
    await room.settle();
    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(true);
  });

  it('passes a hide of covered cells from a game master allowed to hide', async () => {
    const authorize: FogServerPluginOptions['authorize'] = ({ role, op, current }) =>
      role === 'gm' || !hides(op, current);
    const { room, gm1, gm2 } = await setup({ server: { authorize } });
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();
    gm1.received.length = 0;

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();
    gm1.redo();
    await room.settle();

    expect(conceals(gm1.received)).toHaveLength(1);
    for (const p of [gm1, gm2]) expect(p.revealed(at.A)).toBe(false);
  });

  it.each<[string, (generation: string) => unknown]>([
    ['a malformed mask', (g) => ({ generation: g, tiles: [{ x: 0, y: 0, mask: 'AAAA' }] })],
    [
      'more than 64 tiles',
      (g) => ({
        generation: g,
        tiles: Array.from({ length: 65 }, (_, i) => ({ x: i, y: 0, mask: mask([10, 10, 20, 20]) })),
      }),
    ],
    [
      'a duplicate tile',
      (g) => ({
        generation: g,
        tiles: [0, 0].map((x) => ({ x, y: 0, mask: mask([10, 10, 20, 20]) })),
      }),
    ],
    [
      'an unsafe coordinate',
      (g) => ({ generation: g, tiles: [{ x: 2 ** 53, y: 0, mask: mask([10, 10, 20, 20]) }] }),
    ],
    [
      'an extra key',
      (g) => ({ generation: g, tiles: [{ x: 0, y: 0, mask: mask([10, 10, 20, 20]), data: 1 }] }),
    ],
    [
      'another generation',
      () => ({ generation: 'other', tiles: [{ x: 0, y: 0, mask: mask([10, 10, 20, 20]) }] }),
    ],
  ])('ignores %s', async (_, payload) => {
    const { room, gm1, generation } = await setup();
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();
    gm1.received.length = 0;

    room.raw('gm2', { kind: 'extension', extensionKind: KIND, payload: payload(generation) });
    await room.settle();
    gm1.redo();

    expect(conceals(gm1.received)).toEqual([]);
    expect(gm1.revealed(at.A)).toBe(true);
  });

  it('accepts a well-formed hide sent as a raw frame', async () => {
    const { room, gm1, generation } = await setup();
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();

    const payload = { generation, tiles: [{ x: 0, y: 0, mask: mask([10, 10, 21, 21]) }] };
    room.raw('gm2', { kind: 'extension', extensionKind: KIND, payload });
    await room.settle();
    gm1.redo();

    expect(gm1.revealed(at.A)).toBe(false);
  });

  type Region = [number, number, number, number];
  it.each<[string, Parameters<FogManager['initialize']>[0], FogRegion[], [number, Region][]]>([
    ['a tile without a stored record', { bounds: BOUNDS }, [], [[1, [10, 10, 20, 20]]]],
    ['a revealed base', { bounds: BOUNDS, base: 'revealed' }, [A], [[0, [5, 5, 50, 30]]]],
    [
      'an edge tile with padding',
      { bounds: { x: 0, y: 0, w: 200, h: 100 } },
      [rect(170, 80)],
      [[1, [30, 70, 100, 110]]],
    ],
    [
      'several tiles',
      { bounds: BOUNDS },
      [AB, rect(130, 10)],
      [
        [0, [5, 5, 50, 30]],
        [1, [0, 0, 20, 20]],
      ],
    ],
  ])('judges a hide over %s as a patch of the named cells', async (_, fog, revealed, named) => {
    const calls: FogAuthorizationContext[] = [];
    const authorize: FogServerPluginOptions['authorize'] = (context) => {
      calls.push(context);
      return true;
    };
    const { room, gm1, generation } = await setup({ server: { authorize }, fog });
    for (const region of revealed) gm1.manager.applyRegion(region, 'reveal');
    await room.settle();
    calls.length = 0;

    const tiles = named.map(([x, region]) => ({ x, y: 0, mask: mask(region) }));
    room.raw('gm2', { kind: 'extension', extensionKind: KIND, payload: { generation, tiles } });
    await room.settle();

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call?.op.kind !== 'fog-patch' || !call.current) throw new Error('not judged as a patch');
    const base = fog.base ?? 'covered';
    const tile = (records: readonly FogTileRecord[], x: number) => {
      const data = records.find((t) => t.x === x && t.y === 0)?.data;
      const bytes = data ? decodeBase64(data) : null;
      return (col: number, row: number) => (bytes ? getBit(bytes, col, row) : base === 'revealed');
    };
    for (const [x, region] of named) {
      expect(
        call.op.tiles.find((t) => t.x === x && t.y === 0),
        `tile ${x}`,
      ).toBeDefined();
      const was = tile(call.current.tiles, x);
      const now = tile(call.op.tiles, x);
      const [x0, y0, x1, y1] = region;
      // One assertion per tile: a per-cell expect() is too slow under coverage.
      const wrong: string[] = [];
      for (let row = 0; row < Math.min(fog.bounds.h, 128); row++) {
        for (let col = 0; col < Math.min(fog.bounds.w - x * 128, 128); col++) {
          const inside = col >= x0 && col < x1 && row >= y0 && row < y1;
          const [a, b] = [was(col, row), now(col, row)];
          if (inside ? !a || b : a !== b) wrong.push(`${x * 128 + col},${row}: ${a} -> ${b}`);
        }
      }
      expect(wrong, `tile ${x}`).toEqual([]);
    }
  });

  const forGms =
    (view: (op: FogOp) => FogOp | null): FogServerPluginOptions['filterOp'] =>
    (op, viewer) =>
      viewer.role === 'gm' ? view(op) : null;

  it.each<[string, FogServerPluginOptions['filterOp'], boolean]>([
    ['passes ops on', forGms((op) => op), true],
    ['returns an equal copy', forGms((op) => structuredClone(op)), true],
    [
      'throws on tiles',
      (op) => {
        if (op.kind === 'fog-patch') throw new Error('boom');
        return op;
      },
      false,
    ],
    [
      'strips tile data',
      forGms((op) =>
        op.kind === 'fog-patch'
          ? { ...op, tiles: op.tiles.map(({ data: _data, ...tile }) => tile) }
          : op,
      ),
      false,
    ],
  ])('with a filterOp that %s, a player never receives a hide', async (_, filterOp, gmsGet) => {
    const { room, gm1, gm2, player } = await setup({
      server: {
        authorize: gmOnly,
        filterOp,
        filterSnapshot: (s, v) => (v.role === 'gm' ? s : null),
      },
    });
    gm1.received.length = 0;

    gm2.manager.applyRegion(A, 'conceal');
    await room.settle();

    expect(conceals(gm2.sent)).toHaveLength(1);
    expect(conceals(player.received)).toEqual([]);
    expect(conceals(gm1.received)).toHaveLength(gmsGet ? 1 : 0);
  });

  it('without the kind, fog works as before and nothing throws', async () => {
    const reportError = vi.fn();
    vi.stubGlobal('reportError', reportError);
    const relay = { ...createFogServerPlugin({ authorize: gmOnly }) };
    delete relay.registerExtensionKinds;
    const room = new Room(relay);
    const gm1 = peer(room, 'gm1');
    const gm2 = peer(room, 'gm2');
    await room.settle();
    gm1.manager.initialize({ bounds: BOUNDS, cellSize: 1 });
    gm1.manager.applyRegion(B, 'reveal');
    gm1.manager.applyRegion(A, 'reveal');
    gm1.undo();
    await room.settle();

    gm2.manager.applyRegion(AB, 'conceal');
    await room.settle();
    gm1.redo();
    await room.settle();

    expect(gm1.revealed(at.A)).toBe(true);
    expect(gm1.revealed(at.B)).toBe(false);
    expect(gm2.revealed(at.B)).toBe(false);

    gm2.client.stop();
    gm2.drop();
    gm2.manager.applyRegion(C, 'conceal');
    const token = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } });
    gm1.elements.add(token);
    await room.settle();
    gm2.reconnect();
    gm2.client.start();
    await room.settle();

    expect(gm2.elements.getById(token.id)).toBeDefined();

    expect(conceals(gm2.sent)).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('never sends the kind to a peer that does not advertise it', async () => {
    const { room, gm1 } = await setup();
    const legacy = peer(room, 'old', {
      plugin: (manager) => {
        const plugin = { ...createFogClientPlugin({ manager }) };
        delete plugin.registerExtensionKinds;
        return plugin;
      },
    });
    await room.settle();
    gm1.manager.applyRegion(A, 'reveal');
    await room.settle();

    gm1.undo();
    await room.settle();

    expect(conceals(gm1.sent)).toHaveLength(1);
    expect(conceals(legacy.received)).toEqual([]);
    expect(legacy.revealed(at.A)).toBe(false);
  });
});

describe('FogManager.noteConcealed bounds', () => {
  function local(bounds = BOUNDS) {
    const done: Command[] = [];
    const manager = new FogManager({ onCommand: (command) => done.push(command) });
    manager.initialize({ bounds, cellSize: 1 });
    const generation = manager.getState()?.definition.generation ?? '';
    const store = new ElementStore();
    const step = (fn: 'undo' | 'execute', index: number) => done[index]?.[fn](store);
    const revealed = (x: number, y: number) => {
      const tile = manager.getState()?.tiles.find((t) => t.x === Math.floor(x / 128));
      return tile ? getBit(decodeBase64(tile.data), x % 128, y) : false;
    };
    return { manager, generation, step, revealed };
  }
  const full = encodeBase64(createTileBytes(true));

  it('adds no entry for tiles outside the fog bounds', () => {
    const { manager, generation, step, revealed } = local();
    manager.applyRegion(A, 'reveal');
    step('undo', 0);

    const far = Array.from({ length: 300 }, (_, i) => ({ x: 1e9 + i, y: 0, mask: full }));
    manager.noteConcealed(generation, far);
    step('execute', 0);

    expect(revealed(15, 15)).toBe(true);
  });

  it('seals every reveal instead of tracking more than FOG_MAX_TILES tiles', () => {
    const { manager, generation, step, revealed } = local({ x: 0, y: 0, w: 128 * 300, h: 128 });
    manager.applyRegion(A, 'reveal');
    manager.applyRegion(B, 'reveal');
    step('undo', 1);

    const many = Array.from({ length: 257 }, (_, i) => ({ x: i + 1, y: 0, mask: full }));
    manager.noteConcealed(generation, many);
    step('execute', 1);
    step('undo', 0);

    expect(revealed(45, 15)).toBe(false);
    expect(revealed(15, 15)).toBe(false);
  });
});
