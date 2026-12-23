import { afterEach, describe, expect, it } from 'vitest';
import { createShape, type ServiceKey } from '@fieldnotes/core';
import { createCurrentCapabilities, type SyncElement, type SyncOp } from '@fieldnotes/sync';
import { RedisHubBackend, type RedisHashClient } from '@fieldnotes/sync-redis';
import { MemoryHubBackend, SyncHub, type Connection } from '@fieldnotes/sync-server';
import {
  createFogBackendPlugin,
  FOG_META_LWW_SCRIPT,
  FogBackendServiceKey,
  type FogBackendService,
} from './redis';
import { fogEncodeBase64 } from './index';
import { createFogServerPlugin } from './server';

describe('createFogBackendPlugin roomKeys', () => {
  it('declares the fog meta and tiles keys', () => {
    expect(createFogBackendPlugin().roomKeys?.('R')).toEqual(['R:fog:meta', 'R:fog:tiles']);
  });

  it('declares exactly the keys the fog backend writes', async () => {
    const written: string[][] = [];
    const client: RedisHashClient = {
      hGetAll: async () => ({}),
      hGet: async () => null,
      hSet: async () => 0,
      hDel: async () => 0,
      del: async () => 0,
      eval: async (_script, options) => {
        written.push(options.keys);
        return [1];
      },
    };
    const plugin = createFogBackendPlugin();
    const backend = new RedisHubBackend(client, { keyPrefix: 'p:', plugins: [plugin] });
    await backend.getService(FogBackendServiceKey)?.applyMeta('R', { version: 1, editor: 'dm' });
    expect(written).toEqual([plugin.roomKeys?.('p:R')]);
  });
});

describe('createFogBackendPlugin touchRoom', () => {
  it('refreshes the room expiry once after each meta and patch script', async () => {
    const calls: string[] = [];
    const client: RedisHashClient = {
      hGetAll: async () => ({}),
      hGet: async () => JSON.stringify(meta),
      hSet: async () => 0,
      hDel: async () => 0,
      del: async () => 0,
      eval: async (script) => {
        calls.push(script === FOG_META_LWW_SCRIPT ? 'meta' : 'patch');
        return script === FOG_META_LWW_SCRIPT ? [1] : [0, 0];
      },
    };
    const meta = {
      version: 1,
      editor: 'dm',
      definition: {
        version: 1 as const,
        generation: 'g',
        bounds: { x: 0, y: 0, w: 128, h: 128 },
        cellSize: 1,
        tileCells: 128 as const,
        base: 'covered' as const,
      },
    };
    const data = fogEncodeBase64(new Uint8Array(2048).fill(0xff));
    let service: FogBackendService | undefined;
    createFogBackendPlugin().start({
      client,
      roomKeyPrefix: 'p:',
      roomKey: (room) => `p:${room}`,
      touchRoom: async (room) => {
        calls.push(`touch ${room}`);
      },
      registerService: (_key, s) => (service = s as FogBackendService),
      addDisposer: () => undefined,
    });
    await service?.applyMeta('R', meta);
    await service?.applyPatch('R', [
      { generation: 'g', x: 0, y: 0, version: 1, editor: 'dm', data },
    ]);
    expect(calls).toEqual(['meta', 'touch R', 'patch', 'touch R']);
  });
});

const definition = {
  version: 1 as const,
  generation: 'g',
  bounds: { x: 0, y: 0, w: 256, h: 128 },
  cellSize: 1,
  tileCells: 128 as const,
  base: 'covered' as const,
};
const revealed = fogEncodeBase64(new Uint8Array(2048).fill(0xff));
const halfRevealed = fogEncodeBase64(new Uint8Array(2048).map((_, i) => (i % 16 < 8 ? 0xff : 0)));

