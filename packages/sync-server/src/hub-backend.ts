import type { ServiceKey } from '@fieldnotes/core';
import type { LayerRecord, SyncElement, Tombstone } from '@fieldnotes/sync';

/** A tombstone as the hub stores it: the deleted element's owner and audience stay server-side. */
export interface StoredTombstone extends Tombstone {
  removedAt: number;
  ownerId?: string;
  removedBy?: string;
  audience?: SyncElement['audience'];
}

/** What a backend holds for one element id. */
export type HubRecord =
  { kind: 'element'; element: SyncElement } | { kind: 'tombstone'; tombstone: StoredTombstone };

/** One compare-and-set element write. */
export type ElementWrite =
  | { kind: 'upsert'; element: SyncElement }
  | { kind: 'remove'; tombstone: StoredTombstone }
  | {
      kind: 'clear';
      tombstones: StoredTombstone[];
      expected: ReadonlyMap<string, { version: number; editor?: string }>;
    };

export interface HubBackend {
  /** True when every hub instance addresses the same atomic backing state (for example Redis). */
  readonly sharedAcrossInstances?: boolean;
  /** Live elements and unexpired tombstones of a room. */
  snapshot(room: string): Promise<{ elements: SyncElement[]; tombstones: StoredTombstone[] }>;
  getRecord(room: string, id: string): Promise<HubRecord | undefined>;
  /**
   * Writes atomically when the stored record's version and editor equal `expected` (absent equals
   * absent; `null`: no record may exist). Comparing the editor keeps two instances from both winning
   * an equal-version race. `clear` ignores it and requires its `expected` map to match every element
   * exactly.
   * A clear's tombstone ids equal its `expected` keys; backends should reject one where they differ.
   */
  applyElement(
    room: string,
    write: ElementWrite,
    expected: { version: number; editor?: string } | null,
  ): Promise<{ ok: true } | { ok: false; current: HubRecord | undefined }>;
  /**
   * How long a layer removal is kept, in ms; unset means forever. A wrapper around a backend that
   * expires removals must forward it, or returning clients can bring a removed layer back.
   */
  readonly tombstoneRetentionMs?: number;
  /** Layer records of a room; drops removals older than `tombstoneRetentionMs`. */
  layerRecords?(room: string): Promise<LayerRecord[]>;
  getLayerRecord?(room: string, id: string): Promise<LayerRecord | undefined>;
  /**
   * Writes the record atomically unless the stored one is newer by (version, editor); then writes
   * nothing and resolves to the stored record. A backend that resolves to nothing must still refuse
   * older writes atomically to be safe with several relays.
   */
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- existing backends return Promise<void>
  applyLayerRecord?(room: string, record: LayerRecord): Promise<LayerRecord | void>;
  /** Live layers plus kept removals of a room. */
  countLayerRecords?(room: string): Promise<number>;
  /**
   * Identifies the room's layer store; must change whenever its layer records are lost. Every
   * member sees it, so make it random, 1 to 128 characters (clients ignore others). Read after
   * `layerRecords`. A wrapper should forward it, or clients cannot tell a lost store from expired
   * removals.
   */
  layerStoreId?(room: string): Promise<string | undefined>;
  getService?<T>(key: ServiceKey<T>): T | undefined;
  /** Live elements of a room, tombstones excluded; required when `maxElementsPerRoom` is finite. */
  countElements?(room: string): Promise<number>;
  /** Called after `roomIdleTimeoutMs` with no local connection; drops only state held in process memory. */
  evictRoom?(room: string): Promise<void>;
}
