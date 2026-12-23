import type { CanvasElement, ElementRegistry, ElementStore, Layer } from '@fieldnotes/core';
import { SyncClient, type ResolveLocalOnly, type RemoteLayerUpdate } from './sync-client';
import type { SyncTransport } from './sync-transport';
import { WebSocketTransport } from './websocket-transport';
import { parseEnvelope, isValidLayerDefinition } from './protocol';
import { LayerLedger } from './layer-ledger';
import type { ClientSyncPlugin, ClientSyncPluginContext } from './sync-plugin';
import { supportsLegacyHierarchy } from './capabilities';

/**
 * Connection health as observed by the managed lifecycle:
 *
 * - `connecting` — resolving credentials, opening a transport, or waiting for
 *   the authoritative snapshot after a socket (re)open.
 * - `live` — an authoritative snapshot addressed to this client has arrived on
 *   the current connection.
 * - `offline` — the connection dropped or credentials could not be resolved;
 *   a reconnect or retry is pending.
 * - `denied` — consecutive authentication failures reached the configured
 *   bound; the manager stays down until it is recreated.
 * - `unsupported` — the relay closed with 4406 or did not advertise legacy
 *   protocol 3 with `elementHierarchy: 1`; the manager stays down until it is recreated.
 */
export type ManagedSyncStatus = 'connecting' | 'live' | 'offline' | 'denied' | 'unsupported';

/**
 * Transport contract the managed lifecycle requires. `WebSocketTransport`
 * satisfies it. A custom factory must produce a transport that reconnects
 * transient closes internally and permanently terminates on any close code
 * for which `isTerminalClose` returns true, otherwise the transport and the
 * manager would compete over the same failure.
 */
export interface ManagedSyncTransport extends SyncTransport {
  onReconnect(handler: () => void): () => void;
  onClose(handler: (code: number, reason: string) => void): () => void;
}

export interface ManagedSyncConnectionOptions {
  store: ElementStore;
  /** Registry used to translate runtime extension envelopes to the v3 wire format. */
  elementRegistry?: ElementRegistry;
  /**
   * Stable client identity. It must not change across reconnects and, for
   * authenticated relays, must equal the server-authenticated user id so
   * ownership authorization and reconnect echo-suppression keep working. When
   * Plugins may impose additional identity constraints.
   */
  clientId: string;
  /**
   * Resolves the connection endpoint. Called once per connect cycle, so an
   * expired token is refreshed by returning a fresh result. Return a plain URL
   * (credentials in the query, the legacy form) or `{ url, protocols }` to
   * offer subprotocols — `bearerSubprotocols(token)` keeps the token out of
   * the URL. Return `null` (or throw) to signal a mint failure; the manager
   * retries with exponential backoff.
   */
  resolveUrl: () =>
    string | ManagedSyncEndpoint | null | Promise<string | ManagedSyncEndpoint | null>;
  resolveAudience?: (element: CanvasElement) => string | undefined;
  /**
   * Authoritative bootstrap/reconcile hook, forwarded to the manager's one
   * `SyncClient`. The client outlives credential rebuilds, so the first
   * snapshot after a rebuild is a reconcile, and edits made during the gap are
   * sent on admission instead of appearing in `localOnly`.
   */
  resolveLocalOnly?: ResolveLocalOnly;
  /**
   * Enables versioned layer-definition sync. The manager owns one
   * `LayerLedger` for its whole lifetime, so version counters and tombstones
   * survive credential rebuilds and locally-newer records are re-pushed after
   * each reconnect snapshot.
   */
  layers?: {
    applyLayer: (update: RemoteLayerUpdate) => void;
  };
  plugins?: readonly ClientSyncPlugin[];
  onStatus?: (status: ManagedSyncStatus) => void;
  /**
   * Optional observer for raw transport frames. It is subscribed before the
   * internal `SyncClient` on every transport, so it sees each frame before
   * the client applies it to the store. It must not throw.
   */
  onTransportMessage?: (raw: string) => void;
  /**
   * Close codes the transport will NOT reconnect from itself; the manager
   * rebuilds the transport with freshly resolved credentials.
   * Default: application close codes 4000-4999, matching
   * `WebSocketTransport`'s default `shouldReconnect`.
   */
  isTerminalClose?: (code: number) => boolean;
  /**
   * Terminal close codes that count toward the consecutive-authentication
   * failure bound. Default: `4401`.
   */
  isAuthClose?: (code: number) => boolean;
  /** Consecutive auth closes before settling on `denied`. Default: 4. */
  maxAuthFailures?: number;
  /** First retry delay for failed connect cycles. Default: 1000ms. */
  retryInitialDelayMs?: number;
  /** Retry delay cap. Default: 15000ms. */
  retryMaxDelayMs?: number;
  /** DI seam for tests; defaults to `(url, protocols) => new WebSocketTransport(url, { protocols })`. */
  transportFactory?: (url: string, protocols?: readonly string[]) => ManagedSyncTransport;
}

