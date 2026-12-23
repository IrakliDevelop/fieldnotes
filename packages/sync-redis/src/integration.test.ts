import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { createClient } from 'redis';
import { createNote, createShape, ElementStore } from '@fieldnotes/core';
import {
  createSyncServer,
  InMemoryHubFanout,
  SyncHub,
  type Authenticate,
  type Authorize,
  type CreateSyncServerOptions,
} from '@fieldnotes/sync-server';
import {
  SyncClient,
  WebSocketTransport,
  createCurrentCapabilities,
  type FogMetaRecord,
  type FogTileRecord,
  type LayerRecord,
  type SyncElement,
} from '@fieldnotes/sync';
import { RedisHubBackend, RedisHubFanout, type RedisHashClient } from './index';
import { createFogBackendPlugin, FogBackendServiceKey } from '@fieldnotes/vtt/redis';
import { createFogServerPlugin } from '@fieldnotes/vtt/server';
import { emulateElementScript } from './test-support/element-scripts-fake';

class FakeRedis implements RedisHashClient {
  store = new Map<string, Map<string, string>>();
  private hash(key: string): Map<string, string> {
    let m = this.store.get(key);
    if (!m) {
      m = new Map();
      this.store.set(key, m);
    }
    return m;
  }
  async hGet(key: string, field: string): Promise<string | null> {
    return this.store.get(key)?.get(field) ?? null;
  }
  async hGetAll(key: string): Promise<Record<string, string>> {
    const m = this.store.get(key);
    return m ? Object.fromEntries(m) : {};
  }
  async hSet(key: string, field: string, value: string): Promise<number> {
    this.hash(key).set(field, value);
    return 1;
  }
  async hDel(key: string, field: string): Promise<number> {
    this.store.get(key)?.delete(field);
    return 1;
  }
  async del(key: string): Promise<number> {
    this.store.delete(key);
    return 1;
  }
  async eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown> {
    const elementResult = emulateElementScript(this.store, script, options);
    if (elementResult !== undefined) return elementResult;
    const [metaKey, tilesKey] = options.keys;
    const incoming = JSON.parse(options.arguments[0] ?? '') as
      FogMetaRecord | FogTileRecord | FogTileRecord[];
    if (!metaKey || !tilesKey) throw new Error('missing keys');
    if (Array.isArray(incoming)) {
      const accepted: FogTileRecord[] = [];
      const corrections: FogTileRecord[] = [];
      for (const tile of incoming) {
        const result = await this.eval(script, {
          keys: options.keys,
          arguments: [JSON.stringify(tile)],
        });
        const row = result as unknown[];
        if (row[0] === 1) accepted.push(tile);
        else if (typeof row[1] === 'string') corrections.push(JSON.parse(row[1]));
      }
      return [
        accepted.length,
        ...accepted.map((record) => JSON.stringify(record)),
        corrections.length,
        ...corrections.map((record) => JSON.stringify(record)),
      ];
    }
    if ('x' in incoming) {
      const metaRaw = this.store.get(metaKey)?.get('current');
      const meta = metaRaw ? (JSON.parse(metaRaw) as FogMetaRecord) : undefined;
      if (!meta?.definition) return [0];
      const field = `${incoming.x},${incoming.y}`;
      const currentRaw = this.store.get(tilesKey)?.get(field);
      const current = currentRaw ? (JSON.parse(currentRaw) as FogTileRecord) : undefined;
      if (
        incoming.generation !== meta.definition.generation ||
        (current && !isNewer(incoming, current))
      ) {
        return [0, currentRaw];
      }
      this.hash(tilesKey).set(field, JSON.stringify(incoming));
      return [1];
    }
    const currentRaw = this.store.get(metaKey)?.get('current');
    const current = currentRaw ? (JSON.parse(currentRaw) as FogMetaRecord) : undefined;
    if (current && !isNewer(incoming, current)) return [0, currentRaw];
    this.hash(metaKey).set('current', JSON.stringify(incoming));
    if (
      !incoming.definition ||
      !current?.definition ||
      current.definition.generation !== incoming.definition.generation
    ) {
      this.store.delete(tilesKey);
    }
    return [1];
  }
}

function isNewer(
  a: { version: number; editor: string },
  b: { version: number; editor: string },
): boolean {
  return a.version > b.version || (a.version === b.version && a.editor > b.editor);
}

interface RecordingConnection {
  id: string;
  room: string;
  sent: string[];
  send(message: string): void;
}

function connection(id: string, room: string): RecordingConnection {
  return {
    id,
    room,
    sent: [],
    send(message: string) {
      this.sent.push(message);
    },
  };
}

async function admit(hub: SyncHub, conn: RecordingConnection): Promise<void> {
  await hub.handleMessage(
    conn.id,
    JSON.stringify({
      from: conn.id,
      op: { kind: 'capabilities', capabilities: createCurrentCapabilities([]) },
    }),
  );
  conn.sent.length = 0;
}