function fogStore(meta: string | undefined, tiles: Record<string, string>) {
  const hashes = new Map<string, Map<string, string>>([
    ['R:fog:tiles', new Map(Object.entries(tiles))],
  ]);
  if (meta !== undefined) hashes.set('R:fog:meta', new Map([['current', meta]]));
  const scripts: string[] = [];
  const evalArguments: string[][] = [];
  const client: RedisHashClient = {
    hGetAll: async (key) => Object.fromEntries(hashes.get(key) ?? []),
    hGet: async (key, field) => hashes.get(key)?.get(field) ?? null,
    hSet: async (key, field, value) => {
      const hash = hashes.get(key) ?? new Map<string, string>();
      hashes.set(key, hash);
      hash.set(field, value);
      return 1;
    },
    hDel: async (key, field) => Number(hashes.get(key)?.delete(field) ?? false),
    del: async (key) => Number(hashes.delete(key)),
    eval: async (script, options) => {
      scripts.push(script);
      evalArguments.push(options.arguments);
      if (script !== FOG_META_LWW_SCRIPT) return [0, 0];
      // Accepts every meta write, as the real script does over a missing or corrupt record.
      hashes.set('R:fog:meta', new Map([['current', options.arguments[0] ?? '']]));
      hashes.delete('R:fog:tiles');
      return [1];
    },
  };
  let service: FogBackendService | undefined;
  createFogBackendPlugin().start({
    client,
    roomKeyPrefix: '',
    roomKey: (room) => room,
    touchRoom: async () => undefined,
    registerService: (_key, s) => (service = s as FogBackendService),
    addDisposer: () => undefined,
  });
  if (!service) throw new Error('fog backend did not register');
  return { service, scripts, hashes, client, evalArguments };
}

describe('RedisFogBackend snapshot', () => {
  const tile = { generation: 'g', x: 0, y: 0, version: 1, editor: 'dm', data: revealed };

  it('has no snapshot without a meta record, whatever the tiles hash holds', async () => {
    const { service } = fogStore(undefined, { '0,0': JSON.stringify(tile) });
    expect(await service.snapshot('R')).toBeUndefined();
  });

  it.each([
    ['unparseable', '{"version":1,'],
    ['not a meta record', JSON.stringify({ version: 0, editor: 'dm' })],
    [
      'an invalid definition',
      JSON.stringify({ version: 1, editor: 'dm', definition: { ...definition, tileCells: 64 } }),
    ],
  ])('a corrupt meta record (%s) discloses no stored tile', async (_name, meta) => {
    const { service } = fogStore(meta, { '0,0': JSON.stringify(tile) });
    expect(await service.snapshot('R')).toBeUndefined();
  });

  it('serves no tiles under a meta record without a definition', async () => {
    const meta = { version: 2, editor: 'dm' };
    const { service } = fogStore(JSON.stringify(meta), { '0,0': JSON.stringify(tile) });
    expect(await service.snapshot('R')).toEqual({ meta, tiles: [] });
  });

  it('skips unparseable, foreign, out-of-bounds, base-fill and non-canonical tiles', async () => {
    const wide = { ...definition, bounds: { x: 0, y: 0, w: 640, h: 128 } };
    const meta = { version: 1, editor: 'dm', definition: wide };
    // Final sextet 'B' leaves padding bits set: base64 that decodes but is not canonical.
    const nonCanonical = `${revealed.slice(0, -2)}B=`;
    const valid = { ...tile, x: 4, data: halfRevealed };
    const { service } = fogStore(JSON.stringify(meta), {
      '0,0': '{"generation":',
      '1,0': JSON.stringify({ ...tile, x: 1, generation: 'old' }),
      '2,0': JSON.stringify({ ...tile, x: 2, data: nonCanonical }),
      '3,0': JSON.stringify({ ...tile, x: 3, data: fogEncodeBase64(new Uint8Array(2048)) }),
      '5,0': JSON.stringify({ ...tile, x: 5 }),
      '0,1': JSON.stringify({ ...tile, y: 1 }),
      '4,0': JSON.stringify(valid),
    });
    expect((await service.snapshot('R'))?.tiles).toEqual([valid]);
  });

  describe('never serves a record filed under another coordinate', () => {
    const meta = { version: 1, editor: 'dm', definition };
    const stored = { ...tile, data: halfRevealed };
    // Reveals more than the stored tile: serving it would show players hidden cells.
    const misfiled = JSON.stringify({ ...tile, version: 9, data: revealed });

    it.each([
      ['before', { '1,0': misfiled, '0,0': JSON.stringify(stored) }],
      ['after', { '0,0': JSON.stringify(stored), '1,0': misfiled }],
    ])('in place of the stored one, listed %s it', async (_order, tiles) => {
      const { service } = fogStore(JSON.stringify(meta), tiles);
      expect((await service.snapshot('R'))?.tiles).toEqual([stored]);
    });

    it('where no tile is stored, so the base applies', async () => {
      const { service } = fogStore(JSON.stringify(meta), { '1,0': misfiled });
      expect((await service.snapshot('R'))?.tiles).toEqual([]);
    });

    it('where no tile is stored under a revealed base, so the base applies', async () => {
      const open = { ...meta, definition: { ...definition, base: 'revealed' as const } };
      // Hides every cell: serving it would cover a tile the base reveals.
      const hiding = JSON.stringify({ ...tile, data: fogEncodeBase64(new Uint8Array(2048)) });
      const { service } = fogStore(JSON.stringify(open), { '1,0': hiding });
      expect((await service.snapshot('R'))?.tiles).toEqual([]);
    });
  });
});

