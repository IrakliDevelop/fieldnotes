import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket as WsClient } from 'ws';
import type { AddressInfo, Socket } from 'net';
import { createNote, createStroke, createText } from '@fieldnotes/core';
import { createCurrentCapabilities } from '@fieldnotes/sync';
import { createSyncServer, type CreateSyncServerOptions } from './create-sync-server';
import { MemoryHubBackend } from './memory-hub-backend';
import type { SyncServerEvent } from './server-events';

type Server = ReturnType<typeof createSyncServer>;

const MARKER = 'MARKER-FLOOD-PAYLOAD';
const FLOOD_BOUND = 400;

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: not met within ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

function upsertFrame(id: string, text: string): string {
  const element = { ...createText({ index: 'a0', position: { x: 0, y: 0 }, text }), id };
  return JSON.stringify({ from: 'c', op: { kind: 'upsert', element } });
}

describe('sync-server backpressure (end-to-end)', () => {
  const servers: Server[] = [];
  const sockets: WsClient[] = [];

  afterEach(async () => {
    for (const socket of sockets) socket.terminate();
    sockets.length = 0;
    for (const server of servers) await server.close();
    servers.length = 0;
  });

  function startServer(options: Partial<CreateSyncServerOptions> = {}) {
    const server = createSyncServer({ port: 0, allowAnonymous: true, ...options });
    servers.push(server);
    return { server, port: (server.wss.address() as AddressInfo).port };
  }

  async function join(port: number) {
    const socket = new WsClient(`ws://127.0.0.1:${port}?room=R`);
    sockets.push(socket);
    socket.on('error', () => undefined);
    let tcp: Socket | undefined;
    socket.once('upgrade', (res) => (tcp = res.socket));
    const frames: string[] = [];
    socket.on('message', (data) => frames.push(String(data)));
    const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
    await new Promise<void>((resolve) => socket.once('open', () => resolve()));
    const capabilities = createCurrentCapabilities([]);
    socket.send(JSON.stringify({ from: 'c', op: { kind: 'capabilities', capabilities } }));
    await waitFor(() => frames.length > 0);
    frames.length = 0;
    return { socket, frames, closed, tcp: () => tcp };
  }

  function requestSnapshot(client: { socket: WsClient; frames: string[] }) {
    client.socket.send(JSON.stringify({ from: 'c', op: { kind: 'request-snapshot' } }));
    return waitFor(() => client.frames.some((frame) => frame.includes('"kind":"snapshot"')));
  }

  it('closes a reader that stops reading once its backlog exceeds maxBufferedBytes', async () => {
    const events: SyncServerEvent[] = [];
    const ceiling = 256 * 1024;
    const { server, port } = startServer({
      maxBufferedBytes: ceiling,
      onEvent: (event) => events.push(event),
      messagesPerSecond: 10_000,
      messageBurst: 10_000,
      bytesPerSecond: 1e9,
      byteBurst: 1e9,
    });
    const a = await join(port);
    const b = await join(port);
    const c = await join(port);
    await waitFor(() => server.stats().connections === 3);
    const aId = events.find((event) => event.type === 'connection-open')?.connectionId;
    a.tcp()?.pause();

    const payload = `${MARKER}${'x'.repeat(32 * 1024)}`;
    const backpressure = () => events.filter((event) => event.type === 'backpressure');
    let sent = 0;
    while (backpressure().length === 0 && sent < FLOOD_BOUND) {
      const id = `flood-${sent++}`;
      b.socket.send(upsertFrame(id, payload));
      await waitFor(() => c.frames.some((frame) => frame.includes(id)));
    }

    expect(sent).toBeLessThan(FLOOD_BOUND);
    expect(backpressure()).toHaveLength(1);
    expect(backpressure()[0]).toMatchObject({ connectionId: aId, room: 'R' });
    const frameBytes = Buffer.byteLength(c.frames.find((frame) => frame.includes('flood-0')) ?? '');
    const buffered = backpressure()[0]?.bufferedBytes ?? 0;
    expect(buffered).toBeGreaterThan(ceiling);
    expect(buffered).toBeLessThanOrEqual(ceiling + frameBytes);
    expect(server.stats().connections).toBe(2);
    b.socket.send(upsertFrame('after', 'still relayed'));
    await waitFor(() => c.frames.some((frame) => frame.includes('"after"')));
    expect(b.socket.readyState).toBe(WsClient.OPEN);
    expect(backpressure()).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(MARKER);

    a.tcp()?.resume();
    expect([1006, 1013]).toContain(await a.closed);
  }, 20_000);

  it('delivers a 10,000-element snapshot under the default ceiling', async () => {
    const backend = new MemoryHubBackend();
    for (let i = 0; i < 10_000; i++) {
      const position = { x: (i % 100) * 40, y: Math.floor(i / 100) * 40 };
      const points = Array.from({ length: 12 }, (_, p) => ({ x: p * 3, y: p * 2, pressure: 0.5 }));
      const element =
        i % 2 === 0
          ? { ...createStroke({ index: 'a0', position, points }), id: `stroke-${i}` }
          : { ...createNote({ index: 'a0', position, text: `note ${i}` }), id: `note-${i}` };
      await backend.applyElement('R', { kind: 'upsert', element }, null);
    }
    const { port } = startServer({ backend });
    const client = await join(port);

    await requestSnapshot(client);

    // Measured: this 10,000-element snapshot frame is 3,792,596 bytes, under a quarter of 16 MiB.
    const snapshot = client.frames.find((frame) => frame.includes('"kind":"snapshot"')) ?? '';
    expect((JSON.parse(snapshot) as { op: { elements: unknown[] } }).op.elements).toHaveLength(
      10_000,
    );
    client.frames.length = 0;
    await requestSnapshot(client);
    expect(client.socket.readyState).toBe(WsClient.OPEN);
  }, 20_000);

  it('delivers a snapshot larger than a small ceiling to a healthy joiner', async () => {
    const backend = new MemoryHubBackend();
    for (let i = 0; i < 4; i++) {
      const text = 'y'.repeat(32 * 1024);
      const element = {
        ...createText({ index: 'a0', position: { x: 0, y: 0 }, text }),
        id: `big-${i}`,
      };
      await backend.applyElement('R', { kind: 'upsert', element }, null);
    }
    const { port } = startServer({ backend, maxBufferedBytes: 64 * 1024 });
    const client = await join(port);

    await requestSnapshot(client);
    const snapshot = client.frames.find((frame) => frame.includes('"kind":"snapshot"')) ?? '';
    expect(Buffer.byteLength(snapshot)).toBeGreaterThan(64 * 1024);
    client.frames.length = 0;
    await requestSnapshot(client);
    expect(client.socket.readyState).toBe(WsClient.OPEN);
  });

  it.each([0, -1, NaN])('rejects maxBufferedBytes %s', (maxBufferedBytes) => {
    expect(() => createSyncServer({ allowAnonymous: true, port: 0, maxBufferedBytes })).toThrow(
      RangeError,
    );
  });

  it('accepts maxBufferedBytes Infinity', () => {
    startServer({ maxBufferedBytes: Infinity });
  });
});
