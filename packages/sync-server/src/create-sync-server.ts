import { WebSocketServer, type RawData, type VerifyClientCallbackAsync } from 'ws';
import { createServer, STATUS_CODES, type IncomingMessage, type Server } from 'http';
import { SyncHub, type Connection } from './sync-hub';
import type { HubBackend } from './hub-backend';
import { MemoryHubBackend } from './memory-hub-backend';
import type { HubFanout } from './hub-fanout';
import {
  parseRequestUrl,
  readBearerToken,
  type Authenticate,
  type AuthResult,
} from './authenticate';
import type {
  AllowImageSrc,
  Authorize,
  AuthorizeLayer,
  CanRead,
  CanReadLayer,
  CanReadOwnerId,
  ResolveAudience,
  ResolvePresenceAudience,
} from './authorize';
import type { ServerSyncPlugin } from './sync-plugin';
import { startHeartbeat } from './heartbeat';
import { BEARER_SUBPROTOCOL_PREFIX, SYNC_WS_SUBPROTOCOL } from '@fieldnotes/sync';
import {
  DEFAULT_BYTES_PER_SECOND,
  DEFAULT_BYTE_BURST,
  DEFAULT_MAX_BUFFERED_BYTES,
  DEFAULT_MAX_CONNECTIONS_PER_IP,
  DEFAULT_MAX_CONNECTIONS_PER_ROOM,
  DEFAULT_MAX_JSON_DEPTH,
  DEFAULT_MAX_LAYERS_PER_ROOM,
  DEFAULT_MAX_MESSAGE_BYTES,
  DEFAULT_MAX_PENDING_AUTH_BYTES,
  DEFAULT_MAX_PENDING_AUTH_MESSAGES,
  DEFAULT_MESSAGE_BURST,
  DEFAULT_MESSAGES_PER_SECOND,
  DEFAULT_OP_BURST,
  DEFAULT_OPS_PER_SECOND,
  DEFAULT_PRESENCE_THROTTLE_MS,
  MessageRateLimiter,
  requirePositiveIntegerOrInfinity,
} from './resource-limits';
import { DEFAULT_SHUTDOWN_GRACE_MS, drainWebSocketServer } from './shutdown';
import { isValidRoomName } from './room-name';
import { snapshotAuthContext, validateExpiresAt } from './auth-context';
import type { FramePolicy } from './frame-policy';
import {
  FrameBudget,
  MAX_AUTHORITY_FACTORY_BYTES,
  MAX_AUTHORITY_FACTORY_FRAMES,
  MAX_CONNECTION_BYTES,
  MAX_CONNECTION_FRAMES,
  MAX_ROOM_BYTES,
  MAX_ROOM_FRAMES,
} from './bounded-frame-queue';
import { FrameTransport } from './frame-transport';
import { registerAuthorityConnection } from './authority-connection';
import type { AuthorityOptions } from './authority-types';
import { createEmitter, type SyncServerEvent, type SyncServerStats } from './server-events';

const MAX_TIMEOUT_MS = 2_147_483_647;

