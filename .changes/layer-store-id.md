# Layers survive a relay that lost its store

Packages: sync minor, sync-server minor, sync-redis minor
Roadmap: N42

## Added

- Optional `layerStoreId(room)` on `HubBackend`: a random id that changes when the room's layer records are lost. The relay sends it to every member as `layerStoreId` on the `snapshot` op. `MemoryHubBackend` and `RedisHubBackend` provide it. A custom backend that expires layer removals should provide it too, and a wrapper should forward it; without it, a client that was offline for about as long as removals are kept can still drop layers nobody removed after the backend lost its data.
- `LayerLedger.swapLayerStoreId(id)`, used by `SyncClient` to remember the id of the last snapshot.

## Changed

- When the id did not change, the client now also drops removed layers if the room is completely empty. Before, it sent them back.
- `RedisHubBackend` stores the id as one extra field in the room's layers hash, also for a room without layers, so joining an empty room now creates that hash. It follows `ttlSeconds` like the other room keys. A script that reads the hash directly should skip fields whose value is not JSON.
- A Redis restored from an older dump keeps its id, so clients cannot tell that it lacks layers written after the dump.
- If relays of this and an older version share one Redis for a while, the older ones count the id as one layer toward `maxLayersPerRoom`.

## Fixed

- A client that stayed open but was offline for about as long as the relay keeps removals no longer drops layers nobody removed when the relay lost its layers in the meantime and someone else has already written to the room. It compares the relay's layer store id with the one it saw last, and when the id changed it keeps its layers and sends them again. This removes the limit described in the first Fixed entry of `relay-limits.md`; leave that sentence out of the changelog.

## Upgrade order

- Clients and relays can be upgraded in either order; for relays that share a Redis, follow `relay-layer-fanout-cas.md` and upgrade them together. The fix works once both the client and the relay are upgraded; with either one older, behavior stays as before. The first time an upgraded client returns to an upgraded relay it keeps all its layers, so a layer removed during that one absence can come back.

## Docs

- `packages/sync-server/README.md`, Element versions and tombstones: add `layerStoreId(room)` to the optional `HubBackend` members, with the text "Return a random id that changes when the room's layer records are lost, for example after a restart of an in-memory store. A client that was away for a long time keeps its layers when the id changed. Every member sees the id."
- `packages/sync-redis/README.md`, Expiry: "The room's layers hash also holds a layer store id, so it exists for a room without layers once someone has joined."
