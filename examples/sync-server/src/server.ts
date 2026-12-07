import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createClient } from 'redis';
import {
  createSyncServer,
  type CreateSyncServerOptions,
  type SyncServerEvent,
} from '@fieldnotes/sync-server';
import { RedisHubBackend, RedisHubFanout } from '@fieldnotes/sync-redis';
import { readConfig } from './config.js';

const config = readConfig(process.env);
const expectedDigest = createHash('sha256').update(config.syncToken).digest();

function writeLine(record: object): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

// Name and message only: a raw error object can carry connection details.
function errorFields(error: unknown): { errorName?: string; errorMessage: string } {
  return error instanceof Error
    ? { errorName: error.name, errorMessage: error.message }
    : { errorMessage: String(error) };
}

function logEvent(event: SyncServerEvent): void {
  if (event.type !== 'error') return writeLine(event);
  const { error, ...rest } = event;
  writeLine({ ...rest, ...errorFields(error) });
}

// A stand-in: one shared secret for every client. A real host verifies its own sessions here.
const authenticate: CreateSyncServerOptions['authenticate'] = ({ token }) => {
  if (token === undefined) return null;
  // Digests make the lengths equal; timingSafeEqual throws on unequal lengths.
  const presented = createHash('sha256').update(token).digest();
  return timingSafeEqual(presented, expectedDigest)
    ? { userId: randomUUID(), role: 'member' }
    : null;
};

async function connectRedis(url: string) {
  const hash = createClient({ url });
  const publisher = createClient({ url });
  // Redis forbids other commands on a subscribed connection, so the subscriber is dedicated.
  const subscriber = publisher.duplicate();
  // node-redis throws on an unhandled 'error' (e.g. a Redis restart), which would exit the relay.
  for (const [name, client] of [
    ['hash', hash],
    ['publisher', publisher],
    ['subscriber', subscriber],
  ] as const) {
    client.on('error', (error: unknown) =>
      writeLine({ type: 'redis-error', client: name, at: Date.now(), ...errorFields(error) }),
    );
  }
  await Promise.all([hash.connect(), publisher.connect(), subscriber.connect()]);
  return { hash, publisher, subscriber };
}

let closing = false;
const open: {
  server?: ReturnType<typeof createSyncServer>;
  redis?: Awaited<ReturnType<typeof connectRedis>>;
} = {};
// Installed before Redis connects: as PID 1 in a container, Node ignores SIGTERM without a handler.
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    await open.server?.close();
    const { redis } = open;
    if (redis)
      await Promise.all([redis.hash.close(), redis.publisher.close(), redis.subscriber.close()]);
  } catch (error) {
    writeLine({ type: 'error', where: 'shutdown', at: Date.now(), ...errorFields(error) });
    process.exit(1);
  }
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

// Behind a proxy every socket has the proxy's address, which would share one per-address cap.
const clientAddress: CreateSyncServerOptions['clientAddress'] = (req) => {
  const header = config.clientAddressHeader;
  const raw = header === undefined ? undefined : req.headers[header];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value?.split(',')[0]?.trim() || req.socket.remoteAddress;
};

const redis = config.redisUrl === undefined ? undefined : await connectRedis(config.redisUrl);
open.redis = redis;

const server = createSyncServer({
  port: config.port,
  allowedOrigins: config.allowedOrigins,
  healthPath: config.healthPath,
  maxElementsPerRoom: config.maxElementsPerRoom,
  clientAddress,
  authenticate,
  onEvent: logEvent,
  ...(redis && {
    backend: new RedisHubBackend(redis.hash),
    fanout: new RedisHubFanout(redis.publisher, redis.subscriber),
  }),
});
open.server = server;

writeLine({
  type: 'listening',
  port: config.port,
  healthPath: config.healthPath,
  backend: redis ? 'redis' : 'memory',
});
