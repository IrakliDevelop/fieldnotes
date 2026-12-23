import type { ExtensionKind } from '@fieldnotes/sync';
import { FOG_PATCH_MAX_TILES, isCanonicalFogTileData } from './fog-sync-types';

export const FOG_CONCEAL_KIND = 'vtt:fog-conceal';

/** A tile of cells a game master asked to hide: bit 1 in `mask` marks a hidden cell. */
export interface FogConcealTile {
  readonly x: number;
  readonly y: number;
  readonly mask: string;
}

/** Cells hidden in one fog generation; carries no fog data and changes no fog. */
export interface FogConcealPayload {
  readonly generation: string;
  readonly tiles: readonly FogConcealTile[];
}

function isConcealTile(value: unknown): value is FogConcealTile {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 3) return false;
  const tile = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(tile['x']) &&
    Number.isSafeInteger(tile['y']) &&
    typeof tile['mask'] === 'string' &&
    isCanonicalFogTileData(tile['mask'])
  );
}

export function isFogConcealPayload(value: unknown): value is FogConcealPayload {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 2) return false;
  const { generation, tiles } = value as Record<string, unknown>;
  if (
    typeof generation !== 'string' ||
    generation.length === 0 ||
    generation.length > 128 ||
    !/^[\x20-\x7e]+$/.test(generation) ||
    !Array.isArray(tiles) ||
    tiles.length === 0 ||
    tiles.length > FOG_PATCH_MAX_TILES ||
    !tiles.every(isConcealTile)
  ) {
    return false;
  }
  return new Set(tiles.map((tile: FogConcealTile) => `${tile.x},${tile.y}`)).size === tiles.length;
}

export const fogConcealKind: ExtensionKind<FogConcealPayload> = {
  extensionKind: FOG_CONCEAL_KIND,
  codec: { validate: isFogConcealPayload },
};
