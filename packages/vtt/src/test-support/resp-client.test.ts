import { createServer } from 'node:net';
import type { AddressInfo, Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { RespClient } from './resp-client';

const PING = '*1\r\n$4\r\nPING\r\n';
let server: Server | undefined;
let client: RespClient | undefined;

afterEach(async () => {
  client?.destroy();
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
});

// A loopback server that answers once all three commands arrived, in one write.
async function serverReplying(chunk: string): Promise<string> {
  server = createServer((socket) => {
    let received = '';
    socket.on('data', (data) => {
      received += data.toString();
      if (received.length === PING.length * 3) socket.write(chunk);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return `redis://127.0.0.1:${port}`;
}

describe('RespClient', () => {
  it('rejects only the callers whose reply is an error and keeps the replies behind them', async () => {
    client = new RespClient();
    await client.connect(
      await serverReplying('-NOSCRIPT No matching script\r\n*2\r\n+a\r\n-ERR inner\r\n+PONG\r\n'),
    );
    const replies = await Promise.allSettled([
      client.command(['PING']),
      client.command(['PING']),
      client.command(['PING']),
    ]);
    expect(
      replies.map((reply) => (reply.status === 'fulfilled' ? reply.value : reply.reason)),
    ).toEqual([new Error('NOSCRIPT No matching script'), new Error('ERR inner'), 'PONG']);
  });
});
