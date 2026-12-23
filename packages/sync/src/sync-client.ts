import { migrateElementData } from '@fieldnotes/core';
import type { CanvasElement, ElementRegistry, ElementStore, Layer } from '@fieldnotes/core';
import type { SyncTransport } from './sync-transport';
import {
  parseLegacyEnvelope,
  isValidElement,
  isValidLayerDefinition,
  isValidLayerRecord,
  isNewerLayerRecord,
  isNewerVersion,
  isWithinSyncLimits,
  elementWithinLimits,
  sanitizeElementLink,
  ELEMENT_LIMIT_NAMES,
  type BatchOp,
  type ElementLimits,
  type LayerRecord,
  type SyncOp,
  type SyncElement,
  type Tombstone,
} from './protocol';
import { LayerLedger } from './layer-ledger';
import { ClientPluginRegistry } from './sync-plugin';
import type { ClientSyncPlugin, PluginSnapshot } from './sync-plugin';
import {
  CapabilityHandshake,
  createCurrentCapabilities,
  DEFAULT_CAPABILITY_QUEUE_LIMIT,
  supportsLegacyHierarchy,
  translateOpForPeer,
} from './capabilities';
import type { SyncCapabilities, SyncEnvelope } from './protocol';
import { SYNC_LIMITS, SyncLimitError, hasJsonDepthAtMost } from './limits';

/**
 * Which authoritative-snapshot merge is being applied:
 *
 * - `bootstrap` — the client's first snapshot. Local elements absent from it
 *   are kept (non-destructive merge) unless the host discards them.
 * - `reconcile` — a later resync snapshot. Local elements absent from the
 *   relay's snapshot are removed (deleted-while-away) unless the host preserves
 *   them; a peer's snapshot keeps and re-sends them unless the host discards them.
 */
export type AuthoritativeSnapshotPhase = 'bootstrap' | 'reconcile';

export interface LocalOnlyElement {
  readonly element: CanvasElement;
  /**
   * Whether the hub has known this id during this session: it appeared in a
   * received snapshot or remote upsert, or was sent as a local upsert while
   * this client (or a predecessor sharing `hubKnownIds`) was attached. A
   * hub-known element that is absent from a reconcile snapshot was deleted
   * while this client was away; a hub-unknown one is local-authoritative
   * state the hub has never seen.
   */
  readonly hubKnown: boolean;
}

export interface AuthoritativeSnapshotContext {
  readonly phase: AuthoritativeSnapshotPhase;
  /** The validated elements carried by the authoritative snapshot. */
  readonly snapshot: readonly CanvasElement[];
  /**
   * Local elements the snapshot does not contain, excluding elements touched
   * locally during the resync window (those are already shielded and sent).
   */
  readonly localOnly: readonly LocalOnlyElement[];
}

/**
 * Host decision for `localOnly` elements. Ids outside `localOnly` are
 * ignored; an id listed in both sets is preserved. Unlisted elements keep the
 * phase default: kept on `bootstrap`, removed on a relay `reconcile`, kept and re-sent on a
 * peer `reconcile`, since a peer's snapshot holds only its own board.
 */
export interface LocalOnlyResolution {
  /**
   * Kept locally and re-pushed to the hub through the normal local-upsert
   * path, so `resolveAudience` stamping and server-side filtering apply.
   */
  preserve?: readonly string[];
  /** Removed locally without broadcasting a remove. */
  discard?: readonly string[];
}

export type ResolveLocalOnly = (
  context: AuthoritativeSnapshotContext,
) => LocalOnlyResolution | undefined;

/**
 * A winning remote layer record for the host to apply. A `record` without
 * `definition` is a removal tombstone. `source` is `'op'` for a live
 * `layer-upsert`/`layer-remove` and `'snapshot'` for a record carried by an
 * authoritative or peer snapshot.
 */
export interface RemoteLayerUpdate {
  readonly record: LayerRecord;
  readonly source: 'op' | 'snapshot';
}

/**
 * Opt-in versioned layer-definition sync. Presentation only: layer records
 * never carry element bytes, and element-level audience filtering remains the
 * sole privacy boundary.
 */
export interface LayerSyncOptions {
  /**
   * Applies a winning remote record to host layer state. Called only when the
   * record beats the ledger under the deterministic (version, editor)
   * ordering, so hosts never see stale updates. The host owns policy: it may
   * overlay role-local fields (e.g. keep a layer locked for players) and must
   * apply through history-transparent operations — remote layer changes must
   * never enter local undo history. A throwing hook does not disturb sync.
   */
  applyLayer: (update: RemoteLayerUpdate) => void;
  /**
   * Versioned record state shared across successive clients over one store.
   * Defaults to a fresh ledger.
   */
  ledger?: LayerLedger;
}

export interface SyncClientOptions {
  store: ElementStore;
  transport: SyncTransport;
  /** Plugins may impose additional identity constraints (fog requires printable ASCII). */
  clientId?: string;
  resolveAudience?: (element: CanvasElement) => string | undefined;
  /**
   * Called synchronously for every authoritative snapshot addressed to this
   * client, before the merge/reconcile mutates the store, so hosts own
   * bootstrap/reconcile semantics without observing raw frames or deferring
   * work to timers. A throwing hook falls back to the phase defaults and
   * never wedges the resync state machine. By default a `reconcile` snapshot
   * from a peer rather than the relay keeps and re-sends local-only elements.
   */
  resolveLocalOnly?: ResolveLocalOnly;
  /**
   * Ids the hub is known to have seen. The client mutates the set as it
   * learns; pass one shared set to successive clients over the same store to
   * keep `hubKnown` classification accurate.
   */
  hubKnownIds?: Set<string>;
  /**
   * How to treat the first authoritative snapshot. `merge` (default) keeps
   * unknown local elements; `reconcile` applies destructive resync semantics
   * immediately — for successor clients resuming an already-synced store,
   * with local ops made before the snapshot shielded as touched-during-resync.
   */
  firstSnapshot?: 'merge' | 'reconcile';
  /** Enables versioned layer-definition sync for this client. */
  layers?: LayerSyncOptions;
  /** Domain sync plugins. */
  plugins?: readonly ClientSyncPlugin[];
  /** Registry for the store; omit to keep the store's own (the viewport's). */
  elementRegistry?: ElementRegistry;
  /**
   * Maximum number of held outbound ops until the hub admits the client, excluding element ops,
   * `clear` and `request-snapshot`; past it the oldest is dropped and reported.
   */
  capabilityQueueLimit?: number;
  /** Minimum gap between outgoing element-op flushes; 0 sends every op synchronously. Default 50. */
  flushIntervalMs?: number;
  /** How long a delete tombstone is kept, pruned when a snapshot is built or received. Default 7 days. */
  tombstoneRetentionMs?: number;
}

