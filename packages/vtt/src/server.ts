import type { AuthorityMutation, PluginSnapshot, SyncElement, SyncOp } from '@fieldnotes/sync';
import type {
  ApplyResult,
  AuthorityExtension,
  Authorize,
  ElementReadGate,
  HubBackend,
  JsonValue,
  PluginViewer,
  ServerOpContext,
  ServerSyncPlugin,
} from '@fieldnotes/sync-server';
import {
  diffFogAuthorityStates,
  isValidFogAuthorityState,
  prepareFogAuthorityIntent,
} from './fog/fog-authority';
import { isElementCoveredByFog } from './fog/fog-coverage';
import type { FogConcealPayload } from './fog/fog-conceal';
import { FOG_CONCEAL_KIND, fogConcealKind } from './fog/fog-conceal';
import {
  canonicalizeFogTile,
  createTileBytes,
  decodeBase64,
  encodeBase64,
  isTileBase,
} from './fog/tile-codec';
import { FogLedger } from './fog/fog-ledger';
import type { FogMetaRecord, FogSnapshot, FogTileRecord } from './fog/fog-sync-types';
import type { FogDefinitionV1 } from './fog/types';
import { FogBackendServiceKey } from './sync/fog-backend-service';
import {
  MOVEMENT_RECORD_ID_PREFIX,
  movementRecordTypeDefinition,
} from './movement/movement-record';

export { getMovementVisibility } from './movement/movement-record';

export { applyFogAuthorityIntent, prepareFogAuthorityIntent } from './fog/fog-authority';
export type { FogAuthorityIntent, FogAuthorityTransitionResult } from './fog/fog-authority';

export { FogLedger } from './fog/fog-ledger';

export { isCoveredByFog } from './fog/fog-coverage';

/**
 * Authorizes a movement record op as an upsert of its target element, so whoever may edit a
 * token may write its record; other ops reach `authorize` unchanged.
 */
export function withMovementAuthorize(
  authorize: Authorize,
  lookup: { getElement(room: string, id: string): Promise<SyncElement | undefined> },
): Authorize {
  return async (ctx) => {
    const { op } = ctx;
    if (op.kind !== 'upsert' && op.kind !== 'remove') return authorize(ctx);
    const id = op.kind === 'upsert' ? op.element.id : op.id;
    if (!id.startsWith(MOVEMENT_RECORD_ID_PREFIX)) return authorize(ctx);
    const targetId = id.slice(MOVEMENT_RECORD_ID_PREFIX.length);
    // Records track tokens, never other records.
    if (targetId.startsWith(MOVEMENT_RECORD_ID_PREFIX)) return false;
    if (op.kind === 'upsert') {
      const record = op.element;
      // A plain element on a record id would squat the target's record slot.
      if (
        record.type !== 'extension' ||
        record.extensionType !== movementRecordTypeDefinition.type ||
        !movementRecordTypeDefinition.validateData(record.data) ||
        record.data['targetId'] !== targetId
      ) {
        return false;
      }
    }
    const target = await lookup.getElement(ctx.room, targetId);
    // Removing an orphan record cleans up after a deleted target.
    if (!target) return op.kind === 'remove';
    return authorize({ ...ctx, op: { kind: 'upsert', element: target }, currentElement: target });
  };
}

export function createFogAuthorityServerExtension(): AuthorityExtension {
  return Object.freeze({
    requirement: Object.freeze({
      key: 'fog',
      pluginName: 'fog',
      version: 1,
      validate: isValidFogAuthorityState,
    }),
    extensionKinds: Object.freeze([]),
    legacyKinds: Object.freeze(['fog-meta' as const, 'fog-patch' as const]),
    prepare(mutation: AuthorityMutation): JsonValue | null {
      return prepareFogAuthorityIntent(mutation) as unknown as JsonValue | null;
    },
    changes(before: unknown, after: unknown): readonly AuthorityMutation[] {
      return diffFogAuthorityStates(before, after);
    },
  });
}

/** The recipient a fog snapshot or op is filtered for. */
export type FogViewer = PluginViewer;

/** A legacy fog op the fog plugin owns. */
export type FogOp = Extract<SyncOp, { kind: 'fog-meta' | 'fog-patch' }>;

