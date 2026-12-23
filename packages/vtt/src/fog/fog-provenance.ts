import type { FogConcealTile } from './fog-conceal';
import { createTileBytes, decodeBase64, encodeBase64, tileIntersectsBounds } from './tile-codec';
import type { FogDefinitionV1, FogStateV1 } from './types';
import { FOG_MAX_TILES, FOG_TILE_CELLS } from './types';

/** Per-cell serial of the last foreign change, keyed by tile. */
export type FogStamps = Map<string, Uint32Array>;

export function fogTileKey(x: number, y: number): string {
  return `${x},${y}`;
}

/** Encoded tile of all-base cells, standing in for a tile the state omits. */
export function baseTileData(state: FogStateV1): string {
  return encodeBase64(createTileBytes(state.definition.base === 'revealed'));
}

/** Stamps every cell that differs between two states of one geometry; returns whether any did. */
export function stampChangedCells(
  stamps: FogStamps,
  before: FogStateV1,
  after: FogStateV1,
  serial: number,
): boolean {
  const base = baseTileData(before);
  const old = new Map(before.tiles.map((t) => [fogTileKey(t.x, t.y), t.data]));
  const next = new Map(after.tiles.map((t) => [fogTileKey(t.x, t.y), t.data]));
  let changed = false;
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key) ?? base;
    const b = next.get(key) ?? base;
    if (a === b) continue;
    const from = decodeBase64(a);
    const to = decodeBase64(b);
    let cells = stamps.get(key);
    if (!cells) {
      cells = new Uint32Array(FOG_TILE_CELLS * FOG_TILE_CELLS);
      stamps.set(key, cells);
    }
    for (let i = 0; i < from.length; i++) {
      const diff = (from[i] as number) ^ (to[i] as number);
      if (diff !== 0) changed = true;
      for (let bit = 0; diff !== 0 && bit < 8; bit++) {
        if (diff & (0x80 >> bit)) cells[i * 8 + bit] = serial;
      }
    }
  }
  return changed;
}

/**
 * Stamps the masked cells of tiles inside the bounds; returns false, adding nothing more, when
 * that would track more than FOG_MAX_TILES tiles.
 */
export function stampMaskedCells(
  stamps: FogStamps,
  tiles: readonly FogConcealTile[],
  definition: FogDefinitionV1,
  serial: number,
): boolean {
  for (const tile of tiles) {
    if (!tileIntersectsBounds(tile.x, tile.y, definition)) continue;
    const key = fogTileKey(tile.x, tile.y);
    let cells = stamps.get(key);
    if (!cells) {
      if (stamps.size >= FOG_MAX_TILES) return false;
      cells = new Uint32Array(FOG_TILE_CELLS * FOG_TILE_CELLS);
      stamps.set(key, cells);
    }
    const mask = decodeBase64(tile.mask);
    for (let i = 0; i < mask.length; i++) {
      const bits = mask[i] as number;
      for (let bit = 0; bits !== 0 && bit < 8; bit++) {
        if (bits & (0x80 >> bit)) cells[i * 8 + bit] = serial;
      }
    }
  }
  return true;
}