/** A queued local element op: an upsert reads the element from the store at flush time. */
type QueuedOp = { kind: 'upsert'; id: string } | Extract<BatchOp, { kind: 'remove' }>;

type LocalOp =
  | { kind: 'upsert'; element: CanvasElement }
  | Extract<BatchOp, { kind: 'remove' }>
  | Extract<SyncOp, { kind: 'clear' }>;

const REMOTE_ORIGIN = 'remote';
const utf8 = new TextEncoder();
/** Envelope, op and ops array wrap each batched op three levels deep. */
const BATCH_OP_MAX_DEPTH = SYNC_LIMITS.maxFrameJsonDepth - 3;
/**
 * A transient html element belongs to the embedding host, not the document: it
 * is never broadcast, never served in a snapshot, and survives both a remote
 * clear and an authoritative reconcile.
 */
function isTransientHtml(el: { readonly type: string; readonly transient?: boolean }): boolean {
  return el.type === 'html' && el.transient === true;
}

/**
 * Server-owned sender identity. The hub never forwards a client-stamped
 * `from`, so a layer op arriving from `hub` is an authoritative correction
 * and overrides the ledger even against a locally-newer version.
 */
const HUB_FROM = 'hub';

function isExternal(origin: string | undefined): boolean {
  return origin !== undefined && origin !== 'local';
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `c-${Math.random().toString(36).slice(2)}`;
}

export class SyncClient {
  private readonly store: ElementStore;
  private readonly transport: SyncTransport;
  private readonly clientId: string;
  private readonly resolveAudience?: (element: CanvasElement) => string | undefined;
  private readonly resolveLocalOnly?: ResolveLocalOnly;
  private readonly hubKnownIds: Set<string>;
  private readonly applyLayer?: (update: RemoteLayerUpdate) => void;
  private readonly layerLedger?: LayerLedger;
  private readonly pluginRegistry: ClientPluginRegistry;
  private readonly localCapabilities: SyncCapabilities;
  private readonly capabilityQueueLimit: number;
  private handshake: CapabilityHandshake<SyncOp>;
  /** (sender, session) pairs already answered with our capabilities during the current handshake. */
  private readonly acknowledgedPeers = new Set<string>();
  /** Tells peers this handshake apart from an earlier one under the same clientId. */
  private session = '';
  private pluginCleanups: (() => void)[] = [];
  private unsubscribers: (() => void)[] = [];
  private started = false;
  private disposed = false;
  private joined = false;
  private resyncPending = false;
  private readonly touchedDuringResync = new Set<string>();
  /** A local clear supersedes every element in the in-flight authoritative snapshot. */
  private clearedBeforeSnapshot = false;
  private readonly tombstones = new Map<string, Tombstone>();
  /** Local Date.now() at which each tombstone was recorded; the wire shape stays unchanged. */
  private readonly tombstoneTimes = new Map<string, number>();
  private readonly tombstoneRetentionMs: number;
  /** Non-transient store versions, kept so a clear can tombstone elements the store already dropped. */
  private readonly liveVersions = new Map<string, number>();
  /** A hub computes its own clear tombstones; peers need ours. */
  private peerIsHub = false;
  private readonly presenceHandlers = new Set<(from: string, data: unknown) => void>();
  private readonly presenceLeaveHandlers = new Set<(from: string) => void>();
  private readonly flushIntervalMs: number;
  /** Insertion-ordered; upserts are keyed by id for O(1) dedupe, removes by the op itself. */
  private readonly queue = new Map<string | QueuedOp, QueuedOp>();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFlushStart = Number.NEGATIVE_INFINITY;
  private flushing = false;
  /** Set when the hub settles the current handshake advertising opBatching. */
  private batchingPeer = false;
  /** Durable ops awaiting admission, insertion-ordered; a newer op for the same key takes the last place. */
  private readonly held = new Map<string | SyncOp, SyncOp>();
  /** Held ops counted against capabilityQueueLimit. */
  private heldCounted = 0;
  /** Between a reported close and the next admission. */
  private offline = false;

  constructor(options: SyncClientOptions) {
    this.store = options.store;
    this.transport = options.transport;
    this.clientId = options.clientId ?? randomId();
    this.resolveAudience = options.resolveAudience;
    this.resolveLocalOnly = options.resolveLocalOnly;
    this.hubKnownIds = options.hubKnownIds ?? new Set();
    this.pluginRegistry = new ClientPluginRegistry(options.plugins ?? []);
    this.localCapabilities = {
      ...createCurrentCapabilities(this.pluginRegistry.extensionKinds),
      opBatching: 1,
    };
    this.flushIntervalMs = options.flushIntervalMs ?? 50;
    if (!Number.isFinite(this.flushIntervalMs) || this.flushIntervalMs < 0) {
      throw new RangeError('flushIntervalMs must be a finite number >= 0');
    }
    this.tombstoneRetentionMs = options.tombstoneRetentionMs ?? 604_800_000;
    if (!Number.isFinite(this.tombstoneRetentionMs) || this.tombstoneRetentionMs <= 0) {
      throw new RangeError('tombstoneRetentionMs must be a positive finite number');
    }
    this.capabilityQueueLimit = options.capabilityQueueLimit ?? DEFAULT_CAPABILITY_QUEUE_LIMIT;
    this.handshake = new CapabilityHandshake<SyncOp>(this.capabilityQueueLimit);
    for (const plugin of this.pluginRegistry.plugins) plugin.validateClientId?.(this.clientId);
    if (options.elementRegistry) this.store.setElementRegistry(options.elementRegistry);
    if (options.layers) {
      this.applyLayer = options.layers.applyLayer;
      this.layerLedger = options.layers.ledger ?? new LayerLedger();
    }
    this.joined = options.firstSnapshot === 'reconcile';
  }

