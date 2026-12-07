/** Relay settings read from the environment. */
export interface Config {
  port: number;
  allowedOrigins: string[];
  syncToken: string;
  redisUrl: string | undefined;
  healthPath: string;
  maxElementsPerRoom: number | undefined;
  /** Lower-case header a trusted proxy sets to the client address; unset uses the socket address. */
  clientAddressHeader: string | undefined;
}

function positiveInteger(name: string, value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return Number(value);
}

/** Reads and validates the relay settings; throws naming the variable that is missing or malformed. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const port = env.PORT === undefined ? 8080 : positiveInteger('PORT', env.PORT);
  if (port > 65535) throw new Error(`PORT must be at most 65535, got ${port}`);

  const allowedOrigins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin !== '');
  if (allowedOrigins.length === 0) {
    throw new Error('ALLOWED_ORIGINS is required: a comma-separated list of browser origins');
  }

  const syncToken = env.SYNC_TOKEN ?? '';
  if (syncToken.length < 32)
    throw new Error('SYNC_TOKEN is required and must be at least 32 characters');

  const healthPath = env.HEALTH_PATH ?? '/healthz';
  if (!healthPath.startsWith('/'))
    throw new Error(`HEALTH_PATH must start with "/", got "${healthPath}"`);

  const maxElements = env.MAX_ELEMENTS_PER_ROOM;
  // Node lower-cases incoming header names.
  const clientAddressHeader = env.CLIENT_ADDRESS_HEADER?.trim().toLowerCase();
  return {
    port,
    allowedOrigins,
    syncToken,
    redisUrl: env.REDIS_URL,
    healthPath,
    maxElementsPerRoom:
      maxElements === undefined ? undefined : positiveInteger('MAX_ELEMENTS_PER_ROOM', maxElements),
    clientAddressHeader: clientAddressHeader || undefined,
  };
}
