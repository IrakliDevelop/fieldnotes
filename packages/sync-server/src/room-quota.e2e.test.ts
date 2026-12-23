import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket as WsClient } from 'ws';
import type { AddressInfo } from 'net';
import { createCurrentCapabilities, type BatchOp, type SyncOp } from '@fieldnotes/sync';
import { createSyncServer } from './create-sync-server';
import { MemoryHubBackend } from './memory-hub-backend';
import { SyncHub } from './sync-hub';
import type { HubBackend } from './hub-backend';
import type { SyncServerEvent } from './server-events';
import { v2Remove, v2Shape } from './test-support/v2-ops';

type Server = ReturnType<typeof createSyncServer>;

const servers: Server[] = [];
const sockets: WsClient[] = [];

afterEach(async () => {
  for (const socket of sockets) socket.close();
  sockets.length = 0;
  for (const server of servers) await server.close();
  servers.length = 0;
});

function startServer(maxElementsPerRoom: number) {
  const backend = new MemoryHubBackend();
  const events: SyncServerEvent[] = [];
  const server = createSyncServer({
    allowAnonymous: true,
    port: 0,
    backend,
    maxElementsPerRoom,
    onEvent: (event) => events.push(event),
  });
  servers.push(server);
  const port = (server.wss.address() as AddressInfo).port;
  const quotas = () => events.filter((event) => event.type === 'quota');
  return { backend, events, port, quotas };
}

async function join(port: number) {
  const socket = new WsClient(`ws://127.0.0.1:${port}?room=R`);
  sockets.push(socket);
  const ops: SyncOp[] = [];
  socket.on('message', (data) => ops.push((JSON.parse(String(data)) as { op: SyncOp }).op));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  const send = (op: SyncOp) => socket.send(JSON.stringify({ from: 'c', op }));
  send({ kind: 'capabilities', capabilities: createCurrentCapabilities([]) });
  await vi.waitFor(() => expect(ops.some((op) => op.kind === 'capabilities')).toBe(true));
  const sawUpsert = (id: string, version = 1) =>
    ops.some(
      (op) => op.kind === 'upsert' && op.element.id === id && op.element.version === version,
    );
  const sawRemove = (id: string) => ops.some((op) => op.kind === 'remove' && op.id === id);
  return { ops, send, sawUpsert, sawRemove };
}

const create = (id: string, version = 1): BatchOp => ({
  kind: 'upsert',
  element: { ...v2Shape({ position: { x: 0, y: 0 }, size: { w: 1, h: 1 } }), id, version },
});

async function storedIds(backend: MemoryHubBackend): Promise<string[]> {
  return (await backend.snapshot('R')).elements.map((element) => element.id).sort();
}

