# Relay: layer limits, throwing hooks, unreadable Redis records

Packages: sync minor, sync-server minor, sync-redis minor
Roadmap: N40, N41, N42

## Breaking

- A room holds at most 1000 layers by default, counting removed layers until their removal expires. A new layer past that is refused and the sender's copy is removed. Set `maxLayersPerRoom` higher, or to `Infinity` for the old behavior.
- Layer ops count against `opsPerSecond` and `opBurst`, one each. A host that set these very low for elements may need to raise them.
- Layer removals expire after `tombstoneRetentionMs` (7 days by default) in `MemoryHubBackend` and `RedisHubBackend`, and in the hub's own memory when a backend has no layer methods. They used to stay forever.
- The relay stores and forwards only the layer fields it knows (`id`, `name`, `visible`, `locked`, `order`, `opacity`). Keep other data about a layer in your own store.
- `SyncHub.handleMessage` no longer rejects when `authorize`, `resolveAudience` or `authorizeLayer` throws. Listen for the `error` event in `onEvent` instead; `where` is the hook's name. The hub also no longer passes itself as `this` to these hooks.

## Added

- `maxLayersPerRoom` on `createSyncServer` and `SyncHub`, and a `layer-quota` event (`connectionId`, `room`, `count`) for each refused layer.
- Optional `tombstoneRetentionMs` and `countLayerRecords(room)` on `HubBackend`. A custom backend that expires layer removals, or wraps one that does, must expose `tombstoneRetentionMs`; otherwise a returning client can bring a removed layer back. Without `countLayerRecords` the hub reads all layer records for each new layer.
- The relay's capabilities frame carries `tombstoneRetentionMs`.

## Fixed

- A client that was away for about as long as the relay keeps removals no longer brings back a layer someone removed in the meantime. It drops the layer and tells the app through `applyLayer`. Layers created while away are still sent.
- One member could fill a room with layer data without reaching any limit.
- A throwing `authorize`, `resolveAudience` or `authorizeLayer` now denies that one op: the sender gets a correction, the rest of its batch goes through, and the relay emits an `error` event. Before, the sender kept a change nobody else had, and the rest of its batch was dropped. A rejected promise from an async `resolveAudience` could also stop the process.
- A record in Redis that the relay could not read blocked clearing the room and any write to that element. The same happened to a valid element whose text contained half of an emoji.
- Removing a layer the relay does not know is answered the same way as removing one hidden by `canReadLayer`, so the answer no longer shows which ids exist.

## Upgrade order

- Upgrade browser clients before or together with the relay. An older client that returns after the relay dropped a removal still sends the layer again. A new client works with an older relay, which never drops removals.
- Upgrade all relay instances that share a Redis together. Rooms already in Redis stay readable. Layer removals stored by older versions start their 7 days when a client next joins the room, so a room that already holds 1000 or more layer records takes no new layers until they expire, unless `maxLayersPerRoom` is raised.

## Docs

- `packages/sync-server/README.md`, Resource limits: `opsPerSecond` and `opBurst` count element and layer ops.
- `packages/sync-server/README.md`, after Room quota: "### Layer quota. `maxLayersPerRoom` (1000 by default) caps the layers in a room, including removed ones until their removal expires after `tombstoneRetentionMs`. A new layer past the limit is not stored or relayed, the sender gets a correction that removes it, and the server emits a `layer-quota` event. Changes to existing layers still pass. Because removals count, a member who may create layers can use up the limit by creating and removing them, and new layers are then refused until those removals expire. Use `authorizeLayer` to decide who may create layers. Across several instances the limit is approximate."
- `packages/sync-server/README.md`, `onEvent` list: add `layer-quota` (`count`), and say that `error` also reports a throwing `authorize`, `resolveAudience` or `authorizeLayer`, with the hook's name in `where`.
- `packages/sync-server/README.md`, Element versions and tombstones: `tombstoneRetentionMs` applies to layers too; add the two optional `HubBackend` members.
- `packages/sync-redis/README.md`, Expiry: `tombstoneRetentionMs` also applies to removed layers.
- `website/content/docs/deploying-the-sync-server.md`, limits table: change the `opsPerSecond` row to "2000, 4000 element and layer ops", and add `maxLayersPerRoom` | 1000, removed layers included | the new layer is refused and the sender's board is corrected.
- `website/content/docs/multiplayer.md`, after the `authorize` paragraph: "If `authorize` or `resolveAudience` throws, the relay treats that change as denied and reports the error through `onEvent`."
