---
title: Deploying the sync server
description: By the end of this page you have the relay behind TLS with its limits set, its events in your logs, a health check, and a plan for running more than one instance.
group: Guides
order: 11
---

This page starts from the relay in [Multiplayer](/docs/multiplayer/). Every option on this page is a `createSyncServer` option and needs `@fieldnotes/sync-server` 0.35.0 or newer.

## Before you expose it

- [`authenticate`](/docs/multiplayer/#sign-people-in), returning a stable `userId` and a `role`. `allowAnonymous: true` lets anyone who can reach the port join any room.
- [`authorize`](/docs/multiplayer/#decide-who-may-change-what), deciding who may change, delete and clear elements. Without it any member can clear the room.
- [`allowedOrigins`](/docs/multiplayer/#sign-people-in), listing the origins your app is served from.
- [`resolveAudience`](/docs/multiplayer/#send-each-person-only-what-they-may-see), so the relay decides each element's audience instead of trusting the tag a client sends.
- [`canRead`, `canReadLayer` and `resolvePresenceAudience`](/docs/multiplayer/#send-each-person-only-what-they-may-see), if some people must not see some elements, layers or cursors.
- `allowImageSrc`, limited to your asset hosts.
- `onEvent`, so refusals and limits reach your logs.
- A health check, from `healthPath` or from `stats()`.
- `maxElementsPerRoom`, if one room must not grow without bound.
- `maxBufferedBytes` left at 16 MiB, unless a snapshot of your largest room is bigger.

The [sync-server README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/sync-server/README.md#before-production) keeps the full list.

## TLS and the reverse proxy

The relay speaks plain `ws://`. Put TLS on a reverse proxy in front of it, so browsers connect with `wss://`. The proxy has to pass the WebSocket upgrade on, which takes the `Upgrade` and `Connection` headers. With nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:8080;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header X-Real-IP $remote_addr;
}
```

The relay pings every socket every 30 seconds (`heartbeatIntervalMs`) and drops a socket that missed the last ping. Keep the proxy's idle timeout above that interval, or the proxy closes quiet sockets first. nginx's `proxy_read_timeout` is 60 seconds unless you set it.

## The client address

The per-address cap, `maxConnectionsPerIp` (64 by default), keys on the socket's remote address. Behind a proxy that is the proxy's address for every connection, so one cap covers everyone. Pass `clientAddress` to read the address the proxy forwards:

::code{example="deploying-the-sync-server" region="client-address"}

Set `clientAddress` only behind a proxy you control that overwrites the header, and make the relay's port reachable only from that proxy. Otherwise a client can set the header itself and get past the per-address cap. Returning `undefined` exempts a connection from the per-address cap.

## Limits

All of these are per connection unless the table says otherwise. The [sync-server README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/sync-server/README.md#resource-limits) lists every default.

| Option                                          | Default                                                   | Over the limit                                               |
| ----------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| `maxMessageBytes`                               | 1 MiB                                                     | closes with 1009                                             |
| `messagesPerSecond`, `messageBurst`             | 120, 240                                                  | closes with 4408                                             |
| `bytesPerSecond`, `byteBurst`                   | 4 MiB, 8 MiB                                              | closes with 4408                                             |
| `opsPerSecond`, `opBurst`                       | 2000, 4000 element ops, and layer ops from 0.36.0         | closes with 4408                                             |
| `snapshotsPerSecond`, `snapshotBurst`           | 2, 30 snapshot requests and clears                        | closes with 4408                                             |
| `maxPendingAuthMessages`, `maxPendingAuthBytes` | 100, 2 MiB held while `authenticate` runs                 | closes with 4408                                             |
| `maxConnectionsPerIp`                           | 64 per address                                            | the new socket closes with 4429                              |
| `maxConnectionsPerRoom`                         | 256 per room, sockets waiting for `authenticate` included | the new socket closes with 4429                              |
| `maxBufferedBytes`                              | 16 MiB of unsent data                                     | closes with 1013 `slow consumer`                             |
| `maxElementsPerRoom`                            | off                                                       | the create is refused and the sender's board is corrected    |
| `maxLayersPerRoom` (0.36.0)                     | 1000, removed layers included                             | the new layer is refused and the sender's board is corrected |

`maxBufferedBytes` closes a connection whose unsent data is over the limit when the relay next sends to it. It checks the data already waiting, so one frame of any size still goes out. A snapshot of 10,000 elements measured 3,792,596 bytes (about 3.6 MiB) in the [backpressure test](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/sync-server/src/backpressure.e2e.test.ts). The relay ends the socket right after the close frame, so the client usually sees code 1006, and `WebSocketTransport` reconnects. With [`framePolicy`](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/sync-server/README.md#per-frame-policy) (which `authority` needs), the frame budget bounds each connection instead: 64 frames or 4 MiB per connection and 256 frames or 16 MiB per room.

`maxElementsPerRoom` counts live elements, so updates and deletes still pass at the limit. The [sync-server README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/sync-server/README.md#room-quota) lists what it does not cover.

### Close codes

| Code | Reason                                | When                                                                                                                                                                               |
| ---- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1001 | `server shutting down`                | `close()` was called                                                                                                                                                               |
| 1009 | none, or `message too large`          | A message over `maxMessageBytes`                                                                                                                                                   |
| 1013 | `slow consumer`                       | Unsent data over `maxBufferedBytes`                                                                                                                                                |
| 1013 | `resync required`                     | With `framePolicy`: the policy threw or returned something other than a boolean, a frame missed its 5-second deadline, or the frame budget was full. Also used by authority rooms  |
| 4400 | `room required` or `invalid room`     | No `room`, a `room` that is not 1 to 64 letters, digits, `_` or `-`, or a request target that does not parse as a URL                                                              |
| 4401 | `unauthorized`                        | `authenticate` returned `null` or threw, or the token's `expiresAt` passed                                                                                                         |
| 4403 | `forbidden`                           | The `framePolicy` hook returned `false`, or in an authority room the driver's `readEvidence` answered `forbidden` for a change being replayed to the socket                        |
| 4406 | `upgrade required`                    | The client sent old or changed capabilities, or sent none within 5 seconds. In an authority room, and in any room before 0.35.1, also any other frame sent before its capabilities |
| 4408 | `rate limit exceeded`                 | Message, byte, element or layer op, or snapshot rate                                                                                                                               |
| 4408 | `authentication queue limit exceeded` | Too much sent while `authenticate` ran                                                                                                                                             |
| 4429 | `too many connections`                | `maxConnectionsPerIp` or `maxConnectionsPerRoom` reached, or `clientAddress` threw (0.35.1 and newer)                                                                              |

`WebSocketTransport` from `@fieldnotes/sync` does not reconnect after a code from 4000 to 4999. Before the upgrade, `allowedOrigins` refuses a browser from another origin with HTTP 403.

## Events in your logs

`onEvent` receives one event per connection opened or closed, refusal, limit and error. Each event has a `type` and a timestamp `at`:

| `type`              | Fields                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `connection-open`   | `connectionId`, `room`, `userId`, `role`                                                                                 |
| `connection-close`  | the same, plus `code`, `reason` and `durationMs`                                                                         |
| `rejected`          | `stage` (`origin`, `room`, `cap`, `auth`, `capabilities` or `expired`), `code`, and `room` once the room name is valid   |
| `limit`             | `kind` (`message-rate`, `byte-rate`, `op-rate`, `snapshot-rate`, `message-size` or `auth-queue`), `connectionId`, `room` |
| `backpressure`      | `connectionId`, `room`, `bufferedBytes`                                                                                  |
| `quota`             | `connectionId`, `room`, `count`                                                                                          |
| `layer-quota`       | `connectionId`, `room`, `count` (0.36.0 and newer)                                                                       |
| `room-open`         | `room`, when the first connection joins a room on this instance (authority rooms excluded)                               |
| `room-idle-evicted` | `room`, when `roomIdleTimeoutMs` frees it                                                                                |
| `error`             | `where`, `error`                                                                                                         |

This hook counts every event and logs it, with only the message of an error:

::code{example="deploying-the-sync-server" region="events"}

- Events carry no element or presence data, tokens or client addresses. `userId`, `role` and room names do appear.
- `reason` on `connection-close` is the close frame's text, which the client can choose. Treat it as untrusted.
- `error` carries the raw error. The message of a backend or plugin error can contain element data. The hook above logs only the message; drop it too if your backend's errors quote stored data.
- The hook runs synchronously on the relay's path. A throw does not reach the relay. The server and the hub each log their first throw with `console.error` and ignore later ones, so a throwing hook writes up to two lines. Without `onEvent`, the relay logs `error` events with `console.error` and drops the rest.
- A socket whose token expires after it joined, or one refused with 4406 outside an authority room, was admitted first, so its events are `connection-open`, then `rejected`, then `connection-close`. With `framePolicy`, the 4406 `rejected` event can come after `connection-close`.

Some closes have no event of their own. An admitted socket still gets `connection-close` with the code:

- 1001 at shutdown
- 4403 from `framePolicy`
- 4406 and 4403 in an authority room
- 1013 from `framePolicy` or an authority room, except a full frame budget, which emits `backpressure`
- A socket the heartbeat drops, which closes with 1006

## Health check

With `port`, set `healthPath` and the relay answers `GET` on that path itself. The example above uses `/healthz`. The answer is the JSON of `stats()`:

```json
{ "connections": 3, "pendingAuth": 0, "rooms": 1, "shuttingDown": false }
```

- The status is 200, or 503 once `close()` has been called, so a load balancer can take the instance out during the drain.
- Another method on the path gets 405, another path gets 426, and a target that does not parse as a URL gets 400. WebSocket upgrades work on every path.
- `healthPath` must start with `/`. With `server` instead of `port`, `createSyncServer` throws.
- Anyone who can reach the path reads the connection and room counts, without authentication. Block the path at the proxy if those counts are private.

`connections` counts admitted sockets and `pendingAuth` the sockets waiting for `authenticate`. `rooms` counts rooms with a connection on this instance and leaves out authority rooms.

When you pass your own `server`, answer health from `stats()` in your own request handler:

::code{example="deploying-the-sync-server" region="health"}

## Shutting down

Call `close()` when the process receives `SIGTERM`. It stops accepting sockets, closes each open one with 1001, and waits up to `shutdownGraceMs` (5000 by default) before ending the rest. Calling it again returns the same promise. With `healthPath`, the health server answers 503 during that wait and closes after it. A `server` you passed in stays open; close it yourself after `close()` resolves, as the health sample does. Give the process more time than `shutdownGraceMs` to exit before your platform kills it.

## The example server and its Dockerfile

[`examples/sync-server`](https://github.com/IrakliDevelop/fieldnotes/tree/master/examples/sync-server) is a relay configured by environment variables: allowed origins, a shared token, the port, the health path, a Redis URL, the room quota and the client address header. It writes each event to stdout as one JSON line and closes on `SIGTERM`. Its Dockerfile builds the packages from the repository, runs as the `node` user and reports health to Docker through `HEALTH_PATH`.

Its authentication is a stand-in: every client presents the same token, and anyone holding it can join any room. Replace `authenticate` with a check of your own sessions before real users connect.

## More than one instance

Run several relays with `RedisHubBackend` as `backend` and `RedisHubFanout` as `fanout` from `@fieldnotes/sync-redis`, as [Multiplayer](/docs/multiplayer/#keep-rooms-in-redis) shows. Rooms then live in Redis and every instance relays every live change. Give every instance the same hooks and the same version of `@fieldnotes/sync-server`. Add an `'error'` listener to each Redis client: node-redis throws an unhandled client error, which ends the process.

What this does not guarantee:

- Redis pub/sub keeps nothing for a subscriber that is not connected. While an instance's subscriber connection is down, its clients miss changes made on other instances until they rejoin or the element changes again.
- `maxElementsPerRoom` is approximate across instances. Each instance counts and then writes, so two instances can both accept the last create.
- `maxConnectionsPerIp`, `maxConnectionsPerRoom` and `stats()` count the sockets on one instance only.
