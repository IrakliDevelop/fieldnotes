import { describe, it, expect, afterEach } from 'vitest';
import { createServer, request } from 'http';
import { WebSocket as WsClient } from 'ws';
import type { AddressInfo } from 'net';
import { createText } from '@fieldnotes/core';
import { createCurrentCapabilities } from '@fieldnotes/sync';
import { createSyncServer, type CreateSyncServerOptions } from './create-sync-server';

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

  it('still upgrades WebSockets on healthPath and on other paths', async () => {
    const { port } = startServer({ healthPath: '/healthz' });
    const a = await join(port, '/healthz?room=R');
    const b = await join(port, '/?room=R');
    const element = {
      ...createText({ index: 'a0', position: { x: 0, y: 0 }, text: 'hi' }),
      id: 'e1',
    };

    a.socket.send(JSON.stringify({ from: 'c', op: { kind: 'upsert', element } }));

    await waitFor(() => b.frames.some((frame) => frame.includes('"e1"')));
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