describe('RedisHubBackend behind SyncHub', () => {
  it('Redis-backed relay: forwards ops, persists to redis, serves request-snapshot from redis', async () => {
    const fake = new FakeRedis();
    const hub = new SyncHub({ backend: new RedisHubBackend(fake) });

    const a = connection('A', 'R');
    const b = connection('B', 'R');
    hub.addConnection(a);
    hub.addConnection(b);
    await admit(hub, a);
    await admit(hub, b);

    const el = {
      ...createShape({ index: 'a0', position: { x: 1, y: 2 }, size: { w: 3, h: 4 } }),
      id: 'e1',
    };
    await hub.handleMessage(
      'A',
      JSON.stringify({ from: 'A', op: { kind: 'upsert', element: el } }),
    );

    // (a) C1 forward path still works Redis-backed: B received the forwarded upsert.
    expect(b.sent).toHaveLength(1);
    const forwarded = JSON.parse(b.sent[0] ?? '');
    expect(forwarded.op.kind).toBe('upsert');
    expect(forwarded.op.element.id).toBe('e1');

    // (b) the element was persisted to redis.
    const fromRedis = await new RedisHubBackend(fake).snapshot('R');
    expect(fromRedis.elements.map((e) => e.id)).toEqual(['e1']);

    await hub.handleMessage('B', JSON.stringify({ from: 'B', op: { kind: 'request-snapshot' } }));

    const last = JSON.parse(b.sent[b.sent.length - 1] ?? '');
    expect(last.from).toBe('hub');
    expect(last.op.kind).toBe('snapshot');
    expect(last.op.to).toBe('B');
    expect(last.op.elements.map((e: { id: string }) => e.id)).toEqual(['e1']);
    expect(last.op.elements[0].position).toEqual({ x: 1, y: 2 });
  });

  it('restart through the hub: a fresh hub over the same redis serves persisted state', async () => {
    const fake = new FakeRedis();
    const hub1 = new SyncHub({ backend: new RedisHubBackend(fake) });
    const a = connection('A', 'R');
    hub1.addConnection(a);
    await admit(hub1, a);
    const el = {
      ...createShape({ index: 'a0', position: { x: 5, y: 6 }, size: { w: 7, h: 8 } }),
      id: 'e1',
    };
    await hub1.handleMessage(
      'A',
      JSON.stringify({ from: 'A', op: { kind: 'upsert', element: el } }),
    );

    const hub2 = new SyncHub({ backend: new RedisHubBackend(fake) });
    const c = connection('C', 'R');
    hub2.addConnection(c);
    await admit(hub2, c);
    await hub2.handleMessage('C', JSON.stringify({ from: 'C', op: { kind: 'request-snapshot' } }));

    expect(c.sent).toHaveLength(1);
    const snap = JSON.parse(c.sent[0] ?? '');
    expect(snap.op.kind).toBe('snapshot');
    expect(snap.op.to).toBe('C');
    expect(snap.op.elements.map((e: { id: string }) => e.id)).toEqual(['e1']);
  });

  it('a stale hub instance cannot overwrite newer shared fog state', async () => {
    const fake = new FakeRedis();
    const fanout = new InMemoryHubFanout();
    const hubA = new SyncHub({
      backend: new RedisHubBackend(fake, { plugins: [createFogBackendPlugin()] }),
      plugins: [createFogServerPlugin({ allowAnyWriter: true })],
      fanout,
      instanceId: 'hub-a',
    });
    const hubB = new SyncHub({
      backend: new RedisHubBackend(fake, { plugins: [createFogBackendPlugin()] }),
      plugins: [createFogServerPlugin({ allowAnyWriter: true })],
      fanout,
      instanceId: 'hub-b',
    });
    const a = connection('A', 'R');
    const b = connection('B', 'R');
    hubA.addConnection(a);
    hubB.addConnection(b);
    await admit(hubA, a);
    await admit(hubB, b);
    const definition = {
      version: 1 as const,
      generation: 'gen-1',
      bounds: { x: 0, y: 0, w: 128, h: 128 },
      cellSize: 1,
      tileCells: 128 as const,
      base: 'covered' as const,
    };

    await hubA.handleMessage(
      'A',
      JSON.stringify({
        from: 'A',
        op: { kind: 'fog-meta', record: { version: 10, editor: 'Z', definition } },
      }),
    );
    b.sent.length = 0;
    await hubB.handleMessage(
      'B',
      JSON.stringify({
        from: 'B',
        op: { kind: 'fog-meta', record: { version: 6, editor: 'B', definition } },
      }),
    );

    expect(JSON.parse(b.sent[0] ?? '').op.record).toEqual({
      version: 10,
      editor: 'Z',
      definition,
    });
    const inspectionBackend = new RedisHubBackend(fake, { plugins: [createFogBackendPlugin()] });
    expect(
      (await inspectionBackend.getService(FogBackendServiceKey)?.snapshot('R'))?.meta.version,
    ).toBe(10);
    hubA.close();
    hubB.close();
  });
});

/**
 * Opt-in like `redis-fog.integration.test.ts`: runs the element Lua scripts and two hub instances
 * against a real Redis only when `REDIS_URL` is set.
 */
const redisUrl = process.env['REDIS_URL'];

type NodeRedisClient = ReturnType<typeof createClient>;

/** node-redis behind the documented adapter, with `scriptLoad`/`evalSha` so EVALSHA runs. */
function hashClient(client: NodeRedisClient): RedisHashClient {
  return {
    hGetAll: async (key) => ({ ...(await client.hGetAll(key)) }),
    hGet: async (key, field) => {
      const reply = await client.hGet(key, field);
      return typeof reply === 'string' ? reply : null;
    },
    hSet: (key, field, value) => client.hSet(key, field, value),
    hDel: (key, field) => client.hDel(key, field),
    del: (key) => client.del(key),
    eval: (script, options) => client.eval(script, options),
    scriptLoad: async (script) => String(await client.scriptLoad(script)),
    evalSha: (sha, options) => client.evalSha(sha, options),
    expire: (key, seconds) => client.expire(key, seconds),
  };
}

const realShape = (id: string, version: number, x = 0): SyncElement => ({
  ...createShape({ index: 'a0', position: { x, y: 0 }, size: { w: 1, h: 1 } }),
  id,
  version,
});