describe('RedisFogBackend applyPatch without a usable definition', () => {
  const patch = [{ generation: 'g', x: 0, y: 0, version: 1, editor: 'dm', data: revealed }];

  it.each([
    ['no meta record', undefined],
    ['a corrupt meta record', 'not json'],
    ['a meta record without a definition', JSON.stringify({ version: 1, editor: 'dm' })],
  ])('with %s, runs no script, stores nothing and returns nothing', async (_name, meta) => {
    const { service, scripts, hashes } = fogStore(meta, {});
    expect(await service.applyPatch('R', patch)).toEqual({ accepted: [], corrections: [] });
    expect(scripts).toEqual([]);
    expect(hashes.get('R:fog:tiles')?.size).toBe(0);
  });
});

describe('RedisFogBackend applyMeta tile rewrite on a same-generation change', () => {
  const tile = { generation: 'g', x: 0, y: 0, version: 1, editor: 'dm', data: revealed };
  const current = { version: 1, editor: 'dm', definition };
  // Tile 0,0 keeps only its left 64 columns; tile 1,0 falls outside.
  const narrowed = { ...definition, bounds: { x: 0, y: 0, w: 64, h: 128 } };
  const rightHalf = fogEncodeBase64(new Uint8Array(2048).map((_, i) => (i % 16 < 8 ? 0 : 0xff)));

  async function replacementsFor(tiles: Record<string, string>, next = narrowed) {
    const { service, evalArguments } = fogStore(JSON.stringify(current), tiles);
    await service.applyMeta('R', { version: 2, editor: 'dm', definition: next });
    return JSON.parse(evalArguments[0]?.[1] ?? 'null') as unknown;
  }

  it.each([
    ['clipped to the new bounds', JSON.stringify(tile), { ...tile, data: halfRevealed }],
    [
      'reset to the base without data',
      JSON.stringify({ ...tile, data: undefined }),
      { ...tile, data: undefined },
    ],
  ])('re-stores a tile %s', async (_name, raw, expected) => {
    expect(await replacementsFor({ '0,0': raw })).toEqual([
      { field: '0,0', expectedRaw: raw, tile: JSON.parse(JSON.stringify(expected)) },
    ]);
  });

  it.each([
    ['not JSON', '0,0', '{"x":'],
    ['invalid under the current definition', '0,0', JSON.stringify({ ...tile, version: 0 })],
    ['filed under another coordinate', '1,0', JSON.stringify(tile)],
    ['outside the new bounds', '1,0', JSON.stringify({ ...tile, x: 1 })],
    ['equal to the base once clipped', '0,0', JSON.stringify({ ...tile, data: rightHalf })],
  ])('drops a tile that is %s', async (_name, field, raw) => {
    expect(await replacementsFor({ [field]: raw })).toEqual([{ field, expectedRaw: raw }]);
  });

  it('names no tile written after its read, so the script leaves it alone', async () => {
    const { service, client, hashes, evalArguments } = fogStore(JSON.stringify(current), {
      '0,0': JSON.stringify(tile),
    });
    const hGetAll = client.hGetAll;
    client.hGetAll = async (key) => {
      const read = await hGetAll(key);
      hashes.get('R:fog:tiles')?.set('1,0', JSON.stringify({ ...tile, x: 1 }));
      return read;
    };
    await service.applyMeta('R', { version: 2, editor: 'dm', definition: narrowed });
    const replacements = JSON.parse(evalArguments[0]?.[1] ?? '[]') as { field: string }[];
    expect(replacements.map(({ field }) => field)).toEqual(['0,0']);
  });

  it('sends no rewrite when the generation changes, since the script drops every tile', async () => {
    const next = { ...narrowed, generation: 'g2' };
    expect(await replacementsFor({ '0,0': JSON.stringify(tile) }, next)).toEqual([]);
  });
});