  start(): void {
    if (this.disposed) throw new Error('SyncClient has been disposed');
    if (this.started) return;
    this.started = true;
    // A reconcile-first client resumes an already-synced store, so its first
    // snapshot IS a resync: shield local ops made before it arrives.
    if (this.joined) this.resyncPending = true;
    // A peer never saw a clear dropped by stop(), so it must not hide that peer's snapshot.
    if (!this.peerIsHub) this.clearedBeforeSnapshot = false;
    this.liveVersions.clear();
    for (const element of this.store.getAll()) this.trackLive(element);
    this.unsubscribers = [
      this.store.on('add', (el, meta) => {
        this.trackLive(el);
        this.onLocal({ kind: 'upsert', element: el }, meta.origin);
      }),
      this.store.on('update', ({ current }, meta) => {
        this.trackLive(current);
        this.onLocal({ kind: 'upsert', element: current }, meta.origin);
      }),
      this.store.on('remove', (el, meta) => {
        this.liveVersions.delete(el.id);
        this.hubKnownIds.delete(el.id);
        this.onLocal(
          { kind: 'remove', id: el.id, version: el.version + 1, editor: this.clientId },
          meta.origin,
        );
      }),
      this.store.on('clear', (_data, meta) => this.onStoreCleared(meta.origin)),
      this.store.on('batch', (_data, meta) => {
        this.onStoreCleared(meta.origin);
        for (const element of this.store.snapshot()) {
          this.trackLive(element);
          this.onLocal({ kind: 'upsert', element }, meta.origin);
        }
      }),
      this.transport.onMessage((msg) => this.onRemote(msg)),
    ];
    if (this.transport.onReconnect) {
      this.unsubscribers.push(this.transport.onReconnect(() => this.onReconnect()));
    }
    if (this.transport.onClose) {
      this.unsubscribers.push(this.transport.onClose(() => this.onTransportClosed()));
    }
    try {
      for (const plugin of this.pluginRegistry.plugins) {
        const cleanup = plugin.start?.({ clientId: this.clientId, send: (op) => this.sendOp(op) });
        if (cleanup) this.pluginCleanups.push(cleanup);
      }
    } catch (error) {
      for (const cleanup of this.pluginCleanups.reverse()) cleanup();
      this.pluginCleanups = [];
      this.unsubscribers.forEach((unsubscribe) => unsubscribe());
      this.unsubscribers = [];
      this.started = false;
      throw error;
    }
    // MUST be last: a synchronous bus delivers the peer's reply reentrantly, so the
    // onMessage receive handler above must already be wired before we request.
    this.beginCapabilityHandshake();
    this.sendOp({ kind: 'request-snapshot' });
  }

  /** Ops sent on a dead socket would reach the hub before capabilities, so hold them until admission. */
  private onTransportClosed(): void {
    this.batchingPeer = false;
    this.acknowledgedPeers.clear();
    this.handshake = new CapabilityHandshake<SyncOp>(this.capabilityQueueLimit);
    this.offline = true;
  }

  private onReconnect(): void {
    this.resyncPending = true;
    for (const plugin of this.pluginRegistry.plugins) plugin.onReconnect?.();
    this.touchedDuringResync.clear();
    // The hub has not seen queued edits yet, so they keep the live tie-break.
    for (const entry of this.queue.values()) {
      this.touchedDuringResync.add(entry.id);
    }
    this.clearedBeforeSnapshot = false;
    this.beginCapabilityHandshake();
    this.sendOp({ kind: 'request-snapshot' });
  }

  stop(): void {
    if (!this.started) return;
    this.flush();
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.started = false;
    for (const cleanup of this.pluginCleanups.reverse()) cleanup();
    this.pluginCleanups = [];
    this.unsubscribers.forEach((u) => u());
    this.unsubscribers = [];
    this.clearHeld();
    this.offline = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    for (const plugin of [...this.pluginRegistry.plugins].reverse()) {
      try {
        plugin.dispose?.();
      } catch {
        // One plugin must not prevent the remaining plugins from being released.
      }
    }
  }

  sendPresence(data: unknown): void {
    if (!this.started) return;
    this.sendOp({ kind: 'presence', data });
  }

  onPresence(handler: (from: string, data: unknown) => void): () => void {
    this.presenceHandlers.add(handler);
    return () => this.presenceHandlers.delete(handler);
  }

  onPresenceLeave(handler: (from: string) => void): () => void {
    this.presenceLeaveHandlers.add(handler);
    return () => this.presenceLeaveHandlers.delete(handler);
  }

  /**
   * Publishes a local layer definition edit: stamps the next version with
   * this client as editor, records it in the ledger, and broadcasts it.
   * Publishing never touches element or undo state; the host decides when a
   * local layer change is worth broadcasting. Throws when layer sync is not
   * enabled or the definition is malformed.
   */
  publishLayerUpsert(definition: Layer): void {
    const ledger = this.requireLayerLedger();
    if (!isValidLayerDefinition(definition)) {
      throw new Error('publishLayerUpsert requires a valid layer definition');
    }
    const copy: Layer = { ...definition };
    const record = ledger.recordUpsert(copy, this.clientId);
    this.sendOp({
      kind: 'layer-upsert',
      layer: copy,
      version: record.version,
      editor: this.clientId,
    });
  }

  /** Publishes a local layer removal as a versioned tombstone. */
  publishLayerRemove(id: string): void {
    const ledger = this.requireLayerLedger();
    const record = ledger.recordRemove(id, this.clientId);
    this.sendOp({ kind: 'layer-remove', id, version: record.version, editor: this.clientId });
  }

  private requireLayerLedger(): LayerLedger {
    if (!this.layerLedger) {
      throw new Error('layer sync is not enabled for this client (pass the `layers` option)');
    }
    return this.layerLedger;
  }

  private onRemoteLayerOp(
    from: string,
    op: Extract<SyncOp, { kind: 'layer-upsert' | 'layer-remove' }>,
  ): void {
    if (!this.layerLedger) return; // not opted in — new traffic is ignored entirely
    const record = layerOpRecord(op);
    if (this.peerIsHub) this.layerLedger.markRelayRecord(record);
    if (from === HUB_FROM) {
      // Hub correction (stale or denied edit): authoritative, beats the ledger.
      this.layerLedger.applyAuthoritative(record);
    } else if (!this.layerLedger.applyRemote(record)) {
      return; // stale under (version, editor) — already superseded locally
    }
    this.safeApplyLayer({ record, source: 'op' });
  }