export interface FogAuthorizationContext {
  readonly userId?: string;
  readonly role?: string;
  readonly room: string;
  readonly op: FogOp;
  readonly current: FogSnapshot | undefined;
}

export interface FogServerPluginOptions {
  /**
   * Decides whether a member may write fog. A conceal request is judged as a fog-patch hiding the
   * named cells, with `current` showing them revealed. `current` is undefined for a room without
   * fog and for stored fog that cannot be read.
   */
  authorize?(context: FogAuthorizationContext): boolean | Promise<boolean>;
  /** Lets every room member write fog. Cannot be combined with `authorize`. */
  allowAnyWriter?: boolean;
  filterSnapshot?(snapshot: PluginSnapshot, viewer: FogViewer): PluginSnapshot | null;
  /**
   * Shapes or withholds a live fog op for `viewer`. Also asked about a conceal request as a
   * fog-patch whose tile data is the mask; the viewer receives it only if returned unchanged.
   */
  filterOp?(op: FogOp, viewer: FogViewer): FogOp | null;
  /**
   * Turns on withholding elements fully under fog; true lets `viewer` receive `element` anyway.
   * When the fog backend has `read` and the stored fog cannot be read, only viewers it exempts
   * receive elements; a backend that wraps another one must pass `read` on.
   */
  seesUnderFog?(viewer: FogViewer, element: SyncElement): boolean;
}