describe('RedisFogBackend applyPatch with an invalid tile', () => {
  const meta = { version: 1, editor: 'dm', definition };
  const stored = { generation: 'g', x: 0, y: 0, version: 3, editor: 'dm', data: halfRevealed };
  const baseFill = fogEncodeBase64(new Uint8Array(2048));
  const placeholder = (x: number) => ({ generation: 'g', x, y: 0, version: 1, editor: 'hub' });

  it.each([
    ['a valid stored record', JSON.stringify(stored), stored],
    ['nothing stored', undefined, placeholder(0)],
    ['an unparseable record', '{"x":', placeholder(0)],
    ['an invalid record', JSON.stringify({ ...stored, data: baseFill }), placeholder(0)],
    [
      'a record filed here from another coordinate',
      JSON.stringify({ ...stored, x: 1 }),
      placeholder(0),
    ],
  ])(
    'corrects every tile to what is stored, over %s, and runs no script',
    async (_n, raw, first) => {
      const { service, scripts } = fogStore(JSON.stringify(meta), raw ? { '0,0': raw } : {});
      const patch = [
        { generation: 'g', x: 0, y: 0, version: 4, editor: 'p', data: revealed },
        { generation: 'g', x: 1, y: 0, version: 1, editor: 'p', data: baseFill },
      ];
      expect(await service.applyPatch('R', patch)).toEqual({
        accepted: [],
        corrections: [first, placeholder(1)],
      });
      expect(scripts).toEqual([]);
    },
  );

  it('answers a single invalid tile with the stored record as its correction', async () => {
    const { service } = fogStore(JSON.stringify(meta), { '0,0': JSON.stringify(stored) });
    const record = { generation: 'g', x: 0, y: 0, version: 4, editor: 'p', data: baseFill };
    expect(await service.applyTile('R', record)).toEqual({ accepted: false, correction: stored });
  });
});

const corruptMetas = [
  ['not JSON', '{"version":1,'],
  ['of an invalid shape', JSON.stringify({ version: 0, editor: 'gm' })],
] as const;

describe('RedisFogBackend read', () => {
  it.each(corruptMetas)('reports a meta record that is %s as unreadable', async (_name, meta) => {
    const { service } = fogStore(meta, {});
    expect(await service.read?.('R')).toBe('unreadable');
    expect(await service.snapshot('R')).toBeUndefined();
  });

  const open = {
    ...definition,
    base: 'revealed' as const,
    bounds: { x: 0, y: 0, w: 2048, h: 2048 },
  };
  const openMeta = JSON.stringify({ version: 1, editor: 'gm', definition: open });
  const good = (x: number, y: number) => ({
    generation: 'g',
    x,
    y,
    version: 1,
    editor: 'gm',
    data: halfRevealed,
  });

  it('reports a damaged tile on a revealed base as unreadable while snapshot keeps the rest', async () => {
    const { service } = fogStore(openMeta, {
      '0,0': '{"generation":',
      '1,0': JSON.stringify(good(1, 0)),
    });
    expect(await service.read?.('R')).toBe('unreadable');
    expect(await service.snapshot('R')).toEqual({
      meta: JSON.parse(openMeta) as unknown,
      tiles: [good(1, 0)],
    });
  });

  it('reports a damaged tile listed after 256 good ones', async () => {
    const tiles: Record<string, string> = {};
    for (let i = 0; i < 256; i++)
      tiles[`${i % 16},${Math.floor(i / 16)}`] = JSON.stringify(good(i % 16, Math.floor(i / 16)));
    tiles['16,0'] = '{"generation":';
    const { service } = fogStore(openMeta, tiles);
    expect(await service.read?.('R')).toBe('unreadable');
    expect((await service.snapshot('R'))?.tiles).toHaveLength(256);
  });

  it('reports a room that never had fog as having none', async () => {
    const { service } = fogStore(undefined, {});
    expect(await service.read?.('R')).toBeUndefined();
  });
});

