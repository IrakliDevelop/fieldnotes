import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShape } from '@fieldnotes/core';
import { createCurrentCapabilities, type SyncElement, type SyncOp } from '@fieldnotes/sync';
import { RedisHubBackend } from '@fieldnotes/sync-redis';
import { SyncHub, type Connection } from '@fieldnotes/sync-server';
import { FogBackendServiceKey, createFogBackendPlugin } from './redis';
import { fogEncodeBase64 } from './index';
import { createFogServerPlugin } from './server';
import { RespClient, deleteKeys, hashClient, text } from './test-support/resp-client';

/** Opt-in like the other Redis suites: skipped without `REDIS_URL`. */
const redisUrl = process.env['REDIS_URL'];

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
  const redis = new RespClient();
  const hubs: SyncHub[] = [];
  let prefix = '';

  beforeAll(() => redis.connect(redisUrl ?? ''));
  afterAll(() => redis.close());

  beforeEach(() => {
    prefix = `fieldnotes-it:${randomUUID()}:room:`;
  });

  afterEach(async () => {
    for (const hub of hubs.splice(0)) hub.close();
    await deleteKeys(redis, prefix);
  });

  const writeMeta = (meta: string) =>
    redis.command(['HSET', `${prefix}R:fog:meta`, 'current', meta]);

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
    ['covered', allRevealed, 'hub: snapshot far'],
    // The field it sits under is damaged, so a revealed base cannot say what that tile hid.
    ['revealed', allHidden, 'hub: snapshot '],
  ] as const)(
    'never serves a tile filed under another coordinate on a %s base, but serves its neighbour',
    async (base, data, expected) => {
      // A third tile column holds the control: `far` sits in tile 2,0.
      const bounds = { ...definition.bounds, w: 384 };
      const meta = { version: 1, editor: 'gm', definition: { ...definition, bounds, base } };
      await writeMeta(JSON.stringify(meta));
      // Claims tile 0,0 from the 1,0 field; served, it would flip the base over `inside`.
      const misfiled = { generation: 'g', x: 0, y: 0, version: 1, editor: 'gm', data };
      const control = { ...misfiled, x: 2 };
      await redis.command(['HSET', `${prefix}R:fog:tiles`, '1,0', JSON.stringify(misfiled)]);
      await redis.command(['HSET', `${prefix}R:fog:tiles`, '2,0', JSON.stringify(control)]);
      const r = await gmRoom();
      const gm = await r.join('gm', 'gm');
      await r.send(gm, { kind: 'upsert', element: inside });
      await r.send(gm, { kind: 'upsert', element: shape('far', 300) });

      const p1 = await r.join('p1', 'player');
      await r.send(p1, { kind: 'request-snapshot' });

      expect(seen(p1).filter((line) => line.startsWith('hub: snapshot'))).toEqual([expected]);
      expect(servedTiles(p1)).toEqual(['2,0']);
    },
  );

  it('withholds every element from players while a revealed base has a damaged tile, until the gm sets the fog up again', async () => {
    const open = { ...definition, base: 'revealed' as const };
    await writeMeta(JSON.stringify({ version: 1, editor: 'gm', definition: open }));
    // Sits where `beyond` is: skipped on a revealed base, it would reveal what it hid.
    await redis.command(['HSET', `${prefix}R:fog:tiles`, '1,0', '{"generation":']);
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

    expect(await redis.command(['HEXISTS', `${prefix}R:fog:tiles`, '1,0'])).toBe(0);
    // Redis returns hash fields in no fixed order, so neither do the upserts.
    expect(seen(p1)[0]).toBe('gm: fog-meta');
    expect(seen(p1).slice(1).sort()).toEqual(['hub: upsert beyond', 'hub: upsert inside']);
    expect(await r.joinedSnapshot('p3', 'player')).toEqual(['hub: snapshot beyond,inside']);
  });

  it('leaves a tile written after the meta change read the tiles, on the same generation', async () => {
    await writeMeta(JSON.stringify({ version: 1, editor: 'gm', definition }));
    const tiles = `${prefix}R:fog:tiles`;
    const early = { generation: 'g', x: 0, y: 0, version: 1, editor: 'gm', data: allRevealed };
    await redis.command(['HSET', tiles, '0,0', JSON.stringify(early)]);
    const firstRow = new Uint8Array(2048);
    firstRow.fill(0xff, 0, 16);
    const late = { ...early, version: 2, data: fogEncodeBase64(firstRow) };
    const added = { ...late, x: 1 };
    const client = hashClient(redis);
    // Another relay's patch lands between the caller's read of the tiles and the script.
    const racing = {
      ...client,
      hGetAll: async (key: string) => {
        const read = await client.hGetAll(key);
        if (key === tiles) {
          await redis.command([
            'HSET',
            tiles,
            '0,0',
            JSON.stringify(late),
            '1,0',
            JSON.stringify(added),
          ]);
        }
        return read;
      },
    };
    const backend = new RedisHubBackend(racing, {
      keyPrefix: prefix,
      plugins: [createFogBackendPlugin()],
    });
    const grown = { ...definition, bounds: { ...definition.bounds, w: 384 } };

    const result = await backend
      .getService(FogBackendServiceKey)
      ?.applyMeta('R', { version: 2, editor: 'gm', definition: grown });

    expect(result).toEqual({ accepted: true });
    expect(JSON.parse(text(await redis.command(['HGET', tiles, '0,0'])))).toEqual(late);
    expect(JSON.parse(text(await redis.command(['HGET', tiles, '1,0'])))).toEqual(added);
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
      JSON.parse(text(await redis.command(['HGET', `${prefix}R:fog:${key}`, field]))) as unknown;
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
