import { randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShape } from '@fieldnotes/core';
import { createCurrentCapabilities, type SyncElement, type SyncOp } from '@fieldnotes/sync';
import { RedisHubBackend, type RedisHashClient } from '@fieldnotes/sync-redis';
import { SyncHub, type Connection } from '@fieldnotes/sync-server';
import { createFogBackendPlugin } from './redis';
import { fogEncodeBase64 } from './index';
import { createFogServerPlugin } from './server';

/** Opt-in like the other Redis suites: skipped without `REDIS_URL`. */
const redisUrl = process.env['REDIS_URL'];

type Reply = string | number | null | Error | Reply[];

/** One RESP reply from `buffer` at `at`, or undefined while it is incomplete. */
function parse(buffer: Buffer, at: number): { value: Reply; end: number } | undefined {
  const eol = buffer.indexOf('\r\n', at);
  if (eol < 0) return undefined;
  const head = buffer.toString('utf8', at + 1, eol);
  const body = eol + 2;
  switch (String.fromCharCode(buffer[at] ?? 0)) {
    case '+':
      return { value: head, end: body };
    case '-':
      return { value: new Error(head), end: body };
    case ':':
      return { value: Number(head), end: body };
    case '$': {
      const length = Number(head);
      if (length < 0) return { value: null, end: body };
      if (buffer.length < body + length + 2) return undefined;
      return { value: buffer.toString('utf8', body, body + length), end: body + length + 2 };
    }
    case '*': {
      const values: Reply[] = [];
      let end = body;
      for (let i = 0; i < Number(head); i++) {
        const item = parse(buffer, end);
        if (!item) return undefined;
        values.push(item.value);
        end = item.end;
      }
      return { value: values, end };
    }
    default:
      throw new Error(`unsupported RESP reply ${head}`);
  }
}

class Resp {
  private readonly socket = new Socket();
  private buffer = Buffer.alloc(0);
  private readonly pending: { resolve: (v: Reply) => void; reject: (e: Error) => void }[] = [];

  async connect(url: string): Promise<void> {
    const { hostname, port } = new URL(url);
    this.socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      for (let next = parse(this.buffer, 0); next; next = parse(this.buffer, 0)) {
        this.buffer = this.buffer.subarray(next.end);
        const waiter = this.pending.shift();
        if (next.value instanceof Error) waiter?.reject(next.value);
        else waiter?.resolve(next.value);
      }
    });
    await new Promise<void>((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.connect(Number(port || 6379), hostname, resolve);
    });
  }

  command(...args: string[]): Promise<Reply> {
    const frame = args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('');
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.socket.write(`*${args.length}\r\n${frame}`);
    });
  }

  close(): void {
    this.socket.destroy();
  }
}

function hashClient(redis: Resp): RedisHashClient {
  const evaluate = (command: string, target: string, keys: string[], args: string[]) =>
    redis.command(command, target, String(keys.length), ...keys, ...args);
  return {
    hGetAll: async (key) => {
      const reply = await redis.command('HGETALL', key);
      const hash: Record<string, string> = {};
      if (!Array.isArray(reply)) return hash;
      for (let i = 0; i + 1 < reply.length; i += 2) {
        const [field, value] = [reply[i], reply[i + 1]];
        if (typeof field === 'string' && typeof value === 'string') hash[field] = value;
      }
      return hash;
    },
    hGet: async (key, field) => {
      const reply = await redis.command('HGET', key, field);
      return typeof reply === 'string' ? reply : null;
    },
    hSet: (key, field, value) => redis.command('HSET', key, field, value),
    hDel: (key, field) => redis.command('HDEL', key, field),
    del: (key) => redis.command('DEL', key),
    eval: (script, { keys, arguments: args }) => evaluate('EVAL', script, keys, args),
    scriptLoad: async (script) => String(await redis.command('SCRIPT', 'LOAD', script)),
    evalSha: (sha, { keys, arguments: args }) => evaluate('EVALSHA', sha, keys, args),
  };
}

interface FakeConn extends Connection {
  readonly sent: string[];
}

// Covered base over two tiles: `inside` sits in tile 0,0 and `beyond` in tile 1,0.
const definition = {
  version: 1 as const,
  generation: 'g',
  bounds: { x: 0, y: 0, w: 256, h: 128 },
  cellSize: 1,
  tileCells: 128 as const,
  base: 'covered' as const,
};
const shape = (id: string, x: number): SyncElement => ({
  ...createShape({ index: 'a0', position: { x, y: 10 }, size: { w: 40, h: 40 } }),
  id,
});
const inside = shape('inside', 10);
const beyond = shape('beyond', 150);
const outside = shape('outside', 2500);
const allRevealed = fogEncodeBase64(new Uint8Array(2048).fill(0xff));
const allHidden = fogEncodeBase64(new Uint8Array(2048));

