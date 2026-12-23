import { describe, it, expect, afterEach, vi } from 'vitest';
import { WebSocket as WsClient } from 'ws';
import type { AddressInfo } from 'net';
import { createText } from '@fieldnotes/core';
import {
  BEARER_SUBPROTOCOL_PREFIX,
  SYNC_WS_SUBPROTOCOL,
  createCurrentCapabilities,
} from '@fieldnotes/sync';
import { createSyncServer, type CreateSyncServerOptions } from './create-sync-server';
import type { AuthResult } from './authenticate';
import type { SyncServerEvent } from './server-events';
import { trustClients } from './test-support/trust-clients';

type Server = ReturnType<typeof createSyncServer>;

const FORBIDDEN = [
  'MARKER-SECRET-1',
  'MARKER-SECRET-2',
  'MARKER-SECRET-3',
  'MARKER-SECRET-4',
  'MARKER-SECRET-5',
  '127.0.0.1',
  '::1',
  '::ffff:',
];

async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: not met within ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Asserts no collected event carries a forbidden value. */
function expectNoLeaks(
  events: readonly SyncServerEvent[],
  forbidden: readonly string[] = FORBIDDEN,
) {
  const text = JSON.stringify(events, (key, value: unknown) =>
    key === 'error' ? (value instanceof Error ? value.message : String(value)) : value,
  );
  for (const marker of forbidden) expect(text).not.toContain(marker);
}

function textElement(id: string, text: string) {
  return { ...createText({ index: 'a0', position: { x: 0, y: 0 }, text }), id };
}

function upsertFrame(id: string, text: string): string {
  return JSON.stringify({ from: 'c', op: { kind: 'upsert', element: textElement(id, text) } });
}