  private mergeSnapshotLayers(layers: readonly LayerRecord[] | undefined): void {
    if (!this.layerLedger || !layers) return;
    for (const raw of layers as readonly unknown[]) {
      // isValidEnvelope checks the array shape only; validate per record here.
      if (!isValidLayerRecord(raw)) continue;
      if (this.peerIsHub) this.layerLedger.markRelayRecord(raw);
      if (this.layerLedger.applyRemote(raw))
        this.safeApplyLayer({ record: raw, source: 'snapshot' });
    }
  }

  /** Forgets layers the hub removed while this client was away longer than its retention. */
  private forgetLayersRemovedWhileAway(op: Extract<SyncOp, { kind: 'snapshot' }>): void {
    if (!this.layerLedger || !this.peerIsHub) return;
    const rawStoreId: unknown = op.layerStoreId;
    const storeId =
      typeof rawStoreId === 'string' && rawStoreId.length > 0 && rawStoreId.length <= 128
        ? rawStoreId
        : undefined;
    // A store id that differs from the last one may mean a lost store: keep everything.
    if (this.layerLedger.swapLayerStoreId(storeId) !== storeId) return;
    const retention = this.handshake.capabilities?.tombstoneRetentionMs;
    if (typeof retention !== 'number' || !Number.isFinite(retention) || retention <= 0) return;
    const layers = (op.layers ?? []) as readonly unknown[];
    // Without store ids, a completely empty snapshot means the relay lost its store.
    const empty =
      op.elements.length === 0 && layers.length === 0 && (op.tombstones ?? []).length === 0;
    if (storeId === undefined && empty) return;
    const ids = new Set(layers.filter(isValidLayerRecord).map((record) => record.id));
    for (const { id, version, editor } of this.layerLedger.forgetRemovedWhileAway(ids, retention)) {
      this.safeApplyLayer({ record: { id, version, editor }, source: 'snapshot' });
    }
  }

  private pushNewerLayerRecords(layers: readonly LayerRecord[] | undefined): void {
    if (!this.layerLedger) return;
    const snapshotRecords = new Map<string, LayerRecord>();
    for (const raw of (layers ?? []) as readonly unknown[]) {
      if (isValidLayerRecord(raw)) snapshotRecords.set(raw.id, raw);
    }
    for (const record of this.layerLedger.records()) {
      // A hub-authored record is a correction this client received, not a local edit
      // awaiting publication. Re-pushing one would hand the room an edit the hub minted
      // for this connection alone — a tombstone becomes a room-wide delete.
      if (record.editor === HUB_FROM) continue;
      const known = snapshotRecords.get(record.id);
      if (known && !isNewerLayerRecord(record, known)) continue;
      this.sendOp(
        record.definition
          ? {
              kind: 'layer-upsert',
              layer: record.definition,
              version: record.version,
              editor: record.editor,
            }
          : { kind: 'layer-remove', id: record.id, version: record.version, editor: record.editor },
      );
    }
  }

  private safeApplyLayer(update: RemoteLayerUpdate): void {
    if (!this.applyLayer) return;
    try {
      this.applyLayer(update);
    } catch {
      // A throwing host hook must not disturb the sync state machine.
    }
  }

  /** Sends every queued local element op now. */
  flush(): void {
    if (this.flushing) return;
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const entries = [...this.queue.values()];
    this.queue.clear();
    if (entries.length === 0) return;
    this.lastFlushStart = Date.now();
    this.flushing = true;
    try {
      const ops: BatchOp[] = [];
      for (const entry of entries) {
        let op: BatchOp;
        if (entry.kind === 'remove') op = entry;
        else {
          const element = this.store.getById(entry.id);
          // Gone at flush: a remote remove, clear or correction deleted it and wins.
          if (!element || isTransientHtml(element)) continue;
          op = { kind: 'upsert', element: this.stampAudience(this.stampVersion(element)) };
        }
        if (isWithinSyncLimits({ from: this.clientId, op })) ops.push(op);
        else globalThis.reportError?.(new SyncLimitError(entry.id, violatedLimit(op)));
      }
      if (this.handshake.complete && this.batchingPeer) this.sendBatches(ops);
      else for (const op of ops) this.sendQueued(op);
    } finally {
      this.flushing = false;
    }
    // Ops queued during the flush (store listeners, synchronous transports) go next.
    if (this.queue.size > 0) this.requestFlush();
  }

  private enqueue(op: QueuedOp): void {
    if (op.kind === 'remove') {
      this.queue.delete(op.id);
      this.queue.set(op, op);
    } else if (!this.queue.has(op.id)) this.queue.set(op.id, op);
    this.requestFlush();
  }

  private requestFlush(): void {
    if (this.flushIntervalMs === 0) {
      this.flush();
      return;
    }
    if (this.flushTimer !== undefined) return;
    const delay = Math.max(0, this.lastFlushStart + this.flushIntervalMs - Date.now());
    this.flushTimer = setTimeout(() => this.flush(), delay);
  }

  /** Packs ops into batch frames within the frame byte, depth and op caps; misfits go alone. */
  private sendBatches(ops: readonly BatchOp[]): void {
    const prefix = `{"from":${JSON.stringify(this.clientId)},"op":{"kind":"batch","ops":[`;
    const suffix = ']}}';
    const overhead = utf8.encode(prefix + suffix).length;
    let frame: string[] = [];
    let bytes = overhead;
    const sendFrame = (): void => {
      if (frame.length > 0) this.transport.send(prefix + frame.join(',') + suffix);
      frame = [];
      bytes = overhead;
    };
    for (const op of ops) {
      const json = JSON.stringify(op);
      const size = utf8.encode(json).length + 1; // + separating comma
      if (
        overhead + size > SYNC_LIMITS.maxFrameBytes ||
        !hasJsonDepthAtMost(json, BATCH_OP_MAX_DEPTH)
      ) {
        sendFrame();
        this.sendQueued(op);
        continue;
      }
      if (bytes + size > SYNC_LIMITS.maxFrameBytes || frame.length >= SYNC_LIMITS.maxBatchOps) {
        sendFrame();
      }
      frame.push(json);
      bytes += size;
    }
    sendFrame();
  }

