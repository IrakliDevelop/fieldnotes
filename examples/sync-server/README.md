# Field Notes sync server example

A Node relay built on `@fieldnotes/sync-server`, configured by environment variables, with
a Dockerfile for running it behind a reverse proxy. Rooms live in memory unless `REDIS_URL` is
set, in which case `@fieldnotes/sync-redis` stores them in Redis and relays live ops between
instances.

For TLS, proxy headers and scaling, see the
[deployment guide](https://fieldnotesjs.dev/docs/deploying-the-sync-server/).

> **The shared-secret authentication is a stand-in.** Every client presents the same
> `SYNC_TOKEN`, and the relay gives each socket a random user id with the role `member`. Anyone
> holding the token can join any room. Before real users connect, replace `authenticate` in
> `src/server.ts` with a check of your own sessions, and add `authorize` and `canRead` hooks if
> users should not all see and edit everything.

## Variables

| Variable                | Required | Default    | Meaning                                                                  |
| ----------------------- | -------- | ---------- | ------------------------------------------------------------------------ |
| `ALLOWED_ORIGINS`       | yes      |            | Comma-separated browser origins allowed to open a socket                 |
| `SYNC_TOKEN`            | yes      |            | Shared secret, at least 32 characters                                    |
| `PORT`                  | no       | `8080`     | Port for WebSocket upgrades and the health path                          |
| `HEALTH_PATH`           | no       | `/healthz` | `GET` returns the relay's counts as JSON, 503 while shutting down        |
| `REDIS_URL`             | no       |            | Redis connection URL; rooms stay in process memory when unset            |
| `MAX_ELEMENTS_PER_ROOM` | no       | no limit   | Live elements a room may hold; a create past it is refused to its sender |
| `CLIENT_ADDRESS_HEADER` | no       |            | Header your proxy sets to the client's address, such as `x-real-ip`      |

`CLIENT_ADDRESS_HEADER` keys the per-address cap of 64 sockets on that header instead of the
socket address, which behind a proxy is the proxy's for every client. Set it only when the relay's
port is reachable only from a proxy that overwrites this header; otherwise a client can set the
header itself and get past the cap.

The relay exits at startup with a message naming the variable when one is missing or malformed.
Generate a token that is safe in a `Sec-WebSocket-Protocol` header, for example
`openssl rand -hex 32`.

## Run with Docker

Build from the repository root, since the image compiles the workspace packages. The build needs
BuildKit (the default since Docker 23 with buildx; on older engines set `DOCKER_BUILDKIT=1`): the
legacy builder ignores `Dockerfile.dockerignore` and sends the whole repository as the build
context.

```bash
docker build -f examples/sync-server/Dockerfile -t fieldnotes-sync-server .
docker run --rm -p 8080:8080 \
  -e ALLOWED_ORIGINS=http://localhost:5173 \
  -e SYNC_TOKEN="$(openssl rand -hex 32)" \
  fieldnotes-sync-server
```

Check that it is up:

```bash
curl http://localhost:8080/healthz
# {"connections":0,"pendingAuth":0,"rooms":0,"shuttingDown":false}
```

The container runs as the `node` user, reports health to Docker through the same path, and
closes its sockets and Redis clients on `SIGTERM` (`docker stop`). It writes one JSON line to
stdout per server event (for example a connection opening or closing, a rejected upgrade, a limit
or an error) and per Redis client error. The lines carry no token and no client address.

## Run without Docker

```bash
pnpm --filter fieldnotes-sync-server-example build
ALLOWED_ORIGINS=http://localhost:5173 SYNC_TOKEN=... pnpm --filter fieldnotes-sync-server-example start
```

`dev` runs `src/server.ts` through `tsx` without a build step.

## Connect a client

Pass the room in the URL and the token as a WebSocket subprotocol, which keeps it out of proxy
access logs:

```ts
import { bearerSubprotocols, WebSocketTransport } from '@fieldnotes/sync';

const transport = new WebSocketTransport('wss://sync.example.com/?room=my-board', {
  protocols: bearerSubprotocols(token),
});
```

The relay also accepts an `Authorization: Bearer` header from non-browser clients.
[Multiplayer](https://fieldnotesjs.dev/docs/multiplayer/#connect-a-board) shows how to connect
`SyncClient` to a board.
