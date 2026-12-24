import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { createNote, createShape } from '@fieldnotes/core';
import type { ServiceKey } from '@fieldnotes/core';
import { createCurrentCapabilities, type SyncElement, type SyncOp } from '@fieldnotes/sync';
import { InMemoryHubFanout, MemoryHubBackend, SyncHub } from '@fieldnotes/sync-server';
import type { Connection, ServerOpContext, ServerSyncPlugin } from '@fieldnotes/sync-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFogServerPlugin } from './server';
import type { FogOp, FogServerPluginOptions } from './server';
import { createTileBytes, encodeBase64, setBit } from './fog/tile-codec';
import type { FogSnapshot } from './fog/fog-sync-types';
import { FOG_CONCEAL_KIND } from './fog/fog-conceal';
import { FogLedger } from './fog/fog-ledger';
import { FogBackendServiceKey, type FogBackendService } from './sync/fog-backend-service';

const MISSING_WRITER =
  'createFogServerPlugin: pass `authorize`, or `allowAnyWriter: true` to let every member change the fog';
const COMBINED = 'createFogServerPlugin: `allowAnyWriter` cannot be combined with `authorize`';
const SNAPSHOT_WITHOUT_OP =
  'createFogServerPlugin: `filterSnapshot` requires `filterOp` (live fog ops would bypass it)';
const OP_WITHOUT_SNAPSHOT =
  'createFogServerPlugin: `filterOp` requires `filterSnapshot` (the join snapshot would bypass it)';

const meta: FogOp = { kind: 'fog-meta', record: { version: 2, editor: 'alice' } };
const viewer = { userId: 'bob', role: 'player', room: 'R' };

function context(): ServerOpContext {
  return {
    room: 'R',
    connectionId: 'c1',
    userId: 'alice',
    backend: new MemoryHubBackend(),
    backendPlugin: () => undefined,
  };
}

function process(plugin: ServerSyncPlugin, op: SyncOp) {
  if (!plugin.process) throw new Error('fog plugin has no process');
  return plugin.process(op, context(), () => Promise.reject(new Error('next called')));
}

describe('createFogServerPlugin', () => {
  it.each<[string, FogServerPluginOptions | undefined, string]>([
    ['no options', undefined, MISSING_WRITER],
    ['empty options', {}, MISSING_WRITER],
    ['allowAnyWriter false without authorize', { allowAnyWriter: false }, MISSING_WRITER],
    [
      'allowAnyWriter combined with authorize',
      { allowAnyWriter: true, authorize: () => true },
      COMBINED,
    ],
    [
      'filterSnapshot without filterOp',
      { allowAnyWriter: true, filterSnapshot: (snapshot) => snapshot },
      SNAPSHOT_WITHOUT_OP,
    ],
    [
      'filterOp without filterSnapshot',
      { allowAnyWriter: true, filterOp: (op) => op },
      OP_WITHOUT_SNAPSHOT,
    ],
  ])('throws for %s', (_, options, message) => {
    expect(() => createFogServerPlugin(options)).toThrow(message);
  });

  it('accepts authorize with allowAnyWriter false', () => {
    expect(() =>
      createFogServerPlugin({ authorize: () => true, allowAnyWriter: false }),
    ).not.toThrow();
  });

  it('accepts a fog-meta write with allowAnyWriter', async () => {
    const result = await process(createFogServerPlugin({ allowAnyWriter: true }), meta);

    expect(result.accepted).toEqual(meta);
  });

  it.each([
    [
      'throws',
      () => {
        throw new Error('boom');
      },
    ],
    ['rejects', () => Promise.reject(new Error('boom'))],
  ])('denies a write when authorize %s', async (_, authorize) => {
    const denied = await process(createFogServerPlugin({ authorize: () => false }), meta);

    const result = await process(createFogServerPlugin({ authorize }), meta);

    expect(result.accepted).toBeNull();
    expect(result.corrections).toEqual([
      { kind: 'fog-meta', record: { version: 1, editor: 'hub' } },
    ]);
    expect(result).toEqual(denied);
  });

  it('denies a write when authorize returns a non-boolean truthy value', async () => {
    const denied = await process(createFogServerPlugin({ authorize: () => false }), meta);
    const authorize = (() => 'no') as unknown as FogServerPluginOptions['authorize'];

    const result = await process(createFogServerPlugin({ authorize }), meta);

    expect(result.accepted).toBeNull();
    expect(result).toEqual(denied);
  });

  it('filterOp passes fog ops to the host hook and ignores other kinds', () => {
    const redacted: FogOp = { kind: 'fog-patch', generation: 'g1', tiles: [] };
    const hook = vi.fn(() => redacted);
    const plugin = createFogServerPlugin({
      allowAnyWriter: true,
      filterSnapshot: (snapshot) => snapshot,
      filterOp: hook,
    });
    const patch: FogOp = {
      kind: 'fog-patch',
      generation: 'g1',
      tiles: [{ generation: 'g1', x: 0, y: 0, version: 1, editor: 'alice' }],
    };
    const upsert: SyncOp = { kind: 'upsert', element: createNote({ position: { x: 0, y: 0 } }) };

    expect(plugin.filterOp?.(patch, viewer)).toBe(redacted);
    expect(hook).toHaveBeenCalledWith(patch, viewer);
    hook.mockClear();
    expect(plugin.filterOp?.(upsert, viewer)).toBe(upsert);
    expect(hook).not.toHaveBeenCalled();
  });

  it('exposes no filterOp when the host sets none', () => {
    expect(createFogServerPlugin({ allowAnyWriter: true }).filterOp).toBeUndefined();
  });
});