async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: not met within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe.skipIf(!redisUrl)('RedisHubBackend elements against a real Redis', () => {
  let connection: NodeRedisClient | undefined;
  let keyPrefix = '';

  function client(): NodeRedisClient {
    if (!connection) throw new Error('the integration Redis client is not connected');
    return connection;
  }
  const backend = (options: { ttlSeconds?: number } = {}) =>
    new RedisHubBackend(hashClient(client()), { keyPrefix, ...options });

  beforeAll(async () => {
    connection = createClient({ url: redisUrl });
    await connection.connect();
  });

  afterAll(async () => {
    const open = connection;
    connection = undefined;
    if (open) await open.close();
  });

  beforeEach(() => {
    keyPrefix = `fieldnotes-it:${randomUUID()}:room:`;
  });

  afterEach(async () => {
    const keys = await client().keys(`${keyPrefix}*`);
    if (keys.length > 0) await client().del(keys);
  });

  it('lets exactly one of two backends racing on one id win, in Lua', async () => {
    const [a, b] = [backend(), backend()];
    for (let round = 0; round < 20; round++) {
      const id = `e${round}`;
      const created = await Promise.all([
        a.applyElement('R', { kind: 'upsert', element: realShape(id, 1, 1) }, null),
        b.applyElement('R', { kind: 'upsert', element: realShape(id, 1, 2) }, null),
      ]);
      expect(created.filter((r) => r.ok)).toHaveLength(1);
      const edited = await Promise.all([
        a.applyElement('R', { kind: 'upsert', element: realShape(id, 2, 3) }, { version: 1 }),
        b.applyElement('R', { kind: 'upsert', element: realShape(id, 2, 4) }, { version: 1 }),
      ]);
      expect(edited.filter((r) => r.ok)).toHaveLength(1);
      const stored = await a.getRecord('R', id);
      expect(edited.find((r) => !r.ok)).toEqual({ ok: false, current: stored });
    }
  });

  it('lets exactly one of two backends racing equal-version writes with different editors win', async () => {
    const [a, b] = [backend(), backend()];
    const stamped = (id: string, editor: string): SyncElement => ({
      ...realShape(id, 5),
      editor,
    });
    const base = { version: 5, editor: 'a' };
    for (let round = 0; round < 20; round++) {
      const id = `e${round}`;
      await a.applyElement('R', { kind: 'upsert', element: stamped(id, 'a') }, null);
      const results = await Promise.all([
        a.applyElement('R', { kind: 'upsert', element: stamped(id, 'z') }, base),
        b.applyElement('R', { kind: 'upsert', element: stamped(id, 'm') }, base),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const winner = results[0]?.ok ? 'z' : 'm';
      expect(await a.getRecord('R', id)).toEqual({ kind: 'element', element: stamped(id, winner) });
    }
  });

  it('stores tombstones, clears through the script and refuses a mismatched clear', async () => {
    const hub = backend();
    await hub.applyElement('R', { kind: 'upsert', element: realShape('a', 1) }, null);
    await hub.applyElement('R', { kind: 'upsert', element: realShape('b', 3) }, null);
    const removedAt = Date.now();
    const tomb = (id: string, version: number) => ({
      id,
      version,
      editor: 'gm',
      removedAt,
      ownerId: 'p1',
      removedBy: 'gm',
      audience: 'gm',
    });
    expect(
      await hub.applyElement('R', { kind: 'remove', tombstone: tomb('a', 2) }, { version: 1 }),
    ).toEqual({
      ok: true,
    });
    expect(await hub.getRecord('R', 'a')).toEqual({ kind: 'tombstone', tombstone: tomb('a', 2) });
    expect(
      await hub.applyElement('R', { kind: 'upsert', element: realShape('a', 3) }, null),
    ).toEqual({ ok: false, current: { kind: 'tombstone', tombstone: tomb('a', 2) } });

    await expect(
      hub.applyElement(
        'R',
        { kind: 'clear', tombstones: [tomb('a', 4)], expected: new Map([['b', { version: 3 }]]) },
        null,
      ),
    ).rejects.toThrow('clear tombstones must match the expected ids');
    expect(
      await hub.applyElement(
        'R',
        { kind: 'clear', tombstones: [tomb('b', 3)], expected: new Map([['b', { version: 2 }]]) },
        null,
      ),
    ).toEqual({ ok: false, current: { kind: 'element', element: realShape('b', 3) } });
    expect(
      await hub.applyElement(
        'R',
        { kind: 'clear', tombstones: [tomb('b', 4)], expected: new Map([['b', { version: 3 }]]) },
        null,
      ),
    ).toEqual({ ok: true });
    expect(await hub.snapshot('R')).toEqual({
      elements: [],
      tombstones: expect.arrayContaining([tomb('a', 2), tomb('b', 4)]),
    });
  });

  const unreadable: [string, string | Buffer][] = [
    ['an empty object', '{}'],
    ['an array', '[]'],
    ['an invalid element', '{"id":"bad","version":3}'],
    ['null', 'null'],
    ['not JSON', 'not json'],
    ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
  ];

  it.each(unreadable)('upserts over an unreadable stored element (%s)', async (_name, raw) => {
    const hub = backend();
    await hub.applyElement('R', { kind: 'upsert', element: realShape('good', 1) }, null);
    await client().hSet(`${keyPrefix}R`, 'bad', raw);
    expect(await hub.getRecord('R', 'bad')).toBeUndefined();
    expect(
      await hub.applyElement('R', { kind: 'upsert', element: realShape('bad', 1) }, null),
    ).toEqual({ ok: true });
    expect(await hub.getRecord('R', 'bad')).toEqual({
      kind: 'element',
      element: realShape('bad', 1),
    });
  });

  it.each(unreadable)('clears past an unreadable stored element (%s)', async (_name, raw) => {
    const hub = backend();
    await hub.applyElement('R', { kind: 'upsert', element: realShape('good', 1) }, null);
    await client().hSet(`${keyPrefix}R`, 'bad', raw);
    const { elements } = await hub.snapshot('R');
    const tombstone = { id: 'good', version: 2, editor: 'gm', removedAt: Date.now() };
    const clear = {
      kind: 'clear' as const,
      tombstones: [tombstone],
      expected: new Map(elements.map((e) => [e.id, { version: e.version }])),
    };
    expect(await hub.applyElement('R', clear, null)).toEqual({ ok: true });
    expect(await client().hGetAll(`${keyPrefix}R`)).toEqual({});
    expect(await hub.snapshot('R')).toEqual({ elements: [], tombstones: [tombstone] });
  });

  it('upserts over an unreadable stored tombstone', async () => {
    const hub = backend();
    await client().hSet(`${keyPrefix}R:tombstones`, 'bad', '{"version":5}');
    expect(await hub.getRecord('R', 'bad')).toBeUndefined();
    expect(
      await hub.applyElement('R', { kind: 'upsert', element: realShape('bad', 6) }, null),
    ).toEqual({ ok: true });
    expect(await hub.getRecord('R', 'bad')).toEqual({
      kind: 'element',
      element: realShape('bad', 6),
    });
  });

  it('updates, removes and clears a valid element whose text cjson cannot decode', async () => {
    const hub = backend();
    const note = (version: number): SyncElement => ({
      ...createNote({ position: { x: 0, y: 0 }, index: 'a0' }),
      id: 's',
      text: '\ud83d',
      version,
    });
    const removedAt = Date.now();
    const tombstone = (version: number) => ({ id: 's', version, editor: 'gm', removedAt });
    expect(await hub.applyElement('R', { kind: 'upsert', element: note(1) }, null)).toEqual({
      ok: true,
    });
    expect(await hub.applyElement('R', { kind: 'upsert', element: note(2) }, null)).toEqual({
      ok: false,
      current: { kind: 'element', element: note(1) },
    });
    expect(
      await hub.applyElement('R', { kind: 'upsert', element: note(2) }, { version: 1 }),
    ).toEqual({ ok: true });
    expect(
      await hub.applyElement('R', { kind: 'remove', tombstone: tombstone(3) }, { version: 2 }),
    ).toEqual({ ok: true });
    expect(await hub.getRecord('R', 's')).toEqual({ kind: 'tombstone', tombstone: tombstone(3) });
    expect(
      await hub.applyElement(
        'R',
        { kind: 'upsert', element: note(4) },
        { version: 3, editor: 'gm' },
      ),
    ).toEqual({ ok: true });
    expect(await hub.applyElement('R', { kind: 'upsert', element: note(5) }, null)).toEqual({
      ok: false,
      current: { kind: 'element', element: note(4) },
    });
    const clear = {
      kind: 'clear' as const,
      tombstones: [tombstone(5)],
      expected: new Map([['s', { version: 4 }]]),
    };
    expect(await hub.applyElement('R', clear, null)).toEqual({ ok: true });
    expect(await hub.snapshot('R')).toEqual({ elements: [], tombstones: [tombstone(5)] });
  });

  it('countElements counts live elements only, through removes and clears', async () => {
    const hub = backend();
    expect(await hub.countElements('unknown')).toBe(0);
    for (const id of ['a', 'b', 'c']) {
      await hub.applyElement('R', { kind: 'upsert', element: realShape(id, 1) }, null);
    }
    const tomb = (id: string, version: number) => ({
      id,
      version,
      editor: 'gm',
      removedAt: Date.now(),
    });
    await hub.applyElement('R', { kind: 'remove', tombstone: tomb('t', 1) }, null);
    expect(await hub.countElements('R')).toBe(3);
    await hub.applyElement('R', { kind: 'remove', tombstone: tomb('a', 2) }, { version: 1 });
    expect(await hub.countElements('R')).toBe(2);
    const clear = {
      kind: 'clear' as const,
      tombstones: [tomb('b', 2), tomb('c', 2)],
      expected: new Map([
        ['b', { version: 1 }],
        ['c', { version: 1 }],
      ]),
    };
    expect(await hub.applyElement('R', clear, null)).toEqual({ ok: true });
    expect(await hub.countElements('R')).toBe(0);
  });

  it('migrates a pre-F1 room in HGETALL order, idempotently across two instances', async () => {
    const roomKey = `${keyPrefix}R`;
    for (const id of ['north', 'west', 'east']) {
      const stored: Record<string, unknown> = { ...realShape(id, 1), zIndex: 0 };
      delete stored['index'];
      delete stored['version'];
      await client().hSet(roomKey, id, JSON.stringify(stored));
    }
    const hgetallOrder = Object.keys(await client().hGetAll(roomKey));

    const [first, second] = await Promise.all([backend().snapshot('R'), backend().snapshot('R')]);
    const byIndex = [...first.elements].sort((x, y) => (x.index < y.index ? -1 : 1));
    expect(byIndex.map((e) => e.id)).toEqual(hgetallOrder);
    expect(new Set(byIndex.map((e) => e.index)).size).toBe(3);
    expect(byIndex.every((e) => e.version === 1 && !('zIndex' in e))).toBe(true);
    expect(second.elements).toEqual(first.elements);

    const migrated = await client().hGetAll(roomKey);
    await backend().snapshot('R');
    expect(await client().hGetAll(roomKey)).toEqual(migrated);
  });

  it('expires old tombstones in Lua and keeps fresh ones', async () => {
    const hub = new RedisHubBackend(hashClient(client()), {
      keyPrefix,
      tombstoneRetentionMs: 60_000,
    });
    const now = Date.now();
    const old = { id: 'old', version: 2, editor: 'gm', removedAt: now - 120_000 };
    const fresh = { id: 'fresh', version: 2, editor: 'gm', removedAt: now };
    for (const tombstone of [old, fresh]) {
      await hub.applyElement('R', { kind: 'remove', tombstone }, null);
    }

    expect(await hub.snapshot('R')).toEqual({ elements: [], tombstones: [fresh] });
    expect(Object.keys(await client().hGetAll(`${keyPrefix}R:tombstones`))).toEqual(['fresh']);
  });

  it('ttlSeconds refreshes the tombstone key', async () => {
    const hub = backend({ ttlSeconds: 120 });
    const removedAt = Date.now();
    await hub.applyElement(
      'R',
      { kind: 'remove', tombstone: { id: 't', version: 1, editor: 'gm', removedAt } },
      null,
    );
    const ttl = await client().ttl(`${keyPrefix}R:tombstones`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(120);
  });

  describe('layer records', () => {
    const live = (id: string, version: number): LayerRecord => ({
      id,
      version,
      editor: 'gm',
      definition: { id, name: id, visible: true, locked: false, order: 0, opacity: 1 },
    });
    const removal = (id: string, version: number): LayerRecord => ({ id, version, editor: 'gm' });
    const layersKey = () => `${keyPrefix}R:layers`;
    const retained = () =>
      new RedisHubBackend(hashClient(client()), { keyPrefix, tombstoneRetentionMs: 1_000 });
    const byId = (records: LayerRecord[]) => [...records].sort((x, y) => (x.id < y.id ? -1 : 1));

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: 10_000 });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('drops removals older than the retention in Lua and keeps fresh ones and live layers', async () => {
      const hub = retained();
      await hub.applyLayerRecord('R', removal('old', 2));
      await hub.applyLayerRecord('R', live('live', 1));
      vi.setSystemTime(10_900);
      await hub.applyLayerRecord('R', removal('fresh', 2));
      vi.setSystemTime(11_001);

      expect(byId(await hub.layerRecords('R'))).toEqual([removal('fresh', 2), live('live', 1)]);
      expect(Object.keys(await client().hGetAll(layersKey())).sort()).toEqual(['fresh', 'live']);
      expect(await hub.getLayerRecord('R', 'fresh')).toEqual(removal('fresh', 2));
    });

    it('stamps a stored removal without removedAt on first read; it expires one retention later', async () => {
      const hub = retained();
      const old = live('live', 1);
      const legacy = { ...old, note: 'x', definition: { ...old.definition, extra: 1 } };
      await client().hSet(layersKey(), 'gone', JSON.stringify(removal('gone', 3)));
      await client().hSet(layersKey(), 'live', JSON.stringify(legacy));
      vi.setSystemTime(50_000);

      expect(byId(await hub.layerRecords('R'))).toEqual([removal('gone', 3), legacy]);
      expect(JSON.parse((await client().hGet(layersKey(), 'gone')) ?? '')).toEqual({
        ...removal('gone', 3),
        removedAt: 50_000,
      });
      vi.setSystemTime(51_000);
      expect(byId(await hub.layerRecords('R'))).toEqual([removal('gone', 3), legacy]);
      vi.setSystemTime(51_001);
      expect(await hub.layerRecords('R')).toEqual([legacy]);
      expect(Object.keys(await client().hGetAll(layersKey()))).toEqual(['live']);
    });

    it.each([
      ['an expired removal', { ...removal('L', 2), removedAt: 0 }],
      ['an unstamped removal', removal('L', 2)],
    ])('keeps a layer re-created over %s after layerRecords read it', async (_name, stored) => {
      await client().hSet(layersKey(), 'L', JSON.stringify(stored));
      const recreated = JSON.stringify(live('L', 3));
      const inner = hashClient(client());
      const racing: RedisHashClient = {
        ...inner,
        hGetAll: async (key) => {
          const result = await inner.hGetAll(key);
          await client().hSet(layersKey(), 'L', recreated);
          return result;
        },
      };

      await new RedisHubBackend(racing, { keyPrefix, tombstoneRetentionMs: 1_000 }).layerRecords(
        'R',
      );

      expect(await client().hGet(layersKey(), 'L')).toBe(recreated);
    });

    it.each([
      ['an older upsert under a newer removal', removal('L', 3), live('L', 2)],
      ['an older removal under a newer upsert', live('L', 3), removal('L', 2)],
    ])('keeps a newer record stored between the read and %s', async (_name, newer, older) => {
      await client().hSet(layersKey(), 'L', JSON.stringify(live('L', 1)));
      const newerRaw = JSON.stringify(newer);
      const inner = hashClient(client());
      let calls = 0;
      const racing: RedisHashClient = {
        ...inner,
        scriptLoad: undefined,
        evalSha: undefined,
        eval: async (script, options) => {
          const reply = await inner.eval(script, options);
          if (++calls === 1) await client().hSet(layersKey(), 'L', newerRaw);
          return reply;
        },
      };

      const stored = await new RedisHubBackend(racing, { keyPrefix }).applyLayerRecord('R', older);

      expect(stored).toEqual(newer);
      expect(calls).toBe(2);
      expect(await client().hGet(layersKey(), 'L')).toBe(newerRaw);
    });

    it('overwrites a stored layer value that is not valid UTF-8', { timeout: 2_000 }, async () => {
      await client().hSet(layersKey(), 'L', Buffer.from([0x7b, 0xff, 0x7d]));

      expect(await backend().applyLayerRecord('R', live('L', 1))).toBeUndefined();
      expect(await backend().getLayerRecord('R', 'L')).toEqual(live('L', 1));
    });

    it('a hub whose fanout read went stale cannot overwrite a newer layer stored by another hub', async () => {
      vi.useRealTimers();
      await client().hSet(layersKey(), 'L', JSON.stringify(live('L', 1)));
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = false;
      const inner = hashClient(client());
      const holding: RedisHashClient = {
        ...inner,
        hGet: async (key, field) => {
          const result = await inner.hGet(key, field);
          if (!held) {
            held = true;
            await gate;
          }
          return result;
        },
      };
      const backendB = new RedisHubBackend(holding, { keyPrefix });
      const applyB = backendB.applyLayerRecord.bind(backendB);
      let staleApplied: (pending: Promise<unknown>) => void = () => undefined;
      const staleApply = new Promise<unknown>((resolve) => {
        staleApplied = resolve;
      });
      backendB.applyLayerRecord = (room, record) => {
        const pending = applyB(room, record);
        if (record.version === 2) staleApplied(pending);
        return pending;
      };
      const fanout = new InMemoryHubFanout();
      const hubA = new SyncHub({ backend: backend(), fanout, instanceId: 'hub-a' });
      const hubB = new SyncHub({ backend: backendB, fanout, instanceId: 'hub-b' });
      const a: RecordingConnection = { id: 'A', room: 'R', sent: [], send: () => undefined };
      hubA.addConnection(a);
      await admit(hubA, a);
      const send = (version: number) =>
        hubA.handleMessage(
          'A',
          JSON.stringify({
            from: 'A',
            op: { kind: 'layer-upsert', layer: live('L', 1).definition, version, editor: 'A' },
          }),
        );

      await send(2);
      await send(3);
      release();
      await staleApply;

      expect(JSON.parse((await client().hGet(layersKey(), 'L')) ?? '')).toMatchObject({
        version: 3,
        editor: 'A',
      });
      hubA.close();
      hubB.close();
    });

    it('countLayerRecords counts live layers and kept removals until a removal expires', async () => {
      const hub = retained();
      expect(await hub.countLayerRecords('R')).toBe(0);
      await hub.applyLayerRecord('R', live('live', 1));
      await hub.applyLayerRecord('R', removal('gone', 2));
      expect(await hub.countLayerRecords('R')).toBe(2);
      vi.setSystemTime(11_001);
      await hub.layerRecords('R');
      expect(await hub.countLayerRecords('R')).toBe(1);
    });

    it('gives two backends racing on a first read one layer store id', async () => {
      const [first, second] = await Promise.all([
        backend().layerStoreId('R'),
        backend().layerStoreId('R'),
      ]);
      expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(second).toBe(first);
    });

    it('changes the layer store id when the room keys are deleted', async () => {
      const hub = backend();
      await hub.applyLayerRecord('R', live('live', 1));
      const id = await hub.layerStoreId('R');
      const keys = await client().keys(`${keyPrefix}*`);
      await client().del(keys);

      const next = await hub.layerStoreId('R');
      expect(next).toMatch(/^[0-9a-f-]{36}$/);
      expect(next).not.toBe(id);
      expect(await hub.layerRecords('R')).toEqual([]);
    });

    it('countLayerRecords leaves out the layer store id', async () => {
      const hub = backend();
      await hub.layerStoreId('R');
      expect(await hub.countLayerRecords('R')).toBe(0);
      await hub.applyLayerRecord('R', live('live', 1));
      expect(await hub.countLayerRecords('R')).toBe(1);
      expect(await hub.layerRecords('R')).toEqual([live('live', 1)]);
    });

    it('expires an id-only layers hash with ttlSeconds and keeps an existing expiry', async () => {
      await backend({ ttlSeconds: 120 }).layerStoreId('R');
      const ttl = await client().ttl(layersKey());
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(120);
      await client().expire(layersKey(), 5);
      await backend({ ttlSeconds: 120 }).layerStoreId('R');
      const kept = await client().ttl(layersKey());
      expect(kept).toBeGreaterThan(0);
      expect(kept).toBeLessThanOrEqual(5);
    });

    it('SyncHub with maxLayersPerRoom 1 keeps one record through create/remove churn', async () => {
      vi.useRealTimers();
      const hub = new SyncHub({ backend: backend(), maxLayersPerRoom: 1 });
      const a: RecordingConnection = { id: 'A', room: 'R', sent: [], send: () => undefined };
      hub.addConnection(a);
      await admit(hub, a);
      const send = (op: unknown) => hub.handleMessage('A', JSON.stringify({ from: 'A', op }));
      for (let i = 0; i < 50; i++) {
        const { definition } = live(`n${i}`, 1);
        await send({ kind: 'layer-upsert', layer: definition, version: 1, editor: 'A' });
        await send({ kind: 'layer-remove', id: `n${i}`, version: 2, editor: 'A' });
      }

      expect(Object.keys(await client().hGetAll(layersKey()))).toEqual(['n0']);
      hub.close();
    });
  });

  describe('two SyncHub instances with RedisHubFanout', () => {
    const authenticate: Authenticate = ({ token }) =>
      token ? { userId: token, role: token === 'gm' ? 'gm' : 'player' } : null;
    const authorize: Authorize = ({ role, op, currentElement, userId }) =>
      role === 'gm' ||
      (op.kind !== 'clear' && (!currentElement || currentElement.ownerId === userId));
    const cleanup: (() => unknown)[] = [];

    afterEach(async () => {
      for (const step of cleanup.reverse()) await step();
      cleanup.length = 0;
    });

    async function startHubs(
      options: Pick<
        CreateSyncServerOptions,
        'canRead' | 'authenticate' | 'resolvePresenceAudience' | 'canReadLayer'
      > = {},
    ): Promise<[number, number]> {
      const channel = `${keyPrefix}fanout`;
      const ports: number[] = [];
      for (let i = 0; i < 2; i++) {
        const subscriber = client().duplicate();
        await subscriber.connect();
        cleanup.push(() => subscriber.close());
        const fanout = new RedisHubFanout(
          { publish: (c, m) => client().publish(c, m) },
          { subscribe: (c, listener) => subscriber.subscribe(c, listener) },
          { channel },
        );
        const server = createSyncServer({
          port: 0,
          backend: backend(),
          fanout,
          authenticate,
          authorize,
          resolveAudience: ({ element }) => element.audience,
          resolvePresenceAudience: () => undefined,
          canReadLayer: () => true,
          ...options,
        });
        cleanup.push(() => server.close());
        ports.push((server.wss.address() as AddressInfo).port);
      }
      await waitFor(async () => (await client().pubSubNumSub(channel))[channel] === 2);
      const [a = 0, b = 0] = ports;
      return [a, b];
    }

    function connect(port: number, user: string): ElementStore {
      const transport = new WebSocketTransport(`ws://127.0.0.1:${port}?room=R&token=${user}`);
      const store = new ElementStore();
      const syncClient = new SyncClient({ store, transport, clientId: `${user}-peer` });
      syncClient.start();
      cleanup.push(
        () => transport.close(),
        () => syncClient.stop(),
      );
      return store;
    }

    async function connectRaw(port: number, user: string): Promise<WebSocket> {
      const socket = new WebSocket(`ws://127.0.0.1:${port}?room=R&token=${user}`);
      cleanup.push(() => socket.close());
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
      await new Promise<void>((resolve, reject) => {
        const onMessage = (event: MessageEvent): void => {
          const message = JSON.parse(String(event.data)) as { op?: { kind?: string } };
          if (message.op?.kind !== 'capabilities') return;
          socket.removeEventListener('message', onMessage);
          resolve();
        };
        socket.addEventListener('message', onMessage);
        socket.addEventListener('error', reject, { once: true });
        socket.send(
          JSON.stringify({
            from: `${user}-raw`,
            op: { kind: 'capabilities', capabilities: createCurrentCapabilities([]) },
          }),
        );
      });
      return socket;
    }

    it('accepts one of two concurrent upserts at the same base version and converges both instances', async () => {
      const [portA, portB] = await startHubs();
      const gmA = connect(portA, 'gm');
      const gmB = connect(portB, 'gm');
      gmA.add(realShape('e', 1));
      await waitFor(() => gmB.getById('e') !== undefined);
      const base = gmA.getById('e')?.version;
      expect(gmB.getById('e')?.version).toBe(base);

      gmA.update('e', { position: { x: 10, y: 10 } });
      gmB.update('e', { position: { x: 20, y: 20 } });

      const hub = backend();
      await waitFor(async () => {
        const stored = await hub.getRecord('R', 'e');
        if (stored?.kind !== 'element') return false;
        return [gmA, gmB].every(
          (store) =>
            store.getById('e')?.version === stored.element.version &&
            store.getById('e')?.position.x === stored.element.position.x,
        );
      });
      const stored = await hub.getRecord('R', 'e');
      expect(stored?.kind === 'element' && stored.element.version).toBe(Number(base) + 1);
      expect([10, 20]).toContain(stored?.kind === 'element' && stored.element.position.x);
    });

    it('converges every client on Redis when two instances race equal-version writes with different editors', async () => {
      const [portA, portB] = await startHubs();
      const watchers = [connect(portA, 'gm'), connect(portB, 'gm')];
      const writerA = await connectRaw(portA, 'gm');
      const writerB = await connectRaw(portB, 'gm');
      const send = (socket: WebSocket, id: string, editor: string, x: number): void =>
        socket.send(
          JSON.stringify({
            from: 'gm-raw',
            op: { kind: 'upsert', element: { ...realShape(id, 5, x), editor } },
          }),
        );
      const hub = backend();
      const ids = Array.from({ length: 10 }, (_, i) => `r${i}`);
      for (const id of ids) send(writerA, id, 'a', 1);
      await waitFor(async () => (await hub.snapshot('R')).elements.length === ids.length);

      for (const id of ids) {
        send(writerA, id, 'z', 26);
        send(writerB, id, 'm', 13);
      }

      await waitFor(async () => {
        const { elements } = await hub.snapshot('R');
        return elements.every(
          (stored) =>
            stored.editor === 'z' &&
            watchers.every((store) => store.getById(stored.id)?.position.x === 26),
        );
      });
    });

    it('filters each Redis fanout element while retaining a readable orphan relation', async () => {
      const [portA, portB] = await startHubs({
        canRead: ({ role, audience }) => audience !== 'private' || role === 'gm',
      });
      const gm = await connectRaw(portA, 'gm');
      const player = connect(portB, 'player');
      const parent = {
        ...realShape('private-parent', 1),
        audience: 'private',
        data: { label: 'private-parent-payload-sentinel' },
      };
      const child = { ...realShape('public-child', 1), parentId: parent.id };
      const privateChild = {
        ...realShape('private-child', 1),
        audience: 'private',
        data: { label: 'private-child-payload-sentinel' },
      };
      const barrier = realShape('visible-barrier', 1, 50);
      const send = (element: SyncElement): void =>
        gm.send(JSON.stringify({ from: 'gm-raw', op: { kind: 'upsert', element } }));

      send(parent);
      send(child);
      send(privateChild);
      send(barrier);
      await waitFor(() => player.getById(barrier.id) !== undefined);
      expect(player.getById(parent.id)).toBeUndefined();
      expect(player.getById(privateChild.id)).toBeUndefined();
      expect(player.getById(child.id)).toMatchObject({ parentId: parent.id });
      expect(player.getAll().map((element) => element.id)).toEqual([barrier.id]);
      expect(player.getElementsByType('shape').map((element) => element.id)).toEqual([barrier.id]);
      expect(player.queryRect({ x: 0, y: 0, w: 100, h: 100 }).map((element) => element.id)).toEqual(
        [barrier.id],
      );
      expect(JSON.stringify(player.getAll())).not.toContain('private-parent-payload-sentinel');
      expect(JSON.stringify(player.getAll())).not.toContain('private-child-payload-sentinel');

      send(realShape(parent.id, 2));
      await waitFor(
        () =>
          player
            .queryRect({ x: 0, y: 0, w: 100, h: 100 })
            .map((element) => element.id)
            .sort()
            .join(',') === 'private-parent,public-child,visible-barrier',
      );
      expect(
        player
          .getAll()
          .map((element) => element.id)
          .sort(),
      ).toEqual(['private-parent', 'public-child', 'visible-barrier']);
      expect(player.getElementsByType('shape')).toHaveLength(3);
      expect(player.getById(privateChild.id)).toBeUndefined();
      expect(JSON.stringify(player.getAll())).not.toContain('private-parent-payload-sentinel');
      expect(JSON.stringify(player.getAll())).not.toContain('private-child-payload-sentinel');
      const snapshot = await backend().snapshot('R');
      expect(snapshot.elements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: child.id, parentId: parent.id }),
          expect.objectContaining({ id: parent.id }),
          expect.objectContaining({ id: privateChild.id }),
        ]),
      );
    });

    describe('presence and layer read filters, player on hub B', () => {
      const layer = (id: string, name: string) => ({
        id,
        name,
        visible: true,
        locked: false,
        order: 0,
        opacity: 1,
      });
      const upsert = (id: string, version: number, name: string) => ({
        kind: 'layer-upsert',
        layer: layer(id, name),
        version,
        editor: 'dm',
      });

      function record(socket: WebSocket): string[] {
        const frames: string[] = [];
        socket.addEventListener('message', (event) => frames.push(String(event.data)));
        return frames;
      }

      async function room() {
        const [portA, portB] = await startHubs({
          authenticate: ({ token }) =>
            token ? { userId: token, role: token.startsWith('dm') ? 'dm' : 'player' } : null,
          canRead: ({ role, audience }) => audience !== 'dm' || role === 'dm',
          resolvePresenceAudience: ({ role }) => (role === 'dm' ? 'dm' : undefined),
          canReadLayer: ({ role, layer }) => role === 'dm' || layer.name !== 'DM Secret',
        });
        const dm = await connectRaw(portA, 'dm');
        const dm2 = record(await connectRaw(portB, 'dm2'));
        const player = record(await connectRaw(portB, 'player'));
        const send = (op: object): void => dm.send(JSON.stringify({ from: 'dm-raw', op }));
        return { portB, dm2, player, send };
      }

      it('keeps DM presence from the player', async () => {
        const { dm2, player, send } = await room();

        send({ kind: 'presence', data: { note: 'dm-presence-marker' } });
        send(upsert('barrier', 1, 'Open'));

        await waitFor(() => player.join().includes('"id":"barrier"'));
        await waitFor(() => dm2.join().includes('"id":"barrier"'));
        expect(dm2.join()).toContain('dm-presence-marker');
        expect(player.join()).not.toContain('dm-presence-marker');
      });

      it('keeps a new hidden layer from the player live and in a later snapshot', async () => {
        const { portB, dm2, player, send } = await room();

        send(upsert('secret', 1, 'DM Secret'));
        send(upsert('barrier', 1, 'Open'));

        await waitFor(() => player.join().includes('"id":"barrier"'));
        await waitFor(() => dm2.join().includes('"id":"barrier"'));
        expect(dm2.join()).toContain('DM Secret');
        expect(player.join()).not.toContain('DM Secret');
        const late = await connectRaw(portB, 'late');
        const lateFrames = record(late);
        late.send(JSON.stringify({ from: 'late-raw', op: { kind: 'request-snapshot' } }));
        await waitFor(() => lateFrames.join().includes('"kind":"snapshot"'));
        expect(lateFrames.join()).toContain('"id":"barrier"');
        expect(lateFrames.join()).not.toContain('DM Secret');
      });

      it('sends the player a layer-remove when a visible layer is renamed to a hidden one', async () => {
        const { player, send } = await room();

        send(upsert('L1', 1, 'Open'));
        send(upsert('L1', 2, 'DM Secret'));
        send(upsert('barrier', 1, 'Open'));

        await waitFor(() => player.join().includes('"id":"barrier"'));
        expect(player.map((m) => JSON.parse(m).op)).toEqual([
          upsert('L1', 1, 'Open'),
          { kind: 'layer-remove', id: 'L1', version: 2, editor: 'dm' },
          upsert('barrier', 1, 'Open'),
        ]);
        expect(player.join()).not.toContain('DM Secret');
      });
    });

    it('never leaves a player-owned element when a player recreate races a GM delete', async () => {
      const [portA, portB] = await startHubs();
      const gm = connect(portA, 'gm');
      const player = await connectRaw(portB, 'p1');
      const corrections: string[] = [];
      player.addEventListener('message', (event) => {
        if (JSON.parse(String(event.data)).from === 'hub') corrections.push(String(event.data));
      });
      const hub = backend();
      const ids = Array.from({ length: 10 }, (_, i) => `x${i}`);
      for (const id of ids) gm.add(realShape(id, 1));
      await waitFor(async () => (await hub.snapshot('R')).elements.length === ids.length);

      for (const id of ids) {
        const element = gm.getById(id);
        gm.remove(id);
        player.send(
          JSON.stringify({
            from: 'p1-peer',
            op: { kind: 'upsert', element: { ...element, version: 5 } },
          }),
        );
      }

      await waitFor(async () => (await hub.snapshot('R')).tombstones.length === ids.length);
      await waitFor(() => corrections.length >= ids.length);
      for (const id of ids) {
        const record = await hub.getRecord('R', id);
        expect(record?.kind).toBe('tombstone');
        expect(gm.getById(id)).toBeUndefined();
      }
    });
  });
});