  private dropQueuedUpsert(id: string): void {
    this.queue.delete(id);
  }

  /** Every durable op keeps its order behind queued element ops. */
  private sendOp(op: SyncOp): void {
    if (op.kind !== 'presence' && op.kind !== 'presence-leave' && op.kind !== 'capabilities') {
      this.flush();
    }
    this.sendQueued(op);
  }

  private sendQueued(op: SyncOp): void {
    const layer = layerOpRecord(op);
    const awaitingSnapshot = !this.handshake.complete || this.resyncPending || !this.joined;
    // The ledger push after the snapshot sends it, unless the relay removed it while this client was away.
    if (layer && awaitingSnapshot && this.layerLedger?.relayHad(layer.id)) return;
    if (!this.handshake.complete) {
      if (op.kind === 'presence' || op.kind === 'presence-leave') return;
      this.hold(op);
      return;
    }
    this.sendNegotiated(op);
  }

  private hold(op: SyncOp): void {
    let key: string | SyncOp = op;
    if (op.kind === 'upsert') key = `element:${op.element.id}`;
    else if (op.kind === 'remove') key = `element:${op.id}`;
    else if (op.kind === 'request-snapshot') key = op.kind;
    this.held.delete(key);
    this.held.set(key, op);
    if (key !== op || op.kind === 'clear') return;
    this.heldCounted++;
    if (this.heldCounted <= this.capabilityQueueLimit) return;
    for (const [oldKey, oldOp] of this.held) {
      if (oldKey !== oldOp || oldOp.kind === 'clear') continue;
      this.held.delete(oldKey);
      this.heldCounted--;
      globalThis.reportError?.(
        new Error(
          `Dropped a held ${oldOp.kind} op: more than ${String(this.capabilityQueueLimit)} awaiting admission`,
        ),
      );
      return;
    }
  }

  private clearHeld(): void {
    this.held.clear();
    this.heldCounted = 0;
  }

  private beginCapabilityHandshake(): void {
    this.handshake = new CapabilityHandshake<SyncOp>(this.capabilityQueueLimit);
    this.batchingPeer = false;
    this.acknowledgedPeers.clear();
    this.session = randomId();
    // The hub has not seen held edits yet, so shield them from the reconcile snapshot that precedes them.
    if (this.resyncPending) {
      for (const op of this.held.values()) {
        if (op.kind === 'upsert') this.touchedDuringResync.add(op.element.id);
        else if (op.kind === 'remove') this.touchedDuringResync.add(op.id);
      }
    }
    this.transport.send(
      JSON.stringify({
        from: this.clientId,
        op: { kind: 'capabilities', capabilities: this.localCapabilities, session: this.session },
      }),
    );
  }

  /** Sends durable ops held during negotiation. */
  private flushNegotiated(pending: readonly SyncOp[]): void {
    const batch: BatchOp[] = [];
    const flushBatch = (): void => {
      if (batch.length === 0) return;
      try {
        this.sendBatches(batch);
      } catch {
        // Lossy for this peer; the remaining queue still ships.
      }
      batch.length = 0;
    };
    // A close during the release resets the handshake; hold the unsent ops for the next admission.
    const closed = (index: number): boolean => {
      if (this.handshake.complete) return false;
      for (const op of [...batch, ...pending.slice(index)]) this.hold(op);
      return true;
    };
    for (const [index, op] of pending.entries()) {
      if (this.batchingPeer && op.kind === 'upsert') {
        batch.push(op);
        continue;
      }
      if (
        this.batchingPeer &&
        op.kind === 'remove' &&
        op.version !== undefined &&
        op.editor !== undefined
      ) {
        batch.push({ kind: 'remove', id: op.id, version: op.version, editor: op.editor });
        continue;
      }
      if (closed(index)) return;
      flushBatch();
      if (closed(index)) return;
      try {
        this.sendNegotiated(op);
      } catch {
        // Lossy for this peer; the remaining queue still ships.
      }
    }
    if (!closed(pending.length)) flushBatch();
  }

  private sendNegotiated(op: SyncOp): void {
    const capabilities = this.handshake.capabilities;
    if (!capabilities) throw new Error('Capability handshake completed without peer capabilities');
    const wire = translateOpForPeer(op, capabilities);
    this.transport.send(JSON.stringify({ from: this.clientId, op: wire }));
    const layer = layerOpRecord(op);
    if (layer && this.peerIsHub && this.joined && !this.resyncPending) {
      this.layerLedger?.markRelayRecord(layer);
    }
  }

  private stampAudience(element: SyncElement): SyncElement {
    const audience = this.resolveAudience?.(element);
    return audience === undefined ? element : { ...element, audience };
  }

  private trackLive(element: CanvasElement): void {
    if (!isTransientHtml(element)) this.liveVersions.set(element.id, element.version);
  }

  /** The store is already empty here, so tombstones come from the last seen live versions. */
  private onStoreCleared(origin: string | undefined): void {
    const live = [...this.liveVersions];
    this.liveVersions.clear();
    for (const [id] of live) this.hubKnownIds.delete(id);
    if (isExternal(origin)) return;
    // A clear sent after a gap would also delete peer elements this client never saw.
    if (this.offline) {
      for (const [id, version] of live) {
        this.onLocal({ kind: 'remove', id, version: version + 1, editor: this.clientId }, origin);
      }
      return;
    }
    const tombstones = live.map(([id, version]) => {
      const tombstone = { id, version: version + 1, editor: this.clientId };
      this.recordTombstone(tombstone);
      return tombstone;
    });
    this.onLocal(this.peerIsHub ? { kind: 'clear' } : { kind: 'clear', tombstones }, origin);
  }

  private recordTombstone(tombstone: Tombstone): void {
    if (isNewerVersion(tombstone, this.tombstones.get(tombstone.id))) this.setTombstone(tombstone);
  }

  private setTombstone(tombstone: Tombstone): void {
    this.tombstones.set(tombstone.id, tombstone);
    this.tombstoneTimes.set(tombstone.id, Date.now());
  }

  private deleteTombstone(id: string): void {
    this.tombstones.delete(id);
    this.tombstoneTimes.delete(id);
  }

