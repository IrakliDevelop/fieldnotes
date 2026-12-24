import { Socket } from 'node:net';
import type { RedisHashClient } from '@fieldnotes/sync-redis';

export type RespValue = string | number | Buffer | null | readonly RespValue[];

// An error reply belongs to one caller, so it is parsed as a value, not thrown.
type RespReply = string | number | Buffer | null | Error | RespReply[];

interface RespParsed {
  readonly value: RespReply;
  readonly cursor: number;
}

/** The reply, or the first error reply in it. */
function settle(reply: RespReply): RespValue | Error {
  if (!Array.isArray(reply)) return reply;
  const values: RespValue[] = [];
  for (const item of reply) {
    const value = settle(item);
    if (value instanceof Error) return value;
    values.push(value);
  }
  return values;
}

function parseResp(buffer: Buffer, cursor = 0): RespParsed | undefined {
  if (cursor >= buffer.length) return undefined;
  const prefix = String.fromCharCode(buffer[cursor] ?? 0);
  const end = buffer.indexOf('\r\n', cursor + 1);
  if (end < 0) return undefined;
  const header = buffer.subarray(cursor + 1, end).toString('utf8');
  const body = end + 2;
  if (prefix === '+') return { value: header, cursor: body };
  if (prefix === '-') return { value: new Error(header), cursor: body };
  if (prefix === ':') return { value: Number(header), cursor: body };
  if (prefix === '$') {
    const length = Number(header);
    if (length === -1) return { value: null, cursor: body };
    if (!Number.isSafeInteger(length) || length < 0 || buffer.length < body + length + 2) {
      return undefined;
    }
    return { value: buffer.subarray(body, body + length), cursor: body + length + 2 };
  }
  if (prefix === '*') {
    const length = Number(header);
    if (length === -1) return { value: null, cursor: body };
    if (!Number.isSafeInteger(length) || length < 0) throw new Error('invalid Redis array');
    const values: RespReply[] = [];
    let next = body;
    for (let index = 0; index < length; index += 1) {
      const parsed = parseResp(buffer, next);
      if (!parsed) return undefined;
      values.push(parsed.value);
      next = parsed.cursor;
    }
    return { value: values, cursor: next };
  }
  throw new Error('unsupported Redis response');
}

function encodeCommand(arguments_: readonly (string | Buffer)[]): Buffer {
  const chunks: Buffer[] = [Buffer.from(`*${arguments_.length}\r\n`)];
  for (const argument of arguments_) {
    const value = typeof argument === 'string' ? Buffer.from(argument) : argument;
    chunks.push(Buffer.from(`$${value.byteLength}\r\n`), value, Buffer.from('\r\n'));
  }
  return Buffer.concat(chunks);
}

/** A minimal RESP client for the opt-in real-Redis suites, so they need no Redis dependency. */
export class RespClient {
  private readonly socket = new Socket();
  private buffer = Buffer.alloc(0);
  private readonly pending: {
    readonly resolve: (value: RespValue) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  private failure: Error | undefined;

  async connect(urlText: string): Promise<void> {
    const url = new URL(urlText);
    if (url.protocol !== 'redis:') throw new Error('integration RESP client requires redis://');
    const port = url.port.length > 0 ? Number(url.port) : 6379;
    this.socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    this.socket.on('error', (error) => this.fail(error));
    this.socket.on('close', () => this.fail(new Error('Redis connection closed')));
    await new Promise<void>((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.connect(port, url.hostname, () => {
        this.socket.off('error', reject);
        resolve();
      });
    });
    if (url.password.length > 0) {
      await this.command(['AUTH', decodeURIComponent(url.password)]);
    }
    const database = url.pathname.slice(1);
    if (database.length > 0 && database !== '0') await this.command(['SELECT', database]);
  }

  command(arguments_: readonly (string | Buffer)[]): Promise<RespValue> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.socket.write(encodeCommand(arguments_), (error) => {
        if (error) this.fail(error);
      });
    });
  }

  async close(): Promise<void> {
    if (this.socket.destroyed) return;
    await new Promise<void>((resolve) => {
      this.socket.once('close', resolve);
      this.socket.end();
    });
  }

  destroy(): void {
    this.socket.destroy();
  }

  private drain(): void {
    while (this.pending.length > 0) {
      let parsed: RespParsed | undefined;
      try {
        parsed = parseResp(this.buffer);
      } catch (error) {
        // Nothing behind an unparseable reply can be framed, so every caller fails.
        this.buffer = Buffer.alloc(0);
        this.fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.cursor);
      const value = settle(parsed.value);
      const next = this.pending.shift();
      if (value instanceof Error) next?.reject(value);
      else next?.resolve(value);
    }
  }

  private fail(error: Error): void {
    this.failure = error;
    let next = this.pending.shift();
    while (next) {
      next.reject(error);
      next = this.pending.shift();
    }
  }
}

/** A string or bulk-string reply as text. */
export function text(value: RespValue): string {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  throw new Error('expected Redis string');
}

function normalized(value: RespValue): unknown {
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (Array.isArray(value)) return value.map(normalized);
  return value;
}

/** The `RedisHashClient` the fog backend and script runner use, over `client`. */
export function hashClient(client: RespClient, onLoad?: (script: string) => void): RedisHashClient {
  return {
    hGetAll: async (key) => {
      const reply = await client.command(['HGETALL', key]);
      if (!Array.isArray(reply)) throw new Error('invalid HGETALL reply');
      const result: Record<string, string> = {};
      for (let index = 0; index + 1 < reply.length; index += 2) {
        const field = reply[index];
        const value = reply[index + 1];
        if (field !== undefined && value !== undefined) result[text(field)] = text(value);
      }
      return result;
    },
    hGet: async (key, field) => {
      const reply = await client.command(['HGET', key, field]);
      return reply === null ? null : text(reply);
    },
    hSet: (key, field, value) => client.command(['HSET', key, field, value]),
    hDel: (key, field) => client.command(['HDEL', key, field]),
    del: (key) => client.command(['DEL', key]),
    eval: async (script, options) =>
      normalized(
        await client.command([
          'EVAL',
          script,
          String(options.keys.length),
          ...options.keys,
          ...options.arguments,
        ]),
      ),
    scriptLoad: async (script) => {
      onLoad?.(script);
      return text(await client.command(['SCRIPT', 'LOAD', script]));
    },
    evalSha: async (sha, options) =>
      normalized(
        await client.command([
          'EVALSHA',
          sha,
          String(options.keys.length),
          ...options.keys,
          ...options.arguments,
        ]),
      ),
  };
}

/** Deletes every key under `prefix`, which must hold no glob characters; never a flush. */
export async function deleteKeys(client: RespClient, prefix: string): Promise<void> {
  const keys = await client.command(['KEYS', `${prefix}*`]);
  if (!Array.isArray(keys)) throw new Error('invalid KEYS reply');
  const names = keys.filter((key) => Buffer.isBuffer(key));
  if (names.length > 0) await client.command(['DEL', ...names]);
}
