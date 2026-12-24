# @fieldnotes/sync-server

Authoritative WebSocket relay server for [`@fieldnotes/sync`](../sync).

The relay holds the canonical per-room canvas state and fans out element
operations to every other connection in the room. Clients connect, request a
snapshot to catch up, then stream `upsert` / `remove` / `clear` ops that the hub
applies and forwards.

## Pieces

- **`SyncHub`** — transport-agnostic relay. Per-room canonical state lives behind
  an async `HubBackend`; each room processes messages on its own serial queue so
  concurrent edits to the same room never race, while different rooms run
  independently.
- **`MemoryHubBackend`** — in-memory `HubBackend` (the default). It **retains** state for
  abandoned rooms, and `clear` replaces elements with tombstones that are dropped only after
  `tombstoneRetentionMs` — fine for dev / single-instance use. For a long-lived production
  process, use `RedisHubBackend` with a key TTL, or `roomIdleTimeoutMs`.
- **`createSyncServer`** — a runnable `ws` reference server. Connect with
  `?room=<id>` in the query string; a missing room closes the socket with WS code
  `4400`.
- **`prepareAuthorityProposal`** — validates an admitted server actor and an `authority:1`
  proposal into an immutable original request. The opt-in runtime then delegates atomic
  acceptance to an application-provided driver.
- **`HubFanout`** — cross-instance live fan-out seam. `SyncHub` publishes each live
  op to the fanout and forwards ops it receives from other instances to its local
  connections. The default `InMemoryHubFanout` is in-process (a no-op for a single
  instance). For multiple relay instances to share live ops, pass a shared fanout
  via `createSyncServer({ fanout })` (e.g. `RedisHubFanout` from
  [`@fieldnotes/sync-redis`](../sync-redis)) **together with a shared backend** — a
  shared fanout alone leaves a new joiner's snapshot stale.

`HubFanout.publish()` may return a promise. `SyncHub` writes an op to the backend first, then
publishes it, then delivers it to other local connections. If publication fails after the backend
write, the op is still delivered locally and `handleMessage()` rejects. Custom server integrations
must observe that rejection; `createSyncServer` reports it through its relay error path. The room
queue recovers so later messages can continue. Presence publication remains best-effort because
presence is ephemeral.

## Usage

```ts
import { createSyncServer } from '@fieldnotes/sync-server';

const { close } = createSyncServer({ port: 8080, allowAnonymous: true });
// ws://localhost:8080?room=my-room
```