  private pruneTombstones(): void {
    const cutoff = Date.now() - this.tombstoneRetentionMs;
    for (const [id, time] of this.tombstoneTimes) {
      if (time < cutoff) this.deleteTombstone(id);
    }
  }

  /** A local edit not yet echoed has no editor; it competes as this peer's. */
  private localVersion(id: string): { version: number; editor: string } | undefined {
    const element = this.store.getById(id);
    return element && { version: element.version, editor: element.editor ?? this.clientId };
  }

  /** Lifts a resurrected element above its tombstone; the editor is never written back. */
  private stampVersion(element: CanvasElement): SyncElement {
    const tombstone = this.tombstones.get(element.id);
    this.deleteTombstone(element.id);
    let version = element.version;
    if (tombstone && tombstone.version >= version) {
      version = tombstone.version + 1;
      // Fires inside the store's add emission; the remote origin keeps it out of history.
      this.store.update(element.id, { version }, { origin: REMOTE_ORIGIN });
    }
    return { ...element, version, editor: this.clientId };
  }

  private onLocal(op: LocalOp, origin: string | undefined): void {
    if (isExternal(origin)) return; // applied remote ops must not re-broadcast
    // Transient elements belong to the embedding host, not the document: the hub must never
    // learn about them. Removes need no guard — the hub never knew the element existed.
    if (op.kind === 'upsert' && isTransientHtml(op.element)) return;
    if (op.kind === 'remove') {
      this.recordTombstone({ id: op.id, version: op.version, editor: op.editor });
    }
    if (this.resyncPending || !this.joined) {
      if (op.kind === 'upsert') this.touchedDuringResync.add(op.element.id);
      else if (op.kind === 'remove') this.touchedDuringResync.add(op.id);
      else this.clearedBeforeSnapshot = true;
    }
    if (op.kind === 'clear') {
      this.sendOp(op);
      return;
    }
    // Fire-and-forget delivery: a sent upsert is assumed to reach the hub, the
    // same assumption the resync shield already makes.
    if (op.kind === 'upsert') {
      this.hubKnownIds.add(op.element.id);
      this.enqueue({ kind: 'upsert', id: op.element.id });
    } else {
      this.enqueue(op);
    }
  }

  private onRemote(message: string): void {
    const env = parseLegacyEnvelope(message);
    // clientId is STABLE across transport reconnects, so this guard also drops our own ops that the
    // relay echoes back after a reconnect (the reconnected socket is a NEW hub connection, so the hub's
    // connId echo-suppression does not cover them). Do NOT key this guard off the connection.
    if (!env || env.from === this.clientId) return; // malformed/invalid + own echo
    if (this.peerIsHub && this.joined && !this.resyncPending) this.layerLedger?.noteRelayContact();
    const hubRefused = env.op.kind === 'unsupported' && env.from === HUB_FROM;
    if (
      hubRefused ||
      (env.op.kind === 'capabilities' && !supportsLegacyHierarchy(env.op.capabilities))
    ) {
      this.queue.clear(); // never flush element ops to an incompatible peer
      this.stop();
      this.transport.close();
      return;
    }
    if (env.op.kind === 'capabilities') {
      if (env.from === HUB_FROM) this.peerIsHub = true;
      let pending: SyncOp[] = [];
      if (!this.handshake.complete) {
        this.batchingPeer = env.from === HUB_FROM && env.op.capabilities.opBatching === 1;
        this.offline = false;
        pending = [...this.held.values()];
        this.clearHeld();
      }
      this.handshake.receive(env.op.capabilities);
      // Once per (sender, session) and own handshake: restarts get an answer, replies to replies stop.
      const pair = JSON.stringify([env.from, env.op.session]);
      if (!this.acknowledgedPeers.has(pair)) {
        this.acknowledgedPeers.add(pair);
        this.transport.send(
          JSON.stringify({
            from: this.clientId,
            op: {
              kind: 'capabilities',
              capabilities: this.localCapabilities,
              session: this.session,
            },
          }),
        );
      }
      this.flushNegotiated(pending);
      return;
    }
    if (!this.handshake.complete) return;
    this.handleRemoteEnvelope(env);
  }

  private handleRemoteEnvelope(env: SyncEnvelope): void {
    const op = env.op;
    if (op.kind === 'request-snapshot') {
      this.pruneTombstones();
      const elements = this.store.snapshot().filter((el) => !isTransientHtml(el));
      const snapshotOp: Record<string, unknown> = { kind: 'snapshot', to: env.from, elements };
      if (this.layerLedger) snapshotOp['layers'] = this.layerLedger.records();
      if (this.tombstones.size > 0) snapshotOp['tombstones'] = [...this.tombstones.values()];
      const extensions: Record<string, PluginSnapshot> = {};
      for (const plugin of this.pluginRegistry.plugins) {
        const data = plugin.createSnapshot?.();
        if (data === undefined) continue;
        extensions[plugin.name] = {
          pluginName: plugin.name,
          version: plugin.snapshotVersion ?? 1,
          data,
        };
      }
      if (Object.keys(extensions).length > 0) snapshotOp['extensions'] = extensions;
      this.sendOp(snapshotOp as SyncOp);
    } else if (op.kind === 'snapshot') {
      if (op.to !== this.clientId) return; // not addressed to us
      this.pruneTombstones();
      this.forgetLayersRemovedWhileAway(op);
      // Layers merge BEFORE elements so an element referencing a just-synced
      // layer arrives after the host has created that layer.
      this.mergeSnapshotLayers(op.layers);
      this.applyPluginSnapshots(op, this.joined ? 'reconnect' : 'initial');
      const phase: AuthoritativeSnapshotPhase = this.joined ? 'reconcile' : 'bootstrap';
      const runtimeElements: CanvasElement[] = [];
      for (const element of op.elements) {
        // parseLegacyEnvelope leaves snapshot elements to us: skip invalid and pre-v2 ones alone.
        if (!isValidElement(element) || !('index' in element)) continue;
        runtimeElements.push(sanitizeElementLink(element));
      }
      for (const tombstone of op.tombstones ?? []) this.recordTombstone(tombstone);
      const roomTombstones = new Map((op.tombstones ?? []).map((t) => [t.id, t]));
      const { pushed, unseenRemoves } = this.applyAuthoritativeSnapshot(
        phase,
        runtimeElements,
        roomTombstones,
        env.from === HUB_FROM,
      );
      this.joined = true;
      this.resyncPending = false; // TD-1: finalize after ANY snapshot (merge OR reconcile)
      this.touchedDuringResync.clear();
      this.clearedBeforeSnapshot = false;
      // Re-push AFTER the resync finalizes, through the normal local-upsert
      // path (audience stamping, hub-knowledge marking); it leaves with the next flush.
      for (const id of pushed) {
        const element = this.store.getById(id);
        if (element) this.onLocal({ kind: 'upsert', element }, 'local');
      }
      for (const { id, version, editor } of unseenRemoves) {
        this.onLocal({ kind: 'remove', id, version, editor }, 'local');
      }
      // Snapshot merge is non-destructive for layers: records the snapshot
      // lacks (or carries only older versions of) are re-pushed so the sender
      // learns them — the layer analogue of preserved-element re-push.
      this.pushNewerLayerRecords(op.layers);
      if (this.peerIsHub) this.layerLedger?.noteRelayContact();
    } else if (op.kind === 'layer-upsert' || op.kind === 'layer-remove') {
      this.onRemoteLayerOp(env.from, op);
    } else if (op.kind === 'extension') {
      this.pluginRegistry.dispatchExtension(op, {
        sender: env.from,
        isLocal: false,
        phase: this.resyncPending ? 'reconnect' : 'live',
      });
    } else if (op.kind === 'upsert' || op.kind === 'remove' || op.kind === 'clear') {
      this.applyOp(op, env.from === HUB_FROM);
    } else if (op.kind === 'batch') {
      for (const inner of op.ops) this.applyOp(inner, env.from === HUB_FROM);
    } else if (this.pluginRegistry.ownerOf(op.kind)) {
      this.pluginRegistry.ownerOf(op.kind)?.handleOp?.(op, {
        sender: env.from,
        isLocal: false,
        phase: this.resyncPending ? 'reconnect' : 'live',
      });
    } else if (op.kind === 'presence') {
      for (const h of this.presenceHandlers) h(env.from, op.data);
    } else if (op.kind === 'presence-leave') {
      for (const h of this.presenceLeaveHandlers) h(env.from);
    } else if (op.kind === 'capabilities') {
      // Capability frames are handled before the negotiated data path.
    }
  }

