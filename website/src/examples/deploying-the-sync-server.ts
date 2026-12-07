import { createServer } from 'node:http';
import { createSyncServer, type Authenticate } from '@fieldnotes/sync-server';

interface Logger {
  info(record: object): void;
  error(record: object): void;
}

interface Metrics {
  increment(name: string): void;
}

export function behindProxy(authenticate: Authenticate): () => Promise<void> {
  // #region client-address
  const { close } = createSyncServer({
    port: 8080,
    authenticate,
    allowedOrigins: ['https://app.example'],
    // Your proxy sets X-Real-IP and overwrites any value a client sent.
    clientAddress: (req) => {
      const address = req.headers['x-real-ip'];
      return typeof address === 'string' ? address : req.socket.remoteAddress;
    },
  });
  // #endregion client-address
  return close;
}

export function withEvents(
  authenticate: Authenticate,
  logger: Logger,
  metrics: Metrics,
): () => Promise<void> {
  // #region events
  const { close } = createSyncServer({
    port: 8080,
    authenticate,
    healthPath: '/healthz',
    onEvent: (event) => {
      metrics.increment(`sync.${event.type}`);
      if (event.type !== 'error') return logger.info(event);
      const { error, ...rest } = event;
      logger.error({ ...rest, message: error instanceof Error ? error.message : String(error) });
    },
  });
  // #endregion events
  return close;
}

export function ownServer(authenticate: Authenticate): void {
  // #region health
  const http = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') return void res.writeHead(404).end();
    const stats = relay.stats();
    res.writeHead(stats.shuttingDown ? 503 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(stats));
  });
  const relay = createSyncServer({ server: http, authenticate });
  http.listen(8080);
  process.once('SIGTERM', () => {
    void relay.close().then(() => http.close());
  });
  // #endregion health
}