export interface CreateSyncServerOptions {
  authority?: AuthorityOptions;
  port?: number;
  server?: Server;
  backend?: HubBackend;
  /**
   * Tombstone retention of the default `MemoryHubBackend`; a custom backend takes its own.
   * `Infinity` keeps removals forever and advertises no retention to clients.
   */
  tombstoneRetentionMs?: number;
  fanout?: HubFanout;
  instanceId?: string;
  authenticate?: Authenticate;
  /** Admits unauthenticated sockets; required when `authenticate` is not set. */
  allowAnonymous?: boolean;
  /** Browser origins allowed to upgrade; others get HTTP 403. Requests without `Origin` pass. */
  allowedOrigins?: readonly string[] | ((origin: string, req: IncomingMessage) => boolean);
  /** Opts admitted sockets into bounded frame transport and optional per-frame authorization. */
  framePolicy?: FramePolicy;
  authorize?: Authorize;
  authorizeLayer?: AuthorizeLayer;
  plugins?: readonly ServerSyncPlugin[];
  canRead?: CanRead;
  canReadLayer?: CanReadLayer;
  canReadOwnerId?: CanReadOwnerId;
  resolveAudience?: ResolveAudience;
  resolvePresenceAudience?: ResolvePresenceAudience;
  allowImageSrc?: AllowImageSrc;
  heartbeatIntervalMs?: number;
  maxMessageBytes?: number;
  maxJsonDepth?: number;
  maxPendingAuthMessages?: number;
  maxPendingAuthBytes?: number;
  messagesPerSecond?: number;
  messageBurst?: number;
  /** Sustained inbound bytes per second per connection (token bucket). */
  bytesPerSecond?: number;
  /** Inbound byte spike allowance per connection; a frame larger than this is never admitted. */
  byteBurst?: number;
  /** Sustained element and layer ops per second per connection, each op of a batch counted; over budget closes 4408. */
  opsPerSecond?: number;
  /** Element op spike allowance per connection. */
  opBurst?: number;
  /** Sustained snapshot requests and clears per second per connection; over budget closes 4408. */
  snapshotsPerSecond?: number;
  /** Snapshot request and clear spike allowance per connection. */
  snapshotBurst?: number;
  presenceThrottleMs?: number;
  maxPresenceLanes?: number;
  maxPresenceBytes?: number;
  /** Opt-in: drops a room's in-process memory after it has had no local connection for this long. */
  roomIdleTimeoutMs?: number;
  /** Concurrent sockets per client address; `Infinity` disables the cap. */
  maxConnectionsPerIp?: number;
  /** Concurrent sockets per room, pending-auth sockets included; `Infinity` disables the cap. */
  maxConnectionsPerRoom?: number;
  /**
   * Resolves the client address the per-IP cap keys on. Defaults to the socket's
   * remote address; behind a trusted proxy read the forwarded header here.
   * Returning `undefined` or `''` exempts the connection from the per-IP cap.
   */
  clientAddress?: (req: IncomingMessage) => string | undefined;
  /**
   * Outbound backlog in bytes past which a connection is closed (1013) before its next send;
   * default 16 MiB, `Infinity` disables. Applies to rooms without a frame policy.
   */
  maxBufferedBytes?: number;
  /**
   * Live elements a room may hold; a create past it is refused to its sender. Default `Infinity`
   * (off). Approximate across server instances: two can both accept the last create.
   */
  maxElementsPerRoom?: number;
  /**
   * Layer records a room may hold, counting removed layers until their removal expires; a new
   * layer past it is refused to its sender. Default 1000. Approximate across server instances,
   * like `maxElementsPerRoom`.
   */
  maxLayersPerRoom?: number;
  shutdownGraceMs?: number;
  /** `port` mode only: answers `GET <healthPath>` with `stats()` as JSON, 503 while shutting down. */
  healthPath?: string;
  /** Receives operational events; a throwing hook never affects the relay. */
  onEvent?: (event: SyncServerEvent) => void;
}

class ConcurrencyCounter {
  private readonly counts = new Map<string, number>();

  constructor(private readonly limit: number) {}

  /** Reserves a slot for `key`; returns a release function, or null when the cap is reached. */
  acquire(key: string): (() => void) | null {
    const current = this.counts.get(key) ?? 0;
    if (current >= this.limit) return null;
    this.counts.set(key, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.counts.get(key) ?? 1) - 1;
      if (remaining <= 0) this.counts.delete(key);
      else this.counts.set(key, remaining);
    };
  }
}

function rawDataByteLength(data: RawData): number {
  if (Array.isArray(data)) return data.reduce((total, chunk) => total + chunk.byteLength, 0);
  return data.byteLength;
}

function requirePositiveFinite(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
  return value;
}

