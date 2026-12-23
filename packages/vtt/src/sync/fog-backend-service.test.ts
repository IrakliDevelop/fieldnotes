import { describe, expect, it, vi } from 'vitest';
import { MemoryHubBackend } from '@fieldnotes/sync-server';
import type { RedisHashClient } from '@fieldnotes/sync-redis';

describe('FogBackendServiceKey', () => {
  it('has the same id in two evaluations of the module, as in separate CommonJS bundles', async () => {
    const first = await import('./fog-backend-service');
    vi.resetModules();
    const second = await import('./fog-backend-service');

    expect(second.FogBackendServiceKey).not.toBe(first.FogBackendServiceKey);
    expect(second.FogBackendServiceKey.id).toBe(first.FogBackendServiceKey.id);
  });

  it('lets a server plugin from one copy write fog to a Redis backend from another', async () => {
    const { RedisHubBackend } = await import('@fieldnotes/sync-redis');
    const { createFogBackendPlugin } = await import('../redis');
    vi.resetModules();
    const { createFogServerPlugin } = await import('../server');
    const scripts: string[] = [];
    const client: RedisHashClient = {
      hGetAll: async () => ({}),
      hGet: async () => null,
      hSet: async () => 0,
      hDel: async () => 0,
      del: async () => 0,
      eval: async (script) => {
        scripts.push(script);
        return [1];
      },
    };
    const redis = new RedisHubBackend(client, { plugins: [createFogBackendPlugin()] });
    const plugin = createFogServerPlugin({ allowAnyWriter: true });
    if (!plugin.process) throw new Error('fog plugin has no process');

    await plugin.process(
      { kind: 'fog-meta', record: { version: 2, editor: 'alice' } },
      {
        room: 'R',
        connectionId: 'c1',
        userId: 'alice',
        backend: new MemoryHubBackend(),
        backendPlugin: (key) => redis.getService(key),
      },
      () => Promise.reject(new Error('next called')),
    );

    expect(scripts).toHaveLength(1);
  });
});
