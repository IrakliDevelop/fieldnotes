import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { Layer } from '@fieldnotes/core';
import { LayerLedger } from './layer-ledger';
import type { LayerRecord } from './protocol';

function layerDef(overrides: Partial<Layer> = {}): Layer {
  return {
    id: 'layer-a',
    name: 'Layer A',
    visible: true,
    locked: false,
    order: 100,
    opacity: 1,
    ...overrides,
  };
}

describe('LayerLedger', () => {
  it('recordUpsert stamps monotonically increasing versions per layer', () => {
    const ledger = new LayerLedger();
    const first = ledger.recordUpsert(layerDef(), 'A');
    const second = ledger.recordUpsert(layerDef({ name: 'Renamed' }), 'A');
    expect(first.version).toBe(1);
    expect(second.version).toBe(2);
    expect(ledger.get('layer-a')?.definition?.name).toBe('Renamed');
  });

  it('recordRemove stores a tombstone that continues the version sequence', () => {
    const ledger = new LayerLedger();
    ledger.recordUpsert(layerDef(), 'A');
    const tombstone = ledger.recordRemove('layer-a', 'A');
    expect(tombstone.version).toBe(2);
    expect(tombstone.definition).toBeUndefined();
    expect(ledger.get('layer-a')).toEqual(tombstone);
  });

  it('recordRemove of a never-known layer starts a version-1 tombstone', () => {
    const ledger = new LayerLedger();
    const tombstone = ledger.recordRemove('ghost', 'A');
    expect(tombstone).toEqual({ id: 'ghost', version: 1, editor: 'A' });
  });

  it('applyRemote accepts strictly newer records and rejects stale or equal ones', () => {
    const ledger = new LayerLedger();
    const v2: LayerRecord = { id: 'l', version: 2, editor: 'B', definition: layerDef({ id: 'l' }) };
    expect(ledger.applyRemote(v2)).toBe(true);
    expect(ledger.applyRemote({ id: 'l', version: 1, editor: 'Z' })).toBe(false);
    expect(ledger.applyRemote(v2)).toBe(false); // identical record is not newer
    expect(ledger.get('l')).toEqual(v2);
  });

  it('resolves equal-version conflicts by lexicographic editor', () => {
    const ledger = new LayerLedger();
    const fromA: LayerRecord = {
      id: 'l',
      version: 3,
      editor: 'A',
      definition: layerDef({ id: 'l', name: 'from A' }),
    };
    const fromB: LayerRecord = {
      id: 'l',
      version: 3,
      editor: 'B',
      definition: layerDef({ id: 'l', name: 'from B' }),
    };
    expect(ledger.applyRemote(fromB)).toBe(true);
    expect(ledger.applyRemote(fromA)).toBe(false); // A < B loses the tie
    expect(ledger.get('l')?.definition?.name).toBe('from B');

    const other = new LayerLedger();
    expect(other.applyRemote(fromA)).toBe(true);
    expect(other.applyRemote(fromB)).toBe(true); // arrival order reversed, same winner
    expect(other.get('l')?.definition?.name).toBe('from B');
  });

  it('a tombstone blocks resurrection by a stale upsert', () => {
    const ledger = new LayerLedger();
    ledger.applyRemote({ id: 'l', version: 5, editor: 'B' }); // removal tombstone
    expect(
      ledger.applyRemote({ id: 'l', version: 4, editor: 'A', definition: layerDef({ id: 'l' }) }),
    ).toBe(false);
    expect(ledger.get('l')?.definition).toBeUndefined();
  });

  it('applyAuthoritative overwrites even a locally-newer record', () => {
    const ledger = new LayerLedger();
    ledger.recordUpsert(layerDef(), 'Z');
    ledger.recordUpsert(layerDef({ name: 'v2 local' }), 'Z');
    const correction: LayerRecord = { id: 'layer-a', version: 1, editor: 'A' };
    ledger.applyAuthoritative(correction);
    expect(ledger.get('layer-a')).toEqual(correction);
  });

  it('records() returns every record, tombstones included', () => {
    const ledger = new LayerLedger();
    ledger.recordUpsert(layerDef(), 'A');
    ledger.recordRemove('other', 'A');
    const ids = ledger
      .records()
      .map((r) => r.id)
      .sort();
    expect(ids).toEqual(['layer-a', 'other']);
  });

  it('swapLayerStoreId stores the new id and returns the previous one', () => {
    const ledger = new LayerLedger();
    expect(ledger.swapLayerStoreId('s1')).toBeUndefined();
    expect(ledger.swapLayerStoreId('s2')).toBe('s1');
    expect(ledger.swapLayerStoreId(undefined)).toBe('s2');
    expect(ledger.swapLayerStoreId('s3')).toBeUndefined();
  });
});

