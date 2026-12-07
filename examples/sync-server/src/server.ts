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

function logEvent(event: SyncServerEvent): void {
  if (event.type !== 'error') return writeLine(event);
  const { error, ...rest } = event;
  writeLine(
    error instanceof Error
      ? { ...rest, errorName: error.name, errorMessage: error.message }
      : { ...rest, errorMessage: String(error) },
  );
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
  await Promise.all([hash.connect(), publisher.connect(), subscriber.connect()]);
  return { hash, publisher, subscriber };
}

const redis = config.redisUrl === undefined ? undefined : await connectRedis(config.redisUrl);

const server = createSyncServer({
  port: config.port,
  allowedOrigins: config.allowedOrigins,
  healthPath: config.healthPath,
  maxElementsPerRoom: config.maxElementsPerRoom,
  authenticate,
  onEvent: logEvent,
  ...(redis && {
    backend: new RedisHubBackend(redis.hash),
    fanout: new RedisHubFanout(redis.publisher, redis.subscriber),
  }),
});

writeLine({
  type: 'listening',
  port: config.port,
  healthPath: config.healthPath,
  backend: redis ? 'redis' : 'memory',
});

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await server.close();
  if (redis)
    await Promise.all([redis.hash.close(), redis.publisher.close(), redis.subscriber.close()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