function seen(conn: FakeConn): string[] {
  return conn.sent.map((message) => {
    const { from, op } = JSON.parse(message) as { from: string; op: SyncOp };
    if (op.kind === 'upsert') return `${from}: upsert ${op.element.id}`;
    if (op.kind === 'remove') return `${from}: remove ${op.id}`;
    if (op.kind === 'snapshot') return `${from}: snapshot ${op.elements.map((e) => e.id).sort()}`;
    return `${from}: ${op.kind}`;
  });
}

/** The fog tiles the last snapshot sent to `conn` carries, as `x,y` names. */
function servedTiles(conn: FakeConn): string[] | undefined {
  for (const message of [...conn.sent].reverse()) {
    const { op } = JSON.parse(message) as { op: SyncOp };
    if (op.kind !== 'snapshot') continue;
    const fog = Object.values(op.extensions ?? {}).find((entry) => entry.pluginName === 'fog');
    const data = fog?.data as { tiles: { x: number; y: number }[] } | undefined;
    return data?.tiles.map((tile) => `${tile.x},${tile.y}`);
  }
  return undefined;
}

describe.skipIf(!redisUrl)('fog server plugin over a real Redis', () => {
  const redis = new Resp();
  const hubs: SyncHub[] = [];
  let prefix = '';

  beforeAll(() => redis.connect(redisUrl ?? ''));
  afterAll(() => redis.close());

  beforeEach(() => {
    prefix = `fieldnotes-it:${randomUUID()}:room:`;
  });

  afterEach(async () => {
    for (const hub of hubs.splice(0)) hub.close();
    const keys = await redis.command('KEYS', `${prefix}*`);
    if (Array.isArray(keys) && keys.length > 0) await redis.command('DEL', ...keys.map(String));
  });

  const writeMeta = (meta: string) => redis.command('HSET', `${prefix}R:fog:meta`, 'current', meta);

  async function room(plugin = createFogServerPlugin({ allowAnyWriter: true })) {
    const backend = new RedisHubBackend(hashClient(redis), {
      keyPrefix: prefix,
      plugins: [createFogBackendPlugin()],
    });
    const hub = new SyncHub({
      backend,
      plugins: [plugin],
      authorize: () => true,
      resolvePresenceAudience: () => undefined,
    });
    hubs.push(hub);
    const send = (conn: FakeConn, op: SyncOp) =>
      hub.handleMessage(conn.id, JSON.stringify({ from: conn.id, op }));
    const join = async (id: string, role: string): Promise<FakeConn> => {
      const sent: string[] = [];
      const conn: FakeConn = { id, room: 'R', userId: id, role, sent, send: (m) => sent.push(m) };
      hub.addConnection(conn);
      await send(conn, { kind: 'capabilities', capabilities: createCurrentCapabilities([]) });
      return conn;
    };
    // A queued snapshot request runs after any reconcile scheduled before it.
    const flush = async (conn: FakeConn) => {
      await send(conn, { kind: 'request-snapshot' });
      conn.sent.pop();
    };
    const joinedSnapshot = async (id: string, role: string) => {
      const conn = await join(id, role);
      await send(conn, { kind: 'request-snapshot' });
      return seen(conn).filter((line) => line.startsWith('hub: snapshot'));
    };
    return { send, join, flush, joinedSnapshot };
  }

  const gmRoom = () =>
    room(
      createFogServerPlugin({
        authorize: ({ role }) => role === 'gm',
        seesUnderFog: (viewer) => viewer.role === 'gm',
      }),
    );

  it.each([
    ['not JSON', '{"version":1,'],
    ['of an invalid shape', JSON.stringify({ version: 0, editor: 'gm' })],
  ])(
    'withholds every element from players while the stored fog is %s, until the gm sets it up again',
    async (_name, meta) => {
      await writeMeta(meta);
      const r = await gmRoom();
      const gm = await r.join('gm', 'gm');
      const gm2 = await r.join('gm2', 'gm');
      const p1 = await r.join('p1', 'player');
      gm2.sent.length = 0;
      p1.sent.length = 0;

      await r.send(gm, { kind: 'upsert', element: inside });
      await r.send(gm, { kind: 'upsert', element: outside });
      await r.flush(gm);

      expect(seen(p1)).toEqual([]);
      expect(seen(gm2)).toEqual(['gm: upsert inside', 'gm: upsert outside']);
      expect(await r.joinedSnapshot('p2', 'player')).toEqual(['hub: snapshot ']);
      expect(await r.joinedSnapshot('gm3', 'gm')).toEqual(['hub: snapshot inside,outside']);

      p1.sent.length = 0;
      await r.send(gm, { kind: 'fog-meta', record: { version: 2, editor: 'gm', definition } });
      await r.flush(gm);

      expect(seen(p1)).toEqual(['gm: fog-meta', 'hub: upsert outside']);
      expect(await r.joinedSnapshot('p3', 'player')).toEqual(['hub: snapshot outside']);
    },
  );

  it.each([
    ['covered', allRevealed, 'hub: snapshot '],
    // The field it sits under is damaged, so a revealed base cannot say what that tile hid.
    ['revealed', allHidden, 'hub: snapshot '],
  ] as const)(
    'never serves a tile filed under another coordinate on a %s base',
    async (base, data, expected) => {
      const meta = { version: 1, editor: 'gm', definition: { ...definition, base } };
      await writeMeta(JSON.stringify(meta));
      // Claims tile 0,0 from the 1,0 field; served, it would flip the base over `inside`.
      const misfiled = { generation: 'g', x: 0, y: 0, version: 1, editor: 'gm', data };
      await redis.command('HSET', `${prefix}R:fog:tiles`, '1,0', JSON.stringify(misfiled));
      const r = await gmRoom();
      const gm = await r.join('gm', 'gm');
      await r.send(gm, { kind: 'upsert', element: inside });

      const p1 = await r.join('p1', 'player');
      await r.send(p1, { kind: 'request-snapshot' });

      expect(seen(p1).filter((line) => line.startsWith('hub: snapshot'))).toEqual([expected]);
      expect(servedTiles(p1)).toEqual([]);
    },
  );

  it('withholds every element from players while a revealed base has a damaged tile, until the gm sets the fog up again', async () => {
    const open = { ...definition, base: 'revealed' as const };
    await writeMeta(JSON.stringify({ version: 1, editor: 'gm', definition: open }));
    // Sits where `beyond` is: skipped on a revealed base, it would reveal what it hid.
    await redis.command('HSET', `${prefix}R:fog:tiles`, '1,0', '{"generation":');
    const r = await gmRoom();
    const gm = await r.join('gm', 'gm');
    const p1 = await r.join('p1', 'player');
    p1.sent.length = 0;

    await r.send(gm, { kind: 'upsert', element: inside });
    await r.send(gm, { kind: 'upsert', element: beyond });
    await r.flush(gm);

    expect(seen(p1)).toEqual([]);
    expect(await r.joinedSnapshot('p2', 'player')).toEqual(['hub: snapshot ']);
    expect(await r.joinedSnapshot('gm2', 'gm')).toEqual(['hub: snapshot beyond,inside']);

    // The same generation: the script drops the damaged tile rather than the whole hash.
    await r.send(gm, { kind: 'fog-meta', record: { version: 2, editor: 'gm', definition: open } });
    await r.flush(gm);

    expect(await redis.command('HEXISTS', `${prefix}R:fog:tiles`, '1,0')).toBe(0);
    expect(seen(p1)).toEqual(['gm: fog-meta', 'hub: upsert beyond', 'hub: upsert inside']);
    expect(await r.joinedSnapshot('p3', 'player')).toEqual(['hub: snapshot beyond,inside']);
  });

  it('finds the Redis fog backend from a separately loaded server plugin', async () => {
    // A second evaluation of the plugin module, as a CommonJS host bundle loads it.
    vi.resetModules();
    const fresh = await import('./server');
    const plugin = () =>
      fresh.createFogServerPlugin({
        authorize: ({ role }) => role === 'gm',
        seesUnderFog: (viewer) => viewer.role === 'gm',
      });
    const first = await room(plugin());
    const gm = await first.join('gm', 'gm');
    const record = { version: 2, editor: 'gm', definition };
    await first.send(gm, { kind: 'fog-meta', record });
    const tile = { generation: 'g', x: 0, y: 0, version: 1, editor: 'gm', data: allRevealed };
    await first.send(gm, { kind: 'fog-patch', generation: 'g', tiles: [tile] });
    await first.send(gm, { kind: 'upsert', element: inside });
    await first.send(gm, { kind: 'upsert', element: beyond });

    const stored = async (key: string, field: string) =>
      JSON.parse(String(await redis.command('HGET', `${prefix}R:fog:${key}`, field))) as unknown;
    expect(await stored('meta', 'current')).toEqual(record);
    expect(await stored('tiles', '0,0')).toEqual(tile);

    const second = await room(plugin());
    const p1 = await second.join('p1', 'player');
    await second.send(p1, { kind: 'request-snapshot' });

    expect(seen(p1).filter((line) => line.startsWith('hub: snapshot'))).toEqual([
      'hub: snapshot inside',
    ]);
    expect(servedTiles(p1)).toEqual(['0,0']);
  });
});