`createSyncServer` throws unless you pass `authenticate` or `allowAnonymous: true`, so a relay
never opens every room to anyone by accident. The samples below pass `authenticate`; see
[Authentication](#authentication) and [Before production](#before-production).

## Capability admission

Legacy rooms require protocol 3 and `elementHierarchy: 1` before any snapshot, mutation, or
presence traffic. A substantive frame before capabilities is dropped. A missing or old marker, or a
repeated capability frame whose normalized content changes, receives a best-effort `unsupported`
response and then closes with `4406`. Authority admission sends an `authority:1` `upgrade-required` frame before
the same close. Admission expires after 5 seconds. Authority capabilities use revision 2 with the
same hierarchy marker; native authority frames continue to use `authority:1`.

## Element versions and tombstones (0.28.0)

Version and tombstone behavior arrived with protocol 2 in 0.28.0. Protocol 3 adds the hierarchy
admission boundary. Every element carries a `version` and an optional `editor`, and the hub keeps
the newer write per element (higher version; on a tie, the editor that sorts later):

- A connection must send matching protocol-3 hierarchy capabilities before durable room traffic.
- Each element op is a compare-and-set against the stored record: read, `resolveAudience`,
  tombstone ownership check, `authorize`, plugins, version check, write, publish, deliver. On a
  conflicting concurrent write the op restarts from the read, up to 3 attempts; then the sender
  gets a correction.
- A stale op (not newer than the stored record) or one whose version jumps more than 1,000,000
  past it gets a correction, sent only to the sender.
- Removes and clears leave tombstones. A late upsert cannot resurrect a deleted element unless it is
  newer, and snapshots carry the tombstones the viewer may read.
- With `authorize` configured, only the deleted element's owner, or the user who removed it, may
  re-create a tombstoned id. Without `authorize`, ownership is not enforced.
- `clear` tombstones every element at its version + 1. Each recipient receives only the tombstones
  whose stored audience it may read.
- Element ops that claim `editor: 'hub'`, and clears sent as `from: 'hub'`, are dropped; only the
  hub authors those.

Tombstones are kept for 7 days by default, for elements and for removed layers. Set
`tombstoneRetentionMs` on `createSyncServer` (for the default backend) or on your backend's
constructor; passing it together with `backend` throws. `Infinity` on `createSyncServer` and
`MemoryHubBackend` keeps them forever.

```ts
createSyncServer({ port: 8080, authenticate, tombstoneRetentionMs: 24 * 60 * 60 * 1000 });
```

### `HubBackend` contract

Custom backends implement an atomic compare-and-set:

```ts
interface HubBackend {
  snapshot(room: string): Promise<{ elements: SyncElement[]; tombstones: StoredTombstone[] }>;
  getRecord(room: string, id: string): Promise<HubRecord | undefined>; // element or tombstone
  applyElement(
    room: string,
    write: ElementWrite, // upsert, remove (tombstone) or clear
    expectedVersion: number | null, // null: no record may exist
  ): Promise<{ ok: true } | { ok: false; current: HubRecord | undefined }>;
  tombstoneRetentionMs?: number;
  layerStoreId?(room: string): Promise<string | undefined>;
  countLayerRecords?(room: string): Promise<number>;
  applyLayerRecord?(room: string, record: LayerRecord): Promise<LayerRecord | void>;
  // other optional layer, service and evictRoom methods unchanged
}
```

`applyElement` writes only when the stored record's version equals `expectedVersion`; a `clear`
instead requires its `expected` map to match every stored element. Drop expired tombstones when
building a snapshot. `get` and `apply` are gone.

The optional layer members:

- `applyLayerRecord` must not replace a stored record that is newer by (version, editor); it writes
  nothing and resolves to that record instead. A backend that resolves to nothing must still refuse
  older writes atomically to be safe with several relays.
- `tombstoneRetentionMs`: expose it when the backend expires layer removals, or wraps one that does.
  Without it, a returning client can bring a removed layer back.
- `layerStoreId(room)`: return a random id of 1 to 128 characters that changes when the room's layer records are lost, for
  example after a restart of an in-memory store. A client that was away for a long time keeps its
  layers when the id changed. Every member sees the id. A wrapper should forward it.
- `countLayerRecords(room)` serves [`maxLayersPerRoom`](#layer-quota). Without it the hub reads all
  layer records for each new layer.

## Batched element ops (0.29.0)

The hub advertises the `opBatching` capability and accepts `batch` frames from admitted protocol-3
clients. It runs each op of a batch in order through the same pipeline as a single op; a rejected op
gets its own correction and does not affect the others. Recipients that advertised `opBatching` get
the accepted ops as one `batch`, filtered for what each may read; others get individual ops. Fanout
to other instances stays one payload per op. A batch counts as one message for
`messagesPerSecond` and runs under one frame-policy deadline. Deploy every client and relay in a
room together for the protocol-3 hierarchy boundary.
The hub advertises `opBatching` only when a full batch fits its limits: `maxMessageBytes` ≥
`SYNC_LIMITS.maxFrameBytes`, `maxJsonDepth` ≥ `SYNC_LIMITS.maxFrameJsonDepth` and `opBurst` ≥
`SYNC_LIMITS.maxBatchOps`; below that, clients send single ops.
`maxMessageBytes` is a `SyncHub` option that `createSyncServer` passes for you; a direct `SyncHub`
adapter whose transport caps frames below 1 MiB must pass it, or the hub still advertises batching.

Each element op, single or batched, and each layer op also counts against a per-connection op budget: `opsPerSecond`
(default 2,000) and `opBurst` (default 4,000), on both `createSyncServer` and `SyncHub`. Going over
closes the connection with `4408`. Clients flush up to 20 times per second, so a drag of more than
about 100 elements needs a higher `opsPerSecond`.

Before the `4406` close for a rejected legacy capability frame, the hub sends an `unsupported`
reply explaining the refusal. Authority admission sends an `authority:1` `upgrade-required` frame.
For the legacy reply, a frame policy waits up to 1 s before the close. Authority admission uses its
separate upgrade send and deadline.

Authority proposals whose element upsert is over `AUTHORITY_ELEMENT_LIMITS` are rejected.

## Authority proposal preparation

`prepareAuthorityProposal(actor, message)` is a synchronous building block used by the
authoritative room runtime. Pass a server-supplied admitted actor and a raw client `authority:1`
proposal string. The actor must be an ordinary plain or null-prototype record with enumerable
own data properties. `room` must be an admitted room name; `actorId` is a required stable opaque
principal scope that the application must namespace consistently across instances and reconnects.
It must not fall back to a connection or display identity. Identity strings are limited to 1024
UTF-8 bytes. `signal` must be a native `AbortSignal` from the same Node realm.

The returned context copies only declared identity and lifecycle fields, snapshots and freezes
claims, retains the caller's live signal, and clamps `deadlineAt` to the earliest of the input
deadline, expiry, or five seconds from entry. The helper checks cancellation and the fixed
deadline again before returning. It installs no timer and cannot enforce a later driver commit
deadline. The proposal is the parsed and frozen **original client request**; its claimed owner
or audience fields remain untrusted. The configured driver must separately stamp authorized intents,
recheck current authority, ownership, generation, deadline and CAS at its atomic commit, and
persist dedupe under stable actor, room, generation and operation ID scope. An attempted commit
that times out may have an unknown outcome.

`operationDigest` is a server-only lowercase SHA-256 conflict key over the versioned domain,
JSON-encoded `[room, actorId]`, and the canonical parsed proposal, separated by NUL bytes.
Equivalent JSON key order or whitespace produces the same digest across reconnects. The digest
is neither an authorization token nor proof of durable acceptance. Invalid input throws the
generic `TypeError('Invalid authority proposal')`; cancellation or an elapsed deadline throws
`Error('Authority proposal expired')`.

## Opt-in authoritative rooms (0.25.0)

`createSyncServer({ authority })` selects a room before legacy admission, mutation, snapshot,
presence, plugin, backend or fanout handling. `resolveRoom` returning `null` keeps that room on
the existing legacy path. A non-null definition enables only `authority:1` for that room;
incapable peers receive `upgrade-required` and close. The factory requires both `authenticate`
and `framePolicy`. Direct `SyncHub.addConnection` adapters cannot enable authority because the
runtime requires the factory's guarded, tracked send binding and lifetime signal.
The image `src` check, `allowImageSrc` and the read hooks (`canRead`, `canReadLayer`,
`resolvePresenceAudience`) do not run in an authority room; its definition's `project` and the
driver decide what each reader gets.

The following is the host configuration shape. `provisionedDriver` must be a real implementation
of `AuthorityDriver`; the SDK deliberately does not provide production room storage. The
browser fixture below uses `AuthorityFixtureDriver` only for local acceptance.

```ts
import {
  createSyncServer,
  type AuthorityDriver,
  type AuthorityRoomDefinition,
} from '@fieldnotes/sync-server';

declare const provisionedDriver: AuthorityDriver;
declare function myMembershipLookup(
  req: unknown,
  room: string,
): Promise<{ stableId: string; role: string } | null>;
declare function myFramePolicy(frame: unknown): Promise<boolean>;
const synthetic = {
  requirement: {
    key: 'synthetic',
    pluginName: 'my-host',
    version: 1,
    validate: (data: unknown) => typeof data === 'string',
  },
  extensionKinds: ['synthetic-change'],
  prepare: (mutation: { kind: string; payload?: unknown }) =>
    mutation.kind === 'extension' && typeof mutation.payload === 'string' ? mutation.payload : null,
  changes: (before: unknown, after: unknown) =>
    before === after
      ? []
      : [{ kind: 'extension' as const, extensionKind: 'synthetic-change', payload: after }],
};
const definition: AuthorityRoomDefinition = {
  id: 'my-table-schema-v1',
  extensions: [synthetic],
  project: (context, state) => ({
    ...state,
    elements: state.elements.filter(
      (element) => element.audience !== 'private' || context.role === 'dm',
    ),
  }),
  canReadOwnerId: (context) => context.role === 'dm',
};
createSyncServer({
  port: 8080,
  authenticate: async ({ req, room }) => {
    const member = await myMembershipLookup(req, room); // host-owned, current policy
    return member ? { userId: member.stableId, role: member.role } : null;
  },
  framePolicy: { authorize: async (frame) => (await myFramePolicy(frame)) === true },
  authority: {
    driver: provisionedDriver,
    resolveRoom: (room) => (room === 'table' ? definition : null),
    resolveIdentity: (connection) => {
      if (!connection.userId) throw new Error('stable identity required');
      return { actorId: connection.userId, ownershipId: connection.userId };
    },
  },
});
```

The host must provision each room and unique generation outside the wire protocol; a missing
room does not auto-create. The driver must atomically check current room definition, generation,
read and write authorization, store-time deadline/expiry, ownership, audience, extension schema
and optional room CAS before applying a whole intent. Element owners are stamped from trusted
`ownershipId` and retained across removal and elements-only clear. Layers use version/editor LWW;
elements use commit order. Clear retains layers, extensions, ownership, dedupe, and generation.
Generation replacement, whole-room reset and external membership administration belong to the
host control plane. A trusted `project` function must return a subset of the captured image;
the runtime validates its shape, strips owner IDs for unprivileged readers, and sends only
their visible differences. Extension inventory (key, plugin, version and kinds) must match
exactly at negotiation and complete checkpoint assembly.

The driver's `commit` must persist state, a random opaque receipt, a separate random whole-room
CAS token, stable-actor dedupe record and immutable before/after publication evidence in one
transaction. A retained duplicate with the original digest returns its original receipt after
current read admission, even when CAS has moved. New IDs use the `fn1:` timestamp profile;
the driver checks store time, the 24-hour retry window and a persistent generation-scoped
eviction floor. An exception or timeout after invoking `commit` is an **unknown outcome**:
the caller keeps the original proposal and operation ID for retry. A definitive rejection says
only that this invocation did not mutate; `retry-window-expired` does not prove an earlier
uncertain attempt failed. A managed client must checkpoint and ask for explicit reconciliation
before reminting a separate logical operation.

`readAfter` returns linked opaque private positions; `readEvidence` leases immutable committed
images. Outbox claims/marking must recover globally without a connected peer and survive worker
crash. A metadata-to-evidence eviction returns typed `history-unavailable`; equal visible state
reconciles silently, while a real visible difference starts a complete checkpoint recovery.
Every driver read rechecks current authorization; capture leases are coherent and bounded. A
durable receipt proves commit, not delivery or client application. The author receives state
through the same ordered reader as other peers. A public cursor counts visible batches only;
private internal positions and hidden commits never enter public frames. Checkpoint completion
installs a new stream at revision zero, then reads changes committed during the stream.

The runtime caps 128 peers (32 prospective), 32 rooms, eight metadata tasks, two heavy workers,
four prepared streams, 20 MiB complete state, and 1024 queued/active physical frames across
authority factory connections (64 MiB total, with lower per-peer/room caps). The driver contract
caps its publication metadata ring at 1024 records/8 MiB, separately from a 64 MiB immutable
evidence arena per generation. Ownership retains at most 65,536 IDs/8 MiB, layers at most 4096
records/4 MiB, and successful dedupe at most 1024 records for up to 24 hours. Leases are
store-time fenced, at most eight per room and 128 per driver, and last at most five seconds.
One changes frame holds at most 1024 mutations/1 MiB; larger visible changes recover through a
complete checkpoint. Physical frames are paced through guarded sends. These are application
accounting bounds, not an RSS guarantee; full-state projection remains O(room size). The host
driver must enforce its own transaction, evidence, lease, retirement and provisioning limits.
The included fixture caps 64 live plus retiring generations; it is not Redis durability.

`createManagedAuthorityConnection` ships the managed authority client, including capability
negotiation, checkpoints, receipt barriers, and uncertain-outcome recovery. The authority runtime
and VTT authority extensions also ship. Authority presence, a production application
`AuthorityDriver` with Redis durability, administration, and RollKeeper adoption remain host-owned
or deferred.

For local synthetic inspection, see [the authority browser fixture](test-fixtures/authority-browser/README.md).

## Server-originated presence

Trusted server integrations can broadcast ephemeral data without accessing the hub's connection
registries:

```ts
const { hub } = createSyncServer({ port: 8080, authenticate, fanout });

const localDeliveries = hub.broadcastPresence('my-room', {
  kind: 'poke',
  feature: 'initiative',
});
```

Recipients receive the existing presence envelope with the server-owned identity
`{ from: 'hub', op: { kind: 'presence', data } }`. The event is delivered to every local room
member and published to the configured `HubFanout`, so other relay instances deliver it to their
local members too. The return value counts frames accepted for sending on the originating hub only;
it is neither a completed physical delivery count nor a cluster-wide acknowledgement. An async
`framePolicy` can subsequently deny an accepted frame.

Pass `{ audience }` as the third argument to limit the event to viewers whose `canRead` admits that
audience, on every instance:

```ts
hub.broadcastPresence('my-room', { kind: 'poke', feature: 'initiative' }, { audience: 'dm' });
```

With `canRead` configured, every server presence frame is checked by it. A frame without
`audience` is checked with `audience: undefined`, the same as an untagged element. Without
`canRead` it reaches every room member.

Server presence is best-effort, is not persisted, does not enter a room's durable operation queue,
and is not checked by `authorize`. Validate and authorize application requests before
calling this trusted-host API. Data must be JSON-serializable; invalid data throws before delivery.
The method constructs the presence operation itself and does not accept a raw sync operation or
caller-controlled sender identity.

## Heartbeat

The server pings every client on an interval and **terminates** any that miss a pong,
so half-open sockets (a backgrounded iPad, dropped WiFi) are reaped instead of silently
leaking room membership. Configure via `heartbeatIntervalMs` (default `30000`; `0`
disables):

```ts
createSyncServer({ port: 8080, authenticate, heartbeatIntervalMs: 30000 });
```

Browsers auto-pong at the protocol level, so **no client change** is needed.

## Graceful shutdown

`close()` stops accepting connections, closes active clients with code `1001`, and waits up to
`shutdownGraceMs` (default `5000`) before terminating clients that have not completed the close
handshake. Repeated calls return the same promise, so shutdown hooks can safely converge on it.

```ts
const server = createSyncServer({ port: 8080, authenticate, shutdownGraceMs: 5000 });
await server.close();
```

## Events, stats and health

`onEvent` receives operational events. Each has a `type` and a timestamp `at`:

- `connection-open` and `connection-close` (`connectionId`, `room`, `userId`, `role`; the close
  adds `code`, `reason` and `durationMs`)
- `rejected` (`stage`: `origin`, `room`, `cap`, `auth`, `capabilities` or `expired`, with the close
  code or HTTP status, and `room` once the room name is valid)
- `limit` (`kind`: `message-rate`, `byte-rate`, `op-rate`, `snapshot-rate`, `message-size` or `auth-queue`)
- `backpressure` (`bufferedBytes`), `quota` (`count`) and `layer-quota` (`count`), described under
  [Resource limits](#resource-limits)
- `room-open` and `room-idle-evicted` (`room`)
- `error` (`where` and the raw `error`); a throwing `authorize`, `resolveAudience` or
  `authorizeLayer` is reported here too, with the hook's name in `where`

```ts
createSyncServer({
  port: 8080,
  authenticate,
  onEvent: (event) => logger.info(event),
});
```

The hook runs synchronously. A throwing hook does not affect the relay. The server and the hub
each log their first throw with `console.error` and ignore later ones, so a throwing hook writes
up to two lines. Without `onEvent`, `error` events go to
`console.error` and the rest are dropped. The type is `SyncServerEvent`.

Events carry no element or presence data, tokens or client addresses; `userId`, `role` and room
names do appear. The `reason` of `connection-close` is the close frame's text, which the client can
choose. An `error` event's message can quote a backend or plugin error, which may include element
data.

Shutdown (`1001`), `framePolicy` closes (`4403`, and `1013` except a full frame budget) and
authority-room closes have no event of their own, except the `4401` token-expiry `rejected` event;
an admitted socket still gets `connection-close`.

`createSyncServer` also returns `stats()`, of type `SyncServerStats`:

```ts
const { stats } = createSyncServer({ port: 8080, authenticate });
stats(); // { connections: 3, pendingAuth: 0, rooms: 1, shuttingDown: false }
```

`connections` counts admitted sockets, `pendingAuth` sockets waiting for `authenticate`, and `rooms`
the rooms with a connection on this instance, leaving out authority rooms.

With `port`, `healthPath` makes the server answer `GET` on that path with the JSON of `stats()`:
200, or 503 once `close()` has been called, with `cache-control: no-store`. Another method on the
path gets 405, another path 426, and a request target that does not parse as a URL 400. WebSocket
upgrades work on every path. `healthPath` must start with `/` (otherwise a `TypeError`), and
`createSyncServer` throws when it is combined with `server`; with your own server, answer health
from `stats()` in your own request handler. The health response needs no authentication, so anyone
who reaches it reads the counts.

```ts
createSyncServer({ port: 8080, authenticate, healthPath: '/healthz' });
// GET /healthz -> {"connections":0,"pendingAuth":0,"rooms":0,"shuttingDown":false}
```

## Resource limits

The reference server bounds work and memory per connection by default. Oversized WebSocket messages
close with code `1009`; message-rate, byte-rate, element and layer op, snapshot and pending-auth queue
violations close with code `4408`; a socket over the per-address or per-room connection cap closes with `4429`; a
connection that falls more than `maxBufferedBytes` behind closes with `1013`.
Messages with excessive JSON nesting, and presence payloads over `maxPresenceBytes`, are dropped.
Presence sends immediately, then coalesces rapid updates so the latest state is forwarded at most
once per throttle interval.

```ts
createSyncServer({
  port: 8080,
  authenticate,
  maxMessageBytes: 1024 * 1024,
  maxJsonDepth: 32,
  maxPendingAuthMessages: 100,
  maxPendingAuthBytes: 2 * 1024 * 1024,
  messagesPerSecond: 120,
  messageBurst: 240,
  bytesPerSecond: 4 * 1024 * 1024,
  byteBurst: 8 * 1024 * 1024,
  opsPerSecond: 2000,
  opBurst: 4000,
  snapshotsPerSecond: 2,
  snapshotBurst: 30,
  presenceThrottleMs: 50,
  maxPresenceBytes: 4 * 1024,
  maxConnectionsPerIp: 64,
  maxConnectionsPerRoom: 256,
  maxBufferedBytes: 16 * 1024 * 1024,
  clientAddress: (req) => req.socket.remoteAddress,
});
```

These values are the defaults. Tune them to the largest legitimate board operation and expected
client update rate. `maxMessageBytes` is enforced by the WebSocket parser before a complete message
is allocated, including fragmented messages. The pending-auth limits bound messages held while an
asynchronous `authenticate` hook is unresolved. Rate limits are per connection and use token
buckets: `messageBurst` / `byteBurst` are the short spike allowances and `messagesPerSecond` /
`bytesPerSecond` the refill rates, so relay amplification is bounded in bytes, not just frames.
`snapshotsPerSecond` / `snapshotBurst` count `request-snapshot` and `clear` ops, which each read the
whole room. `SyncClient` asks for a snapshot on each connection and sends a `clear` when a board is
loaded into its store while connected; the VTT fog client asks for one after each fog definition the hub corrects.
Connection caps are taken at the upgrade, before `authenticate` runs, and count pending-auth
sockets; behind a trusted proxy supply `clientAddress` to read the forwarded address, and return
`undefined` to exempt a connection from the per-address cap. If `clientAddress` throws, the connection
closes with `4429`. Rate and burst values must be positive
finite numbers; connection caps must be positive safe integers, or `Infinity` to disable a cap.
Invalid values throw during `createSyncServer` construction.

The [deployment guide](https://fieldnotesjs.dev/docs/deploying-the-sync-server/) covers the reverse
proxy, `clientAddress`, a table of close codes, health checks and running several instances.

### Slow readers

`maxBufferedBytes` (default 16 MiB) bounds the data waiting to go out to one connection. Before each
send, a connection whose backlog is already over the limit gets the `backpressure` event, closes
with `1013` (`slow consumer`) and is terminated, so the relay stops buffering data for a client
that stopped reading. The check looks at the backlog only, so one frame of any size still goes out; a snapshot of
10,000 elements measured 3,792,596 bytes (about 3.6 MiB). `Infinity` disables the check. The value
must be a positive safe integer or `Infinity`.

The check applies to servers without `framePolicy`. With `framePolicy` (which `authority`
requires), the frame budget bounds each connection instead: 64 frames or 4 MiB per connection and
256 frames or 16 MiB per room, as [Per-frame policy](#per-frame-policy) describes.

### Room quota

`maxElementsPerRoom` (off by default) caps the live elements in a room. Only creates count: an
upsert of an id the room does not hold, or holds as a tombstone. Past the limit the create is
refused like an `authorize` denial: it is not stored or relayed, the sender gets a correction that
removes it from their board, and the server emits a `quota` event. Updates and deletes still pass.
The value must be a positive safe integer or `Infinity`.

```ts
createSyncServer({ port: 8080, authenticate, maxElementsPerRoom: 5000 });
```

A finite quota needs a backend with `countElements(room)`. `MemoryHubBackend` and
`RedisHubBackend` have it; with a custom backend that lacks it, `SyncHub` and `createSyncServer`
throw. Across several instances the quota is approximate: each instance counts and then writes, so
two instances can both accept the last create.

Not covered: plugin `broadcast` and extension ops, and authority rooms. A finite quota also lets a
writer who reaches it infer how many elements the room holds, including ones `canRead` hides from
them.

### Layer quota

`maxLayersPerRoom` (1000 by default) caps the layers in a room, including removed ones until their
removal expires after `tombstoneRetentionMs`. A new layer past the limit is not stored or relayed,
the sender gets a correction that removes it, and the server emits a `layer-quota` event. Changes to
existing layers still pass. Because removals count, a member who may create layers can use up the
limit by creating and removing them, and new layers are then refused until those removals expire. Use
`authorizeLayer` to decide who may create layers. Across several instances the limit is approximate.
The value must be a positive safe integer or `Infinity`, which turns the limit off.

### Per-frame policy

Pass `framePolicy` to opt admitted sockets into bounded transport. Its optional `authorize` hook
receives a frozen context for every valid inbound application frame and every final encoded outbound
application frame, including snapshots, capabilities, presence, corrections, plugin output, and
cross-instance fanout. The context contains the admitted `connectionId`, `room`, `userId`, `role`,
immutable `authContext`, optional `expiresAt`, `direction`, exact wire `message`, `deadlineAt`, and
an `AbortSignal`. An empty policy object enables the bounds without a hook. Authentication is
optional; anonymous sockets retain their admitted connection identity.

Guarded connections also expose optional `Connection.sendAsync(message): Promise<void>`.
It uses the same per-socket FIFO, authorization, and shared frame budgets as legacy
`send(message): void`. The promise resolves after the local WebSocket send callback succeeds;
it does not confirm peer receipt, application, a durable commit, or an entire checkpoint.
Callers must await or catch rejection. Failure rejects with a generic
`Error('frame delivery failed')` without exposing message, claims, policy, or socket errors.
The fixed five-second frame deadline, socket expiry, and disposal reject caller waits promptly.
If a guard or native callback remains hung, its active queue slot and budget reservation stay
occupied until that work actually settles. This deliberate bounded saturation prevents a failed
caller from admitting another physical write on the same lane. Canceled queued frames release
capacity immediately. Unguarded factory connections omit `sendAsync`; custom `Connection`
adapters may implement it. The authority runtime requires tracked guarded sends and awaits each
checkpoint frame or chunk before pulling the next. Existing `send` and
`broadcastPresence` keep their admission-only behavior; the presence count is not a delivery
acknowledgment.

```ts
createSyncServer({
  port: 8080,
  authenticate,
  framePolicy: {
    authorize: async ({ room, role, direction, message, signal }) => {
      return myPolicy.canSendOrReceive({ room, role, direction, message, signal });
    },
  },
});
```

Only an exact `true` allows a frame. `false` closes that socket with `4403` (`forbidden`);
exceptions and nonboolean results close it with `1013` (`resync required`). Expiry closes with
`4401` (`unauthorized`). Each frame has a five-second deadline, including queue wait, policy work,
processing, and the outbound `ws.send` callback. The fixed shared budget counts queued and active
inbound and outbound frames: 64 frames / 4 MiB per connection and 256 frames / 16 MiB per room.
Overflow closes the offending socket with `1013`. Control ping, pong, and close frames bypass the
policy. No claims or lifecycle metadata are added to the wire envelope.

Direct `SyncHub.handleMessage(connId, message, options?)` callers may supply a trusted
`MessageDispatchOptions` with `deadlineAt`, `signal`, and `beforeProcess`. The caller schedules its
own timeout and abort. Queued cancellation resolves without processing; aborting active work is
cooperative and its promise settles only when the actual hook or operation settles. For guarded
plugin operations, `ServerOpContext` carries the same optional deadline and signal. Existing
two-argument hub calls retain their behavior. Already-running legacy backend/plugin work cannot be
rolled back by frame cancellation.

### Idle rooms

`roomIdleTimeoutMs` (off by default) frees per-room memory once a room has had no local connection
for that long: the hub's in-memory layer ledger, `MemoryHubBackend` data, and any server plugin
state through `ServerSyncPlugin.evictRoom`. With `MemoryHubBackend` this deletes the board, so set
it only where rooms are disposable or persisted elsewhere. For Redis use `ttlSeconds` on
`RedisHubBackend` instead.

The timeout must be a positive number of milliseconds up to 2 147 483 647 (about 24.8 days);
larger values throw. Backends without layer methods keep layers in the hub's memory, so eviction
forgets them too.

```ts
createSyncServer({ port: 8080, authenticate, roomIdleTimeoutMs: 30 * 60 * 1000 });
```

The wire caps in `SYNC_LIMITS` (`@fieldnotes/sync`) apply to every frame the hub parses.

The current `@fieldnotes/sync` receive parser rejects frames nested deeper than 64. If you raise
`maxJsonDepth` above 62, deeply nested element data can be stored but not delivered, and a join
snapshot that contains it is dropped whole. Text and `src` caps count UTF-16 code units.

## Authentication

Pass an `authenticate` hook to gate connections:

```ts
import { createSyncServer } from '@fieldnotes/sync-server';

createSyncServer({
  port: 8080,
  authenticate: async ({ req, room }) => {
    const token = new URL(req.url ?? '', 'http://x').searchParams.get('token');
    const member = await myCampaign.verify(token, room); // your app's check (Redis/DB/JWT)
    return member ? { userId: member.id, role: member.isDM ? 'dm' : 'player' } : null;
  },
});
```

`authenticate({ req, room }) → { userId, role? } | null` runs on each connection and
may be sync or async. Returning `null` (or throwing) **rejects** the connection: the
socket is closed with WS code `4401` and the connection is never admitted to the room —
no membership, no snapshot. A resolved result admits the connection carrying its
`userId` and optional `role`.

The hook may also return `authContext` (JSON claims) and `expiresAt` (a positive safe integer
absolute Unix millisecond timestamp). The server copies and deeply freezes admitted claims;
later changes to the hook's object cannot change what plugins receive as
`ServerOpContext.authContext`. The claims and deadline are server-only and never enter sync
envelopes or presence. Invalid claims, invalid deadlines, and deadlines already reached at
admission close with `4401`. Claims are limited to 16 KiB of UTF-8 JSON, 16 levels of nesting,
and 1024 visited entries. Getters, cycles, unsupported values and prototypes are rejected.

`createSyncServer` closes an idle socket when its deadline arrives and checks the deadline before
each inbound dispatch and outbound WebSocket send. The Node event loop must run before a timer can
close the socket. Work already dispatched or queued in the legacy room queue is not cancellable or
transactional; expiry prevents new dispatch and physical sends observed after the deadline, but
does not roll back earlier backend work. The authority driver contract requires atomic store-time
deadline enforcement at commit.
`SyncHub.addConnection` also copies and validates claims for direct callers, but custom transports
must enforce `expiresAt` themselves. Received cross-instance fanout has no authenticated claims:
its payload and `from` field do not create a `ServerOpContext.authContext`.

Without `authenticate`, `createSyncServer` throws:

```
createSyncServer: pass `authenticate`, or `allowAnonymous: true` to let anyone join any room
```

`allowAnonymous: true` keeps rooms open: every connection is admitted anonymously with
`userId = connId` and no `role`, and anyone who can reach the port joins any room. Use it for local
development and demos. Passing both throws
``createSyncServer: `allowAnonymous` cannot be combined with `authenticate` ``. A direct `SyncHub`
has no `authenticate` of its own, so the adapter that admits connections owns this check.

### Origin check

`allowedOrigins` refuses a WebSocket upgrade from a browser page on another site with HTTP 403,
before `authenticate` runs:

```ts
createSyncServer({
  port: 8080,
  authenticate,
  allowedOrigins: ['https://app.example'],
  // or: allowedOrigins: (origin, req) => origin.endsWith('.app.example'),
});
```

A list matches the `Origin` header exactly, so write each origin as a browser sends it: scheme,
lowercase host and any port, with no trailing slash (`https://app.example`, not
`https://app.example/`). A function that returns `false` or throws refuses. A request
without an `Origin` header passes, because only browsers send it; non-browser clients still need
`authenticate`. Without `allowedOrigins` every origin may upgrade.

Messages that arrive during an async auth (notably the client's initial
`request-snapshot`) are queued and replayed once the connection is admitted, so the
first snapshot is never lost to the auth round-trip.

### Relay identity

The relay assigns every admitted socket an opaque connection identity. That server-owned identity
is used as `from` on all relayed mutations, presence updates, cross-instance fan-out, and disconnect
leave events; the client-controlled envelope `from` cannot impersonate another connection. Presence
identity is intentionally connection-scoped and changes after reconnecting. Application authorization
continues to use the authenticated `userId` and `role`, not this transport identity.

### Passing a token

`authenticate` receives `token`, resolved by the exported `readBearerToken(req)` in this order:

1. A `Sec-WebSocket-Protocol` entry `fieldnotes-bearer.<token>` — the browser-safe channel. A
   browser `WebSocket` can't set request headers, but it can offer subprotocols; the relay reads
   the token, selects the `fieldnotes-sync` subprotocol and never echoes the bearer entry. On the
   client, `bearerSubprotocols(token)` from `@fieldnotes/sync` builds the offer:

   ```ts
   import {
     WebSocketTransport,
     bearerSubprotocols,
     createManagedSyncConnection,
   } from '@fieldnotes/sync';

   new WebSocketTransport('wss://relay?room=R', { protocols: bearerSubprotocols(token) });
   // or, managed:
   createManagedSyncConnection({
     store,
     clientId,
     resolveUrl: async () => ({
       url: 'wss://relay?room=R',
       protocols: bearerSubprotocols(await mint()),
     }),
   });
   ```

   The token must be a valid subprotocol token (JWT and base64url alphabets qualify; base64 `=`
   padding does not).

2. An `Authorization: Bearer <token>` header, for non-browser clients.
3. The `token` URL query parameter (`ws://relay?room=R&token=…`). Still supported so existing
   clients keep working, but URLs land in access/proxy logs: prefer the channels above, and use
   **short-lived / single-use** tokens if you must stay on the URL.

`req` is still passed, so an `authenticate` hook that reads `req.url` or `req.headers` itself
keeps working unchanged.

## Authorization

Pass an `authorize` hook to gate **writes**. The hub calls it before applying each data
op (`upsert` / `remove` / `clear`) and **drops denied ops** — a denied op is not applied
to room state and not forwarded to any other connection:

```ts
authorize(ctx) => boolean | Promise<boolean>
```

`ctx` is an `AuthorizeContext`:

```ts
{
  userId?: string;          // the connection's authenticated user (from authenticate)
  role?: string;            // the connection's role (from authenticate)
  room: string;
  op: SyncOp;               // the incoming upsert / remove / clear
  currentElement?: OwnedElement; // the STORED element, if this id already exists
}
```

`currentElement` is the element currently in room state for an `upsert`/`remove` of an
**existing** id (typed `OwnedElement = SyncElement`), and
`undefined` for a new, absent or deleted (tombstoned) id.

**Ownership is server-stamped and un-forgeable.** A new element's `ownerId` is set to the
authenticated creator; on edit the stored owner is **preserved**; a client-supplied
`ownerId` is always **discarded**. A policy can therefore trust `currentElement.ownerId`
to enforce "own elements only".

**`ownerId` stays on the server.** It is stripped from every outbound frame (live ops,
snapshots, corrections) so a viewer's save file never records who
created what. Pass `canReadOwnerId({ userId, role, room }) => boolean` to reveal it to
privileged viewers, e.g. `canReadOwnerId: ({ role }) => role === 'dm'`.

With **no hook**, rooms are OPEN (allow-all): any member can change, delete or clear everything in
the room. `canRead` and plugins with an `elementReadGate` therefore require `authorize`.

With `canRead`, `op.element.audience` is what the required `resolveAudience` hook returned (see
[Read filtering](#read-filtering)).

A copy-paste DM / player / display policy:

```ts
createSyncServer({
  port: 8080,
  authenticate: /* … supplies userId + role … */,
  authorize: ({ role, op, currentElement, userId }) => {
    if (role === 'dm') return true;
    if (role === 'display') return false;              // read-only monitor
    if (role === 'player') {                            // own elements only, never destructive
      if (op.kind === 'clear') return false;
      if (op.kind === 'upsert') return !currentElement || currentElement.ownerId === userId;
      if (op.kind === 'remove') return currentElement?.ownerId === userId;
      return false;
    }
    return false;
  },
});
```

**Important:**

- Ownership-based authz **requires `authenticate` to supply a STABLE `userId`**. The
  anonymous default is `userId = connId`, which changes on every reconnect — a
  user would lose access to their own elements after reconnecting. `createSyncServer`
  therefore **throws** when `authorize` is configured without `authenticate`.
- Every element op reads the stored record (`backend.getRecord`, one or two Redis `HGET`s) once per
  compare-and-set attempt (up to 3) before it is authorized, whether or not `authorize` is configured.
- Reads / visibility (a player not **receiving** hidden content) are gated by `canRead` (see
  [Read filtering](#read-filtering)). `authorize` gates writes only.
- When `authorize` denies an op, the hub sends the offending client a **corrective op** so its
  optimistic local edit self-corrects immediately — no client change, no waiting for reconnect:
  a rejected new element is **removed**, a rejected edit/remove is re-**upserted** from the canonical
  stored element, and a rejected `clear` gets a fresh **snapshot**. The correction reuses existing op
  kinds and is sent only to the offending connection. When `canRead` is configured, corrections use
  the same viewer filter: unreadable canonical upserts become byte-free removes and corrective
  snapshots omit unreadable elements.

## Read filtering

Pass a `canRead` hook to gate **reads** — what each viewer **receives**. Unlike client-side
hiding, the hub filters ops before they leave the server, so hidden elements never reach an
unauthorized client on either path: the live broadcast **and** the snapshot a client gets on join.

```ts
canRead({ userId, role, room, audience }) => boolean
```

`audience` is an opaque tag. The client proposes one on its outgoing upserts via `@fieldnotes/sync`'s
`resolveAudience` (e.g. `'dm'` / `'shared'`, derived from the app's layers), and the relay's own
`resolveAudience` decides the one that is stored. With **no** `canRead`, everyone sees everything.
`canRead` must return exactly `true` to admit; any other value or a throw withholds the element from
that viewer only.

A two-tier DM / player policy — the relay's `canRead` paired with the client's `resolveAudience`:

```ts
// relay
createSyncServer({
  port: 8080,
  authenticate: /* … supplies userId + role … */,
  canRead: ({ role, audience }) => audience !== 'dm' || role === 'dm',
  // The relay decides the stored tag: a DM's is kept, a player can neither hide nor reveal.
  resolveAudience: ({ role, element, currentElement }) =>
    role === 'dm' ? element.audience : (currentElement?.audience ?? 'shared'),
  // Players edit only their own visible elements and cannot clear the room.
  authorize: ({ role, userId, op, currentElement }) => {
    if (role === 'dm') return true;
    if (currentElement?.audience === 'dm') return false;
    if (op.kind === 'upsert') return !currentElement || currentElement.ownerId === userId;
    if (op.kind === 'remove') return currentElement?.ownerId === userId;
    return false;
  },
  canReadLayer: ({ role, layer }) => role === 'dm' || layer.id !== DM_LAYER_ID,
  authorizeLayer: ({ role }) => role === 'dm',
  resolvePresenceAudience: ({ role }) => (role === 'dm' ? 'dm' : undefined),
});

// client (@fieldnotes/sync)
new SyncClient({ store, transport, resolveAudience: (el) => layerOf(el) }); // → 'dm' | 'shared'
```

Moving an element between audiences re-evaluates visibility per viewer: a viewer who loses access
gets a synthetic **remove**, one who gains it gets an **add**.

`canRead` requires `canReadLayer`, `resolvePresenceAudience`, `resolveAudience` and `authorize`;
`createSyncServer` and `SyncHub` throw without them:

```
SyncHub: `canRead` requires `resolvePresenceAudience` (pass `() => undefined` to send presence to everyone)
SyncHub: `canRead` requires `canReadLayer` (pass `() => true` to send every layer to everyone)
SyncHub: `canRead` requires `resolveAudience` (pass `({ element }) => element.audience` to keep the client's tag and check it in `authorize`)
SyncHub: `canRead` or a plugin with `elementReadGate` requires `authorize` (pass `() => true` to let every member change and clear elements they cannot see)
```

The values in parentheses keep the behavior of releases before each check, with one difference: any
`authorize` hook also limits who may re-create a deleted id (see
[Element versions and tombstones](#element-versions-and-tombstones-0280)). The last two leave hidden
elements unprotected: with them any member can reveal, change or clear what `canRead` hides.

**Preconditions:**

- **Stable identity.** Meaningful policy needs a stable `userId`/`role` from `authenticate`; an
  anonymous connection (`allowAnonymous: true`) has `userId = connId`, which changes on reconnect.
- **Same read hooks on every instance.** Unlike `authorize`, which runs only on the instance that
  received the write, `canRead` and `canReadLayer` run on every instance, and each instance filters
  fanned-out ops for its own connections. Every relay instance needs the same read hooks, as well
  as the shared backend and shared fanout.
  `resolvePresenceAudience` runs on the origin instance only.
- **Labeling integrity.** `audience` arrives client-asserted, so
  `resolveAudience({ userId, role, room, element, currentElement }) => string | undefined` makes the
  hub the authority: its return value replaces the client's tag (`undefined` clears it) before
  `authorize`, storage and relay. A returned promise or other non-string counts as a throw: the op is
  denied, the sender gets a correction, and the rest of its batch goes through.
  A hook that returns `element.audience` for a sender you do not trust leaves the check to
  `authorize`, which **must** then reject an `upsert` whose `op.element.audience` the sender may not
  write to, and one whose audience differs from `currentElement.audience` unless the sender may
  move it.
- **Write rules.** `canRead` hides an element but does not protect it. `authorize` has to deny a
  `clear`, and an edit or remove of a hidden element (`currentElement.audience`), to members who may
  not make it.

### Presence

```ts
resolvePresenceAudience({ userId, role, room, lane, data }) => string | undefined
```

The origin instance resolves one audience per client presence frame, then sends the frame to the
viewers whose `canRead` admits it, locally and on every instance through the fanout. `lane` is the
frame's `data.kind` (`''` when it has none). `undefined` leaves the frame untagged. With
`canRead` set, every presence frame is checked by `canRead`, and an untagged frame is checked with
`audience: undefined`, the same as an untagged element. A throwing hook drops the frame. Server presence takes its audience from
`broadcastPresence(room, data, { audience })` (see
[Server-originated presence](#server-originated-presence)).

Return one audience per lane and role. Presence has no remove: a viewer that stops receiving a lane
keeps the last frame it saw, so a cursor that switches from `'shared'` to `'dm'` mid-session leaves a
stale overlay on the players' boards.

### Layers

```ts
canReadLayer({ userId, role, room, layer }) => boolean
```

The hub checks each layer definition per viewer before it leaves: in live ops, in snapshots and in
the corrections a sender gets. A viewer that could read a layer and no longer can receives a
`layer-remove`, one that gains it receives the definition, and one that never could receives
nothing, so the layer's name never reaches it. A throwing hook denies. Layer tombstones in
snapshots carry only an id and a version and reach every viewer; a live layer remove goes only to
viewers who could read the layer.

- **Consistency with `canRead`.** Keep the two hooks in step: an element on a layer a viewer cannot
  read must have an audience that viewer cannot read, or the viewer receives the element without
  its layer.
- **Pair it with `authorizeLayer`.** Deny a write to a layer the writer cannot read. Without an
  `authorizeLayer` hook the hub refuses such a write itself, but it accepts a write to an unused id,
  so a player who guesses a hidden layer's id can still learn that it exists. With a hook that
  allows the write, the hub's answer to a stale upsert tells the same.
- **Client side.** A viewer that loses a layer gets a `layer-remove`. The client's `applyLayer`
  should call `removeLayerDirect` for it; `removeLayer` moves that layer's elements to another layer
  and emits local edits that sync back to the room.

### Image sources

The hub refuses an image upsert whose `src` is not `https:`, `http:`, `data:image/` or a relative
URL, and answers the sender with a correction. An image already stored with another scheme is not
sent, in live ops, snapshots or corrections. `isAllowedImageSrcScheme` from `@fieldnotes/sync` is
the same check.

```ts
allowImageSrc({ src, userId, role, room }) => boolean
```

`allowImageSrc` runs after the scheme check and can narrow it further; returning `false` or throwing
refuses the upsert. The scheme check alone does not stop a player from making every viewer's
browser load an image from a host the player runs, which reveals viewers' IP addresses. Only an
`allowImageSrc` that limits hosts, or one that admits `data:` only, stops that:

```ts
allowImageSrc: ({ src }) => src.startsWith('https://assets.app.example/') || src.startsWith('data:'),
```

### Upgrading a cluster

Upgrade every relay instance together. An older instance ignores the `audience` a newer one puts on
fanned-out presence and the `prevLayer` it puts on layer ops, so its viewers receive presence and
layers the newer instances would hide.

An instance older than 0.33.0 never calls a plugin's `elementReadGate`, so it sends gated elements to
its own viewers. Turn a gate on only after every instance runs 0.33.0 (see [Domain plugins](#domain-plugins)).

A Redis `HubBackend` and cross-instance fan-out ship in [`@fieldnotes/sync-redis`](../sync-redis).

### Authority legacy-kind ownership

An `AuthorityExtension` may explicitly own `fog-meta` and `fog-patch` through `legacyKinds`.
Ownership is opt-in, immutable after room admission, included in exact capability negotiation, and
cannot overlap another extension or a generic kind. Unowned, malformed, oversized, throwing, or
foreign fog proposals fail before driver invocation; projected changes are accepted only from the
extension that owns that exact legacy kind. This does not activate a legacy VTT plugin or backend.

## Before production

- `authenticate`, with a stable `userId` and `role`. `allowAnonymous: true` is for development.
- `authorize`, deciding who may change, delete and clear elements. Without it any member can clear the room.
- `allowedOrigins`, listing the origins your app is served from.
- `resolveAudience`, so the hub, not the client, decides each element's audience.
- `resolvePresenceAudience` together with `canRead`, so cursors and drags on hidden content reach only
  viewers who may see it. Without `canRead` the hub ignores the audience and sends presence to every member.
- `canReadLayer`, so viewers do not receive hidden layers or their names.
- `allowImageSrc`, limited to your asset hosts (or `data:` only). The built-in scheme check alone does
  not stop an image from exposing viewers' IP addresses to a host a player runs.
- Every relay instance on 0.33.0 before you turn on a plugin with `elementReadGate`, such as fog with `seesUnderFog`.
- `maxBufferedBytes` above the size of your largest room's snapshot, if that is over the 16 MiB default.
- `onEvent`, so refusals, limits and errors reach your logs.
- A health check: `healthPath` with `port`, or `stats()` in your own handler with `server`.
- `maxElementsPerRoom`, if a room must not grow without bound.

The [deployment guide](https://fieldnotesjs.dev/docs/deploying-the-sync-server/) walks through these
and the reverse proxy in front of the relay.

## Domain plugins

`SyncHubOptions.plugins` installs ordered `ServerSyncPlugin` middleware. Plugins can register
codec-validated extension kinds, provide versioned snapshots, return sender-only corrections, and
choose local or shared fanout per accepted operation. The hub writes before it publishes, and
`process` may run up to 3 times for one op when a concurrent write conflicts, so keep side effects
in `broadcast` and `corrections`. Fog authorization and state application are supplied by
`createFogServerPlugin` from `@fieldnotes/vtt/server`, which requires `authorize` or
`allowAnyWriter: true`; the generic server has no runtime VTT dependency.

`filterSnapshot(snapshot, viewer)` redacts a plugin's snapshot per viewer, and
`filterOp(op, viewer)` redacts each op the plugin owns per recipient. The hub calls `filterOp` for
live relay, sender corrections and cross-instance fanout, where it runs on the receiving instance
for each local peer, so upgrade every instance together. `viewer` is a `PluginViewer`
(`userId`, `role`, `room`). Returning `null`, throwing, returning a promise or returning an op of
another kind withholds the frame from that recipient. `filterOp` must not mutate its input; return
a copy.

`elementReadGate(room, backend)` returns the gate in force for a room, an `ElementReadGate`
`(element, viewer) => boolean`, or `undefined` to gate nothing there. A viewer receives an
element only when `canRead` allows its audience and every gate returns exactly `true`; any other
value or a throw withholds it. The hub asks for the gate before the first local member of a room receives
anything, after it accepts an op the plugin owns or applies one from fanout, and when it builds a
snapshot. While no gate is loaded it sends no element. A gate must be pure and synchronous, and
the plugin must return the same function while its answer is unchanged: a new function makes the
hub re-check every element for every local viewer. It sends a remove for each element a viewer may
hold that the gates now deny, and the element to each viewer that may lack it and the gates now
allow. Stored elements and their versions do not change.

The hub requires `resolvePresenceAudience` with an `elementReadGate` plugin and throws without it.
It requires `authorize` too, because without it any member could change or clear the elements the gate
hides. The audience `resolvePresenceAudience` returns takes effect only when the host also passes `canRead`. Without `canRead`,
every member gets presence, including a DM's drag of a hidden token, so pass both to keep that drag
from players:

```text
SyncHub: a plugin with `elementReadGate` requires `resolvePresenceAudience` (pass `() => undefined` to send presence to everyone)
```

With several instances, an element update that arrives by fanout while the hub is re-checking a
room can be overwritten on a viewer by the older copy the re-check sends. The next op on that
element, or the next resync, corrects it. The re-check can also resend an element to a viewer who
already received it live after the gates began to allow it.

When the gates change more than 8 times before one re-check finishes, for example while the
room's op queue is backlogged, the hub stops tracking which viewer may hold what. The next re-check
sends a remove for every element the gates deny to every viewer `canRead` admits, including
elements that viewer never received. A viewer then learns the id, version and number of hidden
elements, but not their position or content.

Without such a gate, fog is a display aid: every client in the room receives the elements under
it. `createFogServerPlugin` with `seesUnderFog` installs one that withholds elements fully under
fog (see [Fog sync in `@fieldnotes/vtt`](../vtt#fog-sync)). To withhold any other element, give it an audience `canRead` denies
and hide its layer with `canReadLayer` (see [Layers](#layers)).

## Maintainer release check

From an installed workspace, pack the server into a release directory:

```bash
pnpm --filter @fieldnotes/sync-server pack --pack-destination <directory>
```

The `prepack` script rebuilds core, sync, then the server. Inspect each current archive's runtime
files and type declarations. With owner approval, publish the coordinated releases in dependency
order: core, sync, sync-server, then sync-redis. Packing verifies an
archive locally; it does not publish or establish registry availability.