export function createFogServerPlugin(options: FogServerPluginOptions = {}): ServerSyncPlugin {
  const { authorize, filterOp, seesUnderFog } = options;
  if (!authorize && options.allowAnyWriter !== true) {
    throw new Error(
      'createFogServerPlugin: pass `authorize`, or `allowAnyWriter: true` to let every member change the fog',
    );
  }
  if (options.allowAnyWriter === true && authorize) {
    throw new Error('createFogServerPlugin: `allowAnyWriter` cannot be combined with `authorize`');
  }
  if (options.filterSnapshot && !filterOp) {
    throw new Error(
      'createFogServerPlugin: `filterSnapshot` requires `filterOp` (live fog ops would bypass it)',
    );
  }
  if (filterOp && !options.filterSnapshot) {
    throw new Error(
      'createFogServerPlugin: `filterOp` requires `filterSnapshot` (the join snapshot would bypass it)',
    );
  }
  const authorized = async (context: FogAuthorizationContext): Promise<boolean> => {
    if (!authorize) return true;
    try {
      return (await authorize(context)) === true;
    } catch {
      return false;
    }
  };
  const memory = new Map<string, FogLedger>();
  const ledger = (room: string): FogLedger => {
    let value = memory.get(room);
    if (!value) {
      value = new FogLedger();
      memory.set(room, value);
    }
    return value;
  };
  const snapshot = async (context: ServerOpContext): Promise<FogSnapshot | undefined> => {
    const backend = context.backendPlugin(FogBackendServiceKey);
    return backend ? backend.snapshot(context.room) : ledger(context.room).snapshot();
  };
  const snapshotContext = (room: string, backend: HubBackend): ServerOpContext => ({
    room,
    connectionId: 'snapshot',
    backend,
    backendPlugin: (key) => backend.getService?.(key),
  });
  const gates = new Map<string, { key: string; gate: ElementReadGate }>();
  const readFog = async (room: string, backend: HubBackend) => {
    const service = backend.getService?.(FogBackendServiceKey);
    if (!service) return ledger(room).snapshot();
    return service.read ? service.read(room) : service.snapshot(room);
  };
  const elementReadGate = async (room: string, backend: HubBackend): Promise<ElementReadGate> => {
    const data = await readFog(room, backend);
    const unreadable = data === 'unreadable';
    const fog = unreadable ? undefined : data;
    const tiles = [...(fog?.tiles ?? [])]
      .sort((a, b) => a.x - b.x || a.y - b.y)
      .map((tile) => [tile.x, tile.y, tile.version, tile.editor]);
    const key = JSON.stringify([unreadable, fog?.meta.version, fog?.meta.editor, tiles]);
    const cached = gates.get(room);
    if (cached?.key === key) return cached.gate;
    const gate: ElementReadGate = (element, viewer) => {
      try {
        if (seesUnderFog?.(viewer, element) === true) return true;
      } catch {
        // A throwing host hook exempts nobody.
      }
      // Fog that cannot be read might hide anything, so it hides everything.
      if (unreadable) return false;
      return !fog || !isElementCoveredByFog(fog, element);
    };
    gates.set(room, { key, gate });
    return gate;
  };
  const applyMeta = async (context: ServerOpContext, record: FogMetaRecord) => {
    const backend = context.backendPlugin(FogBackendServiceKey);
    return backend
      ? backend.applyMeta(context.room, record)
      : ledger(context.room).applyMeta(record);
  };
  const applyPatch = async (context: ServerOpContext, records: readonly FogTileRecord[]) => {
    const backend = context.backendPlugin(FogBackendServiceKey);
    return backend
      ? backend.applyPatch(context.room, records)
      : ledger(context.room).applyPatch(records);
  };
  // The patch the hide would produce, so `authorize` judges a conceal as the hide it stands for.
  const concealAsPatch = (
    { tiles }: FogConcealPayload,
    current: FogSnapshot,
    definition: FogDefinitionV1,
    editor: string,
  ): FogOp => {
    const { generation, base } = definition;
    return {
      kind: 'fog-patch',
      generation,
      tiles: tiles.map(({ x, y, mask }) => {
        const record = current.tiles.find((tile) => tile.x === x && tile.y === y);
        const bytes = record?.data
          ? decodeBase64(record.data)
          : createTileBytes(base === 'revealed');
        const hidden = decodeBase64(mask);
        for (let i = 0; i < bytes.length; i++) {
          bytes[i] = (bytes[i] as number) & ~(hidden[i] as number);
        }
        const tile = { generation, x, y, version: (record?.version ?? 0) + 1, editor };
        return isTileBase(bytes, base) ? tile : { ...tile, data: encodeBase64(bytes) };
      }),
    };
  };
  // `current` with the masked cells revealed, so a hide of covered cells still reads as a hide.
  const revealMasked = (
    { tiles }: FogConcealPayload,
    current: FogSnapshot,
    definition: FogDefinitionV1,
  ): FogSnapshot => {
    const { generation, base } = definition;
    const named = tiles.map(({ x, y, mask }): FogTileRecord => {
      const record = current.tiles.find((tile) => tile.x === x && tile.y === y);
      const bytes = record?.data ? decodeBase64(record.data) : createTileBytes(base === 'revealed');
      const shown = decodeBase64(mask);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (bytes[i] as number) | (shown[i] as number);
      const data = canonicalizeFogTile({ x, y, data: encodeBase64(bytes) }, definition)?.data;
      const { version, editor } = record ?? { version: 0, editor: 'hub' };
      const tile = { generation, x, y, version, editor };
      return data ? { ...tile, data } : tile;
    });
    const rest = current.tiles.filter((t) => !tiles.some(({ x, y }) => t.x === x && t.y === y));
    return { ...current, tiles: [...rest, ...named] };
  };
  const conceal = async (payload: FogConcealPayload, context: ServerOpContext) => {
    const dropped: ApplyResult = { accepted: null, corrections: [] };
    const current = await snapshot(context);
    const definition = current?.meta.definition;
    if (!current || definition?.generation !== payload.generation) return dropped;
    const op = concealAsPatch(payload, current, definition, context.connectionId);
    const { userId, role, room } = context;
    const shown = revealMasked(payload, current, definition);
    if (!(await authorized({ userId, role, room, op, current: shown }))) return dropped;
    return {
      accepted: { kind: 'extension', extensionKind: FOG_CONCEAL_KIND, payload },
      corrections: [],
      locality: 'shared',
    } satisfies ApplyResult;
  };
  // A viewer gets a conceal only if the host passes unchanged a patch whose data is the mask.
  const filterConceal = (
    filter: NonNullable<FogServerPluginOptions['filterOp']>,
    op: SyncOp,
    { generation, tiles }: FogConcealPayload,
    viewer: FogViewer,
  ): SyncOp | null => {
    const probe: FogOp = {
      kind: 'fog-patch',
      generation,
      tiles: tiles.map(({ x, y, mask }) => ({
        generation,
        x,
        y,
        version: 1,
        editor: 'hub',
        data: mask,
      })),
    };
    return JSON.stringify(filter(probe, viewer)) === JSON.stringify(probe) ? op : null;
  };
  const process = async (op: FogOp, context: ServerOpContext): Promise<ApplyResult> => {
    const current = await snapshot(context);
    if (
      !(await authorized({
        userId: context.userId,
        role: context.role,
        room: context.room,
        op,
        current,
      }))
    ) {
      if (op.kind === 'fog-meta') {
        return {
          accepted: null,
          corrections: [
            { kind: 'fog-meta', record: current?.meta ?? { version: 1, editor: 'hub' } },
          ],
        };
      }
      if (!current?.meta.definition) {
        return {
          accepted: null,
          corrections: [
            {
              kind: 'fog-meta',
              record: current?.meta ?? { version: 1, editor: 'hub' },
            },
          ],
        };
      }
      return {
        accepted: null,
        corrections: [
          {
            kind: 'fog-patch',
            generation: current.meta.definition.generation,
            tiles: op.tiles.map(
              (tile) =>
                current.tiles.find(
                  (candidate) => candidate.x === tile.x && candidate.y === tile.y,
                ) ?? {
                  generation: current.meta.definition?.generation ?? op.generation,
                  x: tile.x,
                  y: tile.y,
                  version: 1,
                  editor: 'hub',
                },
            ),
          },
        ],
      };
    }
    if (op.kind === 'fog-meta') {
      const result = await applyMeta(context, op.record);
      return result.accepted
        ? { accepted: op, corrections: [], locality: 'shared' }
        : {
            accepted: null,
            corrections: result.correction ? [{ kind: 'fog-meta', record: result.correction }] : [],
          };
    }
    const result = await applyPatch(context, op.tiles);
    return {
      accepted:
        result.accepted.length > 0
          ? { kind: 'fog-patch', generation: op.generation, tiles: result.accepted }
          : null,
      corrections:
        result.corrections.length > 0
          ? [
              {
                kind: 'fog-patch',
                generation: result.corrections[0]?.generation ?? op.generation,
                tiles: result.corrections,
              },
            ]
          : [],
      locality: 'shared',
    };
  };

  return {
    name: 'fog',
    ownedLegacyKinds: ['fog-meta', 'fog-patch'],
    async process(op, context, next) {
      if (op.kind !== 'fog-meta' && op.kind !== 'fog-patch') return next(op, context);
      return process(op, context);
    },
    registerExtensionKinds(registry) {
      registry.register(fogConcealKind, (op, context) => conceal(op.payload, context));
    },
    async applyFanout(op, context) {
      if (op.kind === 'extension' && op.extensionKind === FOG_CONCEAL_KIND) return op;
      if (op.kind !== 'fog-meta' && op.kind !== 'fog-patch') return null;
      if (context.backend.sharedAcrossInstances && context.backendPlugin(FogBackendServiceKey)) {
        return op;
      }
      if (op.kind === 'fog-meta') {
        const result = await applyMeta(context, op.record);
        return result.accepted ? op : null;
      }
      const result = await applyPatch(context, op.tiles);
      return result.accepted.length > 0
        ? { kind: 'fog-patch', generation: op.generation, tiles: result.accepted }
        : null;
    },
    async snapshot(room, backend) {
      const data = await snapshot(snapshotContext(room, backend));
      return data ? { pluginName: 'fog', version: 1, data } : undefined;
    },
    filterSnapshot: options.filterSnapshot,
    ...(filterOp && {
      filterOp: (op: SyncOp, viewer: FogViewer) => {
        if (op.kind === 'fog-meta' || op.kind === 'fog-patch') return filterOp(op, viewer);
        if (op.kind === 'extension' && op.extensionKind === FOG_CONCEAL_KIND) {
          return filterConceal(filterOp, op, op.payload as FogConcealPayload, viewer);
        }
        return op;
      },
    }),
    ...(seesUnderFog && { elementReadGate }),
    evictRoom(room) {
      memory.delete(room);
      gates.delete(room);
    },
  };
}
