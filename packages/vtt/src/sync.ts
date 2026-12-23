import type { ClientSyncPlugin, SyncOp } from '@fieldnotes/sync';
import { FogSyncController } from './fog/fog-sync-controller';
import type { FogLedger } from './fog/fog-ledger';
import type { FogConcealPayload } from './fog/fog-conceal';
import { FOG_CONCEAL_KIND, fogConcealKind } from './fog/fog-conceal';
import type { FogSyncManager } from './fog/fog-sync-types';
import {
  FOG_PATCH_MAX_TILES,
  assertValidFogClientId,
  isValidFogSnapshot,
} from './fog/fog-sync-types';
import { decodeBase64, encodeBase64 } from './fog/tile-codec';
import type { FogStateV1 } from './fog/types';
import { FOG_MAX_TILES } from './fog/types';

export { createFogAuthorityClientExtension } from './fog/fog-authority';

export { FogSyncController } from './fog/fog-sync-controller';

export interface FogClientPluginOptions {
  readonly manager: FogSyncManager;
  readonly preserveLocalWhenRemoteMissing?: boolean;
}

export function createFogClientPlugin(options: FogClientPluginOptions): ClientSyncPlugin {
  let controller: FogSyncController | undefined;
  let controllerClientId: string | undefined;
  let active = false;
  let disposed = false;
  // Edits made before the first start() have no controller to capture them
  // yet; buffer and replay them so offline fog is published, not wiped.
  type FogChangeEvent = Parameters<Parameters<FogSyncManager['on']>[1]>[0];
  const preStartEdits: FogChangeEvent[] = [];
  // Hides made with no active client, merged per tile, go out after the next snapshot.
  let queuedGeneration: string | undefined;
  const queuedMasks = new Map<string, { x: number; y: number; bits: Uint8Array }>();
  let sendConceal: ((payload: FogConcealPayload) => void) | undefined;
  const offlineUnsubscribe = options.manager.on('change', (event) => {
    if (active) return;
    if (options.manager.getState()?.definition.generation !== queuedGeneration) queuedMasks.clear();
    if (controller) controller.captureOfflineChange(event);
    else preStartEdits.push(event);
  });
  const offlineConcealUnsubscribe = options.manager.onConceal?.(({ generation, tiles }) => {
    if (active) return;
    if (generation !== queuedGeneration) queuedMasks.clear();
    queuedGeneration = generation;
    for (const { x, y, mask } of tiles) {
      const key = `${x},${y}`;
      const queued = queuedMasks.get(key);
      const bits = decodeBase64(mask);
      if (queued) bits.forEach((byte, i) => (queued.bits[i] = (queued.bits[i] ?? 0) | byte));
      else if (queuedMasks.size < FOG_MAX_TILES) queuedMasks.set(key, { x, y, bits });
    }
  });

  return {
    name: 'fog',
    ownedLegacyKinds: ['fog-meta', 'fog-patch'],
    snapshotVersion: 1,
    validateClientId: assertValidFogClientId,
    start(context) {
      if (disposed) throw new Error('Fog client plugin has been disposed');
      assertValidFogClientId(context.clientId);
      if (!controller) {
        controllerClientId = context.clientId;
        controller = new FogSyncController({
          clientId: context.clientId,
          manager: options.manager,
          preserveLocalWhenRemoteMissing: options.preserveLocalWhenRemoteMissing,
        });
        // Fog on the board at start is the base the first snapshot serves; replays below bump it.
        const initialState = options.manager.getState();
        if (initialState) seedLedger(controller.getLedger(), initialState, context.clientId);
        for (const event of preStartEdits.splice(0)) controller.captureOfflineChange(event);
      } else if (controllerClientId !== context.clientId) {
        throw new Error('Fog client plugin cannot be reused with a different clientId');
      }
      active = true;
      const unsubscribe = controller.on('sendOp', (op) => context.send(op as SyncOp));
      const send = ({ generation, tiles }: FogConcealPayload): void => {
        for (let i = 0; i < tiles.length; i += FOG_PATCH_MAX_TILES) {
          const payload = { generation, tiles: tiles.slice(i, i + FOG_PATCH_MAX_TILES) };
          try {
            context.send({ kind: 'extension', extensionKind: FOG_CONCEAL_KIND, payload });
          } catch {
            // A relay without the kind refuses it; fog works as before there.
          }
        }
      };
      sendConceal = send;
      const unsubscribeConceal = controller.on('conceal', send);
      controller.setEnabled(true);
      return () => {
        active = false;
        sendConceal = undefined;
        controller?.setEnabled(false);
        unsubscribe();
        unsubscribeConceal();
      };
    },
    registerExtensionKinds(registry) {
      registry.register(fogConcealKind, (op, meta) => {
        controller?.handleRemoteConceal(meta.sender, op.payload);
      });
    },
    onReconnect() {
      controller?.resetForReconnect();
    },
    createSnapshot() {
      return controller?.produceSnapshotFog();
    },
    handleOp(op, meta) {
      if (op.kind === 'fog-meta' || op.kind === 'fog-patch') {
        controller?.handleRemoteOp(meta.sender, op);
      }
    },
    validateSnapshot: (data) => data === undefined || data === null || isValidFogSnapshot(data),
    applySnapshot(snapshot) {
      controller?.mergeSnapshot(snapshot.data);
      const generation = queuedGeneration;
      const tiles = [...queuedMasks.values()].map(({ x, y, bits }) => ({
        x,
        y,
        mask: encodeBase64(bits),
      }));
      queuedMasks.clear();
      if (generation && generation === options.manager.getState()?.definition.generation) {
        sendConceal?.({ generation, tiles });
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      active = false;
      offlineUnsubscribe();
      offlineConcealUnsubscribe?.();
      queuedMasks.clear();
      controller?.dispose();
      controller = undefined;
    },
  };
}

function seedLedger(ledger: FogLedger, state: FogStateV1, editor: string): void {
  const { generation } = state.definition;
  ledger.applyMeta({ version: 1, editor, definition: state.definition });
  for (const tile of state.tiles) ledger.applyTile({ generation, ...tile, version: 1, editor });
}