/** A resolved connection target: the relay URL plus optional subprotocols to offer. */
export interface ManagedSyncEndpoint {
  url: string;
  protocols?: readonly string[];
}

export interface ManagedSyncConnection {
  /**
   * Cancels timers, listeners, the client, and the transport, and invalidates
   * any in-flight `resolveUrl` result. A stopped connection never reconnects.
   */
  stop(): void;
  getStatus(): ManagedSyncStatus;
  /** The hub's `unsupported` reply reason; undefined unless the hub sent one before closing. */
  getUnsupportedReason(): string | undefined;
  /**
   * Sends ephemeral presence data to the room. Presence is fire-and-forget:
   * while the connection is not `live` the data is DROPPED, never queued —
   * stale presence (a laser trail, a cursor) must not replay after a
   * reconnect. Presence never enters the durable operation queue.
   */
  sendPresence(data: unknown): void;
  /**
   * Observes room presence frames. `from` is the relay's server-owned sender
   * id for the originating connection — an opaque per-sender key, not the
   * remote clientId. Handlers survive credential rebuilds. Returns unsubscribe.
   */
  onPresence(handler: (from: string, data: unknown) => void): () => void;
  /**
   * Observes presence departures (a sender's connection closed). Same `from`
   * key and rebuild semantics as `onPresence`. Returns unsubscribe.
   */
  onPresenceLeave(handler: (from: string) => void): () => void;
  /**
   * Publishes a local layer definition edit. Between rebuilds the client
   * holds it until the hub admits it again; before the first connection the
   * edit is recorded in the manager's ledger and delivered by the re-push that
   * follows the first authoritative snapshot. Throws when the `layers` option
   * was not configured.
   */
  publishLayerUpsert(definition: Layer): void;
  /** Publishes a local layer removal; same offline semantics as upsert. */
  publishLayerRemove(id: string): void;
}

const BACKOFF_EXPONENT_CAP = 10;

/**
 * Owns the resolve-URL → transport → `SyncClient` lifecycle around an
 * authenticated relay.
 *
 * There is exactly one retry owner per failure class: the transport reconnects
 * transient closes with its own backoff and frozen URL, while the manager
 * handles everything the transport cannot survive — credential minting
 * failures and terminal closes — by replacing the transport under one
 * long-lived `SyncClient` with a freshly resolved URL. The manager never
 * schedules a retry for a close the transport will reconnect itself.
 */