export function createSyncServer(options: CreateSyncServerOptions = {}): {
  hub: SyncHub;
  wss: WebSocketServer;
  close: () => Promise<void>;
  stats: () => SyncServerStats;
} {
  if (options.authority) {
    if (!options.framePolicy || !options.authenticate)
      throw new Error('createSyncServer: authority requires framePolicy and authenticate');
  }
  if (options.backend && options.tombstoneRetentionMs !== undefined) {
    throw new Error('createSyncServer: tombstoneRetentionMs applies only to the default backend');
  }
  const framePolicy = options.framePolicy;
  if (framePolicy !== undefined) {
    if (
      framePolicy === null ||
      typeof framePolicy !== 'object' ||
      (Object.getPrototypeOf(framePolicy) !== Object.prototype &&
        Object.getPrototypeOf(framePolicy) !== null) ||
      (framePolicy.authorize !== undefined && typeof framePolicy.authorize !== 'function')
    ) {
      throw new TypeError('framePolicy must be a plain object with an optional authorize function');
    }
  }
  const shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  if (!Number.isFinite(shutdownGraceMs) || shutdownGraceMs < 0) {
    throw new RangeError('shutdownGraceMs must be a non-negative finite number');
  }
  const messagesPerSecond = requirePositiveFinite(
    'messagesPerSecond',
    options.messagesPerSecond ?? DEFAULT_MESSAGES_PER_SECOND,
  );
  const messageBurst = requirePositiveFinite(
    'messageBurst',
    options.messageBurst ?? DEFAULT_MESSAGE_BURST,
  );
  const bytesPerSecond = requirePositiveFinite(
    'bytesPerSecond',
    options.bytesPerSecond ?? DEFAULT_BYTES_PER_SECOND,
  );
  const byteBurst = requirePositiveFinite('byteBurst', options.byteBurst ?? DEFAULT_BYTE_BURST);
  const opsPerSecond = requirePositiveFinite(
    'opsPerSecond',
    options.opsPerSecond ?? DEFAULT_OPS_PER_SECOND,
  );
  const opBurst = requirePositiveFinite('opBurst', options.opBurst ?? DEFAULT_OP_BURST);
  const maxConnectionsPerIp = requirePositiveIntegerOrInfinity(
    'maxConnectionsPerIp',
    options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP,
  );
  const maxConnectionsPerRoom = requirePositiveIntegerOrInfinity(
    'maxConnectionsPerRoom',
    options.maxConnectionsPerRoom ?? DEFAULT_MAX_CONNECTIONS_PER_ROOM,
  );
  const maxBufferedBytes = requirePositiveIntegerOrInfinity(
    'maxBufferedBytes',
    options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES,
  );
  const maxElementsPerRoom = requirePositiveIntegerOrInfinity(
    'maxElementsPerRoom',
    options.maxElementsPerRoom ?? Infinity,
  );
  const maxLayersPerRoom = requirePositiveIntegerOrInfinity(
    'maxLayersPerRoom',
    options.maxLayersPerRoom ?? DEFAULT_MAX_LAYERS_PER_ROOM,
  );
  if (options.authorize && !options.authenticate) {
    // Ownership authorization needs a stable userId; the anonymous default is
    // the per-socket connId, which changes on every reconnect.
    throw new Error('createSyncServer: `authorize` requires an `authenticate` hook');
  }
  if (options.authenticate && options.allowAnonymous) {
    throw new Error('createSyncServer: `allowAnonymous` cannot be combined with `authenticate`');
  }
  if (!options.authenticate && options.allowAnonymous !== true) {
    throw new Error(
      'createSyncServer: pass `authenticate`, or `allowAnonymous: true` to let anyone join any room',
    );
  }
  const { healthPath } = options;
  if (healthPath !== undefined && !healthPath.startsWith('/')) {
    throw new TypeError('healthPath must start with /');
  }
  if (healthPath !== undefined && options.server) {
    throw new Error(
      'createSyncServer: `healthPath` needs `port`; with `server`, answer health from `stats()` in your own handler',
    );
  }
  const maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
  const hub = new SyncHub({
    authority: options.authority,
    backend:
      options.backend ??
      new MemoryHubBackend({ tombstoneRetentionMs: options.tombstoneRetentionMs }),
    fanout: options.fanout,
    instanceId: options.instanceId,
    authorize: options.authorize,
    authorizeLayer: options.authorizeLayer,
    plugins: options.plugins,
    canRead: options.canRead,
    canReadLayer: options.canReadLayer,
    canReadOwnerId: options.canReadOwnerId,
    resolveAudience: options.resolveAudience,
    resolvePresenceAudience: options.resolvePresenceAudience,
    allowImageSrc: options.allowImageSrc,
    maxMessageBytes,
    maxJsonDepth: options.maxJsonDepth ?? DEFAULT_MAX_JSON_DEPTH,
    presenceThrottleMs: options.presenceThrottleMs ?? DEFAULT_PRESENCE_THROTTLE_MS,
    maxPresenceLanes: options.maxPresenceLanes,
    maxPresenceBytes: options.maxPresenceBytes,
    opsPerSecond,
    opBurst,
    snapshotsPerSecond: options.snapshotsPerSecond,
    snapshotBurst: options.snapshotBurst,
    roomIdleTimeoutMs: options.roomIdleTimeoutMs,
    maxElementsPerRoom,
    maxLayersPerRoom,
    onEvent: options.onEvent,
  });
  const emit = createEmitter(options.onEvent);
  // A browser fails the handshake unless one offered subprotocol is selected, so select the
  // sync subprotocol when offered, otherwise the first non-bearer one (ws's default choice).
  // The bearer entry carries the token and is never echoed back.
  const handleProtocols = (protocols: Set<string>): string | false => {
    if (protocols.has(SYNC_WS_SUBPROTOCOL)) return SYNC_WS_SUBPROTOCOL;
    for (const protocol of protocols) {
      if (!protocol.startsWith(BEARER_SUBPROTOCOL_PREFIX)) return protocol;
    }
    return false;
  };
  const { allowedOrigins } = options;
  // Two-argument form: ws answers a one-argument refusal with 401, not 403.
  const verifyClient: VerifyClientCallbackAsync | undefined = allowedOrigins
    ? ({ origin, req }, cb) => {
        if (!origin) return cb(true);
        let ok = false;
        try {
          ok =
            typeof allowedOrigins === 'function'
              ? allowedOrigins(origin, req)
              : allowedOrigins.includes(origin);
        } catch {
          // a throw would escape ws; refuse instead
        }
        if (ok) return cb(true);
        // The room is an unvalidated query string here, so the event omits it.
        emit({ type: 'rejected', stage: 'origin', code: 403 });
        cb(false, 403);
      }
    : undefined;
  // ws closes only a server it created; this one stays open through the drain so health can answer 503.
  const healthServer =
    healthPath === undefined
      ? undefined
      : createServer((req, res) => {
          const url = parseRequestUrl(req);
          if (!url) {
            res.writeHead(400);
            res.end();
            return;
          }
          if (url.pathname !== healthPath) {
            const body = STATUS_CODES[426] ?? '';
            res.writeHead(426, { 'content-length': body.length, 'content-type': 'text/plain' });
            res.end(body);
            return;
          }
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' });
            res.end();
            return;
          }
          const current = stats();
          res.writeHead(current.shuttingDown ? 503 : 200, {
            'content-type': 'application/json',
            'cache-control': 'no-store',
          });
          res.end(JSON.stringify(current));
        }).listen(options.port ?? 0);
  const server = options.server ?? healthServer;
  const wss = server
    ? new WebSocketServer({
        server,
        maxPayload: maxMessageBytes,
        handleProtocols,
        verifyClient,
      })
    : new WebSocketServer({
        port: options.port ?? 0,
        maxPayload: maxMessageBytes,
        handleProtocols,
        verifyClient,
      });
  const heartbeat = startHeartbeat(wss, options.heartbeatIntervalMs ?? 30000);
  let shuttingDown = false;
  let closePromise: Promise<void> | undefined;
  let counter = 0;
  const perIp = new ConcurrencyCounter(maxConnectionsPerIp);
  const perRoom = new ConcurrencyCounter(maxConnectionsPerRoom);
  const frameBudget = framePolicy
    ? new FrameBudget(
        MAX_CONNECTION_FRAMES,
        MAX_CONNECTION_BYTES,
        MAX_ROOM_FRAMES,
        MAX_ROOM_BYTES,
        options.authority ? MAX_AUTHORITY_FACTORY_FRAMES : Infinity,
        options.authority ? MAX_AUTHORITY_FACTORY_BYTES : Infinity,
      )
    : undefined;
  const guardedDisposers = new Set<() => void>();
  const socketPhases = new Set<() => 'pending' | 'admitted' | 'other'>();
  const clientAddress = options.clientAddress ?? ((req) => req.socket.remoteAddress);
  wss.on('connection', (ws, req) => {
    if (shuttingDown) {
      ws.close(1001, 'server shutting down');
      return;
    }
    heartbeat.track(ws);
    // Protocol/parser failures (including maxPayload) close the peer. Consuming the socket-level
    // error keeps hostile input from becoming an uncaught process error.
    ws.on('error', () => undefined);
    const room = parseRequestUrl(req)?.searchParams.get('room');
    if (!room) {
      emit({ type: 'rejected', stage: 'room', code: 4400 });
      ws.close(4400, 'room required');
      return;
    }
    if (!isValidRoomName(room)) {
      emit({ type: 'rejected', stage: 'room', code: 4400 });
      ws.close(4400, 'invalid room');
      return;
    }
    // Caps are taken before auth: the pending-auth window is exactly what a flood targets.
    let address: string | undefined;
    try {
      address = clientAddress(req);
    } catch {
      // Fail closed: treating a throw as "no address" would skip the per-address cap.
      emit({ type: 'rejected', stage: 'cap', code: 4429, room });
      ws.close(4429, 'too many connections');
      return;
    }
    const releaseIp = address ? perIp.acquire(address) : () => undefined;
    if (!releaseIp) {
      emit({ type: 'rejected', stage: 'cap', code: 4429, room });
      ws.close(4429, 'too many connections');
      return;
    }
    const releaseRoom = perRoom.acquire(room);
    if (!releaseRoom) {
      releaseIp();
      emit({ type: 'rejected', stage: 'cap', code: 4429, room });
      ws.close(4429, 'too many connections');
      return;
    }
    const connId = `c${++counter}-${Math.random().toString(36).slice(2, 8)}`;
    ws.on('error', (err) => {
      if ('code' in err && err.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') {
        emit({ type: 'limit', kind: 'message-size', connectionId: connId, room });
      }
    });

    let state: 'pending' | 'ready' | 'rejected' = 'pending';
    let closed = false;
    let admitted = false;
    let expiresAt: number | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let frameTransport: FrameTransport | undefined;
    let opened: { at: number; userId: string; role: string | undefined } | undefined;
    const phase = (): 'pending' | 'admitted' | 'other' => {
      if (state === 'pending') return 'pending';
      return admitted ? 'admitted' : 'other';
    };
    socketPhases.add(phase);
    const lifetime = new AbortController();
    const queue: string[] = [];
    let queuedBytes = 0;
    const maxPendingAuthMessages =
      options.maxPendingAuthMessages ?? DEFAULT_MAX_PENDING_AUTH_MESSAGES;
    const maxPendingAuthBytes = options.maxPendingAuthBytes ?? DEFAULT_MAX_PENDING_AUTH_BYTES;
    const limiter = new MessageRateLimiter(messagesPerSecond, messageBurst);
    const byteLimiter = new MessageRateLimiter(bytesPerSecond, byteBurst);

    const expire = () => {
      if (closed || state === 'rejected') return;
      lifetime.abort();
      state = 'rejected';
      queue.length = 0;
      queuedBytes = 0;
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = undefined;
      frameTransport?.dispose();
      if (admitted) {
        hub.removeConnection(connId);
        admitted = false;
      }
      emit({ type: 'rejected', stage: 'expired', code: 4401, room });
      ws.close(4401, 'unauthorized');
    };
    const disposeGuarded = () => {
      lifetime.abort();
      state = 'rejected';
      queue.length = 0;
      queuedBytes = 0;
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = undefined;
      frameTransport?.dispose();
      if (admitted) {
        hub.removeConnection(connId);
        admitted = false;
      }
    };
    const rejectGuarded = (code: 4401 | 4403 | 4406 | 4408 | 1013) => {
      if (closed || state === 'rejected') return;
      if (code !== 4401 && expiresAt !== undefined && Date.now() >= expiresAt) code = 4401;
      disposeGuarded();
      if (code === 4401) emit({ type: 'rejected', stage: 'expired', code: 4401, room });
      ws.close(
        code,
        code === 4401
          ? 'unauthorized'
          : code === 4403
            ? 'forbidden'
            : code === 4406
              ? 'upgrade required'
              : code === 4408
                ? 'rate limit exceeded'
                : 'resync required',
      );
    };
    const isExpired = () => {
      if (expiresAt === undefined || Date.now() < expiresAt) return false;
      expire();
      return true;
    };
    const scheduleExpiry = () => {
      if (expiresAt === undefined || closed || state === 'rejected') return;
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) {
        expire();
        return;
      }
      expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, MAX_TIMEOUT_MS));
    };
    const dispatch = (message: string) => {
      if (closed || state !== 'ready' || isExpired()) return;
      if (frameTransport) {
        frameTransport.receive(message);
        return;
      }
      void hub
        .handleMessage(connId, message)
        .catch((err: unknown) => emit({ type: 'error', where: 'handleMessage', error: err }));
    };
    const send = (m: string) => {
      if (closed || state !== 'ready' || isExpired()) {
        if (framePolicy) throw new Error('frame admission failed');
        return;
      }
      if (frameTransport) {
        frameTransport.send(m);
        return;
      }
      if (ws.bufferedAmount > maxBufferedBytes) {
        emit({
          type: 'backpressure',
          connectionId: connId,
          room,
          bufferedBytes: ws.bufferedAmount,
        });
        disposeGuarded();
        releaseIp();
        releaseRoom();
        ws.close(1013, 'slow consumer');
        // A paused reader never reads the close frame; ws would hold its buffer for 30 s.
        ws.terminate();
        return;
      }
      try {
        ws.send(m);
      } catch {
        /* socket closed mid-send */
      }
    };
    const sendAsync = (m: string): Promise<void> => {
      if (closed || state !== 'ready' || isExpired() || !frameTransport) {
        return Promise.reject(new Error('frame delivery failed'));
      }
      return frameTransport.sendAsync(m);
    };

    ws.on('message', (data) => {
      if (closed || state === 'rejected' || isExpired()) return;
      const messageBytes = rawDataByteLength(data);
      if (messageBytes > maxMessageBytes) {
        state = 'rejected';
        if (frameTransport) disposeGuarded();
        ws.close(1009, 'message too large');
        return;
      }
      const now = Date.now();
      let rateKind: 'message-rate' | 'byte-rate' | undefined;
      if (!limiter.take(now)) rateKind = 'message-rate';
      else if (!byteLimiter.take(now, messageBytes)) rateKind = 'byte-rate';
      if (rateKind) {
        state = 'rejected';
        if (frameTransport) disposeGuarded();
        emit({ type: 'limit', kind: rateKind, connectionId: connId, room });
        ws.close(4408, 'rate limit exceeded');
        return;
      }
      const msg = String(data);
      if (state === 'pending') {
        if (
          queue.length >= maxPendingAuthMessages ||
          queuedBytes + messageBytes > maxPendingAuthBytes
        ) {
          state = 'rejected';
          emit({ type: 'limit', kind: 'auth-queue', connectionId: connId, room });
          ws.close(4408, 'authentication queue limit exceeded');
          return;
        }
        queue.push(msg);
        queuedBytes += messageBytes;
        return;
      }
      dispatch(msg);
    });
    ws.on('close', (code, reason) => {
      closed = true;
      socketPhases.delete(phase);
      if (opened) {
        emit({
          type: 'connection-close',
          connectionId: connId,
          room,
          userId: opened.userId,
          ...(opened.role === undefined ? {} : { role: opened.role }),
          code,
          reason: String(reason),
          durationMs: Date.now() - opened.at,
        });
      }
      lifetime.abort();
      frameTransport?.dispose();
      guardedDisposers.delete(disposeGuarded);
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = undefined;
      queue.length = 0;
      queuedBytes = 0;
      releaseIp();
      releaseRoom();
      if (admitted) hub.removeConnection(connId);
    });

    // The executor runs synchronously, so a throwing hook still reaches the catch below.
    new Promise<AuthResult | null>((resolve) =>
      resolve(
        options.authenticate
          ? options.authenticate({ req, room, token: readBearerToken(req) })
          : { userId: connId },
      ),
    )
      .then((result) => {
        if (closed || state === 'rejected' || shuttingDown) return;
        if (!result) {
          state = 'rejected';
          emit({ type: 'rejected', stage: 'auth', code: 4401, room });
          ws.close(4401, 'unauthorized');
          return;
        }
        expiresAt = validateExpiresAt(result.expiresAt);
        if (isExpired()) return;
        const userId = result.userId;
        const role = result.role;
        const authContext = snapshotAuthContext(result.authContext);
        if (framePolicy && frameBudget) {
          frameTransport = new FrameTransport(
            ws,
            hub,
            Object.freeze({
              connectionId: connId,
              room,
              userId,
              role,
              authContext,
              expiresAt,
            }),
            framePolicy,
            frameBudget,
            rejectGuarded,
            emit,
          );
          guardedDisposers.add(disposeGuarded);
        }
        const connection: Connection = {
          id: connId,
          room,
          userId,
          role,
          authContext,
          expiresAt,
          send,
          ...(frameTransport ? { sendAsync } : {}),
          signal: lifetime.signal,
          close: rejectGuarded,
        };
        if (frameTransport) {
          registerAuthorityConnection(connection, {
            sendTracked: (message, options) => {
              if (closed || state !== 'ready' || isExpired() || !frameTransport) {
                return {
                  completion: Promise.reject(new Error('frame delivery failed')),
                  settled: Promise.resolve(),
                };
              }
              return frameTransport.sendTracked(message, options);
            },
          });
        }
        hub.addConnection(connection);
        admitted = true;
        state = 'ready';
        opened = { at: Date.now(), userId, role };
        emit({
          type: 'connection-open',
          connectionId: connId,
          room,
          userId,
          ...(role === undefined ? {} : { role }),
        });
        scheduleExpiry();
        for (const m of queue) {
          dispatch(m);
        }
        queue.length = 0;
        queuedBytes = 0;
      })
      .catch(() => {
        if (!closed && !shuttingDown) {
          state = 'rejected';
          emit({ type: 'rejected', stage: 'auth', code: 4401, room });
          ws.close(4401, 'unauthorized');
        }
      });
  });
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    shuttingDown = true;
    for (const dispose of guardedDisposers) dispose();
    closePromise = drainWebSocketServer(wss, shutdownGraceMs).then(async () => {
      heartbeat.stop();
      hub.close();
      if (!healthServer) return;
      const closed = new Promise((resolve) => healthServer.close(resolve));
      // The drain is over; an in-flight or half-sent request must not hold close() open.
      healthServer.closeAllConnections();
      await closed;
    });
    return closePromise;
  };
  function stats(): SyncServerStats {
    let connections = 0;
    let pendingAuth = 0;
    for (const phase of socketPhases) {
      const current = phase();
      if (current === 'pending') pendingAuth++;
      else if (current === 'admitted') connections++;
    }
    return { connections, pendingAuth, rooms: hub.roomCount(), shuttingDown };
  }

  return { hub, wss, close, stats };
}