describe('createFogServerPlugin with seesUnderFog', () => {
  const defineFog: FogOp = {
    kind: 'fog-meta',
    record: {
      version: 2,
      editor: 'alice',
      definition: {
        version: 1,
        generation: 'g1',
        bounds: { x: 0, y: 0, w: 2000, h: 2000 },
        cellSize: 10,
        tileCells: 128,
        base: 'covered',
      },
    },
  };
  const bytes = createTileBytes(false);
  setBit(bytes, 12, 12, true);
  const revealCell: FogOp = {
    kind: 'fog-patch',
    generation: 'g1',
    tiles: [
      { generation: 'g1', x: 0, y: 0, version: 1, editor: 'alice', data: encodeBase64(bytes) },
    ],
  };
  const covered: SyncElement = createShape({
    index: 'a0',
    position: { x: 100, y: 100 },
    size: { w: 40, h: 40 },
  });
  const outside: SyncElement = createShape({
    index: 'a0',
    position: { x: 3000, y: 100 },
    size: { w: 40, h: 40 },
  });

  async function gate(plugin: ServerSyncPlugin) {
    const result = await plugin.elementReadGate?.('R', new MemoryHubBackend());
    if (!result) throw new Error('fog plugin returned no gate');
    return result;
  }

  it('has no elementReadGate without seesUnderFog', () => {
    expect('elementReadGate' in createFogServerPlugin({ allowAnyWriter: true })).toBe(false);
  });

  it('returns the same gate until an accepted fog-meta or fog-patch', async () => {
    const plugin = createFogServerPlugin({ allowAnyWriter: true, seesUnderFog: () => false });

    const first = await gate(plugin);
    expect(await gate(plugin)).toBe(first);
    expect((await process(plugin, defineFog)).accepted).not.toBeNull();
    const defined = await gate(plugin);
    expect(defined).not.toBe(first);
    expect(await gate(plugin)).toBe(defined);
    expect((await process(plugin, revealCell)).accepted).not.toBeNull();
    expect(await gate(plugin)).not.toBe(defined);
  });

  it.each<[string, () => unknown, SyncElement, boolean]>([
    ['exempts a covered element when seesUnderFog is true', () => true, covered, true],
    ['withholds a covered element when seesUnderFog returns a string', () => 'yes', covered, false],
    [
      'withholds a covered element when seesUnderFog throws',
      () => {
        throw new Error('boom');
      },
      covered,
      false,
    ],
    ['sends an element outside the fog bounds', () => false, outside, true],
  ])('%s', async (_, seesUnderFog, element, allowed) => {
    const plugin = createFogServerPlugin({
      allowAnyWriter: true,
      seesUnderFog: seesUnderFog as FogServerPluginOptions['seesUnderFog'],
    });
    await process(plugin, defineFog);

    expect((await gate(plugin))(element, viewer)).toBe(allowed);
  });

  it('allows every element for any viewer when the room has no fog definition', async () => {
    const plugin = createFogServerPlugin({ allowAnyWriter: true, seesUnderFog: () => false });
    const read = await gate(plugin);

    expect(read(covered, viewer)).toBe(true);
    expect(read(covered, { room: 'R' })).toBe(true);
  });
});