describe('LayerLedger relay memory', () => {
  const R = 1000;
  const live = (id: string, editor = 'B'): LayerRecord => ({
    id,
    version: 1,
    editor,
    definition: layerDef({ id }),
  });
  const ledgerWithRelayLayers = (...ids: string[]): LayerLedger => {
    const ledger = new LayerLedger();
    for (const id of ids) {
      ledger.applyRemote(live(id));
      ledger.markRelayRecord(live(id));
    }
    return ledger;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('forgets a record the relay had and the snapshot lacks after 0.9 of the retention', () => {
    const ledger = ledgerWithRelayLayers('gone', 'kept');
    ledger.recordUpsert(layerDef({ id: 'offline' }), 'A');
    ledger.noteRelayContact();
    vi.setSystemTime(900);

    expect(ledger.forgetRemovedWhileAway(new Set(['kept']), R)).toEqual([live('gone')]);
    expect(ledger.get('gone')).toBeUndefined();
    expect(ledger.relayHad('gone')).toBe(false);
    expect(ledger.get('kept')).toEqual(live('kept'));
    expect(ledger.get('offline')?.version).toBe(1);
    expect(ledger.applyRemote(live('gone', 'C'))).toBe(true);
  });

  it('keeps a record the snapshot lacks after an absence shorter than 0.9 of the retention', () => {
    const ledger = ledgerWithRelayLayers('L');
    ledger.noteRelayContact();
    vi.setSystemTime(899);

    expect(ledger.forgetRemovedWhileAway(new Set(), R)).toEqual([]);
    expect(ledger.get('L')).toEqual(live('L'));
  });

  it('forgets nothing when it never heard from a relay', () => {
    const ledger = ledgerWithRelayLayers('L');
    ledger.recordRemove('old', 'A');
    vi.setSystemTime(5000);

    expect(ledger.forgetRemovedWhileAway(new Set(), R)).toEqual([]);
    expect(ledger.get('L')).toEqual(live('L'));
    expect(ledger.get('old')).toEqual({ id: 'old', version: 1, editor: 'A' });
  });

  it('drops removals older than the retention and keeps younger ones', () => {
    const ledger = new LayerLedger();
    ledger.noteRelayContact();
    ledger.recordRemove('old', 'A');
    vi.setSystemTime(500);
    ledger.applyRemote({ id: 'young', version: 2, editor: 'B' });
    vi.setSystemTime(1001);

    expect(ledger.forgetRemovedWhileAway(new Set(), R)).toEqual([]);
    expect(ledger.get('old')).toBeUndefined();
    expect(ledger.get('young')).toEqual({ id: 'young', version: 2, editor: 'B' });
  });

  it('keeps a removal older than the retention while the snapshot carries its id', () => {
    const ledger = new LayerLedger();
    ledger.noteRelayContact();
    ledger.recordRemove('old', 'A');
    vi.setSystemTime(1001);

    expect(ledger.forgetRemovedWhileAway(new Set(['old']), R)).toEqual([]);
    expect(ledger.get('old')).toEqual({ id: 'old', version: 1, editor: 'A' });
  });

  it('keeps a create the relay refused and that was re-created while away', () => {
    const ledger = new LayerLedger();
    ledger.markRelayRecord(ledger.recordUpsert(layerDef(), 'A'));
    const refusal: LayerRecord = { id: 'layer-a', version: 1, editor: 'hub' };
    ledger.applyAuthoritative(refusal);
    ledger.markRelayRecord(refusal);
    ledger.noteRelayContact();
    ledger.recordUpsert(layerDef({ name: 'again' }), 'A');
    vi.setSystemTime(5000);

    expect(ledger.forgetRemovedWhileAway(new Set(), R)).toEqual([]);
    expect(ledger.get('layer-a')?.definition?.name).toBe('again');
  });
});