export function createManagedSyncConnection(
  options: ManagedSyncConnectionOptions,
): ManagedSyncConnection {
  for (const plugin of options.plugins ?? []) plugin.validateClientId?.(options.clientId);
  const {
    store,
    clientId,
    resolveUrl,
    resolveAudience,
    resolveLocalOnly,
    onStatus,
    onTransportMessage,
  } = options;
  const isTerminalClose =
    options.isTerminalClose ?? ((code: number) => code >= 4000 && code <= 4999);
  const isAuthClose = options.isAuthClose ?? ((code: number) => code === 4401);
  const maxAuthFailures = options.maxAuthFailures ?? 4;
  const retryInitialDelayMs = options.retryInitialDelayMs ?? 1000;
  const retryMaxDelayMs = options.retryMaxDelayMs ?? 15_000;
  const transportFactory =
    options.transportFactory ??
    ((url: string, protocols?: readonly string[]) =>
      new WebSocketTransport(url, protocols ? { protocols } : {}));

  let stopped = false;
  let denied = false;
  const layerLedger = options.layers ? new LayerLedger() : null;
  const presenceHandlers = new Set<(from: string, data: unknown) => void>();
  const presenceLeaveHandlers = new Set<(from: string) => void>();
  const facade = createTransportFacade();
  const plugins = (options.plugins ?? []).map(createPluginDelegate);
  // Incremented on stop() and each connect cycle so late async results
  // (resolveUrl, stale transport events) from an older cycle are discarded.
  let generation = 0;
  let attempt = 0; // consecutive failed connect cycles, reset by an authoritative snapshot
  let authFailures = 0; // consecutive auth closes, reset by an authoritative snapshot
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  // Created at the first successful connect and kept across rebuilds, so gap edits stay queued.
  let client: SyncClient | null = null;
  let subscriptions: (() => void)[] = [];
  let currentStatus: ManagedSyncStatus | null = null;
  let unsupportedReason: string | undefined;
  let hubAdmitted = false;

  const setStatus = (next: ManagedSyncStatus): void => {
    if (next === currentStatus) return;
    currentStatus = next;
    onStatus?.(next);
  };

  const detachTransport = (): void => {
    const active = subscriptions;
    subscriptions = [];
    for (const unsubscribe of active) unsubscribe();
    for (const plugin of [...plugins].reverse()) plugin.detach();
    facade.detach();
  };

  const teardownConnection = (): void => {
    client?.stop();
    client = null;
    detachTransport();
  };

  const settleUnsupported = (reason?: string): void => {
    unsupportedReason = reason;
    teardownConnection();
    setStatus('unsupported');
  };

  const scheduleRetry = (): void => {
    if (stopped || denied) return;
    setStatus('offline');
    const delay = Math.min(
      retryMaxDelayMs,
      retryInitialDelayMs * 2 ** Math.min(attempt, BACKOFF_EXPONENT_CAP),
    );
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      beginCycle();
    }, delay);
  };

  const handleFrame = (cycleGeneration: number, raw: string): void => {
    if (stopped || cycleGeneration !== generation) return;
    const envelope = parseEnvelope(raw);
    if (!envelope || envelope.from === clientId) return;
    if (envelope.op.kind === 'capabilities' && envelope.from === 'hub') {
      if (!supportsLegacyHierarchy(envelope.op.capabilities)) {
        settleUnsupported();
        return;
      }
      hubAdmitted = true;
      return;
    }
    if (envelope.op.kind === 'unsupported' && envelope.from === 'hub') {
      settleUnsupported(envelope.op.reason);
      return;
    }
    if (
      !hubAdmitted ||
      envelope.from !== 'hub' ||
      envelope.op.kind !== 'snapshot' ||
      envelope.op.to !== clientId
    )
      return;
    // Authoritative snapshot addressed to us: auth and transport are proven
    // healthy, so both retry budgets reset.
    attempt = 0;
    authFailures = 0;
    setStatus('live');
  };

  const handleClose = (cycleGeneration: number, code: number): void => {
    if (stopped || cycleGeneration !== generation) return;
    if (code === 4406) {
      settleUnsupported();
      return;
    }
    if (!isTerminalClose(code)) {
      // Transient drop: the transport owns this reconnect. Report offline and
      // wait for onReconnect; scheduling here would create a second retry owner.
      setStatus('offline');
      return;
    }
    // Terminal close: the transport has permanently stopped. Rebuild with
    // freshly resolved credentials, unless auth failures exhaust the bound.
    detachTransport();
    if (isAuthClose(code)) {
      authFailures += 1;
      if (authFailures >= maxAuthFailures) {
        denied = true;
        teardownConnection();
        setStatus('denied');
        return;
      }
    }
    scheduleRetry();
  };

  const connect = async (cycleGeneration: number): Promise<void> => {
    let endpoint: string | ManagedSyncEndpoint | null;
    try {
      endpoint = await resolveUrl();
    } catch {
      endpoint = null;
    }
    // stop() or a newer cycle invalidates this in-flight resolution.
    if (stopped || cycleGeneration !== generation) return;
    if (endpoint === null) {
      scheduleRetry();
      return;
    }
    const activeTransport =
      typeof endpoint === 'string'
        ? transportFactory(endpoint, undefined)
        : transportFactory(endpoint.url, endpoint.protocols);
    if (onTransportMessage) {
      subscriptions.push(activeTransport.onMessage(onTransportMessage));
    }
    subscriptions.push(activeTransport.onMessage((raw) => handleFrame(cycleGeneration, raw)));
    subscriptions.push(
      activeTransport.onReconnect(() => {
        if (stopped || cycleGeneration !== generation) return;
        // Socket reopened; the SyncClient re-requests a snapshot, and `live`
        // is emitted when that authoritative snapshot arrives.
        hubAdmitted = false;
        setStatus('connecting');
      }),
    );
    subscriptions.push(activeTransport.onClose((code) => handleClose(cycleGeneration, code)));
    if (client) for (const plugin of plugins) plugin.attach();
    // Subscribed last so host observers and the snapshot watcher above see
    // every frame before the client applies it to the store.
    facade.attach(activeTransport);
    if (client) return;
    client = new SyncClient({
      store,
      transport: facade,
      clientId,
      resolveAudience,
      resolveLocalOnly,
      elementRegistry: options.elementRegistry,
      firstSnapshot: 'merge',
      ...(options.layers && layerLedger
        ? { layers: { applyLayer: options.layers.applyLayer, ledger: layerLedger } }
        : {}),
      plugins: plugins.map((entry) => entry.plugin),
    });
    client.onPresence((from, data) => {
      for (const handler of presenceHandlers) handler(from, data);
    });
    client.onPresenceLeave((from) => {
      for (const handler of presenceLeaveHandlers) handler(from);
    });
    client.start();
  };

  const beginCycle = (): void => {
    if (stopped || denied) return;
    const cycleGeneration = ++generation;
    hubAdmitted = false;
    setStatus('connecting');
    void connect(cycleGeneration);
  };

  beginCycle();

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      generation += 1; // invalidate any in-flight resolveUrl result
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      teardownConnection();
      for (const plugin of options.plugins ?? []) plugin.dispose?.();
    },
    getStatus(): ManagedSyncStatus {
      return currentStatus ?? 'connecting';
    },
    getUnsupportedReason(): string | undefined {
      return unsupportedReason;
    },
    sendPresence(data: unknown): void {
      // Gate on `live`, not merely on having a client: the transport buffers
      // durable sends while (re)connecting, and stale presence must never
      // replay from that buffer.
      if (currentStatus === 'live' && client) client.sendPresence(data);
    },
    onPresence(handler: (from: string, data: unknown) => void): () => void {
      presenceHandlers.add(handler);
      return () => presenceHandlers.delete(handler);
    },
    onPresenceLeave(handler: (from: string) => void): () => void {
      presenceLeaveHandlers.add(handler);
      return () => presenceLeaveHandlers.delete(handler);
    },
    publishLayerUpsert(definition: Layer): void {
      if (!layerLedger) {
        throw new Error('layer sync is not enabled for this connection (pass the `layers` option)');
      }
      if (client) {
        client.publishLayerUpsert(definition);
        return;
      }
      if (!isValidLayerDefinition(definition)) {
        throw new Error('publishLayerUpsert requires a valid layer definition');
      }
      // No active client: record in the shared ledger; the re-push after the
      // next authoritative snapshot broadcasts it.
      layerLedger.recordUpsert({ ...definition }, clientId);
    },
    publishLayerRemove(id: string): void {
      if (!layerLedger) {
        throw new Error('layer sync is not enabled for this connection (pass the `layers` option)');
      }
      if (client) {
        client.publishLayerRemove(id);
        return;
      }
      layerLedger.recordRemove(id, clientId);
    },
  };
}