describe('fog element gate over the Redis fog backend', () => {
  interface FakeConn extends Connection {
    readonly sent: string[];
  }
  const hubs: SyncHub[] = [];
  afterEach(() => {
    for (const hub of hubs.splice(0)) hub.close();
  });

  // Covered base over world 0..2000: `inside` is under fog, `outside` is past its bounds.
  const fog = { ...definition, bounds: { x: 0, y: 0, w: 2000, h: 2000 } };
  const shape = (id: string, x: number): SyncElement => ({
    ...createShape({ index: 'a0', position: { x, y: 10 }, size: { w: 40, h: 40 } }),
    id,
  });
  const inside = shape('inside', 10);
  const outside = shape('outside', 2500);

  function seen(conn: FakeConn): string[] {
    return conn.sent.map((message) => {
      const { from, op } = JSON.parse(message) as { from: string; op: SyncOp };
      if (op.kind === 'upsert') return `${from}: upsert ${op.element.id}`;
      if (op.kind === 'remove') return `${from}: remove ${op.id}`;
      if (op.kind === 'snapshot') return `${from}: snapshot ${op.elements.map((e) => e.id)}`;
      return `${from}: ${op.kind}`;
    });
  }

  async function room(meta: string | undefined, tiles: Record<string, string> = {}) {
    const { service } = fogStore(meta, tiles);
    const hub = new SyncHub({
      backend: new FogHubBackend(service),
      plugins: [
        createFogServerPlugin({
          authorize: ({ role }) => role === 'gm',
          seesUnderFog: (viewer) => viewer.role === 'gm',
        }),
      ],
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
    const gm = await join('gm', 'gm');
    // A queued snapshot request runs after any reconcile scheduled before it.
    const flush = async () => {
      await send(gm, { kind: 'request-snapshot' });
      gm.sent.pop();
    };
    return { send, join, gm, flush };
  }

  async function joinedSnapshot(r: Awaited<ReturnType<typeof room>>, id: string, role: string) {
    const conn = await r.join(id, role);
    await r.send(conn, { kind: 'request-snapshot' });
    return seen(conn).filter((line) => line.startsWith('hub: snapshot'));
  }

  it.each(corruptMetas)(
    'relays no live element op to a player while the meta record is %s',
    async (_name, meta) => {
      const r = await room(meta);
      const gm2 = await r.join('gm2', 'gm');
      const p1 = await r.join('p1', 'player');
      gm2.sent.length = 0;
      p1.sent.length = 0;

      await r.send(r.gm, { kind: 'upsert', element: inside });
      await r.send(r.gm, { kind: 'upsert', element: outside });
      await r.flush();

      expect(seen(p1)).toEqual([]);
      expect(seen(gm2)).toEqual(['gm: upsert inside', 'gm: upsert outside']);
    },
  );

  it.each(corruptMetas)(
    'sends a joining player no element while the meta record is %s',
    async (_name, meta) => {
      const r = await room(meta);
      await r.send(r.gm, { kind: 'upsert', element: inside });
      await r.send(r.gm, { kind: 'upsert', element: outside });

      expect(await joinedSnapshot(r, 'p1', 'player')).toEqual(['hub: snapshot ']);
      expect(await joinedSnapshot(r, 'gm2', 'gm')).toEqual(['hub: snapshot inside,outside']);
    },
  );

  it.each([
    ['never had fog', undefined],
    ['had its fog turned off', JSON.stringify({ version: 3, editor: 'gm' })],
  ])('sends every element to everyone in a room that %s', async (_name, meta) => {
    const r = await room(meta);
    const p1 = await r.join('p1', 'player');
    p1.sent.length = 0;

    await r.send(r.gm, { kind: 'upsert', element: inside });
    await r.flush();

    expect(seen(p1)).toEqual(['gm: upsert inside']);
    expect(await joinedSnapshot(r, 'p2', 'player')).toEqual(['hub: snapshot inside']);
  });

  it('follows a definition the game master sends over a corrupt record, for connected players too', async () => {
    const r = await room('{"version":1,');
    const p1 = await r.join('p1', 'player');
    await r.send(r.gm, { kind: 'upsert', element: inside });
    await r.send(r.gm, { kind: 'upsert', element: outside });
    await r.flush();
    p1.sent.length = 0;

    await r.send(r.gm, { kind: 'fog-meta', record: { version: 2, editor: 'gm', definition: fog } });
    await r.flush();

    expect(seen(p1)).toEqual(['gm: fog-meta', 'hub: upsert outside']);
    expect(await joinedSnapshot(r, 'p2', 'player')).toEqual(['hub: snapshot outside']);
  });

  describe('a damaged tile', () => {
    const allHidden = fogEncodeBase64(new Uint8Array(2048));
    const open = { ...fog, base: 'revealed' as const };
    const metaOf = (def: typeof fog | typeof open) =>
      JSON.stringify({ version: 1, editor: 'gm', definition: def });
    // Each record sits in tile 0,0, where `inside` is, and would hide it on a revealed base.
    const tile = { generation: 'g', x: 0, y: 0, version: 1, editor: 'gm', data: allHidden };
    const damaged = [
      ['not JSON', '{"generation":'],
      ['invalid', JSON.stringify({ ...tile, version: 0 })],
      ['filed under another coordinate', JSON.stringify({ ...tile, x: 1 })],
      ['filed under a coordinate outside the bounds', JSON.stringify({ ...tile, x: 20 })],
    ] as const;

    async function players(meta: string, tiles: Record<string, string>) {
      const r = await room(meta, tiles);
      const gm2 = await r.join('gm2', 'gm');
      const p1 = await r.join('p1', 'player');
      gm2.sent.length = 0;
      p1.sent.length = 0;
      await r.send(r.gm, { kind: 'upsert', element: inside });
      await r.send(r.gm, { kind: 'upsert', element: outside });
      await r.flush();
      expect(seen(gm2)).toEqual(['gm: upsert inside', 'gm: upsert outside']);
      expect(await joinedSnapshot(r, 'gm3', 'gm')).toEqual(['hub: snapshot inside,outside']);
      return { r, p1, live: seen(p1), joined: await joinedSnapshot(r, 'p2', 'player') };
    }

    it.each(damaged)(
      '(%s) withholds every element from players on a revealed base',
      async (_n, raw) => {
        const { live, joined } = await players(metaOf(open), { '0,0': raw });
        expect(live).toEqual([]);
        expect(joined).toEqual(['hub: snapshot ']);
      },
    );

    it.each(damaged)('(%s) keeps hiding its cells on a covered base', async (_n, raw) => {
      const { live, joined } = await players(metaOf(fog), { '0,0': raw });
      expect(live).toEqual(['gm: upsert outside']);
      expect(joined).toEqual(['hub: snapshot outside']);
    });

    it.each([
      ['a tile of another generation', { '0,0': JSON.stringify({ ...tile, generation: 'old' }) }],
      ['a tile outside the bounds', { '20,0': JSON.stringify({ ...tile, x: 20 }) }],
    ])('skips %s without withholding anything', async (_n, tiles) => {
      const { live, joined } = await players(metaOf(open), tiles);
      expect(live).toEqual(['gm: upsert inside', 'gm: upsert outside']);
      expect(joined).toEqual(['hub: snapshot inside,outside']);
    });

    it('filters normally at once when the game master sets the fog up again', async () => {
      const { r, p1 } = await players(metaOf(open), { '0,0': '{"generation":' });
      p1.sent.length = 0;

      await r.send(r.gm, {
        kind: 'fog-meta',
        record: { version: 2, editor: 'gm', definition: open },
      });
      await r.flush();

      expect(seen(p1)).toEqual(['gm: fog-meta', 'hub: upsert inside', 'hub: upsert outside']);
      expect(await joinedSnapshot(r, 'p3', 'player')).toEqual(['hub: snapshot inside,outside']);
    });
  });

  it('gives the gate the new state each time the fog turns corrupt, readable or absent', async () => {
    const { service, hashes } = fogStore(undefined, {});
    const plugin = createFogServerPlugin({
      allowAnyWriter: true,
      seesUnderFog: (viewer) => viewer.role === 'gm',
    });
    const player = { room: 'R', userId: 'p1', role: 'player' };
    const readable = JSON.stringify({ version: 2, editor: 'gm', definition: fog });
    const allowed: unknown[] = [];
    for (const meta of [undefined, '{"version":1,', readable, '{"version":1,', readable]) {
      if (meta === undefined) hashes.delete('R:fog:meta');
      else hashes.set('R:fog:meta', new Map([['current', meta]]));
      const gate = await plugin.elementReadGate?.('R', new FogHubBackend(service));
      allowed.push(gate?.(outside, player));
    }

    expect(allowed).toEqual([true, false, true, false, true]);
  });
});

class FogHubBackend extends MemoryHubBackend {
  constructor(private readonly fog: FogBackendService) {
    super();
  }

  getService<T>(key: ServiceKey<T>): T | undefined {
    return key.id === FogBackendServiceKey.id ? (this.fog as T) : undefined;
  }
}
