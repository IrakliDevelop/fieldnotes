import { randomUUID } from 'node:crypto';
import { isNewerLayerRecord, type LayerRecord, type SyncElement } from '@fieldnotes/sync';
import type { ElementWrite, HubBackend, HubRecord, StoredTombstone } from './hub-backend';

export class MemoryHubBackend implements HubBackend {
  private rooms = new Map<string, Map<string, HubRecord>>();
  private roomLayers = new Map<string, Map<string, { record: LayerRecord; removedAt?: number }>>();
  private layerStoreIds = new Map<string, string>();
  readonly tombstoneRetentionMs: number;
  private readonly now: () => number;

  /** `tombstoneRetentionMs` defaults to 7 days; `Infinity` keeps removals forever. */
  constructor(options: { tombstoneRetentionMs?: number; now?: () => number } = {}) {
    const retention = options.tombstoneRetentionMs ?? 604_800_000;
    if (Number.isNaN(retention) || retention <= 0) {
      throw new RangeError('tombstoneRetentionMs must be a positive number');
    }
    this.tombstoneRetentionMs = retention;
    this.now = options.now ?? Date.now;
  }

  private room(id: string): Map<string, HubRecord> {
    let r = this.rooms.get(id);
    if (!r) {
      r = new Map();
      this.rooms.set(id, r);
    }
    return r;
  }

  async snapshot(
    room: string,
  ): Promise<{ elements: SyncElement[]; tombstones: StoredTombstone[] }> {
    const records = this.room(room);
    const cutoff = this.now() - this.tombstoneRetentionMs;
    const elements: SyncElement[] = [];
    const tombstones: StoredTombstone[] = [];
    for (const [id, record] of records) {
      if (record.kind === 'element') elements.push(record.element);
      else if (record.tombstone.removedAt < cutoff) records.delete(id);
      else tombstones.push(record.tombstone);
    }
    return { elements, tombstones };
  }

  async countElements(room: string): Promise<number> {
    let count = 0;
    for (const record of this.room(room).values()) if (record.kind === 'element') count++;
    return count;
  }

  async getRecord(room: string, id: string): Promise<HubRecord | undefined> {
    return this.room(room).get(id);
  }

  async applyElement(
    room: string,
    write: ElementWrite,
    expected: { version: number; editor?: string } | null,
  ): Promise<{ ok: true } | { ok: false; current: HubRecord | undefined }> {
    const records = this.room(room);
    if (write.kind === 'clear') {
      let elementCount = 0;
      for (const [id, record] of records) {
        if (record.kind !== 'element') continue;
        elementCount++;
        const want = write.expected.get(id);
        if (want?.version !== record.element.version || want.editor !== record.element.editor)
          return { ok: false, current: record };
      }
      if (elementCount !== write.expected.size) return { ok: false, current: undefined };
      for (const tombstone of write.tombstones) {
        records.set(tombstone.id, { kind: 'tombstone', tombstone });
      }
      return { ok: true };
    }
    const id = write.kind === 'upsert' ? write.element.id : write.tombstone.id;
    const current = records.get(id);
    const stored = current?.kind === 'element' ? current.element : current?.tombstone;
    if (stored?.version !== expected?.version || stored?.editor !== expected?.editor)
      return { ok: false, current };
    records.set(
      id,
      write.kind === 'upsert'
        ? { kind: 'element', element: write.element }
        : { kind: 'tombstone', tombstone: write.tombstone },
    );
    return { ok: true };
  }

  async layerRecords(room: string): Promise<LayerRecord[]> {
    const layers = this.roomLayers.get(room);
    if (!layers) return [];
    const cutoff = this.now() - this.tombstoneRetentionMs;
    const records: LayerRecord[] = [];
    for (const [id, { record, removedAt }] of layers) {
      if (removedAt !== undefined && removedAt < cutoff) layers.delete(id);
      else records.push(record);
    }
    return records;
  }

  async getLayerRecord(room: string, id: string): Promise<LayerRecord | undefined> {
    return this.roomLayers.get(room)?.get(id)?.record;
  }

  async applyLayerRecord(room: string, record: LayerRecord): Promise<LayerRecord | undefined> {
    let layers = this.roomLayers.get(room);
    if (!layers) {
      layers = new Map();
      this.roomLayers.set(room, layers);
    }
    const stored = layers.get(record.id)?.record;
    if (stored && isNewerLayerRecord(stored, record)) return stored;
    layers.set(record.id, record.definition ? { record } : { record, removedAt: this.now() });
  }

  async countLayerRecords(room: string): Promise<number> {
    return this.roomLayers.get(room)?.size ?? 0;
  }

  async layerStoreId(room: string): Promise<string> {
    const id = this.layerStoreIds.get(room) ?? randomUUID();
    this.layerStoreIds.set(room, id);
    return id;
  }

  async evictRoom(room: string): Promise<void> {
    this.rooms.delete(room);
    this.roomLayers.delete(room);
    this.layerStoreIds.delete(room);
  }
}