interface TransportFacade extends SyncTransport {
  onReconnect(handler: () => void): () => void;
  onClose(handler: () => void): () => void;
  attach(inner: ManagedSyncTransport): void;
  detach(): void;
}

/** Stands in for the current transport so one `SyncClient` survives rebuilds. */
function createTransportFacade(): TransportFacade {
  const messageHandlers = new Set<(message: string) => void>();
  const reconnectHandlers = new Set<() => void>();
  const closeHandlers = new Set<() => void>();
  let inner: ManagedSyncTransport | null = null;
  let attachedBefore = false;
  let subscriptions: (() => void)[] = [];
  const subscribe = <T>(handlers: Set<T>, handler: T): (() => void) => {
    handlers.add(handler);
    return () => handlers.delete(handler);
  };
  return {
    send(message) {
      inner?.send(message);
    },
    onMessage: (handler) => subscribe(messageHandlers, handler),
    onReconnect: (handler) => subscribe(reconnectHandlers, handler),
    onClose: (handler) => subscribe(closeHandlers, handler),
    close() {
      inner?.close();
    },
    attach(next) {
      inner = next;
      // A late event from a detached transport must not reach the client.
      subscriptions = [
        next.onMessage((message) => {
          if (inner === next) for (const handler of [...messageHandlers]) handler(message);
        }),
        next.onClose(() => {
          if (inner === next) for (const handler of [...closeHandlers]) handler();
        }),
        next.onReconnect(() => {
          if (inner === next) for (const handler of [...reconnectHandlers]) handler();
        }),
      ];
      if (attachedBefore) for (const handler of [...reconnectHandlers]) handler();
      attachedBefore = true;
    },
    detach() {
      const current = inner;
      if (!current) return;
      inner = null;
      for (const unsubscribe of subscriptions) unsubscribe();
      subscriptions = [];
      current.close();
      for (const handler of [...closeHandlers]) handler();
    },
  };
}