  private applyPluginSnapshots(
    op: Extract<SyncOp, { kind: 'snapshot' }>,
    phase: 'initial' | 'reconnect',
  ): void {
    const raw = op as unknown as Record<string, unknown>;
    const extensions = raw['extensions'];
    for (const plugin of this.pluginRegistry.plugins) {
      let snapshot: PluginSnapshot | undefined;
      if (typeof extensions === 'object' && extensions !== null) {
        const candidate = (extensions as Record<string, unknown>)[plugin.name];
        if (typeof candidate === 'object' && candidate !== null) {
          snapshot = candidate as PluginSnapshot;
        }
      }
      if (!snapshot) continue;
      let data = snapshot.data;
      const currentVersion = plugin.snapshotVersion ?? 1;
      if (snapshot.version !== currentVersion) {
        if (!plugin.migrateSnapshot) continue;
        try {
          data = plugin.migrateSnapshot(data, snapshot.version);
        } catch {
          continue;
        }
      }
      if (plugin.validateSnapshot && !plugin.validateSnapshot(data)) continue;
      plugin.applySnapshot?.({ pluginName: plugin.name, version: currentVersion, data }, { phase });
    }
  }

  /** `authoritative` (hub corrections) applies upserts and removes regardless of version. */
  private applyOp(
    op: Extract<SyncOp, { kind: 'upsert' | 'remove' | 'clear' }>,
    authoritative: boolean,
  ): void {
    if (op.kind === 'upsert') {
      let el: CanvasElement = sanitizeElementLink(op.element);
      const existing = this.store.getById(el.id);
      if (
        !authoritative &&
        !isNewerVersion(el, this.localVersion(el.id) ?? this.tombstones.get(el.id))
      ) {
        this.hubKnownIds.add(el.id); // even a stale upsert proves the hub has the element
        return;
      }
      try {
        el = migrateElementData(el, this.store.elementRegistry);
      } catch (error) {
        this.hubKnownIds.add(el.id); // the hub has it even though this client cannot apply it
        globalThis.reportError?.(error);
        return;
      }
      this.deleteTombstone(el.id);
      this.dropQueuedUpsert(el.id);
      if (existing) {
        if (existing.type === el.type) {
          this.store.update(el.id, replacementPatch(existing, el), { origin: REMOTE_ORIGIN });
        } else {
          // ElementStore.update intentionally preserves the existing discriminator.
          // A whole-element wire replacement with a different type must therefore
          // replace the record, not clear the old type's required fields in place.
          this.store.remove(el.id, { origin: REMOTE_ORIGIN });
          this.store.add(el, { origin: REMOTE_ORIGIN });
        }
      } else {
        this.store.add(el, { origin: REMOTE_ORIGIN });
      }
      // After the store write: a type-changing replace removes the id first.
      this.hubKnownIds.add(el.id);
    } else if (op.kind === 'remove') {
      if (op.version === undefined || op.editor === undefined) return; // parseLegacyEnvelope requires both
      const tombstone = { id: op.id, version: op.version, editor: op.editor };
      const current = this.localVersion(op.id) ?? this.tombstones.get(op.id);
      if (!authoritative && !isNewerVersion(tombstone, current)) return;
      this.setTombstone(tombstone);
      this.store.remove(op.id, { origin: REMOTE_ORIGIN });
    } else if (op.kind === 'clear') {
      // A clear removes only what its tombstones supersede, so transient and newer elements survive.
      for (const tombstone of op.tombstones ?? []) {
        const local = this.localVersion(tombstone.id);
        if (local && isNewerVersion(local, tombstone)) continue;
        this.recordTombstone(tombstone);
        this.store.remove(tombstone.id, { origin: REMOTE_ORIGIN });
      }
    }
    // applyOp handles the data ops only (upsert/remove/clear). The control ops
    // (request-snapshot/snapshot) are dispatched in onRemote; unknown kinds are filtered by
    // isValidEnvelope — so no destructive default here.
  }

