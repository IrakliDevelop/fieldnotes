# Sync without a relay: restarting a client with the same id

Packages: sync minor

## Added

- `session` on the `capabilities` op: an optional string that changes each time a client starts or reconnects. Older clients and relays ignore it.

## Changed

- A snapshot from another client no longer removes local elements it lacks. They are kept and sent to the others, unless `resolveLocalOnly` discards them. Snapshots from the relay still remove them, as before.

## Fixed

- Without a relay, a client that stopped and started again with the same `clientId`, or a page that reloaded with a stored one, never synced again. Now the other clients answer it and edits go both ways. All open clients need this version: next to an older one, a restarted client still does not sync.
- With three or more clients and no relay, elements could disappear from a client that had just joined.
- Without a relay, a client that cleared its board before its first snapshot, then stopped and started, ignored the board it received.

## Docs

- `packages/sync/README.md`, Capability handshake: "Each start sends a new `session` value next to the capabilities. Other clients answer each client and session once, so a restarted client with the same `clientId` is answered again."
- `packages/sync/README.md`, Zero-infra proof: BroadcastChannel, add: "A tab that closes or reloads can come back with the same `clientId`. An element deleted on a client while it is stopped comes back when it starts again. A deletion can also come back if every client that knew about it has reloaded."
- `packages/sync/README.md`, the paragraph on versions and tombstones: limit the sentence that a reconnecting peer no longer brings back a deleted element to clients of a relay, and point to the limits above for clients without one.