interface PluginDelegate {
  readonly plugin: ClientSyncPlugin;
  attach(): void;
  detach(): void;
}

/** Lets the manager stop and restart a plugin around a rebuild without restarting the client. */
function createPluginDelegate(original: ClientSyncPlugin): PluginDelegate {
  let context: ClientSyncPluginContext | null = null;
  let running = false;
  let cleanup: (() => void) | undefined;
  const start = (next: ClientSyncPluginContext): (() => void) => {
    context = next;
    running = true;
    cleanup = original.start?.(next);
    return detach;
  };
  const detach = (): void => {
    if (!running) return;
    running = false;
    const done = cleanup;
    cleanup = undefined;
    done?.();
  };
  const plugin: ClientSyncPlugin = {
    name: original.name,
    ...(original.ownedLegacyKinds && { ownedLegacyKinds: original.ownedLegacyKinds }),
    ...(original.snapshotVersion !== undefined && { snapshotVersion: original.snapshotVersion }),
    ...(original.validateClientId && {
      validateClientId: original.validateClientId.bind(original),
    }),
    ...(original.start && { start }),
    ...(original.onReconnect && { onReconnect: original.onReconnect.bind(original) }),
    ...(original.createSnapshot && { createSnapshot: original.createSnapshot.bind(original) }),
    ...(original.handleOp && { handleOp: original.handleOp.bind(original) }),
    ...(original.applySnapshot && { applySnapshot: original.applySnapshot.bind(original) }),
    ...(original.validateSnapshot && {
      validateSnapshot: original.validateSnapshot.bind(original),
    }),
    ...(original.migrateSnapshot && { migrateSnapshot: original.migrateSnapshot.bind(original) }),
    ...(original.registerExtensionKinds && {
      registerExtensionKinds: original.registerExtensionKinds.bind(original),
    }),
    ...(original.dispose && { dispose: original.dispose.bind(original) }),
  };
  return {
    plugin,
    attach() {
      if (context && !running) start(context);
    },
    detach,
  };
}
