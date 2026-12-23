import { randomUUID } from 'node:crypto';
import { assignLegacyOrder, type ServiceKey } from '@fieldnotes/core';
import {
  isNewerLayerRecord,
  isValidElement,
  isValidLayerRecord,
  type LayerRecord,
  type SyncElement,
} from '@fieldnotes/sync';
import type { ElementWrite, HubBackend, HubRecord, StoredTombstone } from '@fieldnotes/sync-server';
import type { RedisHashClient } from './redis-hash-client';
import type { BackendSyncPlugin } from './sync-plugin';
import { encodeRoomKey } from './room-key';
import {
  ELEMENT_COUNT_SCRIPT,
  ELEMENT_MIGRATE_SCRIPT,
  ELEMENT_SNAPSHOT_SCRIPT,
  ELEMENT_WRITE_SCRIPT,
  FIELD_REPLACE_SCRIPT,
  LAYER_COUNT_SCRIPT,
  LAYER_STORE_ID_FIELD,
  LAYER_STORE_ID_SCRIPT,
  LAYER_WRITE_SCRIPT,
  TOMBSTONE_EXPIRE_SCRIPT,
} from './element-scripts';
import { createScriptRunner, type ScriptRunner } from './script-runner';

export interface RedisHubBackendOptions {
  keyPrefix?: string;
  plugins?: readonly BackendSyncPlugin[];
  /**
   * Opt-in sliding expiry, refreshed on element, layer and plugin writes and snapshots. A room with no
   * writes and no joins for this long is deleted, so choose it well above the longest idle session.
   */
  ttlSeconds?: number;
  /** How long a removal tombstone is served after `removedAt`; defaults to seven days. */
  tombstoneRetentionMs?: number;
}

export class RedisHubBackend implements HubBackend {
  readonly sharedAcrossInstances = true;
  private readonly client: RedisHashClient;
  private readonly keyPrefix: string;
  private readonly services = new Map<symbol, unknown>();
  private readonly pluginDisposers: (() => void)[] = [];
  private readonly ttlSeconds: number | undefined;
  private readonly pluginRoomKeys: ((roomKey: string) => readonly string[])[] = [];
  private readonly runScript: ScriptRunner;
  readonly tombstoneRetentionMs: number;
  private readonly migrations = new Map<string, Promise<void>>();

