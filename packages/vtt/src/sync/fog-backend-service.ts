import type { ServiceKey } from '@fieldnotes/core';
import type { FogMetaRecord, FogSnapshot, FogTileRecord } from '../fog/fog-sync-types';

export interface FogApplyResult<T> {
  readonly accepted: boolean;
  readonly correction?: T;
}

export interface FogPatchApplyResult {
  readonly accepted: FogTileRecord[];
  readonly corrections: FogTileRecord[];
}

export interface FogBackendService {
  snapshot(room: string): Promise<FogSnapshot | undefined>;
  /**
   * Like `snapshot`, but answers 'unreadable' in two cases: stored settings that cannot be read,
   * where `snapshot` answers undefined, and a damaged tile on a revealed base, where `snapshot`
   * still answers with the readable tiles.
   */
  read?(room: string): Promise<FogSnapshot | 'unreadable' | undefined>;
  applyMeta(room: string, record: FogMetaRecord): Promise<FogApplyResult<FogMetaRecord>>;
  applyTile(room: string, record: FogTileRecord): Promise<FogApplyResult<FogTileRecord>>;
  applyPatch(room: string, records: readonly FogTileRecord[]): Promise<FogPatchApplyResult>;
}

// The brand fields are type-only and lookups use `id`, so no core value import is needed.
/** Finds the fog backend; Symbol.for keeps one id across separate ESM and CommonJS bundles. */
export const FogBackendServiceKey = {
  name: 'vtt:fog-backend',
  id: Symbol.for('@fieldnotes/vtt:fog-backend'),
} satisfies Pick<ServiceKey<FogBackendService>, 'id' | 'name'> as ServiceKey<FogBackendService>;
