# Relay: a late layer change no longer replaces a newer one

Packages: sync-server patch, sync-redis patch

## Changed

- `HubBackend.applyLayerRecord` may resolve to the newer stored record when it refuses a write. Custom backends that resolve to nothing keep working, but they must still refuse older writes atomically to be safe with several relays.

## Fixed

- With several relays on one Redis, a layer change that arrived late could replace a newer one, so a renamed or removed layer could come back after a reload. Now the newer change stays.

## Upgrade order

- Upgrade all relays that share a Redis, both `sync-server` and `sync-redis` together. An older relay can still overwrite a newer layer.
- `sync-redis` from this release needs the `sync-server` from this release; with an older one TypeScript rejects `RedisHubBackend` as a `HubBackend`. The release must raise the `@fieldnotes/sync-server` peer floor of `sync-redis` to this release.

## Docs

- `packages/sync-server/README.md`, `HubBackend` contract: "`applyLayerRecord` must not replace a stored record that is newer by (version, editor); it writes nothing and resolves to that record instead. A backend that resolves to nothing must still refuse older writes atomically to be safe with several relays."
- `docs/wiki/packages/sync-server.md`: `applyLayerRecord` returns `Promise<LayerRecord | void>`.