describe('createFogServerPlugin over a custom FogBackendService without read', () => {
  const fogMeta = {
    version: 2,
    editor: 'alice',
    definition: {
      version: 1 as const,
      generation: 'g1',
      bounds: { x: 0, y: 0, w: 2000, h: 2000 },
      cellSize: 10,
      tileCells: 128 as const,
      base: 'covered' as const,
    },
  };
  const element: SyncElement = createShape({
    index: 'a0',
    position: { x: 100, y: 100 },
    size: { w: 40, h: 40 },
  });

  class CustomBackend extends MemoryHubBackend {
    constructor(private readonly fog: FogBackendService) {
      super();
    }

    getService<T>(key: ServiceKey<T>): T | undefined {
      return key.id === FogBackendServiceKey.id ? (this.fog as T) : undefined;
    }
  }

  it.each<[string, FogSnapshot | undefined, boolean]>([
    ['admits an element when its snapshot has no fog', undefined, true],
    ['withholds a covered element under its snapshot', { meta: fogMeta, tiles: [] }, false],
  ])('%s', async (_, data, allowed) => {
    const fog: FogBackendService = {
      snapshot: async () => data,
      applyMeta: async () => ({ accepted: false }),
      applyTile: async () => ({ accepted: false }),
      applyPatch: async () => ({ accepted: [], corrections: [] }),
    };
    const plugin = createFogServerPlugin({ allowAnyWriter: true, seesUnderFog: () => false });

    const gate = await plugin.elementReadGate?.('R', new CustomBackend(fog));

    expect(gate?.(element, viewer)).toBe(allowed);
  });
});

describe('server entry import graph', () => {
  it('reaches only the listed modules by value import, none of them drawing code', () => {
    const reached = new Set<string>();
    const visit = (path: string): void => {
      if (reached.has(path)) return;
      reached.add(path);
      for (const [, specifier] of readFileSync(path, 'utf8').matchAll(
        /^(?:import|export) (?!type\b)[^;]*?from '(\.[^']+)';/gm,
      )) {
        visit(resolve(dirname(path), `${specifier}.ts`));
      }
    };
    visit(resolve(__dirname, 'server.ts'));

    expect([...reached].map((path) => relative(__dirname, path)).sort()).toEqual([
      'fog/fog-authority.ts',
      'fog/fog-conceal.ts',
      'fog/fog-coverage.ts',
      'fog/fog-ledger.ts',
      'fog/fog-sync-types.ts',
      'fog/tile-codec.ts',
      'fog/types.ts',
      'movement/movement-record.ts',
      'movement/movement-types.ts',
      'server.ts',
      'sync/fog-backend-service.ts',
      'template/template-data.ts',
    ]);
  });
});

