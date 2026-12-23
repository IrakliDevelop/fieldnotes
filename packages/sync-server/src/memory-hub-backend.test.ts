import { describe, it, expect } from 'vitest';
import { createShape } from '@fieldnotes/core';
import type { SyncElement } from '@fieldnotes/sync';
import { MemoryHubBackend } from './memory-hub-backend';
import type { StoredTombstone } from './hub-backend';
import { createSyncServer } from './create-sync-server';

const base = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } });
const shape = (id: string, version: number): SyncElement => ({ ...base, id, version });
const tomb = (id: string, version: number, removedAt = 0): StoredTombstone => ({
  id,
  version,
  editor: 'c1',
  removedAt,
  ownerId: 'u1',
  audience: 'gm',
});

describe('MemoryHubBackend', () => {
  it('upserts with a null expected version and returns the element from getRecord and snapshot', async () => {
    const backend = new MemoryHubBackend();
    const el = shape('a', 1);
    expect(await backend.applyElement('R', { kind: 'upsert', element: el }, null)).toEqual({
      ok: true,
    });
    expect(await backend.getRecord('R', 'a')).toEqual({ kind: 'element', element: el });
    expect(await backend.snapshot('R')).toEqual({ elements: [el], tombstones: [] });
  });

  it('rejects a null expected version when a record exists and reports it', async () => {
    const backend = new MemoryHubBackend();
    const el = shape('a', 1);
    await backend.applyElement('R', { kind: 'upsert', element: el }, null);
    expect(
      await backend.applyElement('R', { kind: 'upsert', element: shape('a', 5) }, null),
    ).toEqual({ ok: false, current: { kind: 'element', element: el } });
  });

  it('upsert succeeds on a matching expected version and conflicts on a stale one', async () => {
    const backend = new MemoryHubBackend();
    await backend.applyElement('R', { kind: 'upsert', element: shape('a', 1) }, null);
    const v2 = shape('a', 2);
    expect(
      await backend.applyElement('R', { kind: 'upsert', element: v2 }, { version: 1 }),
    ).toEqual({
      ok: true,
    });
    expect(
      await backend.applyElement('R', { kind: 'upsert', element: shape('a', 3) }, { version: 1 }),
    ).toEqual({
      ok: false,
      current: { kind: 'element', element: v2 },
    });
    expect(await backend.getRecord('R', 'a')).toEqual({ kind: 'element', element: v2 });
  });

  it('a numeric expected version conflicts when no record exists', async () => {
    const backend = new MemoryHubBackend();
    expect(
      await backend.applyElement('R', { kind: 'upsert', element: shape('a', 2) }, { version: 1 }),
    ).toEqual({
      ok: false,
      current: undefined,
    });
    expect(await backend.getRecord('R', 'a')).toBeUndefined();
  });

  it('remove replaces the element with a tombstone; a stale remove conflicts', async () => {
    const backend = new MemoryHubBackend({ now: () => 0 });
    await backend.applyElement('R', { kind: 'upsert', element: shape('a', 3) }, null);
    expect(
      await backend.applyElement('R', { kind: 'remove', tombstone: tomb('a', 4) }, { version: 2 }),
    ).toEqual({ ok: false, current: { kind: 'element', element: shape('a', 3) } });
    expect(
      await backend.applyElement('R', { kind: 'remove', tombstone: tomb('a', 4) }, { version: 3 }),
    ).toEqual({ ok: true });
    expect(await backend.getRecord('R', 'a')).toEqual({
      kind: 'tombstone',
      tombstone: tomb('a', 4),
    });
    expect(await backend.snapshot('R')).toEqual({ elements: [], tombstones: [tomb('a', 4)] });
  });

  it('an upsert expecting the tombstone version replaces the tombstone', async () => {
    const backend = new MemoryHubBackend();
    await backend.applyElement('R', { kind: 'remove', tombstone: tomb('a', 4) }, null);
    expect(
      await backend.applyElement('R', { kind: 'upsert', element: shape('a', 5) }, null),
    ).toEqual({ ok: false, current: { kind: 'tombstone', tombstone: tomb('a', 4) } });
    expect(
      await backend.applyElement(
        'R',
        { kind: 'upsert', element: shape('a', 5) },
        { version: 4, editor: 'c1' },
      ),
    ).toEqual({
      ok: true,
    });
    expect(await backend.snapshot('R')).toEqual({ elements: [shape('a', 5)], tombstones: [] });
  });

  it('clear tombstones every element when the expected map matches', async () => {
    const backend = new MemoryHubBackend({ now: () => 0 });
    await backend.applyElement('R', { kind: 'upsert', element: shape('a', 1) }, null);
    await backend.applyElement('R', { kind: 'upsert', element: shape('b', 7) }, null);
    const write = {
      kind: 'clear' as const,
      tombstones: [tomb('a', 2), tomb('b', 8)],
      expected: new Map([
        ['a', { version: 1 }],
        ['b', { version: 7 }],
      ]),
    };
    expect(await backend.applyElement('R', write, null)).toEqual({ ok: true });
    expect(await backend.snapshot('R')).toEqual({
      elements: [],
      tombstones: [tomb('a', 2), tomb('b', 8)],
    });
  });

  it.each([
    [
      'a stale version',
      [
        ['a', 1],
        ['b', 6],
      ],
    ],
    ['a missing element', [['a', 1]]],
    [
      'an extra id',
      [
        ['a', 1],
        ['b', 7],
        ['c', 1],
      ],
    ],
  ] as const)('clear with %s writes nothing', async (_name, entries) => {
    const backend = new MemoryHubBackend();
    await backend.applyElement('R', { kind: 'upsert', element: shape('a', 1) }, null);
    await backend.applyElement('R', { kind: 'upsert', element: shape('b', 7) }, null);
    const result = await backend.applyElement(
      'R',
      {
        kind: 'clear',
        tombstones: entries.map(([id, v]) => tomb(id, v + 1)),
        expected: new Map(entries.map(([id, version]) => [id, { version }])),
      },
      null,
    );
    expect(result.ok).toBe(false);
    expect(await backend.snapshot('R')).toEqual({
      elements: [shape('a', 1), shape('b', 7)],
      tombstones: [],
    });
  });

  it('two equal-version writes expecting the same (version, editor) succeed only once', async () => {
    const backend = new MemoryHubBackend();
    const stored = { ...shape('a', 5), editor: 'a' };
    await backend.applyElement('R', { kind: 'upsert', element: stored }, null);
    const z = { ...shape('a', 5), editor: 'z' };
    const m = { ...shape('a', 5), editor: 'm' };
    const expected = { version: 5, editor: 'a' };
    expect(await backend.applyElement('R', { kind: 'upsert', element: z }, expected)).toEqual({
      ok: true,
    });
    expect(await backend.applyElement('R', { kind: 'upsert', element: m }, expected)).toEqual({
      ok: false,
      current: { kind: 'element', element: z },
    });
  });

  it.each([
    ['a different editor', { version: 5, editor: 'b' }],
    ['an absent editor', { version: 5 }],
  ])('a write expecting %s conflicts with the stored editor', async (_name, expected) => {
    const backend = new MemoryHubBackend();
    const stored = { ...shape('a', 5), editor: 'a' };
    await backend.applyElement('R', { kind: 'upsert', element: stored }, null);
    expect(
      await backend.applyElement('R', { kind: 'upsert', element: shape('a', 6) }, expected),
    ).toEqual({ ok: false, current: { kind: 'element', element: stored } });
  });

  it('clear conflicts when an expected editor differs from the stored one', async () => {
    const backend = new MemoryHubBackend();
    const stored = { ...shape('a', 1), editor: 'a' };
    await backend.applyElement('R', { kind: 'upsert', element: stored }, null);
    const result = await backend.applyElement(
      'R',
      {
        kind: 'clear',
        tombstones: [tomb('a', 2)],
        expected: new Map([['a', { version: 1, editor: 'b' }]]),
      },
      null,
    );
    expect(result).toEqual({ ok: false, current: { kind: 'element', element: stored } });
  });

  it('snapshot omits tombstones older than the retention', async () => {
    let now = 10_000;
    const backend = new MemoryHubBackend({ tombstoneRetentionMs: 1_000, now: () => now });
    await backend.applyElement('R', { kind: 'remove', tombstone: tomb('old', 1, 8_000) }, null);
    await backend.applyElement('R', { kind: 'remove', tombstone: tomb('new', 1, 9_500) }, null);
    expect(await backend.snapshot('R')).toEqual({
      elements: [],
      tombstones: [tomb('new', 1, 9_500)],
    });
    now = 20_000;
    expect(await backend.snapshot('R')).toEqual({ elements: [], tombstones: [] });
  });

  it('isolates rooms', async () => {
    const backend = new MemoryHubBackend();
    await backend.applyElement('R', { kind: 'upsert', element: shape('a', 1) }, null);
    expect(await backend.snapshot('R2')).toEqual({ elements: [], tombstones: [] });
    expect(await backend.getRecord('R2', 'a')).toBeUndefined();
  });

  it('evictRoom drops elements, tombstones and layer records of that room only', async () => {
    const backend = new MemoryHubBackend({ now: () => 0 });
    const layer = {
      id: 'L1',
      version: 1,
      editor: 'c',
      definition: { id: 'L1', name: 'L', visible: true, locked: false, order: 1, opacity: 1 },
    };
    for (const room of ['R', 'R2']) {
      await backend.applyElement(room, { kind: 'upsert', element: shape('a', 1) }, null);
      await backend.applyElement(room, { kind: 'remove', tombstone: tomb('t', 2) }, null);
      await backend.applyLayerRecord(room, layer);
    }

    await backend.evictRoom('R');

    expect(await backend.snapshot('R')).toEqual({ elements: [], tombstones: [] });
    expect(await backend.layerRecords('R')).toEqual([]);
    expect(await backend.snapshot('R2')).toEqual({
      elements: [shape('a', 1)],
      tombstones: [tomb('t', 2)],
    });
    expect(await backend.layerRecords('R2')).toEqual([layer]);
  });

  it('countElements counts live elements only, through removes and clears', async () => {
    const backend = new MemoryHubBackend({ now: () => 0 });
    expect(await backend.countElements('unknown')).toBe(0);
    await backend.applyElement('R', { kind: 'upsert', element: shape('a', 1) }, null);
    await backend.applyElement('R', { kind: 'upsert', element: shape('b', 1) }, null);
    await backend.applyElement('R', { kind: 'upsert', element: shape('c', 1) }, null);
    await backend.applyElement('R', { kind: 'remove', tombstone: tomb('t', 1) }, null);
    expect(await backend.countElements('R')).toBe(3);
    await backend.applyElement('R', { kind: 'remove', tombstone: tomb('a', 2) }, { version: 1 });
    expect(await backend.countElements('R')).toBe(2);
    const clear = {
      kind: 'clear' as const,
      tombstones: [tomb('b', 2), tomb('c', 2)],
      expected: new Map([
        ['b', { version: 1 }],
        ['c', { version: 1 }],
      ]),
    };
    expect(await backend.applyElement('R', clear, null)).toEqual({ ok: true });
    expect(await backend.countElements('R')).toBe(0);
  });

  describe('layer removals', () => {
    const def = { id: 'L1', name: 'L', visible: true, locked: false, order: 1, opacity: 1 };
    const live = (version: number) => ({ id: 'L1', version, editor: 'c', definition: def });
    const removal = (version: number) => ({ id: 'L1', version, editor: 'c' });
    const clockedBackend = (start: number) => {
      const clock = { now: start };
      const backend = new MemoryHubBackend({ tombstoneRetentionMs: 1_000, now: () => clock.now });
      return { clock, backend };
    };

    it('keeps a removal until the retention passes, then drops it and stops counting it', async () => {
      const { clock, backend } = clockedBackend(10_000);
      await backend.applyLayerRecord('R', removal(2));
      clock.now = 11_000;
      expect(await backend.layerRecords('R')).toEqual([removal(2)]);
      expect(await backend.countLayerRecords('R')).toBe(1);
      clock.now = 11_001;
      expect(await backend.layerRecords('R')).toEqual([]);
      expect(await backend.countLayerRecords('R')).toBe(0);
    });

    it('never expires a live layer', async () => {
      const { clock, backend } = clockedBackend(0);
      await backend.applyLayerRecord('R', live(1));
      clock.now = 1_000_000;
      expect(await backend.layerRecords('R')).toEqual([live(1)]);
      expect(await backend.countLayerRecords('R')).toBe(1);
    });

    it('drops the removal stamp when the layer is re-created', async () => {
      const { clock, backend } = clockedBackend(0);
      await backend.applyLayerRecord('R', removal(2));
      await backend.applyLayerRecord('R', live(3));
      clock.now = 5_000;
      expect(await backend.layerRecords('R')).toEqual([live(3)]);
      expect(await backend.getLayerRecord('R', 'L1')).toEqual(live(3));
    });

    it.each([
      ['an older upsert', live(3), live(2)],
      ['an older removal', live(3), removal(2)],
      ['a lower editor at the same version', { ...live(2), editor: 'd' }, live(2)],
    ])('refuses %s and resolves to the newer stored record', async (_name, newer, older) => {
      const backend = new MemoryHubBackend();
      await backend.applyLayerRecord('R', newer);

      expect(await backend.applyLayerRecord('R', older)).toEqual(newer);
      expect(await backend.getLayerRecord('R', 'L1')).toEqual(newer);
    });

    it('writes an equal (version, editor) record and resolves to nothing', async () => {
      const backend = new MemoryHubBackend();
      await backend.applyLayerRecord('R', live(2));
      const same = { ...live(2), definition: { ...def, name: 'Same stamp' } };

      expect(await backend.applyLayerRecord('R', same)).toBeUndefined();
      expect(await backend.getLayerRecord('R', 'L1')).toEqual(same);
    });

    it('exposes the retention it applies', () => {
      expect(new MemoryHubBackend({ tombstoneRetentionMs: 1_234 }).tombstoneRetentionMs).toBe(
        1_234,
      );
      expect(new MemoryHubBackend().tombstoneRetentionMs).toBe(604_800_000);
    });
  });

  describe('layerStoreId', () => {
    it('is stable per room and differs between rooms and instances', async () => {
      const backend = new MemoryHubBackend();
      const id = await backend.layerStoreId('R');
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(await backend.layerStoreId('R')).toBe(id);
      expect(await backend.layerStoreId('R2')).not.toBe(id);
      expect(await new MemoryHubBackend().layerStoreId('R')).not.toBe(id);
    });

    it('changes after evictRoom', async () => {
      const backend = new MemoryHubBackend();
      const id = await backend.layerStoreId('R');
      await backend.evictRoom('R');
      expect(await backend.layerStoreId('R')).not.toBe(id);
    });

    it('survives removing and expiring every layer', async () => {
      let now = 0;
      const backend = new MemoryHubBackend({ tombstoneRetentionMs: 1_000, now: () => now });
      const definition = {
        id: 'L1',
        name: 'L',
        visible: true,
        locked: false,
        order: 1,
        opacity: 1,
      };
      await backend.applyLayerRecord('R', { id: 'L1', version: 1, editor: 'c', definition });
      const id = await backend.layerStoreId('R');
      await backend.applyLayerRecord('R', { id: 'L1', version: 2, editor: 'c' });
      now = 5_000;
      expect(await backend.layerRecords('R')).toEqual([]);
      expect(await backend.layerStoreId('R')).toBe(id);
    });
  });

  it.each([0, Number.NaN, -1, -Infinity])('rejects tombstoneRetentionMs %s', (value) => {
    expect(() => new MemoryHubBackend({ tombstoneRetentionMs: value })).toThrow(
      new RangeError('tombstoneRetentionMs must be a positive number'),
    );
  });

  it('keeps removals forever with tombstoneRetentionMs Infinity', async () => {
    let now = 0;
    const backend = new MemoryHubBackend({ tombstoneRetentionMs: Infinity, now: () => now });
    await backend.applyLayerRecord('R', { id: 'L1', version: 2, editor: 'c' });
    await backend.applyElement('R', { kind: 'remove', tombstone: tomb('e1', 1) }, null);
    now = Number.MAX_SAFE_INTEGER;
    expect(await backend.layerRecords('R')).toEqual([{ id: 'L1', version: 2, editor: 'c' }]);
    expect(await backend.snapshot('R')).toEqual({ elements: [], tombstones: [tomb('e1', 1)] });
  });
});

describe('createSyncServer tombstoneRetentionMs', () => {
  it('throws when both a backend and tombstoneRetentionMs are given', () => {
    expect(() =>
      createSyncServer({ backend: new MemoryHubBackend(), tombstoneRetentionMs: 1_000 }),
    ).toThrow('tombstoneRetentionMs applies only to the default backend');
  });

  it('accepts Infinity for the default backend', async () => {
    const server = createSyncServer({
      port: 0,
      allowAnonymous: true,
      tombstoneRetentionMs: Infinity,
    });
    await server.close();
  });
});