  /**
   * Applies an authoritative snapshot under explicit bootstrap/reconcile
   * semantics and returns what to re-send: host-preserved and locally newer ids, and local
   * deletes of snapshot elements the room has not seen.
   */
  private applyAuthoritativeSnapshot(
    phase: AuthoritativeSnapshotPhase,
    snapshot: CanvasElement[],
    roomTombstones: ReadonlyMap<string, Tombstone>,
    fromHub: boolean,
  ): { pushed: string[]; unseenRemoves: Tombstone[] } {
    const snapshotIds = new Set(snapshot.map((e) => e.id));
    const localOnly: LocalOnlyElement[] = [];
    const newer: string[] = [];
    const unseenRemoves: Tombstone[] = [];
    for (const local of this.store.snapshot()) {
      if (snapshotIds.has(local.id)) continue;
      // A transient element is host-owned and was never sent, so its absence from the
      // authoritative set is expected: keep it without consulting the host hook.
      if (isTransientHtml(local)) continue;
      const tombstone = this.tombstones.get(local.id);
      const touched = this.touchedDuringResync.has(local.id);
      // Ties go to the room, except for an edit sent during the resync, which the hub tie-breaks live.
      const superseded =
        tombstone !== undefined &&
        (touched
          ? isNewerVersion(tombstone, this.localVersion(local.id))
          : tombstone.version >= local.version);
      if (superseded) {
        this.store.remove(local.id, { origin: REMOTE_ORIGIN });
        continue;
      }
      if (touched) continue;
      // Live elements carry no tombstone of their own, so this one is the snapshot's, and older.
      if (tombstone) newer.push(local.id);
      else localOnly.push({ element: local, hubKnown: this.hubKnownIds.has(local.id) });
    }
    const { preserve, discard } = this.resolveLocalOnlyDecision(phase, snapshot, localOnly);
    for (const entry of localOnly) {
      const id = entry.element.id;
      if (preserve.has(id)) continue;
      // A peer's snapshot holds only its own board, so lacking an element is no deletion.
      if (phase === 'reconcile' && !fromHub && !discard.has(id)) {
        preserve.add(id);
        continue;
      }
      if (phase === 'reconcile' || discard.has(id)) {
        // deleted-while-away (reconcile default) or host-discarded — no re-broadcast
        this.store.remove(id, { origin: REMOTE_ORIGIN });
      }
    }
    for (const el of snapshot) {
      // A local clear supersedes the complete in-flight snapshot.
      if (this.clearedBeforeSnapshot) continue;
      const local = this.store.getById(el.id);
      // A touched local edit is already sent, so it keeps the live tie-break; otherwise ties go to the room.
      const touched = this.touchedDuringResync.has(el.id);
      if (!touched && local && local.version > el.version) {
        newer.push(el.id);
        continue;
      }
      const tombstone = local ? undefined : this.tombstones.get(el.id);
      const localDelete =
        tombstone && isNewerVersion(tombstone, roomTombstones.get(el.id)) ? tombstone : undefined;
      // Only this client's own deletes are replayed; a hub or peer tombstone the room lacks yields.
      if (
        localDelete?.editor === this.clientId &&
        (touched ? isNewerVersion(localDelete, el) : localDelete.version > el.version)
      ) {
        unseenRemoves.push(localDelete);
        continue;
      }
      this.applyOp(
        { kind: 'upsert', element: el },
        !touched && (local !== undefined || localDelete !== undefined),
      );
    }
    return { pushed: [...preserve, ...newer], unseenRemoves };
  }

  private resolveLocalOnlyDecision(
    phase: AuthoritativeSnapshotPhase,
    snapshot: readonly CanvasElement[],
    localOnly: readonly LocalOnlyElement[],
  ): { preserve: Set<string>; discard: Set<string> } {
    const preserve = new Set<string>();
    const discard = new Set<string>();
    if (!this.resolveLocalOnly) return { preserve, discard };
    let resolution: LocalOnlyResolution | undefined;
    try {
      resolution = this.resolveLocalOnly({ phase, snapshot, localOnly });
    } catch {
      return { preserve, discard }; // host hook failure → phase defaults; the resync still finalizes
    }
    if (!resolution) return { preserve, discard };
    const localIds = new Set(localOnly.map((entry) => entry.element.id));
    for (const id of resolution.discard ?? []) {
      if (localIds.has(id)) discard.add(id);
    }
    for (const id of resolution.preserve ?? []) {
      if (!localIds.has(id)) continue;
      preserve.add(id); // preserve wins over discard for the same id
      discard.delete(id);
    }
    return { preserve, discard };
  }
}

function layerOpRecord(op: Extract<SyncOp, { kind: 'layer-upsert' | 'layer-remove' }>): LayerRecord;
function layerOpRecord(op: SyncOp): LayerRecord | undefined;
function layerOpRecord(op: SyncOp): LayerRecord | undefined {
  if (op.kind === 'layer-upsert') {
    return { id: op.layer.id, version: op.version, editor: op.editor, definition: op.layer };
  }
  if (op.kind === 'layer-remove') return { id: op.id, version: op.version, editor: op.editor };
  return undefined;
}

const UNLIMITED: ElementLimits = {
  maxIdLength: Infinity,
  maxShortStringLength: Infinity,
  maxTextLength: Infinity,
  maxSrcLength: Infinity,
  maxStrokePoints: Infinity,
};

/** Names the first element limit `op` breaks by enforcing one limit at a time. */
function violatedLimit(op: BatchOp): string {
  if (op.kind === 'remove') return 'maxIdLength';
  const element = op.element;
  const breaks = (name: keyof ElementLimits): boolean =>
    !elementWithinLimits(element, { ...UNLIMITED, [name]: SYNC_LIMITS[name] });
  return ELEMENT_LIMIT_NAMES.find(breaks) ?? 'maxIdLength';
}

/**
 * A wire element is the peer's WHOLE element. `store.update` merges, and
 * JSON drops `undefined`, so a field the peer cleared (ungroup, unbind, clear
 * label) would otherwise survive forever on this side. Explicitly clear every
 * key the local copy has that the wire copy lacks.
 */
function replacementPatch(existing: CanvasElement, wire: CanvasElement): Partial<CanvasElement> {
  const patch: Record<string, unknown> = { ...wire };
  for (const key of Object.keys(existing)) {
    if (!(key in wire)) patch[key] = undefined;
  }
  return patch as Partial<CanvasElement>;
}