describe('createFogServerPlugin across relay instances', () => {
  interface FakeConn extends Connection {
    readonly sent: string[];
  }
  const hubs: SyncHub[] = [];
  afterEach(() => {
    for (const hub of hubs.splice(0)) hub.close();
  });

  const definition = {
    version: 1 as const,
    generation: 'g1',
    bounds: { x: 0, y: 0, w: 2000, h: 2000 },
    cellSize: 10,
    tileCells: 128 as const,
    base: 'covered' as const,
  };
  const bits = createTileBytes(false);
  setBit(bits, 12, 12, true);
  const data = encodeBase64(bits);
  const defineFog: FogOp = { kind: 'fog-meta', record: { version: 2, editor: 'gm', definition } };
  const reveal: FogOp = {
    kind: 'fog-patch',
    generation: 'g1',
    tiles: [{ generation: 'g1', x: 0, y: 0, version: 1, editor: 'gm', data }],
  };
  const conceal: SyncOp = {
    kind: 'extension',
    extensionKind: FOG_CONCEAL_KIND,
    payload: { generation: 'g1', tiles: [{ x: 0, y: 0, mask: data }] },
  };

  class SharedBackend extends MemoryHubBackend {
    readonly sharedAcrossInstances = true;
    readonly ledger = new FogLedger();
    readonly stores: string[] = [];
    private readonly fog: FogBackendService = {
      snapshot: async () => this.ledger.snapshot(),
      applyMeta: async (_room, record) => {
        this.stores.push('meta');
        return this.ledger.applyMeta(record);
      },
      applyTile: async (_room, record) => {
        this.stores.push('tile');
        return this.ledger.applyTile(record);
      },
      applyPatch: async (_room, records) => {
        this.stores.push('patch');
        return this.ledger.applyPatch(records);
      },
    };

    getService<T>(key: ServiceKey<T>): T | undefined {
      return key.id === FogBackendServiceKey.id ? (this.fog as T) : undefined;
    }
  }

  // Players get fog metas but no tile data: no patches and no conceals.
  function instance(bus: InMemoryHubFanout, instanceId: string, backend = new MemoryHubBackend()) {
    const plugin = createFogServerPlugin({
      authorize: ({ role }) => role === 'gm',
      filterSnapshot: (snapshot) => snapshot,
      filterOp: (op, { role }) => (op.kind === 'fog-meta' || role === 'gm' ? op : null),
    });
    const hub = new SyncHub({ instanceId, fanout: bus, backend, plugins: [plugin] });
    hubs.push(hub);
    const send = (conn: FakeConn, op: SyncOp) =>
      hub.handleMessage(conn.id, JSON.stringify({ from: conn.id, op }));
    const join = async (id: string, role: string): Promise<FakeConn> => {
      const sent: string[] = [];
      const conn: FakeConn = { id, room: 'R', userId: id, role, sent, send: (m) => sent.push(m) };
      hub.addConnection(conn);
      await send(conn, {
        kind: 'capabilities',
        capabilities: createCurrentCapabilities([FOG_CONCEAL_KIND]),
      });
      sent.length = 0;
      return conn;
    };
    return { send, join, plugin };
  }

  function seen(conn: FakeConn): string[] {
    return conn.sent.map((message) => {
      const { op } = JSON.parse(message) as { op: SyncOp };
      if (op.kind === 'fog-meta') return `fog-meta v${op.record.version}`;
      if (op.kind === 'fog-patch') return `fog-patch ${op.tiles.map((t) => `v${t.version}`)}`;
      if (op.kind === 'extension') return op.extensionKind;
      return op.kind;
    });
  }

  let joined = 0;
  async function fogSnapshot(b: ReturnType<typeof instance>) {
    const late = await b.join(`late${(joined += 1)}`, 'gm');
    await b.send(late, { kind: 'request-snapshot' });
    const reply = JSON.parse(late.sent.at(-1) ?? '') as {
      op: { extensions?: { fog?: { data: FogSnapshot } } };
    };
    return reply.op.extensions?.fog?.data;
  }

  async function settle(b: ReturnType<typeof instance>) {
    await vi.waitFor(async () => expect((await fogSnapshot(b))?.tiles).toHaveLength(1));
  }

  it('relays fog ops to the other instance, but none the host withholds from players', async () => {
    const bus = new InMemoryHubFanout();
    const a = instance(bus, 'A');
    const b = instance(bus, 'B');
    const gm = await a.join('gm', 'gm');
    const gm2 = await b.join('gm2', 'gm');
    const player = await b.join('player', 'player');

    await a.send(gm, defineFog);
    await a.send(gm, reveal);
    await a.send(gm, conceal);
    await settle(b);

    expect(seen(gm2)).toEqual(['fog-meta v2', 'fog-patch v1', FOG_CONCEAL_KIND]);
    expect(seen(player)).toEqual(['fog-meta v2']);
  });

  it('keeps fog it received from another instance for a later joiner, until the room is evicted', async () => {
    const bus = new InMemoryHubFanout();
    const a = instance(bus, 'A');
    const b = instance(bus, 'B');
    const gm = await a.join('gm', 'gm');

    await a.send(gm, defineFog);
    await a.send(gm, reveal);
    await settle(b);

    expect(await fogSnapshot(b)).toEqual({ meta: defineFog.record, tiles: reveal.tiles });
    b.plugin.evictRoom?.('R');
    expect(await fogSnapshot(b)).toBeUndefined();
  });

  it('drops a stale meta or patch from another instance without relaying it', async () => {
    const bus = new InMemoryHubFanout();
    const a = instance(bus, 'A');
    const b = instance(bus, 'B');
    const gm = await a.join('gm', 'gm');
    await a.send(gm, defineFog);
    await a.send(gm, reveal);
    await settle(b);
    const gm2 = await b.join('gm2', 'gm');

    // A forged frame stands in for an instance that missed the newer ops.
    bus.publish(
      JSON.stringify({
        o: 'X',
        room: 'R',
        from: 'x',
        op: { ...defineFog, record: { ...defineFog.record, version: 1 } },
      }),
    );
    bus.publish(JSON.stringify({ o: 'X', room: 'R', from: 'x', op: reveal }));
    bus.publish(
      JSON.stringify({
        o: 'X',
        room: 'R',
        from: 'x',
        op: { ...defineFog, record: { ...defineFog.record, version: 3 } },
      }),
    );

    await vi.waitFor(() => expect(seen(gm2)).toEqual(['fog-meta v3']));
  });

  it('relays without storing again when the instances share a fog backend', async () => {
    const bus = new InMemoryHubFanout();
    const backend = new SharedBackend();
    const a = instance(bus, 'A', backend);
    const b = instance(bus, 'B', backend);
    const gm = await a.join('gm', 'gm');
    const gm2 = await b.join('gm2', 'gm');

    await a.send(gm, defineFog);
    await a.send(gm, reveal);
    await settle(b);

    expect(seen(gm2)).toEqual(['fog-meta v2', 'fog-patch v1']);
    expect(backend.ledger.snapshot()).toEqual({ meta: defineFog.record, tiles: reveal.tiles });
    expect(backend.stores).toEqual(['meta', 'patch']);
  });
});