  constructor(client: RedisHashClient, options: RedisHubBackendOptions = {}) {
    const { ttlSeconds, tombstoneRetentionMs = 604_800_000 } = options;
    if (!Number.isFinite(tombstoneRetentionMs) || tombstoneRetentionMs <= 0) {
      throw new RangeError('tombstoneRetentionMs must be a positive finite number');
    }
    if (ttlSeconds !== undefined) {
      if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
        throw new Error('RedisHubBackend ttlSeconds must be a positive safe integer');
      }
      if (!client.expire) throw new Error('RedisHubBackend ttlSeconds requires client.expire');
    }
    this.ttlSeconds = ttlSeconds;
    this.client = client;
    this.runScript = createScriptRunner(client);
    this.tombstoneRetentionMs = tombstoneRetentionMs;
    this.keyPrefix = options.keyPrefix ?? 'fieldnotes:room:';
    this.installPlugins(options.plugins ?? []);
  }

  getService<T>(key: ServiceKey<T>): T | undefined {
    return this.services.get(key.id) as T | undefined;
  }

  private key(room: string): string {
    return `${this.keyPrefix}${encodeRoomKey(room)}`;
  }

  private layersKey(room: string): string {
    return `${this.key(room)}:layers`;
  }

  private tombstonesKey(room: string): string {
    return `${this.key(room)}:tombstones`;
  }

  private async touch(room: string): Promise<void> {
    const { ttlSeconds } = this;
    const expire = this.client.expire?.bind(this.client);
    if (ttlSeconds === undefined || !expire) return;
    const roomKey = this.key(room);
    const keys = [
      roomKey,
      this.layersKey(room),
      this.tombstonesKey(room),
      ...this.pluginRoomKeys.flatMap((k) => k(roomKey)),
    ];
    // A persisted write must not be reported as failed; the next write retries the expiry.
    await Promise.all(keys.map((key) => expire(key, ttlSeconds))).catch(() => undefined);
  }

  async snapshot(
    room: string,
  ): Promise<{ elements: SyncElement[]; tombstones: StoredTombstone[] }> {
    const tombstonesKey = this.tombstonesKey(room);
    const keys = [this.key(room), tombstonesKey];
    const [read] = await Promise.all([
      this.migrate(room).then(() =>
        this.runScript(ELEMENT_SNAPSHOT_SCRIPT, { keys, arguments: [] }),
      ),
      this.touch(room),
    ]);
    if (!Array.isArray(read) || read.length !== 2) {
      throw new Error('Redis returned an invalid element snapshot');
    }
    const [elementMap, tombstoneMap] = read.map(fieldsToRecord);
    const cutoff = Date.now() - this.tombstoneRetentionMs;
    const tombstones: StoredTombstone[] = [];
    const expired: string[] = [];
    for (const [id, raw] of Object.entries(tombstoneMap ?? {})) {
      const tombstone = decode(raw, isStoredTombstone);
      if (!tombstone) continue;
      if (tombstone.removedAt < cutoff) expired.push(id, raw);
      else tombstones.push(tombstone);
    }
    if (expired.length > 0) {
      await this.runScript(TOMBSTONE_EXPIRE_SCRIPT, { keys: [tombstonesKey], arguments: expired });
    }
    return { elements: decodeElements(elementMap ?? {}), tombstones };
  }

  async getRecord(room: string, id: string): Promise<HubRecord | undefined> {
    await this.migrate(room);
    const [element, tombstone] = await Promise.all([
      this.client.hGet(this.key(room), id),
      this.client.hGet(this.tombstonesKey(room), id),
    ]);
    return decodeRecord(element, tombstone);
  }

  async applyElement(
    room: string,
    write: ElementWrite,
    expected: { version: number; editor?: string } | null,
  ): Promise<{ ok: true } | { ok: false; current: HubRecord | undefined }> {
    await this.migrate(room);
    const want = expected === null ? '' : JSON.stringify(expected);
    const args = (digest: string | undefined): string[] => {
      if (write.kind === 'clear') {
        return [
          'clear',
          JSON.stringify(Object.fromEntries(write.expected)),
          digest ?? '',
          ...write.tombstones.flatMap((t) => [t.id, JSON.stringify(t)]),
        ];
      }
      const [id, record] =
        write.kind === 'upsert'
          ? [write.element.id, write.element]
          : [write.tombstone.id, write.tombstone];
      const tail = digest === undefined ? [] : [digest];
      return [write.kind, id, want, JSON.stringify(record), ...tail];
    };
    const run = async (digest?: string) =>
      writeReply(
        await this.runScript(ELEMENT_WRITE_SCRIPT, {
          keys: [this.key(room), this.tombstonesKey(room)],
          arguments: args(digest),
        }),
      );
    const first = await run();
    if (first.ok) {
      await this.touch(room);
      return { ok: true };
    }
    // Lua cannot judge records cjson rejects; retry guarded by the digest when ours match.
    const conflict = readConflict(write, expected, first.state);
    if (!conflict.matches) return { ok: false, current: conflict.current };
    const second = await run(first.digest);
    if (!second.ok) {
      return { ok: false, current: readConflict(write, expected, second.state).current };
    }
    await this.touch(room);
    return { ok: true };
  }

  async countElements(room: string): Promise<number> {
    const count = await this.runScript(ELEMENT_COUNT_SCRIPT, {
      keys: [this.key(room)],
      arguments: [],
    });
    if (typeof count !== 'number') throw new Error('Redis returned an invalid element count');
    return count;
  }

  async evictRoom(room: string): Promise<void> {
    this.migrations.delete(room);
  }

  /** Gives a pre-F1 room fractional keys once per process, in the HGETALL order its clients saw. */
  private migrate(room: string): Promise<void> {
    const memo = this.migrations.get(room);
    if (memo) return memo;
    const pending = this.migrateRoom(room);
    this.migrations.set(room, pending);
    pending.catch(() => {
      if (this.migrations.get(room) === pending) this.migrations.delete(room);
    });
    return pending;
  }

  private async migrateRoom(room: string): Promise<void> {
    const key = this.key(room);
    const elements = decodeElements(await this.client.hGetAll(key));
    const legacy = new Set(elements.filter((e) => e.index === undefined).map((e) => e.id));
    if (legacy.size === 0) return;
    const args = assignLegacyOrder(elements.map((e) => ({ ...e })))
      .filter((e) => legacy.has(e.id))
      .flatMap((e) => [e.id, JSON.stringify(e)]);
    await this.runScript(ELEMENT_MIGRATE_SCRIPT, { keys: [key], arguments: args });
  }

  async layerRecords(room: string): Promise<LayerRecord[]> {
    const key = this.layersKey(room);
    const map = await this.client.hGetAll(key);
    const now = Date.now();
    const cutoff = now - this.tombstoneRetentionMs;
    const records: LayerRecord[] = [];
    const expired: string[] = [];
    const stamps: string[] = [];
    for (const [id, raw] of Object.entries(map)) {
      if (id === LAYER_STORE_ID_FIELD) continue;
      const stored = decode(raw, isValidLayerRecord);
      if (!stored) continue;
      const { removedAt, record } = splitRemovedAt(stored);
      if (!record.definition) {
        // Removals stored before stamping existed start their retention now.
        if (removedAt === undefined) {
          stamps.push(id, raw, JSON.stringify({ ...record, removedAt: now }));
        } else if (removedAt < cutoff) {
          expired.push(id, raw);
          continue;
        }
      }
      records.push(record);
    }
    await Promise.all([
      expired.length > 0 &&
        this.runScript(TOMBSTONE_EXPIRE_SCRIPT, { keys: [key], arguments: expired }),
      stamps.length > 0 && this.runScript(FIELD_REPLACE_SCRIPT, { keys: [key], arguments: stamps }),
    ]);
    return records;
  }

  async getLayerRecord(room: string, id: string): Promise<LayerRecord | undefined> {
    if (id === LAYER_STORE_ID_FIELD) return undefined;
    const stored = decode(await this.client.hGet(this.layersKey(room), id), isValidLayerRecord);
    return stored && splitRemovedAt(stored).record;
  }

  async applyLayerRecord(room: string, record: LayerRecord): Promise<LayerRecord | undefined> {
    const key = this.layersKey(room);
    const stored = record.definition ? record : { ...record, removedAt: Date.now() };
    let digest = '';
    for (;;) {
      const reply = await this.runScript(LAYER_WRITE_SCRIPT, {
        keys: [key],
        arguments: [record.id, digest, JSON.stringify(stored)],
      });
      if (Array.isArray(reply) && reply[0] === 1) break;
      const [status, next, raw]: unknown[] = Array.isArray(reply) ? reply : [];
      const rawValid = raw === undefined || raw === null || typeof raw === 'string';
      if (status !== 0 || typeof next !== 'string' || !rawValid) {
        throw new Error('Redis returned an invalid layer write result');
      }
      // An unreadable value orders as absent; each retry means the field changed.
      const current = decode(raw, isValidLayerRecord);
      if (current && isNewerLayerRecord(current, record)) return splitRemovedAt(current).record;
      digest = next;
    }
    await this.touch(room);
  }

  async countLayerRecords(room: string): Promise<number> {
    const count = await this.runScript(LAYER_COUNT_SCRIPT, {
      keys: [this.layersKey(room)],
      arguments: [LAYER_STORE_ID_FIELD],
    });
    if (typeof count !== 'number') throw new Error('Redis returned an invalid layer count');
    return count;
  }

  /** The room's layer store id, kept in its layers hash so it is lost exactly with the layers. */
  async layerStoreId(room: string): Promise<string | undefined> {
    const ttl = this.ttlSeconds === undefined ? [] : [String(this.ttlSeconds)];
    const id = await this.runScript(LAYER_STORE_ID_SCRIPT, {
      keys: [this.layersKey(room)],
      arguments: [LAYER_STORE_ID_FIELD, randomUUID(), ...ttl],
    });
    return typeof id === 'string' && id.length > 0 && id.length <= 128 ? id : undefined;
  }

  dispose(): void {
    for (const dispose of [...this.pluginDisposers].reverse()) safelyDispose(dispose);
    this.pluginDisposers.length = 0;
    this.services.clear();
  }

  private installPlugins(plugins: readonly BackendSyncPlugin[]): void {
    const names = new Set<string>();
    const prefixes = new Set<string>();
    try {
      for (const plugin of plugins) {
        if (names.has(plugin.name))
          throw new Error(`Backend plugin "${plugin.name}" is duplicated`);
        if (prefixes.has(plugin.keyPrefix)) {
          throw new Error(`Backend plugin key prefix "${plugin.keyPrefix}" is duplicated`);
        }
        if (plugin.keyPrefix === 'tombstones') {
          throw new Error('Backend plugin key prefix "tombstones" is reserved');
        }
        names.add(plugin.name);
        prefixes.add(plugin.keyPrefix);
        const localDisposers: (() => void)[] = [];
        const serviceKeys: symbol[] = [];
        try {
          plugin.start({
            client: this.client,
            roomKeyPrefix: this.keyPrefix,
            roomKey: (room) => this.key(room),
            touchRoom: (room) => this.touch(room),
            registerService: (key, service) => {
              if (this.services.has(key.id)) {
                throw new Error(`Backend service "${key.name}" is already registered`);
              }
              this.services.set(key.id, service);
              serviceKeys.push(key.id);
            },
            addDisposer: (dispose) => localDisposers.push(dispose),
          });
        } catch (error) {
          for (const dispose of localDisposers.reverse()) safelyDispose(dispose);
          for (const key of serviceKeys) this.services.delete(key);
          throw error;
        }
        if (plugin.roomKeys) this.pluginRoomKeys.push(plugin.roomKeys.bind(plugin));
        this.pluginDisposers.push(() => {
          for (const dispose of localDisposers.reverse()) safelyDispose(dispose);
          for (const key of serviceKeys) this.services.delete(key);
        });
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
}

function decode<T>(raw: unknown, guard: (value: unknown) => value is T) {
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return guard(parsed) ? parsed : undefined;
  } catch {
    // A corrupt field reads as absent, isolated from the rest of the room.
    return undefined;
  }
}

/** A stored layer record without its `removedAt`, and that stamp when it is a finite number. */
function splitRemovedAt(stored: LayerRecord & { removedAt?: unknown }): {
  removedAt: number | undefined;
  record: LayerRecord;
} {
  const { removedAt, ...record } = stored;
  const stamp = typeof removedAt === 'number' && Number.isFinite(removedAt) ? removedAt : undefined;
  return { removedAt: stamp, record };
}

/** A flat HGETALL reply from a script, `[field, value, ...]`, as a record. */
function fieldsToRecord(reply: unknown): Record<string, string> {
  if (!Array.isArray(reply)) throw new Error('Redis returned an invalid element snapshot');
  const record: Record<string, string> = {};
  for (let i = 0; i + 1 < reply.length; i += 2) {
    const [field, value]: unknown[] = [reply[i], reply[i + 1]];
    if (typeof field === 'string' && typeof value === 'string') record[field] = value;
  }
  return record;
}

function decodeElements(map: Record<string, string>): SyncElement[] {
  const elements: SyncElement[] = [];
  for (const raw of Object.values(map)) {
    const element = decode(raw, isValidElement);
    if (element) elements.push(element);
  }
  return elements;
}

function isStoredTombstone(value: unknown): value is StoredTombstone {
  if (typeof value !== 'object' || value === null) return false;
  const t = value as Record<string, unknown>;
  const optionalString = (field: unknown) => field === undefined || typeof field === 'string';
  return (
    typeof t['id'] === 'string' &&
    Number.isSafeInteger(t['version']) &&
    Number(t['version']) >= 1 &&
    typeof t['editor'] === 'string' &&
    Number.isFinite(t['removedAt']) &&
    optionalString(t['ownerId']) &&
    optionalString(t['removedBy']) &&
    optionalString(t['audience'])
  );
}

/** The element if it decodes, else the tombstone, as `getRecord` reads them. */
function decodeRecord(elementRaw: unknown, tombstoneRaw: unknown): HubRecord | undefined {
  const element = decode(elementRaw, isValidElement);
  if (element) return { kind: 'element', element };
  const tombstone = decode(tombstoneRaw, isStoredTombstone);
  return tombstone ? { kind: 'tombstone', tombstone } : undefined;
}

type WriteReply = { ok: true } | { ok: false; digest: string; state: unknown[] };

function writeReply(result: unknown): WriteReply {
  if (Array.isArray(result) && result[0] === 1) return { ok: true };
  if (!Array.isArray(result) || result[0] !== 0 || typeof result[1] !== 'string') {
    throw new Error('Redis returned an invalid element write result');
  }
  const state: unknown[] = result.slice(2);
  return { ok: false, digest: result[1], state };
}

/** The decoded state of a conflict reply, and whether it is the state `expected` describes. */
function readConflict(
  write: ElementWrite,
  expected: { version: number; editor?: string } | null,
  state: unknown[],
): { matches: boolean; current: HubRecord | undefined } {
  if (write.kind !== 'clear') {
    const current = decodeRecord(state[0], state[1]);
    const stamp = current?.kind === 'element' ? current.element : current?.tombstone;
    if (!stamp) return { matches: expected === null, current };
    const matches = stamp.version === expected?.version && stamp.editor === expected.editor;
    return { matches, current };
  }
  const elements = decodeElements(fieldsToRecord(state[0]));
  const stale = elements.find((e) => {
    const want = write.expected.get(e.id);
    return want?.version !== e.version || want.editor !== e.editor;
  });
  if (stale) return { matches: false, current: { kind: 'element', element: stale } };
  // Every decoded id is expected, so equal sizes mean equal sets; duplicate fields count once.
  const matches = new Set(elements.map((e) => e.id)).size === write.expected.size;
  return { matches, current: undefined };
}

function safelyDispose(dispose: () => void): void {
  try {
    dispose();
  } catch {
    // Continue rolling back later resources.
  }
}