describe('maxElementsPerRoom (end-to-end)', () => {
  it('refuses a create past the quota to the sender only and still accepts updates and deletes', async () => {
    const { backend, events, port, quotas } = startServer(3);
    const sender = await join(port);
    const other = await join(port);
    for (const id of ['e1', 'e2', 'e3']) sender.send(create(id));
    await vi.waitFor(() => expect(other.sawUpsert('e3')).toBe(true));

    sender.send(create('e4'));
    await vi.waitFor(() => expect(sender.sawRemove('e4')).toBe(true));
    expect(await backend.getRecord('R', 'e4')).toBeUndefined();
    const senderId = events.find((event) => event.type === 'connection-open');
    expect(quotas()).toStrictEqual([
      {
        type: 'quota',
        connectionId: senderId?.type === 'connection-open' ? senderId.connectionId : 'missing',
        room: 'R',
        count: 3,
        at: expect.any(Number) as number,
      },
    ]);

    sender.send(create('e1', 2));
    await vi.waitFor(() => expect(other.sawUpsert('e1', 2)).toBe(true));
    sender.send(v2Remove('e2'));
    await vi.waitFor(() => expect(other.sawRemove('e2')).toBe(true));
    expect(other.ops.some((op) => op.kind === 'upsert' && op.element.id === 'e4')).toBe(false);
    expect(other.sawRemove('e4')).toBe(false);

    sender.send(create('e5'));
    await vi.waitFor(() => expect(other.sawUpsert('e5')).toBe(true));
    expect(await storedIds(backend)).toEqual(['e1', 'e3', 'e5']);
    expect(quotas()).toHaveLength(1);
  });

  it('refuses re-creating a tombstoned id when the room is full', async () => {
    const { backend, port, quotas } = startServer(2);
    const sender = await join(port);
    const other = await join(port);
    sender.send(create('e1'));
    sender.send(create('e2'));
    sender.send(v2Remove('e1'));
    sender.send(create('e3'));
    await vi.waitFor(() => expect(other.sawUpsert('e3')).toBe(true));

    sender.send(create('e1', 3));
    await vi.waitFor(() => expect(quotas()).toHaveLength(1));
    sender.send(create('e2', 2));
    await vi.waitFor(() => expect(other.sawUpsert('e2', 2)).toBe(true));
    expect(await storedIds(backend)).toEqual(['e2', 'e3']);
    expect(other.sawUpsert('e1', 3)).toBe(false);
  });

  it('stores exactly one of two same-tick creates racing for the last slot', async () => {
    const { backend, port, quotas } = startServer(3);
    const a = await join(port);
    const b = await join(port);
    a.send(create('e1'));
    a.send(create('e2'));
    await vi.waitFor(() => expect(b.sawUpsert('e2')).toBe(true));

    a.send(create('x'));
    b.send(create('y'));
    await vi.waitFor(() => expect(quotas()).toHaveLength(1));

    const ids = await storedIds(backend);
    expect(ids).toHaveLength(3);
    expect(ids.filter((id) => id === 'x' || id === 'y')).toHaveLength(1);
  });

  it('stores two of a five-create batch with two slots left and corrects the other three', async () => {
    const { backend, port, quotas } = startServer(3);
    const sender = await join(port);
    sender.send(create('e1'));
    await vi.waitFor(async () => expect(await storedIds(backend)).toEqual(['e1']));

    const ids = ['b1', 'b2', 'b3', 'b4', 'b5'];
    sender.send({ kind: 'batch', ops: ids.map((id) => create(id)) });
    await vi.waitFor(() => expect(quotas()).toHaveLength(3));

    expect(await storedIds(backend)).toEqual(['b1', 'b2', 'e1']);
    expect(ids.filter((id) => sender.sawRemove(id))).toEqual(['b3', 'b4', 'b5']);
    expect(quotas().map((event) => event.type === 'quota' && event.count)).toEqual([3, 3, 3]);
  });
});

describe('maxElementsPerRoom options', () => {
  const inner = new MemoryHubBackend();
  const withoutCount: HubBackend = {
    snapshot: (room) => inner.snapshot(room),
    getRecord: (room, id) => inner.getRecord(room, id),
    applyElement: (room, write, expected) => inner.applyElement(room, write, expected),
  };

  it('throws when a finite quota meets a backend without countElements', () => {
    expect(() => new SyncHub({ backend: withoutCount, maxElementsPerRoom: 3 })).toThrow(
      /countElements/,
    );
    expect(() =>
      createSyncServer({
        allowAnonymous: true,
        port: 0,
        backend: withoutCount,
        maxElementsPerRoom: 3,
      }),
    ).toThrow(/countElements/);
  });

  it('accepts a backend without countElements when the quota is off', () => {
    const hub = new SyncHub({ backend: withoutCount });
    hub.close();
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 53])('rejects maxElementsPerRoom %s', (value) => {
    expect(() => new SyncHub({ maxElementsPerRoom: value })).toThrow(RangeError);
    expect(() =>
      createSyncServer({ allowAnonymous: true, port: 0, maxElementsPerRoom: value }),
    ).toThrow(RangeError);
  });
});

describe('maxLayersPerRoom options', () => {
  it('passes maxLayersPerRoom from createSyncServer to the hub', async () => {
    const events: SyncServerEvent[] = [];
    const server = createSyncServer({
      allowAnonymous: true,
      port: 0,
      maxLayersPerRoom: 1,
      onEvent: (event) => events.push(event),
    });
    servers.push(server);
    const sender = await join((server.wss.address() as AddressInfo).port);
    const layer = (id: string): SyncOp => ({
      kind: 'layer-upsert',
      layer: { id, name: id, visible: true, locked: false, order: 0, opacity: 1 },
      version: 1,
      editor: 'c',
    });
    sender.send(layer('L1'));
    sender.send(layer('L2'));
    await vi.waitFor(() =>
      expect(sender.ops).toContainEqual({
        kind: 'layer-remove',
        id: 'L2',
        version: 1,
        editor: 'hub',
      }),
    );
    expect(events.filter((event) => event.type === 'layer-quota')).toHaveLength(1);
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects maxLayersPerRoom %s', (value) => {
    expect(() =>
      createSyncServer({ allowAnonymous: true, port: 0, maxLayersPerRoom: value }),
    ).toThrow(RangeError);
  });
});