describe('sync-server events (end-to-end)', () => {
  const servers: Server[] = [];
  const sockets: WsClient[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const socket of sockets) socket.close();
    sockets.length = 0;
    for (const server of servers) await server.close();
    servers.length = 0;
  });

  let releaseSlow: (() => void) | undefined;
  function authenticate({ token }: { token?: string }): AuthResult | null | Promise<AuthResult> {
    if (token === 'MARKER-SECRET-3') return { userId: 'dm-user', role: 'dm' };
    if (token === 'short') return { userId: 'short-user', expiresAt: Date.now() + 150 };
    if (token === 'player-slow') {
      return new Promise((resolve) => {
        releaseSlow = () => resolve({ userId: token, role: 'player' });
      });
    }
    if (token?.startsWith('player-')) return { userId: token, role: 'player' };
    return null;
  }

  function startServer(options: Partial<CreateSyncServerOptions>) {
    const server = createSyncServer({
      ...trustClients,
      port: 0,
      authenticate,
      allowedOrigins: ['https://app.example'],
      canRead: ({ role, audience }) => audience === undefined || role === 'dm',
      canReadLayer: () => true,
      resolvePresenceAudience: () => undefined,
      resolveAudience: ({ element }) => (element.id.startsWith('secret') ? 'gm' : undefined),
      ...options,
    });
    servers.push(server);
    return { server, port: (server.wss.address() as AddressInfo).port };
  }

  function open(port: number, query: string, token?: string, origin?: string) {
    const protocols = token ? [SYNC_WS_SUBPROTOCOL, `${BEARER_SUBPROTOCOL_PREFIX}${token}`] : [];
    const socket = new WsClient(`ws://127.0.0.1:${port}?${query}`, protocols, {
      ...(origin ? { origin } : {}),
    });
    sockets.push(socket);
    socket.on('error', () => undefined);
    const frames: string[] = [];
    socket.on('message', (data) => frames.push(String(data)));
    const opened = new Promise<void>((resolve) => socket.once('open', () => resolve()));
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      socket.once('close', (code, reason) => resolve({ code, reason: String(reason) })),
    );
    const refused = new Promise<number>((resolve) =>
      socket.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)),
    );
    return { socket, frames, opened, closed, refused };
  }

  async function join(port: number, token: string) {
    const client = open(port, 'room=R', token);
    await client.opened;
    const capabilities = createCurrentCapabilities([]);
    client.socket.send(JSON.stringify({ from: 'c', op: { kind: 'capabilities', capabilities } }));
    await waitFor(() => client.frames.length > 0);
    client.frames.length = 0;
    return client;
  }

  it('emits one typed event per action, reports live stats and leaks no secret', async () => {
    const events: SyncServerEvent[] = [];
    const { server, port } = startServer({
      onEvent: (event) => events.push(event),
      maxMessageBytes: 32_768,
      messagesPerSecond: 20,
      messageBurst: 20,
      bytesPerSecond: 50_000,
      byteBurst: 60_000,
      opsPerSecond: 10,
      opBurst: 10,
      snapshotBurst: 2,
      roomIdleTimeoutMs: 50,
      maxElementsPerRoom: 2,
    });
    const ofType = <T extends SyncServerEvent['type']>(type: T) =>
      events.filter((event): event is Extract<SyncServerEvent, { type: T }> => event.type === type);
    expect(server.stats()).toEqual({
      connections: 0,
      pendingAuth: 0,
      rooms: 0,
      shuttingDown: false,
    });

    expect(
      await open(port, 'room=MARKER-SECRET-4', undefined, 'https://evil.example').refused,
    ).toBe(403);
    expect((await open(port, 'room=MARKER-SECRET-4%3Abad').closed).code).toBe(4400);
    expect((await open(port, 'room=R', 'wrong').closed).code).toBe(4401);

    const dm = await join(port, 'MARKER-SECRET-3');
    const player = await join(port, 'player-main');
    await waitFor(() => server.stats().connections === 2);
    expect(server.stats()).toEqual({
      connections: 2,
      pendingAuth: 0,
      rooms: 1,
      shuttingDown: false,
    });

    const slow = open(port, 'room=R', 'player-slow');
    await waitFor(() => server.stats().pendingAuth === 1);
    releaseSlow?.();
    await waitFor(() => server.stats().connections === 3);
    expect(server.stats().pendingAuth).toBe(0);
    slow.socket.close();
    await slow.closed;

    dm.socket.send(upsertFrame('secret-1', 'MARKER-SECRET-1'));
    dm.socket.send(
      JSON.stringify({ from: 'c', op: { kind: 'presence', data: { note: 'MARKER-SECRET-2' } } }),
    );
    dm.socket.send(upsertFrame('public-1', 'hello'));
    await waitFor(() => player.frames.some((frame) => frame.includes('public-1')));
    expect(player.frames.join('')).not.toContain('MARKER-SECRET-1');
    dm.socket.send(upsertFrame('over-quota', 'MARKER-SECRET-5'));
    await waitFor(() => ofType('quota').length === 1);

    expect((await open(port, 'room=R', 'short').closed).code).toBe(4401);

    const legacy = open(port, 'room=R', 'player-legacy');
    await legacy.opened;
    legacy.socket.send(JSON.stringify({ from: 'c', op: { kind: 'presence', data: {} } }));
    const capabilities = createCurrentCapabilities([]);
    legacy.socket.send(JSON.stringify({ from: 'c', op: { kind: 'capabilities', capabilities } }));
    expect((await legacy.closed).code).toBe(4406);

    const big = await join(port, 'player-big');
    big.socket.send('x'.repeat(40_000));
    expect((await big.closed).code).toBe(1009);

    const burst = await join(port, 'player-burst');
    for (let i = 0; i < 30; i++) burst.socket.send('{}');
    expect((await burst.closed).code).toBe(4408);

    const bytes = await join(port, 'player-bytes');
    for (let i = 0; i < 3; i++) bytes.socket.send('x'.repeat(30_000));
    expect((await bytes.closed).code).toBe(4408);

    const snapshots = await join(port, 'player-snapshots');
    for (let i = 0; i < 5; i++) {
      snapshots.socket.send(JSON.stringify({ from: 'c', op: { kind: 'request-snapshot' } }));
    }
    expect((await snapshots.closed).code).toBe(4408);

    const ops = await join(port, 'player-ops');
    for (let i = 0; i < 15; i++) ops.socket.send(upsertFrame(`op-${i}`, 'x'));
    expect((await ops.closed).code).toBe(4408);

    player.socket.close(1000, 'bye');
    await player.closed;
    dm.socket.close(1000, 'bye');
    await dm.closed;
    await waitFor(() => ofType('room-idle-evicted').length === 1);
    expect(server.stats()).toEqual({
      connections: 0,
      pendingAuth: 0,
      rooms: 0,
      shuttingDown: false,
    });

    const any = expect.any(Number) as number;
    expect(ofType('rejected')).toStrictEqual([
      { type: 'rejected', stage: 'origin', code: 403, at: any },
      { type: 'rejected', stage: 'room', code: 4400, at: any },
      { type: 'rejected', stage: 'auth', code: 4401, room: 'R', at: any },
      { type: 'rejected', stage: 'expired', code: 4401, room: 'R', at: any },
      { type: 'rejected', stage: 'capabilities', code: 4406, room: 'R', at: any },
    ]);
    expect(ofType('limit').map((event) => event.kind)).toEqual([
      'message-size',
      'message-rate',
      'byte-rate',
      'snapshot-rate',
      'op-rate',
    ]);
    expect(ofType('quota')[0]).toStrictEqual({
      type: 'quota',
      connectionId: ofType('connection-open')[0]?.connectionId,
      room: 'R',
      count: 2,
      at: any,
    });
    expect(ofType('room-open').map((event) => event.room)).toEqual(['R']);
    expect(ofType('room-idle-evicted').map((event) => event.room)).toEqual(['R']);
    expect(ofType('error')).toEqual([]);

    const opens = ofType('connection-open');
    expect(opens.map((event) => event.userId)).toEqual([
      'dm-user',
      'player-main',
      'player-slow',
      'short-user',
      'player-legacy',
      'player-big',
      'player-burst',
      'player-bytes',
      'player-snapshots',
      'player-ops',
    ]);
    const playerOpen = opens.find((event) => event.userId === 'player-main');
    expect(playerOpen).toStrictEqual({
      type: 'connection-open',
      connectionId: expect.any(String) as string,
      room: 'R',
      userId: 'player-main',
      role: 'player',
      at: any,
    });
    const closes = ofType('connection-close');
    expect(closes).toHaveLength(opens.length);
    const playerClose = closes.find((event) => event.connectionId === playerOpen?.connectionId);
    expect(playerClose).toMatchObject({
      room: 'R',
      userId: 'player-main',
      code: 1000,
      reason: 'bye',
    });
    expect(playerClose?.durationMs).toBeGreaterThanOrEqual(0);
    expect(closes.find((event) => event.userId === 'player-ops')?.code).toBe(4408);

    const closing = server.close();
    expect(server.stats().shuttingDown).toBe(true);
    await closing;

    expectNoLeaks(events);
  });

  it('emits an expired rejection when a guarded frame outlives the token', async () => {
    const events: SyncServerEvent[] = [];
    const realNow = Date.now.bind(Date);
    let skew = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    const { port } = startServer({
      onEvent: (event) => events.push(event),
      authenticate: () => ({ userId: 'u', expiresAt: realNow() + 60_000 }),
      framePolicy: {
        authorize: ({ message }) => {
          if (message.includes('jump-clock')) skew = 120_000;
          return true;
        },
      },
    });
    const client = await join(port, 'player-guarded');

    client.socket.send(upsertFrame('jump-clock', 'x'));

    expect((await client.closed).code).toBe(4401);
    expect(events.filter((event) => event.type === 'rejected')).toStrictEqual([
      {
        type: 'rejected',
        stage: 'expired',
        code: 4401,
        room: 'R',
        at: expect.any(Number) as number,
      },
    ]);
  });

  it('emits a cap rejection with the room when the room is full', async () => {
    const events: SyncServerEvent[] = [];
    const { port } = startServer({
      onEvent: (event) => events.push(event),
      maxConnectionsPerRoom: 1,
    });
    await join(port, 'player-first');

    expect((await open(port, 'room=R', 'player-second').closed).code).toBe(4429);
    expect(events.filter((event) => event.type === 'rejected')).toStrictEqual([
      { type: 'rejected', stage: 'cap', code: 4429, room: 'R', at: expect.any(Number) as number },
    ]);
  });

  it('keeps relaying when the onEvent hook throws', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { port } = startServer({
      onEvent: () => {
        throw new Error('host hook broke');
      },
    });

    const dm = await join(port, 'MARKER-SECRET-3');
    const player = await join(port, 'player-main');
    dm.socket.send(upsertFrame('public-1', 'hello'));

    await waitFor(() => player.frames.some((frame) => frame.includes('public-1')));
    expect(consoleError).toHaveBeenCalled();
  });
});
