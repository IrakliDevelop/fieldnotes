import { createScriptRunner } from '@fieldnotes/sync-redis';
import type { BackendSyncPlugin, RedisHashClient, ScriptRunner } from '@fieldnotes/sync-redis';
import {
  FOG_MAX_TILES,
  isValidFogMetaRecord,
  isValidFogSnapshot,
  isValidFogTileRecord,
  type FogMetaRecord,
  type FogSnapshot,
  type FogTileRecord,
} from './fog/fog-sync-types';
import { canonicalizeFogTile } from './fog/tile-codec';
import {
  FOG_META_LWW_SCRIPT,
  FOG_PATCH_LWW_SCRIPT,
  parseFogRedisMetaResult,
  parseFogRedisPatchResult,
  tileIntersectsDefinition,
} from './fog/fog-redis-scripts';
import type { FogMetaTileReplacement } from './fog/fog-redis-scripts';
import {
  FogBackendServiceKey,
  type FogApplyResult,
  type FogBackendService,
  type FogPatchApplyResult,
} from './sync/fog-backend-service';

export {
  FOG_META_LWW_SCRIPT,
  FOG_PATCH_LWW_SCRIPT,
  parseFogRedisMetaResult,
  parseFogRedisPatchResult,
  tileIntersectsDefinition,
} from './fog/fog-redis-scripts';
export type { FogRedisApplyResult, FogRedisPatchApplyResult } from './fog/fog-redis-scripts';
export {
  FOG_AUTHORITY_REDIS_LIBRARY_V1,
  assembleFogAuthorityRedisScriptV1,
  encodeFogAuthorityRedisIntentV1,
  parseFogAuthorityRedisPlanResultV1,
} from './fog/fog-authority-redis';
export type { FogAuthorityRedisPlanResultV1 } from './fog/fog-authority-redis';

const fogRoomKeys = (roomKey: string) => [`${roomKey}:fog:meta`, `${roomKey}:fog:tiles`] as const;

class RedisFogBackend implements FogBackendService {
  private readonly run: ScriptRunner;

  constructor(
    private readonly client: RedisHashClient,
    private readonly roomKey: (room: string) => string,
    private readonly touchRoom: (room: string) => Promise<void>,
  ) {
    if (!client.eval) {
      throw new Error('Redis fog persistence requires a Redis client with EVAL support');
    }
    this.run = createScriptRunner(client);
  }

  private metaKey(room: string): string {
    return fogRoomKeys(this.roomKey(room))[0];
  }

  private tilesKey(room: string): string {
    return fogRoomKeys(this.roomKey(room))[1];
  }

  async snapshot(room: string): Promise<FogSnapshot | undefined> {
    const { data } = await this.load(room);
    return data === 'unreadable' ? undefined : data;
  }

  async read(room: string): Promise<FogSnapshot | 'unreadable' | undefined> {
    const { data, damaged } = await this.load(room);
    // On a revealed base a skipped tile would reveal the cells it hid.
    return damaged && data !== 'unreadable' && data?.meta.definition?.base === 'revealed'
      ? 'unreadable'
      : data;
  }

  private async load(
    room: string,
  ): Promise<{ data: FogSnapshot | 'unreadable' | undefined; damaged?: boolean }> {
    const metaRaw = await this.client.hGet(this.metaKey(room), 'current');
    if (metaRaw === null) return { data: undefined };
    let meta: unknown;
    try {
      meta = JSON.parse(metaRaw);
    } catch {
      return { data: 'unreadable' };
    }
    if (!isValidFogMetaRecord(meta)) return { data: 'unreadable' };
    if (!meta.definition) return { data: { meta, tiles: [] } };
    const stored = await this.client.hGetAll(this.tilesKey(room));
    const tiles: FogTileRecord[] = [];
    let damaged = false;
    for (const [field, raw] of Object.entries(stored)) {
      let tile: unknown;
      try {
        tile = JSON.parse(raw);
      } catch {
        damaged = true;
        continue;
      }
      // Hash fields are unique, so this also dedupes; storedTile and the Lua refuse misfiled records too.
      if (!isValidFogTileRecord(tile) || field !== `${tile.x},${tile.y}`) {
        damaged = true;
        continue;
      }
      // Settings and tiles are two reads, so a tile of another generation is normal, not damage.
      if (tile.generation !== meta.definition.generation) continue;
      if (!tileIntersectsDefinition(tile.x, tile.y, meta.definition)) continue;
      if (!isValidFogSnapshot({ meta, tiles: [tile] })) {
        damaged = true;
        continue;
      }
      // Keeps scanning past the limit so a later damaged tile is still seen.
      if (tiles.length < FOG_MAX_TILES) tiles.push(tile);
    }
    const snapshot = { meta, tiles };
    return { data: isValidFogSnapshot(snapshot) ? snapshot : 'unreadable', damaged };
  }

  async applyMeta(room: string, record: FogMetaRecord): Promise<FogApplyResult<FogMetaRecord>> {
    const metaRaw = await this.client.hGet(this.metaKey(room), 'current');
    let current: FogMetaRecord | undefined;
    if (metaRaw !== null) {
      try {
        const parsed: unknown = JSON.parse(metaRaw);
        if (isValidFogMetaRecord(parsed)) current = parsed;
      } catch {
        // A valid winning record atomically replaces corrupt metadata.
      }
    }
    // Only a same-generation change keeps tiles; the script drops the hash otherwise.
    const definition = record.definition;
    const replacements =
      current?.definition && definition && current.definition.generation === definition.generation
        ? metaTileReplacements(await this.client.hGetAll(this.tilesKey(room)), current, definition)
        : [];
    const result = await this.eval(FOG_META_LWW_SCRIPT, room, record, [
      JSON.stringify(replacements),
    ]);
    await this.touchRoom(room);
    return parseFogRedisMetaResult(result, isValidFogMetaRecord);
  }

