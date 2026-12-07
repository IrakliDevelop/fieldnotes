import { describe, it, expect, afterEach } from 'vitest';
import { Agent, createServer, request } from 'http';
import { WebSocket as WsClient } from 'ws';
import { connect, type AddressInfo } from 'net';
import { createText } from '@fieldnotes/core';
import { createCurrentCapabilities } from '@fieldnotes/sync';
import { createSyncServer, type CreateSyncServerOptions } from './create-sync-server';
import type { SyncServerEvent } from './server-events';

type Server = ReturnType<typeof createSyncServer>;

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: not met within ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

function http(port: number, path: string, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const UPGRADE_HEADERS =
  'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
  'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n';

function rawRequest(port: number, text: string) {
  const socket = connect(port, '127.0.0.1');
  let received = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => (received = Buffer.concat([received, chunk])));
  socket.on('error', () => undefined);
  const ended = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.write(text);
  return { socket, received: () => received, ended };
}

describe('sync-server healthPath (end-to-end)', () => {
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

  async function join(port: number, path: string) {
    const socket = new WsClient(`ws://127.0.0.1:${port}${path}`);
    sockets.push(socket);
    socket.on('error', () => undefined);
    const frames: string[] = [];
    socket.on('message', (data) => frames.push(String(data)));
    await new Promise<void>((resolve) => socket.once('open', () => resolve()));
    const capabilities = createCurrentCapabilities([]);
    socket.send(JSON.stringify({ from: 'c', op: { kind: 'capabilities', capabilities } }));
    await waitFor(() => frames.length > 0);
    frames.length = 0;
    return { socket, frames };
  }

  it('answers GET healthPath with the stats as uncached JSON', async () => {
    const { server, port } = startServer({ healthPath: '/healthz' });
    await join(port, '/?room=R');

    const reply = await http(port, '/healthz');

    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toBe('application/json');
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(reply.body)).toEqual({
      connections: 1,
      pendingAuth: 0,
      rooms: 1,
      shuttingDown: false,
    });
    expect(JSON.parse(reply.body)).toEqual(server.stats());
  });

  it('ignores the query string on healthPath', async () => {
    const { port } = startServer({ healthPath: '/healthz' });

    expect((await http(port, '/healthz?x=1')).status).toBe(200);
  });

  it('answers other plain requests with 426 as ws does', async () => {
    const { port } = startServer({ healthPath: '/healthz' });

    const reply = await http(port, '/other');

    expect(reply.status).toBe(426);
    expect(reply.body).toBe('Upgrade Required');
  });

  it('answers other methods on healthPath with 405', async () => {
    const { port } = startServer({ healthPath: '/healthz' });

    expect((await http(port, '/healthz', 'POST')).status).toBe(405);
  });

  async function syncsAnOp(port: number, pathA: string, pathB: string) {
    const a = await join(port, pathA);
    const b = await join(port, pathB);
    const element = {
      ...createText({ index: 'a0', position: { x: 0, y: 0 }, text: 'hi' }),
      id: 'e1',
    };

    a.socket.send(JSON.stringify({ from: 'c', op: { kind: 'upsert', element } }));

    await waitFor(() => b.frames.some((frame) => frame.includes('"e1"')));
  }

  it('still upgrades WebSockets on healthPath and on other paths', async () => {
    const { port } = startServer({ healthPath: '/healthz' });

    await syncsAnOp(port, '/healthz?room=R', '/?room=R');
  });

  it('answers 503 while draining and closes the port once close() resolves', async () => {
    const { server, port } = startServer({ healthPath: '/healthz', shutdownGraceMs: 30_000 });
    const client = await join(port, '/?room=R');
    // A paused client never reads the close frame, so the drain stays open.
    client.socket.pause();

    const closing = server.close();
    const reply = await http(port, '/healthz');
    client.socket.terminate();
    await closing;

    expect(reply.status).toBe(503);
    expect(reply.headers['content-type']).toBe('application/json');
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(reply.body)).toMatchObject({ shuttingDown: true });
    await expect(http(port, '/healthz')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('answers a plain request whose target does not parse with 400 and keeps serving', async () => {
    const { port } = startServer({ healthPath: '/healthz' });
    const raw = rawRequest(port, 'GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');

    await raw.ended;

    expect(raw.received().toString('latin1')).toMatch(/^HTTP\/1\.1 400 /);
    expect((await http(port, '/healthz')).status).toBe(200);
    await syncsAnOp(port, '/?room=R', '/?room=R');
  });

  it.each(['//', '//?room=a', '//[/'])(
    'closes an upgrade to unparseable target %s with 4400 and keeps serving',
    async (target) => {
      const events: SyncServerEvent[] = [];
      const { port } = startServer({ onEvent: (event) => events.push(event) });
      const raw = rawRequest(port, `GET ${target} HTTP/1.1\r\nHost: x\r\n${UPGRADE_HEADERS}\r\n`);

      const frame = () => raw.received().subarray(raw.received().indexOf('\r\n\r\n') + 4);
      await waitFor(() => raw.received().includes('\r\n\r\n') && frame().length >= 4);
      const bytes = raw.received();

      expect(bytes.toString('latin1')).toMatch(/^HTTP\/1\.1 101 /);
      expect(frame()[0]).toBe(0x88);
      expect(frame().readUInt16BE(2)).toBe(4400);
      expect(events).toEqual([
        { type: 'rejected', stage: 'room', code: 4400, at: expect.any(Number) },
      ]);
      raw.socket.destroy();
      await syncsAnOp(port, '/?room=R', '/?room=R');
    },
  );

  it('close() resolves promptly while a health request is half sent', async () => {
    const { server, port } = startServer({ healthPath: '/healthz', shutdownGraceMs: 200 });
    // The paused client holds the drain for the whole grace period, so the half-sent request
    // has reached the server before the owned HTTP server closes.
    const client = await join(port, '/?room=R');
    client.socket.pause();
    const raw = rawRequest(port, 'GET /healthz HTTP/1.1\r\nHost: x\r\n');

    const outcome = await Promise.race([
      server.close().then(() => 'closed'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000)),
    ]);
    raw.socket.destroy();

    expect(outcome).toBe('closed');
  });

  it('close() resolves within the grace period while a keep-alive connection is open', async () => {
    const { server, port } = startServer({ healthPath: '/healthz', shutdownGraceMs: 2000 });
    const agent = new Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/healthz', agent }, (res) => {
        res.resume();
        res.on('end', () => resolve());
      });
      req.on('error', reject);
      req.end();
    });
    await waitFor(() => Object.keys(agent.freeSockets).length > 0);

    const outcome = await Promise.race([
      server.close().then(() => 'closed'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000)),
    ]);
    agent.destroy();

    expect(outcome).toBe('closed');
  });

  it('refuses healthPath with a host-owned server', () => {
    const host = createServer();
    expect(() =>
      createSyncServer({ server: host, allowAnonymous: true, healthPath: '/healthz' }),
    ).toThrow(/stats\(\)/);
  });

  it('refuses a healthPath without a leading slash', () => {
    expect(() =>
      createSyncServer({ port: 0, allowAnonymous: true, healthPath: 'healthz' }),
    ).toThrow(TypeError);
  });

  it('keeps answering plain requests with 426 without healthPath', async () => {
    const { port } = startServer();

    const reply = await http(port, '/');

    expect(reply.status).toBe(426);
    expect(reply.body).toBe('Upgrade Required');
  });
});
