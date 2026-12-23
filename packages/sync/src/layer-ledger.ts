import type { Layer } from '@fieldnotes/core';
import { isNewerLayerRecord, type LayerRecord } from './protocol';

/** The relay's own editor id: a record it authored answers an id it has no record of. */
const HUB_EDITOR = 'hub';

/**
 * Versioned layer-definition state for one canvas: the latest known
 * `LayerRecord` per layer id, including tombstones so a removal is never
 * resurrected by a stale upsert. All parties (clients and hub) converge by
 * applying the same last-writer-wins rule from `isNewerLayerRecord`.
 *
 * One ledger can outlive individual `SyncClient` instances — pass the same
 * ledger to successive clients over one store (e.g. across managed-connection
 * rebuilds) so version counters and tombstones survive credential rebuilds.
 */
export class LayerLedger {
  private readonly byId = new Map<string, LayerRecord>();
  private readonly relayIds = new Set<string>();
  private readonly removedAt = new Map<string, number>();
  private lastRelayContact: number | undefined;
  private layerStoreId: string | undefined;

  get(id: string): LayerRecord | undefined {
    return this.byId.get(id);
  }

  /** All known records, tombstones included. */
  records(): LayerRecord[] {
    return [...this.byId.values()];
  }

  /**
   * Applies an incoming record iff it is strictly newer than the known one.
   * Returns whether it won (and was stored).
   */
  applyRemote(record: LayerRecord): boolean {
    const current = this.byId.get(record.id);
    if (current && !isNewerLayerRecord(record, current)) return false;
    this.set(record);
    return true;
  }

  /**
   * Overwrites the known record unconditionally — for authoritative hub
   * corrections, which must win even against a locally-newer version.
   */
  applyAuthoritative(record: LayerRecord): void {
    this.set(record);
  }

  /** Stamps and stores the next local edit of a definition. */
  recordUpsert(definition: Layer, editor: string): LayerRecord {
    const record: LayerRecord = {
      id: definition.id,
      version: this.nextVersion(definition.id),
      editor,
      definition,
    };
    this.set(record);
    return record;
  }

  /** Stamps and stores a local removal tombstone. */
  recordRemove(id: string, editor: string): LayerRecord {
    const record: LayerRecord = { id, version: this.nextVersion(id), editor };
    this.set(record);
    return record;
  }

  /** Notes whether the relay has the record's id; a hub-authored record means it has none. */
  markRelayRecord(record: LayerRecord): void {
    if (record.editor === HUB_EDITOR) this.relayIds.delete(record.id);
    else this.relayIds.add(record.id);
  }

  /** Whether the relay has this id, as far as this ledger knows. */
  relayHad(id: string): boolean {
    return this.relayIds.has(id);
  }

  /** Notes that the relay was heard from now. */
  noteRelayContact(): void {
    this.lastRelayContact = Date.now();
  }

  /** Stores the layer store id of the relay's latest snapshot and returns the previous one. */
  swapLayerStoreId(id: string | undefined): string | undefined {
    const previous = this.layerStoreId;
    this.layerStoreId = id;
    return previous;
  }

  /**
   * Forgets records the snapshot lacks: removals older than the retention and, after an absence of
   * 0.9 of it, live records the relay had. Returns the live ones.
   */
  forgetRemovedWhileAway(snapshotIds: ReadonlySet<string>, retentionMs: number): LayerRecord[] {
    if (this.lastRelayContact === undefined) return [];
    const now = Date.now();
    for (const [id, at] of this.removedAt) {
      if (now - at > retentionMs && !snapshotIds.has(id)) this.forget(id);
    }
    if (now - this.lastRelayContact < 0.9 * retentionMs) return [];
    const forgotten: LayerRecord[] = [];
    for (const record of this.byId.values()) {
      if (!record.definition || !this.relayIds.has(record.id) || snapshotIds.has(record.id)) {
        continue;
      }
      forgotten.push(record);
      this.forget(record.id);
    }
    return forgotten;
  }

  private set(record: LayerRecord): void {
    this.byId.set(record.id, record);
    if (record.definition) this.removedAt.delete(record.id);
    else this.removedAt.set(record.id, Date.now());
  }

  private forget(id: string): void {
    this.byId.delete(id);
    this.relayIds.delete(id);
    this.removedAt.delete(id);
  }

  private nextVersion(id: string): number {
    return (this.byId.get(id)?.version ?? 0) + 1;
  }
}
