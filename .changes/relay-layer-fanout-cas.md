# Relay: a late layer change no longer replaces a newer one

Packages: sync-server patch, sync-redis patch

## Changed

- `HubBackend.applyLayerRecord` may resolve to the newer stored record when it refuses a write. Custom backends that resolve to nothing keep working, but only a backend that refuses older writes atomically is safe when several relays share it.

## Fixed

- With several relays on one Redis, a layer change that arrived late could replace a newer one, so a renamed or removed layer could come back after a reload. Now the newer change stays.

## Upgrade order

- Upgrade all relays that share a Redis, both `sync-server` and `sync-redis` together. An older relay can still overwrite a newer layer.

## Docs

- `packages/sync-server/README.md`, `HubBackend` contract: "`applyLayerRecord` must not replace a stored record that is newer by (version, editor); it writes nothing and resolves to that record instead. A backend that resolves to nothing always writes, which is safe only for a single relay."