  async applyTile(room: string, record: FogTileRecord): Promise<FogApplyResult<FogTileRecord>> {
    const result = await this.applyPatch(room, [record]);
    return result.accepted.length === 1
      ? { accepted: true }
      : { accepted: false, correction: result.corrections[0] };
  }

  async applyPatch(room: string, records: readonly FogTileRecord[]): Promise<FogPatchApplyResult> {
    const metaRaw = await this.client.hGet(this.metaKey(room), 'current');
    if (metaRaw === null) return { accepted: [], corrections: [] };
    let meta: unknown;
    try {
      meta = JSON.parse(metaRaw);
    } catch {
      return { accepted: [], corrections: [] };
    }
    if (!isValidFogMetaRecord(meta)) return { accepted: [], corrections: [] };
    const definition = meta.definition;
    if (!definition) return { accepted: [], corrections: [] };
    // Semantic tile validation the script cannot do (base fill, edge padding).
    // The script re-checks generation, bounds, LWW and capacity against the state
    // it reads itself, so this read of the meta record never needs to be a CAS.
    if (records.some((tile) => !isValidFogSnapshot({ meta, tiles: [tile] }))) {
      // Only this path reads the tiles hash: a rejected patch must not report a
      // coordinate as empty while Redis holds a valid record for it.
      const corrections = await Promise.all(
        records.map(async (tile) => {
          const stored = await this.storedTile(room, meta, tile.x, tile.y);
          return (
            stored ?? {
              generation: definition.generation,
              x: tile.x,
              y: tile.y,
              version: 1,
              editor: 'hub',
            }
          );
        }),
      );
      return { accepted: [], corrections };
    }
    const result = await this.eval(FOG_PATCH_LWW_SCRIPT, room, records, []);
    // The tiles DEL on a generation change clears its expiry, so every write restores it.
    await this.touchRoom(room);
    return parseFogRedisPatchResult(result);
  }

  /** The record stored at a coordinate, when it is valid under the current meta. */
  private async storedTile(
    room: string,
    meta: FogMetaRecord,
    x: number,
    y: number,
  ): Promise<FogTileRecord | undefined> {
    const raw = await this.client.hGet(this.tilesKey(room), `${x},${y}`);
    if (raw === null) return undefined;
    let stored: unknown;
    try {
      stored = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!isValidFogSnapshot({ meta, tiles: [stored] })) return undefined;
    const valid = stored as FogTileRecord;
    // A raw filed under another coordinate must never stand in for this one.
    if (valid.x !== x || valid.y !== y) return undefined;
    return valid;
  }

  private async eval(
    script: string,
    room: string,
    record: object,
    extraArguments: readonly string[],
  ): Promise<unknown> {
    return this.run(script, {
      keys: [this.metaKey(room), this.tilesKey(room)],
      arguments: [JSON.stringify(record), ...extraArguments],
    });
  }
}

/**
 * The guarded rewrite of every tile the caller read, for a same-generation
 * definition change: each stored record is re-stored canonically, or dropped
 * when it is invalid, misfiled, outside the new bounds, or now equal to the base
 * fill. Tiles written after this read carry no entry and are left untouched.
 */
function metaTileReplacements(
  stored: Record<string, string>,
  current: FogMetaRecord,
  definition: NonNullable<FogMetaRecord['definition']>,
): FogMetaTileReplacement[] {
  const replacements: FogMetaTileReplacement[] = [];
  for (const [field, expectedRaw] of Object.entries(stored)) {
    const tile = canonicalMetaTile(field, expectedRaw, current, definition);
    replacements.push(tile ? { field, expectedRaw, tile } : { field, expectedRaw });
  }
  return replacements;
}

function canonicalMetaTile(
  field: string,
  raw: string,
  current: FogMetaRecord,
  definition: NonNullable<FogMetaRecord['definition']>,
): FogTileRecord | undefined {
  let tile: unknown;
  try {
    tile = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isValidFogSnapshot({ meta: current, tiles: [tile] })) return undefined;
  const valid = tile as FogTileRecord;
  if (field !== `${valid.x},${valid.y}`) return undefined;
  if (!tileIntersectsDefinition(valid.x, valid.y, definition)) return undefined;
  if (valid.data === undefined) return valid;
  const canonical = canonicalizeFogTile({ x: valid.x, y: valid.y, data: valid.data }, definition);
  return canonical ? { ...valid, data: canonical.data } : undefined;
}

export function createFogBackendPlugin(): BackendSyncPlugin {
  return {
    name: 'fog',
    keyPrefix: 'fog',
    scripts: { meta: FOG_META_LWW_SCRIPT, patch: FOG_PATCH_LWW_SCRIPT },
    roomKeys: fogRoomKeys,
    start(context) {
      context.registerService(
        FogBackendServiceKey,
        new RedisFogBackend(context.client, context.roomKey, context.touchRoom),
      );
    },
  };
}

export { FogBackendServiceKey } from './sync/fog-backend-service';
export type {
  FogApplyResult,
  FogBackendService,
  FogPatchApplyResult,
} from './sync/fog-backend-service';
