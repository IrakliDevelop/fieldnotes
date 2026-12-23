import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { fogEncodeBase64 } from '@fieldnotes/vtt';
import { createFogServerPlugin } from '@fieldnotes/vtt/server';
import { createImage, ElementStore, type CanvasElement, type Layer } from '@fieldnotes/core';
import {
  createAuthorityCapabilities,
  createCurrentCapabilities,
  createExtensionKind,
  LayerLedger,
  LEGACY_SYNC_PROTOCOL_VERSION,
  parseLegacyEnvelope,
  SyncClient,
  type BatchOp,
  type LayerRecord,
  type SyncCapabilities,
  type SyncElement,
  type SyncOp,
} from '@fieldnotes/sync';
import { SyncHub } from './sync-hub';
import type { Connection, SyncHubOptions } from './sync-hub';
import type { HubBackend } from './hub-backend';
import { MemoryHubBackend } from './memory-hub-backend';
import type {
  AllowImageSrc,
  Authorize,
  CanReadLayer,
  OwnedElement,
  ResolveAudience,
  ResolvePresenceAudience,
} from './authorize';
import { InMemoryHubFanout, type HubFanout } from './hub-fanout';
import type {
  PluginViewer,
  ServerExtensionRegistry,
  ServerOpContext,
  ServerSyncPlugin,
} from './sync-plugin';
import { registerAuthorityConnection } from './authority-connection';
import { v2Remove, v2Shape } from './test-support/v2-ops';
import type { AuthorityDriver, AuthorityRoomDefinition } from './authority-types';
import { trustClients } from './test-support/trust-clients';

interface FakeConn extends Connection {
  sent: string[];
}

function makeConn(id: string, room: string): FakeConn {
  const sent: string[] = [];
  return { id, room, sent, send: (m) => sent.push(m) };
}

async function storedElement(
  backend: HubBackend,
  room: string,
  id: string,
): Promise<SyncElement | undefined> {
  const record = await backend.getRecord(room, id);
  return record?.kind === 'element' ? record.element : undefined;
}

function envelope(from: string, op: SyncOp): string {
  return JSON.stringify({ from, op });
}

function admit(
  hub: SyncHub,
  conn: FakeConn,
  capabilities: SyncCapabilities = createCurrentCapabilities([]),
  clearNegotiation = true,
): FakeConn {
  hub.addConnection(conn);
  void hub.handleMessage(conn.id, envelope(conn.id, { kind: 'capabilities', capabilities }));
  if (clearNegotiation) conn.sent.length = 0;
  return conn;
}

const sampleEl = (): CanvasElement => v2Shape({ position: { x: 1, y: 2 }, size: { w: 10, h: 20 } });

/** What a non-privileged reader receives: the element minus the server-stamped ownerId (S4). */
function publicView<T extends { ownerId?: string }>(element: T): Omit<T, 'ownerId'> {
  const rest: T = { ...element };
  delete rest.ownerId;
  return rest;
}

describe('SyncHub', () => {
  let hub: SyncHub;
  let A: FakeConn;
  let B: FakeConn;
  let C: FakeConn;

  beforeEach(() => {
    hub = new SyncHub();
    A = makeConn('A', 'R');
    B = makeConn('B', 'R');
    C = makeConn('C', 'R2');
    admit(hub, A);
    admit(hub, B);
    admit(hub, C);
  });

  it('does not relay ordinary output to a peer before it advertises hierarchy support', async () => {
    hub.removeConnection('A');
    hub.addConnection(A);
    B.sent.length = 0;

    await hub.handleMessage('B', envelope('B', { kind: 'upsert', element: sampleEl() }));

    expect(A.sent).toEqual([]);
  });

  it('drops a pre-capability operation and still admits the later capabilities', async () => {
    const backend = new MemoryHubBackend();
    const pendingHub = new SyncHub({ backend });
    const pending = makeConn('pending', 'R');
    const close = vi.fn();
    pending.close = close;
    pendingHub.addConnection(pending);
    const element = sampleEl();

    const dropped = pendingHub.handleMessage(
      pending.id,
      envelope(pending.id, { kind: 'upsert', element }),
    );
    const snapshot = pendingHub.handleMessage(
      pending.id,
      envelope(pending.id, { kind: 'request-snapshot' }),
    );
    await pendingHub.handleMessage(
      pending.id,
      envelope(pending.id, { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );
    await dropped;
    await snapshot;

    expect(close).not.toHaveBeenCalled();
    expect(await storedElement(backend, 'R', element.id)).toBeUndefined();
    expect(
      pending.sent.map((message) => JSON.parse(message) as { op: SyncOp }).map(({ op }) => op.kind),
    ).toEqual(['capabilities']);

    const admitted = sampleEl();
    await pendingHub.handleMessage(
      pending.id,
      envelope(pending.id, { kind: 'upsert', element: admitted }),
    );
    expect(await storedElement(backend, 'R', admitted.id)).toBeDefined();
  });

  it('normalizes direct connection claims before plugins receive them', async () => {
    hub.close();
    let received: ServerOpContext | undefined;
    hub = new SyncHub({
      plugins: [
        {
          name: 'claims',
          async process(op, context, next) {
            received = context;
            return next(op, context);
          },
        },
      ],
    });
    const claims = { owner: { id: 'u1' } };
    const conn = { ...makeConn('direct', 'R'), authContext: claims, expiresAt: Date.now() + 10000 };
    admit(hub, conn);
    claims.owner.id = 'changed';
    conn.authContext = { owner: { id: 'replacement' } };
    await hub.handleMessage('direct', envelope('forged', { kind: 'clear' }));
    expect(received?.authContext).toEqual({ owner: { id: 'u1' } });
    expect(received?.expiresAt).toBe(conn.expiresAt);
    expect(Object.isFrozen(received?.authContext)).toBe(true);
    expect(Object.isFrozen((received?.authContext as { owner: object }).owner)).toBe(true);
    expect(Object.isFrozen(claims)).toBe(false);
  });

  it('preserves prototype-backed transport send and optional sendAsync receivers', async () => {
    class TransportConnection implements Connection {
      readonly id = 'class-transport';
      readonly room = 'R';
      readonly #sent: string[] = [];
      get sent(): string[] {
        return this.#sent;
      }
      send(message: string): void {
        this.#sent.push(message);
      }
      async sendAsync(message: string): Promise<void> {
        this.#sent.push(`async:${message}`);
      }
    }
    const conn = new TransportConnection();
    admit(hub, conn);
    await hub.handleMessage(conn.id, envelope(conn.id, { kind: 'request-snapshot' }));
    expect(conn.sent).toHaveLength(1);
    const snapshot = (hub as unknown as { conns: Map<string, Connection> }).conns.get(conn.id);
    const capability: Promise<void> | undefined = snapshot?.sendAsync?.('probe');
    await capability;
    expect(conn.sent[1]).toBe('async:probe');
    expect(
      (hub as unknown as { conns: Map<string, Connection> }).conns.get('A')?.sendAsync,
    ).toBeUndefined();
  });

  it('validates and routes extension operations through their server plugin', async () => {
    hub.close();
    const handled: unknown[] = [];
    const kind = createExtensionKind<{ value: number }>({
      extensionKind: 'test:counter',
      codec: {
        validate: (payload): payload is { value: number } =>
          typeof payload === 'object' &&
          payload !== null &&
          typeof (payload as { value?: unknown }).value === 'number',
      },
    });
    hub = new SyncHub({
      plugins: [
        {
          name: 'counter',
          registerExtensionKinds(registry) {
            registry.register(kind, async (op, context) => {
              handled.push({ payload: op.payload, room: context.room });
              return { accepted: op, corrections: [] };
            });
          },
        },
      ],
    });
    A = makeConn('A', 'R');
    B = makeConn('B', 'R');
    admit(hub, A, createCurrentCapabilities(['test:counter']));
    admit(hub, B, createCurrentCapabilities(['test:counter']));

    await hub.handleMessage(
      'A',
      envelope('A', {
        kind: 'extension',
        extensionKind: 'test:counter',
        payload: { value: 3 },
      }),
    );
    await hub.handleMessage(
      'A',
      envelope('A', {
        kind: 'extension',
        extensionKind: 'test:counter',
        payload: { value: 'invalid' },
      }),
    );

    expect(handled).toEqual([{ payload: { value: 3 }, room: 'R' }]);
    expect(B.sent).toHaveLength(1);
    expect(JSON.parse(B.sent[0] ?? '').op).toEqual({
      kind: 'extension',
      extensionKind: 'test:counter',
      payload: { value: 3 },
    });
  });

  it('keeps capability cache entries distinct when extension kinds contain commas', async () => {
    hub.close();
    const kind = createExtensionKind<Record<string, never>>({
      extensionKind: 'a',
      codec: {
        validate: (payload): payload is Record<string, never> =>
          typeof payload === 'object' && payload !== null,
      },
    });
    hub = new SyncHub({
      plugins: [
        {
          name: 'comma-profile',
          registerExtensionKinds(registry) {
            registry.register(kind, async (op) => ({ accepted: op, corrections: [] }));
          },
        },
      ],
    });
    A = makeConn('source', 'R');
    B = makeConn('unsupported', 'R');
    C = makeConn('supported', 'R');
    admit(hub, A, createCurrentCapabilities(['a']));
    admit(hub, B, createCurrentCapabilities(['a,b']));
    admit(hub, C, createCurrentCapabilities(['a', 'b']));

    await hub.handleMessage(
      A.id,
      envelope(A.id, { kind: 'extension', extensionKind: 'a', payload: {} }),
    );

    expect(B.sent).toEqual([]);
    expect(JSON.parse(C.sent[0] ?? '').op).toEqual({
      kind: 'extension',
      extensionKind: 'a',
      payload: {},
    });
  });

  it('forwards an upsert to other room members but not the sender or cross-room', async () => {
    const el = sampleEl();
    const msg = envelope('clientA', { kind: 'upsert', element: el });
    await hub.handleMessage('A', msg);

    expect(JSON.parse(B.sent[0] ?? '')).toEqual({
      from: 'A',
      op: { kind: 'upsert', element: el },
    });
    expect(A.sent).toEqual([]); // not echoed to sender
    expect(C.sent).toEqual([]); // cross-room isolated
  });

  it('relays a diamond', async () => {
    const diamond = v2Shape({ shape: 'diamond', position: { x: 1, y: 2 }, size: { w: 10, h: 20 } });
    await hub.handleMessage('A', envelope('clientA', { kind: 'upsert', element: diamond }));

    expect(JSON.parse(B.sent[0] ?? '')).toEqual({
      from: 'A',
      op: { kind: 'upsert', element: diamond },
    });
  });

  it('applies forwarded ops to the backend (snapshot reflects it)', async () => {
    const el = sampleEl();
    const upsertMsg = envelope('clientA', { kind: 'upsert', element: el });
    await hub.handleMessage('A', upsertMsg);
    await hub.handleMessage('B', envelope('clientB', { kind: 'request-snapshot' }));

    // B received the forwarded upsert, then its own snapshot reply.
    expect(JSON.parse(B.sent[0] ?? '')).toEqual({
      from: 'A',
      op: { kind: 'upsert', element: el },
    });
    const reply = JSON.parse(B.sent[1] ?? '');
    expect(reply).toEqual({
      from: 'hub',
      op: { kind: 'snapshot', to: 'clientB', elements: [el], layerStoreId: expect.any(String) },
    });
  });

  it('answers request-snapshot only to the requester, addressed via to', async () => {
    await hub.handleMessage('B', envelope('clientB', { kind: 'request-snapshot' }));
    expect(A.sent).toEqual([]);
    expect(C.sent).toEqual([]);
    const reply = JSON.parse(B.sent[0] ?? '');
    expect(reply.from).toBe('hub');
    expect(reply.op.kind).toBe('snapshot');
    expect(reply.op.to).toBe('clientB');
    expect(reply.op.elements).toEqual([]);
  });

  it('forwards remove and clear to peers', async () => {
    const el = sampleEl();
    await hub.handleMessage('A', envelope('clientA', { kind: 'upsert', element: el }));
    await hub.handleMessage('A', envelope('clientA', v2Remove(el.id)));
    expect(JSON.parse(B.sent[1] ?? '')).toEqual({ from: 'A', op: v2Remove(el.id) });

    const clearMsg = envelope('clientA', { kind: 'clear' });
    await hub.handleMessage('A', clearMsg);
    expect(JSON.parse(B.sent[2] ?? '')).toEqual({
      from: 'A',
      op: { kind: 'clear', tombstones: [] },
    });
  });

  it('relays a clear and snapshot that parse when the sender and element ids are empty', async () => {
    const el = { ...sampleEl(), id: '' };
    await hub.handleMessage('A', envelope('clientA', { kind: 'upsert', element: el }));
    await hub.handleMessage('A', envelope('', { kind: 'clear' }));
    const clear = parseLegacyEnvelope(B.sent[1] ?? '');
    expect(clear?.op).toEqual({ kind: 'clear', tombstones: [{ id: '', version: 2, editor: '' }] });

    await hub.handleMessage('B', envelope('clientB', { kind: 'request-snapshot' }));
    const snapshot = parseLegacyEnvelope(B.sent[2] ?? '');
    expect(snapshot?.op).toMatchObject({ kind: 'snapshot', tombstones: [{ id: '', editor: '' }] });
  });

  it('replaces a forged sender on relayed data operations', async () => {
    const el = sampleEl();
    await hub.handleMessage('A', envelope('B', { kind: 'upsert', element: el }));

    expect(JSON.parse(B.sent[0] ?? '')).toEqual({
      from: 'A',
      op: { kind: 'upsert', element: el },
    });
  });

  it('drops malformed messages and client-sent snapshots', async () => {
    await hub.handleMessage('A', 'not json');
    await hub.handleMessage('A', JSON.stringify({ nope: true }));
    await hub.handleMessage(
      'A',
      envelope('clientA', { kind: 'snapshot', to: 'clientB', elements: [] }),
    );

    expect(A.sent).toEqual([]);
    expect(B.sent).toEqual([]);
    expect(C.sent).toEqual([]);
  });

  it('drops envelopes deeper than the configured JSON limit', async () => {
    const hub = new SyncHub({ maxJsonDepth: 1 });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    await hub.handleMessage('A', JSON.stringify({ from: 'A', op: { kind: 'clear' } }));

    expect(b.sent).toEqual([]);
  });

  it('does not persist or broadcast a structurally malformed upsert', async () => {
    const malformed = { ...sampleEl(), size: { w: 'wide', h: 20 } };
    await hub.handleMessage(
      'A',
      JSON.stringify({ from: 'clientA', op: { kind: 'upsert', element: malformed } }),
    );
    await hub.handleMessage('A', envelope('clientA', { kind: 'request-snapshot' }));

    expect(B.sent).toEqual([]);
    expect(JSON.parse(A.sent[0] ?? '').op.elements).toEqual([]);
  });

  it('ignores messages from unknown connections', async () => {
    await hub.handleMessage('ghost', envelope('ghost', { kind: 'clear' }));
    expect(A.sent).toEqual([]);
    expect(B.sent).toEqual([]);
  });

  it('does not forward to a removed connection', async () => {
    hub.removeConnection('B');
    const msg = envelope('clientA', v2Remove('x'));
    await hub.handleMessage('A', msg);
    expect(B.sent).toEqual([]);
  });

  it('drops room state when the last member of a room leaves', async () => {
    // A + B in room R, C in R2 → two live rooms.
    expect(hub.roomCount()).toBe(2);
    hub.removeConnection('A');
    expect(hub.roomCount()).toBe(2); // B still in R, R2 still has C
    hub.removeConnection('B');
    expect(hub.roomCount()).toBe(1); // R emptied and dropped, only R2 remains
  });

  describe('per-room serial queue', () => {
    class DeferredBackend implements HubBackend {
      calls: string[] = [];
      resolvers: (() => void)[] = [];

      private gate(label: string): Promise<void> {
        this.calls.push(label);
        return new Promise<void>((res) => this.resolvers.push(res));
      }

      async snapshot(room: string): Promise<{ elements: SyncElement[]; tombstones: [] }> {
        await this.gate(`snapshot:${room}`);
        return { elements: [], tombstones: [] };
      }

      async getRecord(room: string, id: string): Promise<undefined> {
        await this.gate(`getRecord:${room}:${id}`);
      }

      async applyElement(): Promise<{ ok: true }> {
        return { ok: true };
      }
    }

    const flush = () => new Promise<void>((r) => setTimeout(r, 0));

    it('serializes same-room messages and never blocks a different room', async () => {
      const backend = new DeferredBackend();
      const h = new SyncHub({ backend });
      admit(h, makeConn('A', 'R'));
      admit(h, makeConn('B', 'R'));
      admit(h, makeConn('C', 'R2'));

      // Fire two same-room messages and one cross-room message; do NOT await.
      void h.handleMessage('B', envelope('clientB', { kind: 'request-snapshot' }));
      void h.handleMessage('A', envelope('clientA', v2Remove('x')));
      void h.handleMessage('C', envelope('clientC', v2Remove('y')));
      await flush();

      // Room R's snapshot started; the second R message is queued behind it.
      // Room R2 was NOT blocked by room R.
      expect(backend.calls).toContain('snapshot:R');
      expect(backend.calls).toContain('getRecord:R2:y');
      expect(backend.calls).not.toContain('getRecord:R:x');

      // Resolve the first R op; only now does the queued R op run.
      backend.resolvers[0]?.();
      await flush();
      expect(backend.calls).toContain('getRecord:R:x');
    });
  });

  describe('cross-instance fanout', () => {
    const upsert = (clientId: string, id: string): string =>
      JSON.stringify({
        from: clientId,
        op: { kind: 'upsert', element: { ...sampleEl(), id } },
      });

    it('forwards an origin instance data op to local conns of another instance', async () => {
      const bus = new InMemoryHubFanout();
      const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
      const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hubA, a);
      admit(hubB, b);

      const msg = upsert('ca', 'e1');
      await hubA.handleMessage('a', msg);

      expect(JSON.parse(b.sent[0] ?? '')).toMatchObject({ from: 'a', op: { kind: 'upsert' } });
    });

    it('does not invent authentication claims for received fanout', async () => {
      const bus = new InMemoryHubFanout();
      const contexts: ServerOpContext[] = [];
      const kind = createExtensionKind<{ value: string }>({
        extensionKind: 'test:remote',
        codec: {
          validate: (payload): payload is { value: string } =>
            typeof payload === 'object' &&
            payload !== null &&
            'value' in payload &&
            typeof payload.value === 'string',
        },
      });
      const remote = new SyncHub({
        instanceId: 'B',
        fanout: bus,
        plugins: [
          {
            name: 'remote',
            registerExtensionKinds(registry) {
              registry.register(kind, async () => ({ accepted: null, corrections: [] }));
            },
            async applyFanout(op, context) {
              contexts.push(context);
              return op;
            },
          },
        ],
      });
      remote.addConnection({ ...makeConn('recipient', 'R'), authContext: { identity: 'local' } });
      bus.publish(
        JSON.stringify({
          o: 'A',
          room: 'R',
          from: 'forged',
          authContext: { identity: 'forged' },
          op: { kind: 'extension', extensionKind: 'test:remote', payload: { value: 'x' } },
        }),
      );
      await vi.waitFor(() => expect(contexts).toHaveLength(1));
      expect(contexts[0]?.authContext).toBeUndefined();
      expect(contexts[0]?.expiresAt).toBeUndefined();
      remote.close();
    });

    it('does not double-forward to the origin instance own conns', async () => {
      const bus = new InMemoryHubFanout();
      const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
      new SyncHub({ instanceId: 'B', fanout: bus });
      const a = makeConn('a', 'R');
      const a2 = makeConn('a2', 'R');
      admit(hubA, a);
      admit(hubA, a2);

      const msg = upsert('ca', 'e1');
      await hubA.handleMessage('a', msg);

      expect(a2.sent).toHaveLength(1); // exactly once (local forward only)
      expect(JSON.parse(a2.sent[0] ?? '')).toMatchObject({ from: 'a', op: { kind: 'upsert' } });
      expect(a.sent).toEqual([]); // never echoed to sender
    });

    it('does not fan out a request-snapshot', async () => {
      const bus = new InMemoryHubFanout();
      const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
      const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hubA, a);
      admit(hubB, b);

      await hubA.handleMessage('a', envelope('ca', { kind: 'request-snapshot' }));

      expect(b.sent).toEqual([]);
    });

    it('drops a malformed layer op injected on the fanout channel (S18)', async () => {
      const bus = new InMemoryHubFanout();
      const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
      const b = makeConn('b', 'R');
      admit(hubB, b);

      // Anyone who can PUBLISH to the channel bypasses the origin hub's parseEnvelope.
      bus.publish(
        JSON.stringify({
          o: 'rogue',
          room: 'R',
          from: 'x',
          op: { kind: 'layer-upsert', layer: { id: 'L' }, version: 1, editor: 'x' },
        }),
      );
      await new Promise((r) => setTimeout(r, 0));
      await hubB.handleMessage('b', envelope('b', { kind: 'request-snapshot' }));

      expect(b.sent).toHaveLength(1);
      expect(JSON.parse(b.sent[0] ?? '')).toMatchObject({ op: { kind: 'snapshot' } });
      expect(JSON.parse(b.sent[0] ?? '').op.layers).toBeUndefined();
    });

    it('drops an extension op whose payload fails its codec on the fanout channel (S18)', async () => {
      const bus = new InMemoryHubFanout();
      const kind = createExtensionKind<{ value: number }>({
        extensionKind: 'test:counter',
        codec: {
          validate: (payload): payload is { value: number } =>
            typeof payload === 'object' &&
            payload !== null &&
            typeof (payload as { value?: unknown }).value === 'number',
        },
      });
      const hubB = new SyncHub({
        instanceId: 'B',
        fanout: bus,
        plugins: [
          {
            name: 'counter',
            registerExtensionKinds(registry) {
              registry.register(kind, async (op) => ({ accepted: op, corrections: [] }));
            },
          },
        ],
      });
      const b = makeConn('b', 'R');
      admit(hubB, b, createCurrentCapabilities(['test:counter']));

      const rogue = (payload: unknown) =>
        bus.publish(
          JSON.stringify({
            o: 'rogue',
            room: 'R',
            from: 'x',
            op: { kind: 'extension', extensionKind: 'test:counter', payload },
          }),
        );
      rogue({ value: 'nope' });
      rogue({ value: 3 });
      await vi.waitFor(() => expect(b.sent).toHaveLength(1));

      expect(JSON.parse(b.sent[0] ?? '').op).toMatchObject({ payload: { value: 3 } });
    });

    it('drops a fanout payload nested deeper than maxJsonDepth (S18)', async () => {
      const bus = new InMemoryHubFanout();
      const hubB = new SyncHub({ instanceId: 'B', fanout: bus, maxJsonDepth: 4 });
      const b = makeConn('b', 'R');
      admit(hubB, b);

      bus.publish(
        JSON.stringify({
          o: 'rogue',
          room: 'R',
          from: 'x',
          op: { kind: 'presence', data: { a: { b: { c: { d: { e: 1 } } } } } },
        }),
      );
      await new Promise((r) => setTimeout(r, 0));

      expect(b.sent).toEqual([]);
    });

    it('corrects the sender on that element alone when backend.apply rejects', async () => {
      const error = new Error('backend unavailable');
      class ApplyFailsOnceBackend extends MemoryHubBackend {
        pendingFailure: Error | undefined = error;

        override async applyElement(
          ...args: Parameters<HubBackend['applyElement']>
        ): ReturnType<HubBackend['applyElement']> {
          const failure = this.pendingFailure;
          if (failure) {
            this.pendingFailure = undefined;
            throw failure;
          }
          return super.applyElement(...args);
        }
      }
      const backend = new ApplyFailsOnceBackend();
      const fanout = { publish: vi.fn(() => Promise.resolve()), subscribe: () => () => undefined };
      const origin = makeConn('a', 'R');
      const localPeer = makeConn('b', 'R');
      const h = new SyncHub({ backend, fanout, instanceId: 'A' });
      admit(h, origin);
      admit(h, localPeer);

      await expect(h.handleMessage('a', upsert('ca', 'e1'))).rejects.toBe(error);
      expect((await backend.snapshot('R')).elements.map((element) => element.id)).toEqual([]);
      expect(origin.sent).toHaveLength(1);
      expect(JSON.parse(origin.sent[0] ?? '')).toEqual({
        from: 'hub',
        op: { kind: 'remove', id: 'e1', version: 1, editor: 'hub' },
      });
      expect(localPeer.sent).toEqual([]);

      await expect(h.handleMessage('a', upsert('ca', 'e2'))).resolves.toBeUndefined();
      expect((await backend.snapshot('R')).elements.map((element) => element.id)).toEqual(['e2']);
      expect(localPeer.sent).toHaveLength(1);
    });

    it('a failing clear correction read does not mask the original write error', async () => {
      const error = new Error('backend unavailable');
      const readError = new Error('read unavailable');
      class ClearFailsBackend extends MemoryHubBackend {
        private reads = 0;

        // The clear's own read succeeds; only the correction's read fails.
        override snapshot(
          ...args: Parameters<HubBackend['snapshot']>
        ): ReturnType<HubBackend['snapshot']> {
          this.reads++;
          return this.reads > 1 ? Promise.reject(readError) : super.snapshot(...args);
        }

        override applyElement(): ReturnType<HubBackend['applyElement']> {
          return Promise.reject(error);
        }
      }
      const origin = makeConn('a', 'R');
      const h = new SyncHub({ backend: new ClearFailsBackend(), instanceId: 'A' });
      admit(h, origin);

      // The caller must still see why the op failed, not why the resync failed.
      await expect(h.handleMessage('a', envelope('ca', { kind: 'clear' }))).rejects.toBe(error);
      expect(origin.sent).toEqual([]);
    });

    it('filters the failure-path clear correction by what the sender may read', async () => {
      const error = new Error('backend unavailable');
      let failWrite = false;
      class ClearWriteFailsBackend extends MemoryHubBackend {
        override applyElement(
          ...args: Parameters<HubBackend['applyElement']>
        ): ReturnType<HubBackend['applyElement']> {
          return failWrite ? Promise.reject(error) : super.applyElement(...args);
        }
      }
      const h = new SyncHub({
        ...trustClients,
        resolvePresenceAudience: () => undefined,
        canReadLayer: () => true,
        backend: new ClearWriteFailsBackend(),
        instanceId: 'A',
        canRead: ({ role, audience }) => audience === undefined || role === 'dm',
      });
      const dm: FakeConn = { ...makeConn('dm', 'R'), role: 'dm' };
      const player: FakeConn = { ...makeConn('pl', 'R'), role: 'player' };
      admit(h, dm);
      admit(h, player);

      const secret: SyncElement = { ...sampleEl(), id: 'secret', audience: 'dm' };
      await h.handleMessage(
        'dm',
        JSON.stringify({ from: 'dmUser', op: { kind: 'upsert', element: secret } }),
      );
      await h.handleMessage('dm', upsert('dmUser', 'open'));
      player.sent.length = 0;
      failWrite = true;

      await expect(
        h.handleMessage('pl', JSON.stringify({ from: 'plUser', op: { kind: 'clear' } })),
      ).rejects.toBe(error);

      // The resync is still a read-filtered view: a failure path must not leak dm-only bytes.
      expect(player.sent).toHaveLength(1);
      const correction = JSON.parse(player.sent[0] ?? '') as {
        op: { kind: string; elements: { id: string }[] };
      };
      expect(correction.op.kind).toBe('snapshot');
      expect(correction.op.elements.map((element) => element.id)).toEqual(['open']);
      expect(player.sent[0]).not.toContain('secret');
    });

    it('isolates rooms across instances', async () => {
      const bus = new InMemoryHubFanout();
      const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
      const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R2');
      admit(hubA, a);
      admit(hubB, b);

      await hubA.handleMessage('a', upsert('ca', 'e1'));

      expect(b.sent).toEqual([]);
    });

    it('does not leak a dm element to a player on another instance (headline)', async () => {
      const canRead = ({
        role,
        audience,
      }: {
        role?: string;
        audience: string | undefined;
      }): boolean => audience !== 'dm' || role === 'dm';
      const bus = new InMemoryHubFanout();
      const hubA = new SyncHub({
        ...trustClients,
        resolvePresenceAudience: () => undefined,
        canReadLayer: () => true,
        instanceId: 'A',
        fanout: bus,
        canRead,
      });
      const hubB = new SyncHub({
        ...trustClients,
        resolvePresenceAudience: () => undefined,
        canReadLayer: () => true,
        instanceId: 'B',
        fanout: bus,
        canRead,
      });
      const dm: FakeConn = { ...makeConn('dm', 'R'), role: 'dm' };
      const player: FakeConn = { ...makeConn('pl', 'R'), role: 'player' };
      admit(hubA, dm);
      admit(hubB, player);

      const secret = JSON.stringify({
        from: 'cdm',
        op: { kind: 'upsert', element: { ...sampleEl(), id: 'secret', audience: 'dm' } },
      });
      const open = JSON.stringify({
        from: 'cdm',
        op: { kind: 'upsert', element: { ...sampleEl(), id: 'open', audience: 'shared' } },
      });
      await hubA.handleMessage('dm', secret);
      await hubA.handleMessage('dm', open);

      expect(player.sent.map((m) => JSON.parse(m).op.element?.id)).toEqual(['open']);
    });

    it('delivers a cross-instance synthetic remove when an element goes shared → dm', async () => {
      const canRead = ({
        role,
        audience,
      }: {
        role?: string;
        audience: string | undefined;
      }): boolean => audience !== 'dm' || role === 'dm';
      const bus = new InMemoryHubFanout();
      const hubA = new SyncHub({
        ...trustClients,
        resolvePresenceAudience: () => undefined,
        canReadLayer: () => true,
        instanceId: 'A',
        fanout: bus,
        canRead,
      });
      const hubB = new SyncHub({
        ...trustClients,
        resolvePresenceAudience: () => undefined,
        canReadLayer: () => true,
        instanceId: 'B',
        fanout: bus,
        canRead,
      });
      const dm: FakeConn = { ...makeConn('dm', 'R'), role: 'dm' };
      const player: FakeConn = { ...makeConn('pl', 'R'), role: 'player' };
      admit(hubA, dm);
      admit(hubB, player);

      const shared = JSON.stringify({
        from: 'cdm',
        op: { kind: 'upsert', element: { ...sampleEl(), id: 'e1', audience: 'shared' } },
      });
      const hidden = JSON.stringify({
        from: 'cdm',
        op: { kind: 'upsert', element: { ...sampleEl(), id: 'e1', audience: 'dm', version: 2 } },
      });
      await hubA.handleMessage('dm', shared);
      player.sent.length = 0;
      await hubA.handleMessage('dm', hidden);

      expect(player.sent.length).toBe(1);
      const env = JSON.parse(player.sent[0] as string) as {
        from: string;
        op: { kind: string; id: string };
      };
      expect(env.from).toBe('hub');
      expect(env.op).toEqual({ kind: 'remove', id: 'e1', version: 2, editor: 'hub' });
    });

    it('close() unsubscribes the hub from the shared bus', async () => {
      const bus = new InMemoryHubFanout();
      const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
      const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hubA, a);
      admit(hubB, b);

      hubA.close();
      await hubB.handleMessage('b', upsert('cb', 'e2'));

      expect(a.sent).toEqual([]); // hubA no longer receives fanout after close
    });
  });

  describe('write authorization', () => {
    const el = (id: string): CanvasElement => ({ ...sampleEl(), id });

    const roleConn = (id: string, room: string, userId: string, role: string): FakeConn => {
      const sent: string[] = [];
      return { id, room, userId, role, sent, send: (m) => sent.push(m) };
    };

    const policy: Authorize = ({ role, op, currentElement, userId }) => {
      if (role === 'dm') return true;
      if (role === 'display') return false;
      if (role === 'player') {
        if (op.kind === 'clear') return false;
        if (op.kind === 'upsert') return !currentElement || currentElement.ownerId === userId;
        if (op.kind === 'remove') return currentElement?.ownerId === userId;
        return false;
      }
      return false;
    };

    describe('ownerId privacy (S4)', () => {
      const withoutOwner = (element: CanvasElement): Record<string, unknown> => {
        const copy: Record<string, unknown> = { ...element };
        delete copy['ownerId'];
        return copy;
      };

      it('strips the server-stamped ownerId from relayed upserts, snapshots and corrections', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const p = roleConn('p', 'R', 'player1', 'player');
        const p2 = roleConn('p2', 'R', 'player2', 'player');
        const obs = roleConn('obs', 'R', 'dm1', 'dm');
        admit(hub, p);
        admit(hub, p2);
        admit(hub, obs);

        await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('e1') }));
        expect(
          ((await storedElement(backend, 'R', 'e1')) as OwnedElement | undefined)?.ownerId,
        ).toBe('player1');
        expect(JSON.parse(obs.sent[0] ?? '').op.element).toEqual(withoutOwner(el('e1')));
        expect(JSON.parse(p2.sent[0] ?? '').op.element).not.toHaveProperty('ownerId');

        obs.sent.length = 0;
        await hub.handleMessage('obs', envelope('cobs', { kind: 'request-snapshot' }));
        expect(JSON.parse(obs.sent[0] ?? '').op.elements).toEqual([withoutOwner(el('e1'))]);

        p2.sent.length = 0;
        await hub.handleMessage(
          'p2',
          envelope('cp2', { kind: 'upsert', element: { ...el('e1'), position: { x: 9, y: 9 } } }),
        );
        const correction = JSON.parse(p2.sent[0] ?? '');
        expect(correction).toMatchObject({ from: 'hub', op: { kind: 'upsert' } });
        expect(correction.op.element).toEqual(withoutOwner(el('e1')));
      });

      it('strips a persisted ownerId even when no authorize hook is configured', async () => {
        const backend = new MemoryHubBackend();
        await backend.applyElement(
          'R',
          { kind: 'upsert', element: { ...el('e1'), ownerId: 'dm1' } },
          null,
        );
        const bus = new InMemoryHubFanout();
        const hubA = new SyncHub({ backend, instanceId: 'A', fanout: bus });
        const hubB = new SyncHub({ backend, instanceId: 'B', fanout: bus });
        const a = makeConn('a', 'R');
        const b = makeConn('b', 'R');
        admit(hubA, a);
        admit(hubB, b);

        await hubA.handleMessage('a', envelope('ca', { kind: 'request-snapshot' }));
        expect(JSON.parse(a.sent[0] ?? '').op.elements).toEqual([withoutOwner(el('e1'))]);

        // A fanned-out upsert carrying a stored ownerId is stripped on the receiving instance too.
        bus.publish(
          JSON.stringify({
            o: 'C',
            room: 'R',
            from: 'x',
            op: { kind: 'upsert', element: { ...el('e2'), ownerId: 'dm1' } },
          }),
        );
        expect(JSON.parse(b.sent[0] ?? '').op.element).toEqual(withoutOwner(el('e2')));
      });

      it('reveals ownerId only to readers allowed by canReadOwnerId', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({
          authorize: policy,
          backend,
          canReadOwnerId: ({ role }) => role === 'dm',
        });
        const p = roleConn('p', 'R', 'player1', 'player');
        const other = roleConn('other', 'R', 'player2', 'player');
        const dm = roleConn('dm', 'R', 'dm1', 'dm');
        const dmModern = roleConn('dm2', 'R', 'dm2', 'dm');
        admit(hub, p);
        admit(hub, other);
        admit(hub, dm);
        admit(hub, dmModern);
        await hub.handleMessage(
          'dm2',
          envelope('cdm2', { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
        );
        dmModern.sent.length = 0;

        await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('e1') }));

        // Same capability profile as `other`, different privilege: the encode cache must not leak.
        expect(JSON.parse(dm.sent[0] ?? '').op.element.ownerId).toBe('player1');
        expect(JSON.parse(dmModern.sent[0] ?? '').op.element.ownerId).toBe('player1');
        expect(JSON.parse(other.sent[0] ?? '').op.element).not.toHaveProperty('ownerId');

        await hub.handleMessage('other', envelope('co', { kind: 'request-snapshot' }));
        await hub.handleMessage('dm', envelope('cdm', { kind: 'request-snapshot' }));
        expect(JSON.parse(other.sent[1] ?? '').op.elements[0]).not.toHaveProperty('ownerId');
        expect(JSON.parse(dm.sent[1] ?? '').op.elements[0].ownerId).toBe('player1');
      });
    });

    it('default (no authorize) forwards an upsert WITHOUT an ownerId', async () => {
      const h = new SyncHub();
      const p = roleConn('p', 'R', 'player1', 'player');
      const obs = roleConn('obs', 'R', 'dm1', 'dm');
      admit(h, p);
      admit(h, obs);
      await h.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('e1') }));
      const fwd = JSON.parse(obs.sent[0] ?? '');
      expect(fwd.op.element.ownerId).toBeUndefined();
    });

    it('allows a player upsert of a NEW element and stamps ownerId = userId', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: policy, backend });
      const p = roleConn('p', 'R', 'player1', 'player');
      const obs = roleConn('obs', 'R', 'dm1', 'dm');
      admit(hub, p);
      admit(hub, obs);

      await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('e1') }));

      const fwd = JSON.parse(obs.sent[0] ?? '');
      expect(fwd.op.element.id).toBe('e1');
      expect(fwd.op.element.ownerId).toBeUndefined(); // stamped server-side, never relayed (S4)
      const stored = (await storedElement(backend, 'R', 'e1')) as OwnedElement | undefined;
      expect(stored?.ownerId).toBe('player1');
    });

    it('drops a player upsert of an EXISTING dm-owned element', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: policy, backend });
      const dm = roleConn('dm', 'R', 'dm1', 'dm');
      const p = roleConn('p', 'R', 'player1', 'player');
      const obs = roleConn('obs', 'R', 'o', 'dm');
      admit(hub, dm);
      admit(hub, p);
      admit(hub, obs);

      await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));
      obs.sent.length = 0;

      await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('X') }));

      const stored = (await storedElement(backend, 'R', 'X')) as OwnedElement | undefined;
      expect(stored?.ownerId).toBe('dm1');
      expect(obs.sent).toEqual([]);
    });

    it('drops a player remove of a dm-owned element', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: policy, backend });
      const dm = roleConn('dm', 'R', 'dm1', 'dm');
      const p = roleConn('p', 'R', 'player1', 'player');
      const obs = roleConn('obs', 'R', 'o', 'dm');
      admit(hub, dm);
      admit(hub, p);
      admit(hub, obs);

      await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));
      obs.sent.length = 0;

      await hub.handleMessage('p', envelope('cp', v2Remove('X')));

      expect(await storedElement(backend, 'R', 'X')).toBeDefined();
      expect(obs.sent).toEqual([]);
    });

    it('drops a player clear', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: policy, backend });
      const dm = roleConn('dm', 'R', 'dm1', 'dm');
      const p = roleConn('p', 'R', 'player1', 'player');
      const obs = roleConn('obs', 'R', 'o', 'dm');
      admit(hub, dm);
      admit(hub, p);
      admit(hub, obs);

      await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));
      obs.sent.length = 0;

      await hub.handleMessage('p', envelope('cp', { kind: 'clear' }));

      expect(await storedElement(backend, 'R', 'X')).toBeDefined();
      expect(obs.sent).toEqual([]);
    });

    it('drops a display data op', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: policy, backend });
      const d = roleConn('d', 'R', 'disp1', 'display');
      const obs = roleConn('obs', 'R', 'o', 'dm');
      admit(hub, d);
      admit(hub, obs);

      await hub.handleMessage('d', envelope('cd', { kind: 'upsert', element: el('e1') }));

      expect(await storedElement(backend, 'R', 'e1')).toBeUndefined();
      expect(obs.sent).toEqual([]);
    });

    it('allows dm upsert, remove and clear', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: policy, backend });
      const dm = roleConn('dm', 'R', 'dm1', 'dm');
      const obs = roleConn('obs', 'R', 'o', 'dm');
      admit(hub, dm);
      admit(hub, obs);

      await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));
      const fwd = JSON.parse(obs.sent[0] ?? '');
      expect(fwd.op.element.id).toBe('X');
      expect(((await storedElement(backend, 'R', 'X')) as OwnedElement | undefined)?.ownerId).toBe(
        'dm1',
      );

      await hub.handleMessage('dm', envelope('cdm', v2Remove('X')));
      expect(await storedElement(backend, 'R', 'X')).toBeUndefined();

      await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('Y') }));
      await hub.handleMessage('dm', envelope('cdm', { kind: 'clear' }));
      expect((await backend.snapshot('R')).elements).toEqual([]);
    });

    it('is forge-proof: server stamps ownerId, ignoring a client-supplied ownerId', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: policy, backend });
      const p = roleConn('p', 'R', 'player1', 'player');
      const obs = roleConn('obs', 'R', 'o', 'dm');
      admit(hub, p);
      admit(hub, obs);

      const forgedNew: OwnedElement = { ...sampleEl(), id: 'f', ownerId: 'dm' };
      await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: forgedNew }));
      const fwdNew = JSON.parse(obs.sent[0] ?? '');
      expect(fwdNew.op.element.ownerId).toBeUndefined(); // the forged value never reaches a peer
      expect(((await storedElement(backend, 'R', 'f')) as OwnedElement | undefined)?.ownerId).toBe(
        'player1',
      );

      const forgedOwn: OwnedElement = { ...sampleEl(), id: 'f', ownerId: 'zzz' };
      await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: forgedOwn }));
      expect(((await storedElement(backend, 'R', 'f')) as OwnedElement | undefined)?.ownerId).toBe(
        'player1',
      );
    });

    it('passes currentElement (undefined for new, stored for existing) to the policy', async () => {
      const seen: (OwnedElement | undefined)[] = [];
      const capture: Authorize = ({ currentElement }) => {
        seen.push(currentElement);
        return true;
      };
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: capture, backend });
      const p = roleConn('p', 'R', 'u', 'player');
      admit(hub, p);

      await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('e1') }));
      await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('e1') }));

      expect(seen[0]).toBeUndefined();
      expect(seen[1]?.id).toBe('e1');
      expect(seen[1]?.ownerId).toBe('u');
    });

    it('drops the op when an async policy rejects it', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({ authorize: async () => false, backend });
      const p = roleConn('p', 'R', 'u', 'player');
      const obs = roleConn('obs', 'R', 'o', 'dm');
      admit(hub, p);
      admit(hub, obs);

      await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: el('e1') }));

      expect(await storedElement(backend, 'R', 'e1')).toBeUndefined();
      expect(obs.sent).toEqual([]);
    });

    describe('denied-op correction', () => {
      const lastCorrection = (conn: FakeConn): { from: string; op: SyncOp } | undefined => {
        const raw = conn.sent[conn.sent.length - 1];
        return raw !== undefined ? JSON.parse(raw) : undefined;
      };

      it('denied upsert of a NEW element → sends the sender a remove', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const d = roleConn('d', 'R', 'disp1', 'display');
        const peer = roleConn('peer', 'R', 'o', 'dm');
        admit(hub, d);
        admit(hub, peer);

        const E = el('E');
        await hub.handleMessage('d', envelope('cd', { kind: 'upsert', element: E }));

        expect(lastCorrection(d)).toEqual({
          from: 'hub',
          op: { kind: 'remove', id: 'E', version: 1, editor: 'hub' },
        });
        expect(peer.sent).toEqual([]);
        expect(await storedElement(backend, 'R', 'E')).toBeUndefined();
      });

      it('denied upsert of an EXISTING element → sends the sender the canonical upsert', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const dm = roleConn('dm', 'R', 'dm1', 'dm');
        const p = roleConn('p', 'R', 'player1', 'player');
        const peer = roleConn('peer', 'R', 'o', 'dm');
        admit(hub, dm);
        admit(hub, p);
        admit(hub, peer);

        await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));
        const canonical = (await storedElement(backend, 'R', 'X')) as OwnedElement;
        peer.sent.length = 0;

        const changed = { ...el('X'), position: { x: 999, y: 999 } };
        await hub.handleMessage('p', envelope('cp', { kind: 'upsert', element: changed }));

        expect(lastCorrection(p)).toEqual({
          from: 'hub',
          op: { kind: 'upsert', element: publicView(canonical) },
        });
        expect(canonical.ownerId).toBe('dm1');
        expect(await storedElement(backend, 'R', 'X')).toEqual(canonical);
        expect(peer.sent).toEqual([]);
      });

      it('denied remove of an EXISTING element → sends the sender the canonical upsert', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const dm = roleConn('dm', 'R', 'dm1', 'dm');
        const p = roleConn('p', 'R', 'player1', 'player');
        admit(hub, dm);
        admit(hub, p);

        await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));
        const canonical = (await storedElement(backend, 'R', 'X')) as OwnedElement;

        await hub.handleMessage('p', envelope('cp', v2Remove('X')));

        expect(lastCorrection(p)).toEqual({
          from: 'hub',
          op: { kind: 'upsert', element: publicView(canonical) },
        });
        expect(await storedElement(backend, 'R', 'X')).toEqual(canonical);
      });

      it('denied remove of a NON-EXISTENT element → sends nothing', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const p = roleConn('p', 'R', 'player1', 'player');
        admit(hub, p);

        await hub.handleMessage('p', envelope('cp', v2Remove('ghost')));

        expect(p.sent).toEqual([]);
      });

      it('denied clear → sends the sender a canonical snapshot addressed to it', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const dm = roleConn('dm', 'R', 'dm1', 'dm');
        const p = roleConn('p', 'R', 'player1', 'player');
        admit(hub, dm);
        admit(hub, p);

        await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));
        await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('Y') }));
        const canonical = (await backend.snapshot('R')).elements;

        await hub.handleMessage('p', envelope('cp-clr', { kind: 'clear' }));

        expect(lastCorrection(p)).toEqual({
          from: 'hub',
          op: {
            kind: 'snapshot',
            to: 'cp-clr',
            elements: canonical.map(publicView),
            layerStoreId: expect.any(String),
          },
        });
        expect((await backend.snapshot('R')).elements).toEqual(canonical);
      });

      it('a clear correction carries layers and plugin snapshots', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({
          authorize: policy,
          backend,
          plugins: [createFogServerPlugin({ allowAnyWriter: true })],
        });
        const dm = roleConn('dm', 'R', 'dm1', 'dm');
        const p = roleConn('p', 'R', 'player1', 'player');
        admit(hub, dm);
        admit(hub, p);

        const layer: Layer = {
          id: 'layer-x',
          name: 'Layer X',
          visible: true,
          locked: false,
          order: 100,
          opacity: 1,
        };
        await hub.handleMessage(
          'dm',
          envelope('cdm', { kind: 'layer-upsert', layer, version: 1, editor: 'cdm' }),
        );
        await hub.handleMessage(
          'dm',
          envelope('cdm', {
            kind: 'fog-meta',
            record: {
              version: 1,
              editor: 'cdm',
              definition: {
                version: 1,
                generation: 'gen-1',
                bounds: { x: 0, y: 0, w: 256, h: 128 },
                cellSize: 1,
                tileCells: 128,
                base: 'covered',
              },
            },
          }),
        );
        p.sent.length = 0;

        await hub.handleMessage('p', envelope('cp-clr', { kind: 'clear' }));

        // The clear correction is the sender's whole authoritative view, so it must carry
        // everything a requested snapshot carries — not elements alone.
        const correction = JSON.parse(p.sent[p.sent.length - 1] ?? '') as {
          op: {
            kind: string;
            to?: string;
            layers?: { id: string }[];
            extensions?: Record<string, { data?: { meta?: { definition?: unknown } } }>;
          };
        };
        expect(correction.op.kind).toBe('snapshot');
        expect(correction.op.to).toBe('cp-clr');
        expect(correction.op.layers?.map((record) => record.id)).toEqual(['layer-x']);
        expect(correction.op.extensions?.['fog']?.data?.meta?.definition).toBeDefined();
        hub.close();
      });

      it('a denied clear whose correction read fails still rejects', async () => {
        const snapshotError = new Error('snapshot unavailable');
        class SnapshotFailsBackend extends MemoryHubBackend {
          override snapshot(): ReturnType<HubBackend['snapshot']> {
            return Promise.reject(snapshotError);
          }
        }
        const backend = new SnapshotFailsBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const p = roleConn('p', 'R', 'player1', 'player');
        admit(hub, p);

        // The denied path has no original error to protect, so a backend read that fails
        // while building the correction must still surface to the caller.
        await expect(hub.handleMessage('p', envelope('cp-clr', { kind: 'clear' }))).rejects.toBe(
          snapshotError,
        );
        expect(p.sent).toEqual([]);
      });

      it('an ALLOWED op sends the sender no hub correction', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ authorize: policy, backend });
        const dm = roleConn('dm', 'R', 'dm1', 'dm');
        const peer = roleConn('peer', 'R', 'o', 'dm');
        admit(hub, dm);
        admit(hub, peer);

        await hub.handleMessage('dm', envelope('cdm', { kind: 'upsert', element: el('X') }));

        expect(dm.sent).toEqual([]);
      });

      it('a hub with NO authorize never sends a correction on a data op', async () => {
        const backend = new MemoryHubBackend();
        const hub = new SyncHub({ backend });
        const p = roleConn('p', 'R', 'player1', 'player');
        admit(hub, p);

        await hub.handleMessage('p', envelope('cp', v2Remove('ghost')));

        expect(p.sent).toEqual([]);
      });
    });
  });
});

describe('authority legacy isolation', () => {
  it('keeps an occupied authority pin until a disconnected head actually settles', async () => {
    const definition: AuthorityRoomDefinition = {
      id: 'definition',
      extensions: [],
      project: (_context, state) => state,
      canReadOwnerId: () => false,
    };
    let authority = true;
    let finishHead: (() => void) | undefined;
    const head = vi.fn(
      () =>
        new Promise<{ generation: string; revision: string }>((resolve) => {
          finishHead = () => resolve({ generation: 'g', revision: 'r' });
        }),
    );
    const driver = {
      head,
      claimPublications: async () => [],
      markPublished: async () => undefined,
    } as unknown as AuthorityDriver;
    const hub = new SyncHub({
      authority: {
        driver,
        resolveRoom: () => (authority ? definition : null),
        resolveIdentity: () => ({ actorId: 'a', ownershipId: 'o' }),
      },
    });
    try {
      const connection: Connection = {
        id: 'occupied',
        room: 'table',
        signal: new AbortController().signal,
        send: vi.fn(),
        close: vi.fn(),
      };
      registerAuthorityConnection(connection, {
        sendTracked: () => ({ completion: Promise.resolve(), settled: Promise.resolve() }),
      });
      hub.addConnection(connection);
      const handling = hub.handleMessage(
        connection.id,
        JSON.stringify({
          from: connection.id,
          op: { kind: 'capabilities', capabilities: createAuthorityCapabilities([]) },
        }),
      );
      await vi.waitFor(() => expect(head).toHaveBeenCalledTimes(1));
      hub.removeConnection(connection.id);
      await handling;
      authority = false;
      const blocked = { id: 'blocked', room: 'table', send: vi.fn(), close: vi.fn() };
      hub.addConnection(blocked);
      expect(blocked.close).toHaveBeenCalledWith(1013);
      finishHead?.();
      await vi.waitFor(() => {
        const admitted = { id: 'new', room: 'table', send: vi.fn(), close: vi.fn() };
        hub.addConnection(admitted);
        expect(admitted.close).not.toHaveBeenCalled();
        hub.removeConnection(admitted.id);
      });
    } finally {
      finishHead?.();
      hub.close();
    }
  });
  it('does not retain routing-only or rejected authority rooms after cleanup', () => {
    const definition: AuthorityRoomDefinition = {
      id: 'definition',
      extensions: [],
      project: (_context, state) => state,
      canReadOwnerId: () => false,
    };
    let authority = true;
    const driver = {
      claimPublications: async () => [],
      markPublished: async () => undefined,
    } as unknown as AuthorityDriver;
    const hub = new SyncHub({
      authority: {
        driver,
        resolveRoom: () => (authority ? definition : null),
        resolveIdentity: () => ({ actorId: 'a', ownershipId: 'o' }),
      },
    });
    try {
      for (let index = 0; index < 200; index++)
        expect(hub.broadcastPresence(`routing-${index}`, { kind: 'ping' })).toBe(0);
      authority = false;
      const legacy = { id: 'legacy', room: 'routing-0', send: vi.fn(), close: vi.fn() };
      hub.addConnection(legacy);
      expect(legacy.close).not.toHaveBeenCalled();
      hub.removeConnection(legacy.id);
      authority = true;
      const connections: Connection[] = [];
      for (let index = 0; index < 40; index++) {
        const connection: Connection = {
          id: `a${index}`,
          room: `room-${index}`,
          signal: new AbortController().signal,
          send: vi.fn(),
          close: vi.fn(),
        };
        connections.push(connection);
        registerAuthorityConnection(connection, {
          sendTracked: () => ({ completion: Promise.resolve(), settled: Promise.resolve() }),
        });
        hub.addConnection(connection);
      }
      expect(
        connections.filter(
          (connection) => (connection.close as ReturnType<typeof vi.fn>).mock.calls.length,
        ),
      ).toHaveLength(8);
      connections.forEach((connection) => hub.removeConnection(connection.id));
      authority = false;
      const afterChurn = { id: 'after', room: 'room-39', send: vi.fn(), close: vi.fn() };
      hub.addConnection(afterChurn);
      expect(afterChurn.close).not.toHaveBeenCalled();
      hub.removeConnection(afterChurn.id);
    } finally {
      hub.close();
    }
  });

  it('retires a legacy peer before admitting an authority peer with the same id', async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const fanout = new InMemoryHubFanout();
    const definition: AuthorityRoomDefinition = {
      id: 'definition',
      extensions: [],
      project: (_context, state) => state,
      canReadOwnerId: () => false,
    };
    const head = vi.fn(async () => ({ generation: 'g', revision: 'r' }));
    let hub: SyncHub | undefined;
    try {
      hub = new SyncHub({
        fanout,
        authority: {
          driver: {
            head,
            claimPublications: async () => [],
            markPublished: async () => undefined,
          } as unknown as AuthorityDriver,
          resolveRoom: (room) => (room === 'authority' ? definition : null),
          resolveIdentity: () => ({ actorId: 'actor', ownershipId: 'owner' }),
        },
      });
      const legacy = { ...makeConn('shared', 'legacy'), close: vi.fn() };
      hub.addConnection(legacy);
      const staleDeadline = setTimeoutSpy.mock.calls.find(([, delay]) => delay === 5_000)?.[0];
      expect(staleDeadline).toBeTypeOf('function');
      await hub.handleMessage(
        legacy.id,
        envelope(legacy.id, { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
      );
      legacy.sent.length = 0;
      const authority = {
        id: legacy.id,
        room: 'authority',
        signal: new AbortController().signal,
        send: vi.fn(),
        close: vi.fn(),
      };
      registerAuthorityConnection(authority, {
        sendTracked: () => ({ completion: Promise.resolve(), settled: Promise.resolve() }),
      });

      hub.addConnection(authority);
      await hub.handleMessage(
        authority.id,
        envelope(authority.id, {
          kind: 'capabilities',
          capabilities: createAuthorityCapabilities([]),
        }),
      );
      expect(head).toHaveBeenCalledTimes(1);
      if (typeof staleDeadline !== 'function') throw new Error('Missing legacy admission deadline');
      staleDeadline();
      hub.broadcastPresence('legacy', { kind: 'server' });
      await fanout.publish(
        JSON.stringify({
          o: 'remote',
          room: 'legacy',
          from: 'remote',
          op: { kind: 'presence', data: { kind: 'remote' } },
        }),
      );

      expect(hub.roomCount()).toBe(0);
      expect(authority.close).not.toHaveBeenCalled();
      expect(authority.send).not.toHaveBeenCalled();
    } finally {
      hub?.close();
      setTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('routes a guarded authority room before legacy backend, plugin, and fanout paths', async () => {
    const backend = {
      getRecord: vi.fn(),
      applyElement: vi.fn(),
      snapshot: vi.fn(),
      getService: vi.fn(),
    } as unknown as HubBackend;
    const publish = vi.fn();
    const definition: AuthorityRoomDefinition = {
      id: 'definition',
      extensions: [],
      project: (_context, state) => state,
      canReadOwnerId: () => false,
    };
    const driver = {
      claimPublications: vi.fn(async () => []),
      markPublished: vi.fn(),
    } as unknown as AuthorityDriver;
    const process = vi.fn();
    const hub = new SyncHub({
      backend,
      fanout: { publish, subscribe: () => () => undefined },
      plugins: [{ name: 'trap', process }],
      authority: {
        driver,
        resolveRoom: () => definition,
        resolveIdentity: () => ({ actorId: 'actor', ownershipId: 'owner' }),
      },
    });
    const close = vi.fn();
    const connection: Connection = {
      id: 'guarded',
      room: 'table',
      signal: new AbortController().signal,
      close,
      send: vi.fn(),
    };
    registerAuthorityConnection(connection, {
      sendTracked: () => ({
        completion: Promise.resolve(),
        settled: Promise.resolve(),
      }),
    });
    hub.addConnection(connection);
    await hub.handleMessage(connection.id, envelope(connection.id, { kind: 'clear' }));
    expect(close).toHaveBeenCalledWith(4406);
    expect(backend.getRecord).not.toHaveBeenCalled();
    expect(backend.applyElement).not.toHaveBeenCalled();
    expect(backend.getService).not.toHaveBeenCalled();
    expect(process).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    hub.close();
  });

  it('refuses an unregistered direct adapter and blocks legacy fanout into authority rooms', async () => {
    const backend = {
      getRecord: vi.fn(),
      applyElement: vi.fn(),
      snapshot: vi.fn(),
      applyLayerRecord: vi.fn(),
    } as unknown as HubBackend;
    let subscriber: ((payload: string) => void) | undefined;
    const fanout = {
      publish: vi.fn(),
      subscribe: (handler: (payload: string) => void) => {
        subscriber = handler;
        return () => undefined;
      },
    };
    const driver = {
      claimPublications: vi.fn(async () => []),
      markPublished: vi.fn(),
    } as unknown as AuthorityDriver;
    const close = vi.fn();
    const hub = new SyncHub({
      backend,
      fanout,
      authority: {
        driver,
        resolveRoom: (room) =>
          room === 'table'
            ? {
                id: 'definition',
                extensions: [],
                project: (_context, state) => state,
                canReadOwnerId: () => false,
              }
            : null,
        resolveIdentity: () => ({ actorId: 'actor', ownershipId: 'owner' }),
      },
    });
    const connection: Connection = {
      id: 'unregistered',
      room: 'table',
      signal: new AbortController().signal,
      close,
      send: vi.fn(),
    };
    hub.addConnection(connection);
    expect(close).toHaveBeenCalledWith(1013);
    subscriber?.(
      JSON.stringify({
        o: 'other',
        room: 'table',
        from: 'other',
        op: { kind: 'layer-remove', id: 'layer', version: 1, editor: 'other' },
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(backend.applyLayerRecord).not.toHaveBeenCalled();
    expect(backend.applyElement).not.toHaveBeenCalled();
    expect(fanout.publish).not.toHaveBeenCalled();
    hub.close();
  });
});

describe('SyncHub fog authority', () => {
  const definition = {
    version: 1 as const,
    generation: 'gen-1',
    bounds: { x: 0, y: 0, w: 256, h: 128 },
    cellSize: 1,
    tileCells: 128 as const,
    base: 'covered' as const,
  };
  const data = fogEncodeBase64(new Uint8Array(2048).fill(0xff));

  it('rejects duplicate legacy fog ownership', () => {
    expect(
      () =>
        new SyncHub({
          plugins: [
            createFogServerPlugin({ allowAnyWriter: true }),
            createFogServerPlugin({ allowAnyWriter: true }),
          ],
        }),
    ).toThrow(/two owners|duplicated/);
  });

  it('broadcasts only accepted records from a partially stale patch', async () => {
    const fogHub = new SyncHub({ plugins: [createFogServerPlugin({ allowAnyWriter: true })] });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(fogHub, a);
    admit(fogHub, b);
    await fogHub.handleMessage(
      'A',
      envelope('A', {
        kind: 'fog-meta',
        record: { version: 1, editor: 'A', definition },
      }),
    );
    await fogHub.handleMessage(
      'A',
      envelope('A', {
        kind: 'fog-patch',
        generation: 'gen-1',
        tiles: [{ generation: 'gen-1', x: 0, y: 0, version: 5, editor: 'A', data }],
      }),
    );
    a.sent.length = 0;
    b.sent.length = 0;

    await fogHub.handleMessage(
      'B',
      envelope('B', {
        kind: 'fog-patch',
        generation: 'gen-1',
        tiles: [
          { generation: 'gen-1', x: 0, y: 0, version: 4, editor: 'B', data },
          { generation: 'gen-1', x: 1, y: 0, version: 1, editor: 'B', data },
        ],
      }),
    );

    expect(JSON.parse(a.sent[0] ?? '').op.tiles).toEqual([
      { generation: 'gen-1', x: 1, y: 0, version: 1, editor: 'B', data },
    ]);
    expect(JSON.parse(b.sent[0] ?? '').op.tiles).toEqual([
      { generation: 'gen-1', x: 0, y: 0, version: 5, editor: 'A', data },
    ]);
    fogHub.close();
  });

  it('corrects a denied first fog edit to an authoritative disabled record', async () => {
    const fogHub = new SyncHub({
      plugins: [createFogServerPlugin({ authorize: () => false })],
    });
    const player = makeConn('player', 'R');
    admit(fogHub, player);

    await fogHub.handleMessage(
      'player',
      envelope('player', {
        kind: 'fog-meta',
        record: { version: 1, editor: 'player', definition },
      }),
    );

    expect(JSON.parse(player.sent[0] ?? '')).toEqual({
      from: 'hub',
      op: { kind: 'fog-meta', record: { version: 1, editor: 'hub' } },
    });
    fogHub.close();
  });

  it('authorizes a fog edit once at its origin and applies trusted fanout remotely', async () => {
    const fanout = new InMemoryHubFanout();
    const authorize = vi.fn(({ role }: { role?: string }) => role === 'dm');
    const hubA = new SyncHub({
      instanceId: 'fog-a',
      fanout,
      plugins: [createFogServerPlugin({ authorize })],
    });
    const hubB = new SyncHub({
      instanceId: 'fog-b',
      fanout,
      plugins: [createFogServerPlugin({ authorize })],
    });
    const dm: FakeConn = { ...makeConn('dm', 'R'), role: 'dm' };
    const player: FakeConn = { ...makeConn('player', 'R'), role: 'player' };
    admit(hubA, dm);
    admit(hubB, player);

    const op: SyncOp = {
      kind: 'fog-meta',
      record: { version: 1, editor: 'dm', definition },
    };
    await hubA.handleMessage('dm', envelope('dm', op));
    await vi.waitFor(() => expect(player.sent).toHaveLength(1));

    expect(JSON.parse(player.sent[0] ?? '')).toEqual({ from: 'dm', op });
    expect(authorize).toHaveBeenCalledTimes(1);

    const late = makeConn('late', 'R');
    admit(hubB, late);
    await hubB.handleMessage('late', envelope('late', { kind: 'request-snapshot' }));
    const snapshot = JSON.parse(late.sent[0] ?? '') as {
      op: {
        extensions?: Record<string, { data?: { meta?: { definition?: unknown } } }>;
      };
    };
    expect(snapshot.op.extensions?.['fog']?.data?.meta?.definition).toEqual(definition);
    hubA.close();
    hubB.close();
  });

  it('rejects a same-generation bounds shrink', async () => {
    const fogHub = new SyncHub({ plugins: [createFogServerPlugin({ allowAnyWriter: true })] });
    const a = makeConn('A', 'R');
    admit(fogHub, a);
    await fogHub.handleMessage(
      'A',
      envelope('A', {
        kind: 'fog-meta',
        record: { version: 1, editor: 'A', definition },
      }),
    );
    await fogHub.handleMessage(
      'A',
      envelope('A', {
        kind: 'fog-patch',
        generation: 'gen-1',
        tiles: [
          { generation: 'gen-1', x: 0, y: 0, version: 1, editor: 'A', data },
          { generation: 'gen-1', x: 1, y: 0, version: 1, editor: 'A', data },
        ],
      }),
    );
    await fogHub.handleMessage(
      'A',
      envelope('A', {
        kind: 'fog-meta',
        record: {
          version: 2,
          editor: 'A',
          definition: { ...definition, bounds: { x: 0, y: 0, w: 128, h: 128 } },
        },
      }),
    );

    a.sent.length = 0;
    await fogHub.handleMessage('A', envelope('A', { kind: 'request-snapshot' }));
    const snapshot = JSON.parse(a.sent[0] ?? '').op.extensions['fog'].data;
    expect(snapshot.meta.definition.bounds.w).toBe(256);
    expect(snapshot.tiles.map((tile: { x: number }) => tile.x)).toEqual([0, 1]);
    expect(JSON.parse(a.sent[a.sent.length - 1] ?? '').from).toBe('hub');
    fogHub.close();
  });

  it('rejects a capacity-overflowing patch atomically and corrects every coordinate', async () => {
    const wideDefinition = {
      ...definition,
      bounds: { x: 0, y: 0, w: 258 * 128, h: 128 },
    };
    const fogHub = new SyncHub({ plugins: [createFogServerPlugin({ allowAnyWriter: true })] });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(fogHub, a);
    admit(fogHub, b);
    await fogHub.handleMessage(
      'A',
      envelope('seed', {
        kind: 'fog-meta',
        record: { version: 1, editor: 'seed', definition: wideDefinition },
      }),
    );
    const seeded = Array.from({ length: 255 }, (_, x) => ({
      generation: 'gen-1',
      x,
      y: 0,
      version: 1,
      editor: 'seed',
    }));
    for (let offset = 0; offset < seeded.length; offset += 64) {
      await fogHub.handleMessage(
        'A',
        envelope('seed', {
          kind: 'fog-patch',
          generation: 'gen-1',
          tiles: seeded.slice(offset, offset + 64),
        }),
      );
    }
    a.sent.length = 0;
    b.sent.length = 0;
    await fogHub.handleMessage(
      'A',
      envelope('A', {
        kind: 'fog-patch',
        generation: 'gen-1',
        tiles: [
          { generation: 'gen-1', x: 255, y: 0, version: 1, editor: 'A' },
          { generation: 'gen-1', x: 256, y: 0, version: 1, editor: 'A' },
        ],
      }),
    );
    await fogHub.handleMessage('A', envelope('A', { kind: 'request-snapshot' }));
    expect(
      JSON.parse(a.sent[a.sent.length - 1] ?? '').op.extensions['fog'].data.tiles,
    ).toHaveLength(255);
    expect(b.sent).toEqual([]);
    expect(JSON.parse(a.sent[0] ?? '').op.tiles).toHaveLength(2);
    fogHub.close();
  });
  it('evictRoom drops one room of the plugin memory ledger', async () => {
    const plugin = createFogServerPlugin({ allowAnyWriter: true });
    const fogHub = new SyncHub({ plugins: [plugin] });
    const backend = new MemoryHubBackend();
    admit(fogHub, makeConn('A', 'R'));
    admit(fogHub, makeConn('B', 'R2'));
    const meta = { kind: 'fog-meta' as const, record: { version: 1, editor: 'A', definition } };
    await fogHub.handleMessage('A', envelope('A', meta));
    await fogHub.handleMessage('B', envelope('B', meta));

    plugin.evictRoom?.('R');

    expect(await plugin.snapshot?.('R', backend)).toBeUndefined();
    expect(await plugin.snapshot?.('R2', backend)).toEqual({
      pluginName: 'fog',
      version: 1,
      data: { meta: meta.record, tiles: [] },
    });
    fogHub.close();
  });
});

describe('read hook startup guards', () => {
  const canRead = (): boolean => true;

  it('refuses canRead without resolvePresenceAudience', () => {
    expect(() => new SyncHub({ canRead, canReadLayer: () => true })).toThrow(
      new Error(
        'SyncHub: `canRead` requires `resolvePresenceAudience` (pass `() => undefined` to send presence to everyone)',
      ),
    );
  });

  it('refuses canRead without canReadLayer', () => {
    expect(() => new SyncHub({ canRead, resolvePresenceAudience: () => undefined })).toThrow(
      new Error(
        'SyncHub: `canRead` requires `canReadLayer` (pass `() => true` to send every layer to everyone)',
      ),
    );
  });

  it('reports the missing presence hook before the missing layer hook', () => {
    expect(() => new SyncHub({ canRead })).toThrow(/resolvePresenceAudience/);
  });

  it.each([
    ['resolveAudience', { authorize: () => true }, /`canRead` requires `resolveAudience`/],
    ['authorize', { resolveAudience: () => undefined }, /`canRead`.* requires `authorize`/],
  ])('refuses canRead without %s', (_name, hooks, message) => {
    const readHooks = {
      canRead,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
    };
    expect(() => new SyncHub({ ...readHooks, ...hooks })).toThrow(message);
  });

  it('constructs with canRead and every hook it requires', () => {
    const hub = new SyncHub({
      ...trustClients,
      canRead,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
    });
    expect(hub).toBeInstanceOf(SyncHub);
    hub.close();
  });
});

describe('read filtering (canRead)', () => {
  const canRead = ({ role, audience }: { role?: string; audience: string | undefined }): boolean =>
    audience !== 'dm' || role === 'dm';

  const upsertMsg = (from: string, id: string, audience?: string, version = 1): string =>
    JSON.stringify({
      from,
      op: {
        kind: 'upsert',
        element: { ...sampleEl(), id, version, ...(audience ? { audience } : {}) },
      },
    });

  function conn(id: string, room: string, role?: string): FakeConn {
    return { ...makeConn(id, room), role };
  }

  it('filters a dm element out of a player snapshot but keeps it for a dm', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', upsertMsg('cdm', 'shared1', 'shared'));
    await hub.handleMessage('dm', upsertMsg('cdm', 'secret1', 'dm'));
    dm.sent.length = 0;
    player.sent.length = 0;

    await hub.handleMessage('pl', envelope('cpl', { kind: 'request-snapshot' }));
    await hub.handleMessage('dm', envelope('cdm', { kind: 'request-snapshot' }));

    const playerSnap = JSON.parse(player.sent[0] as string) as {
      op: { elements: { id: string }[] };
    };
    const dmSnap = JSON.parse(dm.sent[0] as string) as { op: { elements: { id: string }[] } };
    expect(playerSnap.op.elements.map((e) => e.id)).toEqual(['shared1']);
    expect(dmSnap.op.elements.map((e) => e.id).sort()).toEqual(['secret1', 'shared1']);
  });

  it('delivers an op to the other viewers when canRead throws for one', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead: ({ role }) => {
        if (role === 'broken') throw new Error('broken policy');
        return true;
      },
    });
    const broken = admit(hub, conn('broken', 'R', 'broken'));
    const player = admit(hub, conn('pl', 'R', 'player'));
    admit(hub, conn('dm', 'R', 'dm'));

    await hub.handleMessage('dm', upsertMsg('cdm', 'e1'));

    expect(broken.sent).toEqual([]);
    expect(player.sent).toHaveLength(1);
  });

  it('withholds elements and ownerId when a JS host passes async read hooks', async () => {
    const asyncYes = (async () => true) as unknown as () => boolean;
    const read = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead: asyncYes,
    });
    const owner = new SyncHub({ authorize: () => true, canReadOwnerId: asyncYes });
    const received = [];
    for (const hub of [read, owner]) {
      const player = admit(hub, conn('pl', 'R', 'player'));
      admit(hub, { ...conn('dm', 'R', 'dm'), userId: 'dm-user' });
      await hub.handleMessage('dm', upsertMsg('cdm', 'e1'));
      received.push(player.sent.join(''));
    }

    expect(received[0]).toBe('');
    expect(received[1]).toContain('e1');
    expect(received[1]).not.toContain('dm-user');
  });

  it('denies an upsert whose resolveAudience returns a promise', async () => {
    const backend = new MemoryHubBackend();
    const errors: unknown[] = [];
    const hub = new SyncHub({
      ...trustClients,
      backend,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
      resolveAudience: (async () => 'dm') as unknown as ResolveAudience,
      onEvent: (event) => {
        if (event.type === 'error') errors.push(event.error);
      },
    });
    const player = admit(hub, conn('pl', 'R', 'player'));
    const dm = admit(hub, conn('dm', 'R', 'dm'));

    await hub.handleMessage('dm', upsertMsg('cdm', 'secret'));

    expect(player.sent).toEqual([]);
    expect(dm.sent.map((m) => JSON.parse(m) as unknown)).toEqual([
      { from: 'hub', op: { kind: 'remove', id: 'secret', version: 1, editor: 'hub' } },
    ]);
    expect(errors).toEqual([expect.any(TypeError)]);
    expect(await storedElement(backend, 'R', 'secret')).toBeUndefined();
  });

  it('filters hidden bytes from every denied-operation correction path', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      authorize: () => false,
      canRead,
      backend,
    });
    const player = conn('pl', 'R', 'player');
    admit(hub, player);

    const shared = { ...sampleEl(), id: 'shared', audience: 'shared', ownerId: 'dm1' };
    const secret = { ...sampleEl(), id: 'secret', audience: 'dm', ownerId: 'dm1' };
    await backend.applyElement('R', { kind: 'upsert', element: shared }, null);
    await backend.applyElement('R', { kind: 'upsert', element: secret }, null);

    await hub.handleMessage(
      'pl',
      envelope('player-upsert', {
        kind: 'upsert',
        element: { ...secret, position: { x: 999, y: 999 }, version: 7 },
      }),
    );
    await hub.handleMessage('pl', envelope('player-remove', v2Remove(secret.id)));
    await hub.handleMessage('pl', envelope('player-clear', { kind: 'clear' }));

    expect(player.sent.map((message) => JSON.parse(message))).toEqual([
      { from: 'hub', op: { kind: 'remove', id: secret.id, version: 1, editor: 'hub' } },
      { from: 'hub', op: { kind: 'remove', id: secret.id, version: 1, editor: 'hub' } },
      {
        from: 'hub',
        op: {
          kind: 'snapshot',
          to: 'player-clear',
          elements: [publicView(shared)],
          layerStoreId: expect.any(String),
        },
      },
    ]);
    expect(player.sent.join('')).not.toContain('"audience":"dm"');
    expect((await backend.snapshot('R')).elements).toEqual([shared, secret]);
  });

  it('keeps canonical correction behavior for viewers allowed to read the element', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      authorize: () => false,
      canRead,
      backend,
    });
    const dm = conn('dm', 'R', 'dm');
    admit(hub, dm);
    const secret = { ...sampleEl(), id: 'secret', audience: 'dm', ownerId: 'dm1' };
    await backend.applyElement('R', { kind: 'upsert', element: secret }, null);

    await hub.handleMessage('dm', envelope('dm-remove', v2Remove(secret.id)));

    expect(JSON.parse(dm.sent[0] ?? '')).toEqual({
      from: 'hub',
      op: { kind: 'upsert', element: publicView(secret) },
    });
  });

  it('keeps an allowed child parentId in a correction while withholding its private parent', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      authorize: () => false,
      canRead,
      backend,
    });
    const player = conn('player', 'R', 'player');
    admit(hub, player);
    const parent = {
      ...sampleEl(),
      id: 'private-parent',
      audience: 'dm',
      data: { label: 'private-parent-sentinel' },
    };
    const child = { ...sampleEl(), id: 'public-child', audience: 'shared', parentId: parent.id };
    await backend.applyElement('R', { kind: 'upsert', element: parent }, null);
    await backend.applyElement('R', { kind: 'upsert', element: child }, null);

    await hub.handleMessage('player', envelope('player', v2Remove(child.id)));

    expect(JSON.parse(player.sent[0] ?? '')).toMatchObject({
      from: 'hub',
      op: { kind: 'upsert', element: { id: child.id, parentId: parent.id } },
    });
    expect(player.sent.join('')).not.toContain('private-parent-sentinel');
  });

  it('broadcasts a shared upsert to a player', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', upsertMsg('cdm', 's1', 'shared'));
    expect(player.sent.length).toBe(1);
    expect(JSON.parse(player.sent[0] as string).op.element.id).toBe('s1');
  });

  it('relays an allowed child with a hidden parent reference without sending the parent bytes', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    const parent = {
      ...sampleEl(),
      id: 'private-parent',
      audience: 'dm',
      data: { label: 'private-parent-sentinel' },
    };
    const child = { ...sampleEl(), id: 'public-child', audience: 'shared', parentId: parent.id };

    await hub.handleMessage('dm', envelope('dm', { kind: 'upsert', element: parent }));
    await hub.handleMessage('dm', envelope('dm', { kind: 'upsert', element: child }));

    expect(player.sent).toHaveLength(1);
    expect(JSON.parse(player.sent[0] ?? '')).toMatchObject({
      op: { kind: 'upsert', element: { id: child.id, parentId: parent.id } },
    });
    expect(player.sent.join('')).not.toContain('private-parent-sentinel');
    player.sent.length = 0;

    await hub.handleMessage('pl', envelope('pl', { kind: 'request-snapshot' }));

    expect(JSON.parse(player.sent[0] ?? '')).toMatchObject({
      op: { kind: 'snapshot', elements: [{ id: child.id, parentId: parent.id }] },
    });
    expect(player.sent.join('')).not.toContain('private-parent-sentinel');
  });

  it('never sends a newly-created dm element to a player — and no spurious remove (P2)', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', upsertMsg('cdm', 'secret1', 'dm'));
    expect(player.sent).toEqual([]);
  });

  it('sends a synthetic remove when an element goes shared → dm', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', upsertMsg('cdm', 'e1', 'shared'));
    player.sent.length = 0;
    await hub.handleMessage('dm', upsertMsg('cdm', 'e1', 'dm', 2));
    expect(player.sent.length).toBe(1);
    const env = JSON.parse(player.sent[0] as string) as {
      from: string;
      op: { kind: string; id: string };
    };
    expect(env.from).toBe('hub');
    expect(env.op).toEqual({ kind: 'remove', id: 'e1', version: 2, editor: 'hub' });
  });

  it('sends a normal add when an element goes dm → shared', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', upsertMsg('cdm', 'e1', 'dm'));
    expect(player.sent).toEqual([]);
    await hub.handleMessage('dm', upsertMsg('cdm', 'e1', 'shared', 2));
    expect(player.sent.length).toBe(1);
    expect(JSON.parse(player.sent[0] as string).op.element.id).toBe('e1');
  });

  it('filters removes: dm-element remove is hidden, shared-element remove is sent, nonexistent sends nothing', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', upsertMsg('cdm', 'secret', 'dm'));
    await hub.handleMessage('dm', upsertMsg('cdm', 'open', 'shared'));
    player.sent.length = 0;
    await hub.handleMessage('dm', envelope('cdm', v2Remove('secret')));
    await hub.handleMessage('dm', envelope('cdm', v2Remove('nope')));
    expect(player.sent).toEqual([]);
    await hub.handleMessage('dm', envelope('cdm', v2Remove('open')));
    expect(player.sent.length).toBe(1);
    expect(JSON.parse(player.sent[0] as string).op).toEqual(v2Remove('open'));
  });

  it('without canRead, every recipient receives the op incl. removes (default unchanged)', async () => {
    const hub = new SyncHub();
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    admit(hub, a);
    admit(hub, b);
    await hub.handleMessage('a', upsertMsg('ca', 'e1', 'dm'));
    const env = JSON.parse(b.sent[0] as string) as {
      from: string;
      op: { kind: string; element: { id: string } };
    };
    expect(env.from).toBe('a');
    expect(env.op.element.id).toBe('e1');
    b.sent.length = 0;
    await hub.handleMessage('a', envelope('ca', v2Remove('e1')));
    expect(b.sent.length).toBe(1);
    expect(JSON.parse(b.sent[0] as string).op).toEqual(v2Remove('e1'));
  });

  it('relays a clear to a player with the tombstones of the elements it could read', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', upsertMsg('cdm', 's1', 'shared'));
    player.sent.length = 0;
    await hub.handleMessage('dm', envelope('cdm', { kind: 'clear' }));
    expect(player.sent.length).toBe(1);
    expect(JSON.parse(player.sent[0] as string).op).toEqual({
      kind: 'clear',
      tombstones: [{ id: 's1', version: 2, editor: 'cdm' }],
    });
  });

  describe('hub-side audience resolution (S2)', () => {
    const byRole: ResolveAudience = ({ role }) => (role === 'dm' ? 'dm' : 'shared');

    it('overrides a client-asserted audience so a player cannot hide or reveal content', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({
        ...trustClients,
        resolvePresenceAudience: () => undefined,
        canReadLayer: () => true,
        canRead,
        backend,
        resolveAudience: byRole,
      });
      const player = conn('pl', 'R', 'player');
      const other = conn('other', 'R', 'player');
      const dm = conn('dm', 'R', 'dm');
      admit(hub, player);
      admit(hub, other);
      admit(hub, dm);

      // A player tags an upsert 'dm' to hide it from the table.
      await hub.handleMessage('pl', upsertMsg('cpl', 'e1', 'dm'));
      expect(JSON.parse(other.sent[0] ?? '').op.element.audience).toBe('shared');
      expect((await storedElement(backend, 'R', 'e1'))?.audience).toBe('shared');

      // The DM's edit of the same element keeps the DM-resolved audience.
      other.sent.length = 0;
      await hub.handleMessage('dm', upsertMsg('cdm', 'e1', 'shared', 2));
      expect((await storedElement(backend, 'R', 'e1'))?.audience).toBe('dm');
      // The player who could see it gets a synthetic remove, not the retagged bytes.
      expect(JSON.parse(other.sent[0] ?? '').op).toEqual({
        kind: 'remove',
        id: 'e1',
        version: 2,
        editor: 'hub',
      });
    });

    it('clears the audience when the resolver returns undefined', async () => {
      const backend = new MemoryHubBackend();
      const hub = new SyncHub({
        ...trustClients,
        resolvePresenceAudience: () => undefined,
        canReadLayer: () => true,
        canRead,
        backend,
        resolveAudience: () => undefined,
      });
      const player = conn('pl', 'R', 'player');
      admit(hub, player);

      await hub.handleMessage('pl', upsertMsg('cpl', 'e1', 'dm'));

      expect(await storedElement(backend, 'R', 'e1')).not.toHaveProperty('audience');
    });

    it('passes the resolved audience and the stored element to authorize', async () => {
      const backend = new MemoryHubBackend();
      const seen: { audience?: string; current?: string }[] = [];
      const hub = new SyncHub({
        backend,
        resolveAudience: ({ element, currentElement }) =>
          currentElement?.audience ?? (element.audience === 'dm' ? 'shared' : element.audience),
        authorize: ({ op, currentElement }) => {
          if (op.kind === 'upsert') {
            seen.push({ audience: op.element.audience, current: currentElement?.audience });
          }
          return true;
        },
      });
      const player = { ...conn('pl', 'R', 'player'), userId: 'p1' };
      admit(hub, player);

      await hub.handleMessage('pl', upsertMsg('cpl', 'e1', 'dm'));
      await hub.handleMessage('pl', upsertMsg('cpl', 'e1', 'dm'));

      expect(seen).toEqual([
        { audience: 'shared', current: undefined },
        { audience: 'shared', current: 'shared' },
      ]);
    });

    it('receives the sender identity, room and the raw client element', async () => {
      const resolveAudience = vi.fn<ResolveAudience>(() => 'shared');
      const hub = new SyncHub({ resolveAudience });
      const player = { ...conn('pl', 'R', 'player'), userId: 'p1' };
      admit(hub, player);

      await hub.handleMessage('pl', upsertMsg('cpl', 'e1', 'dm'));

      expect(resolveAudience).toHaveBeenCalledWith({
        userId: 'p1',
        role: 'player',
        room: 'R',
        element: expect.objectContaining({ id: 'e1', audience: 'dm' }),
        currentElement: undefined,
      });
    });
  });
});

describe('presence (ephemeral)', () => {
  const presenceMsg = (from: string, data: unknown): string =>
    JSON.stringify({ from, op: { kind: 'presence', data } });

  function conn(id: string, room: string, role?: string): FakeConn {
    return { ...makeConn(id, room), role };
  }

  it('drops a presence payload larger than maxPresenceBytes (S5)', async () => {
    const hub = new SyncHub({ presenceThrottleMs: 0, maxPresenceBytes: 64 });
    const a = conn('a', 'R');
    const b = conn('b', 'R');
    admit(hub, a);
    admit(hub, b);

    await hub.handleMessage(
      'a',
      envelope('ca', { kind: 'presence', data: { big: 'x'.repeat(80) } }),
    );
    await hub.handleMessage('a', envelope('ca', { kind: 'presence', data: { ok: true } }));

    expect(b.sent).toHaveLength(1);
    expect(JSON.parse(b.sent[0] ?? '').op.data).toEqual({ ok: true });
  });

  it('measures presence in UTF-8 bytes, not code units (S5)', async () => {
    const hub = new SyncHub({ presenceThrottleMs: 0, maxPresenceBytes: 32 });
    const a = conn('a', 'R');
    const b = conn('b', 'R');
    admit(hub, a);
    admit(hub, b);

    // 12 chars of 3-byte glyphs → 36 bytes of data plus the object wrapper.
    await hub.handleMessage('a', envelope('ca', { kind: 'presence', data: { t: '€'.repeat(12) } }));

    expect(b.sent).toEqual([]);
  });

  it('drops oversized presence received from the fanout channel (S5, S18)', async () => {
    const bus = new InMemoryHubFanout();
    const hub = new SyncHub({ instanceId: 'local', fanout: bus, maxPresenceBytes: 32 });
    const recipient = conn('recipient', 'R');
    admit(hub, recipient);

    bus.publish(
      JSON.stringify({
        o: 'rogue',
        room: 'R',
        from: 'remote',
        op: { kind: 'presence', data: { big: 'x'.repeat(80) } },
      }),
    );
    bus.publish(
      JSON.stringify({
        o: 'remote-hub',
        room: 'R',
        from: 'remote',
        op: { kind: 'presence', data: { ok: true } },
      }),
    );

    await vi.waitFor(() => expect(recipient.sent).toHaveLength(1));
    expect(JSON.parse(recipient.sent[0] ?? '').op.data).toEqual({ ok: true });
  });

  it('broadcasts server-owned presence to every local room member and returns the local count', () => {
    const hub = new SyncHub();
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    const otherRoom = makeConn('c', 'R2');
    admit(hub, a);
    admit(hub, b);
    admit(hub, otherRoom);

    const sent = hub.broadcastPresence('R', { kind: 'poke', feature: 'initiative' });

    expect(sent).toBe(2);
    expect(a.sent).toEqual(b.sent);
    expect(JSON.parse(a.sent[0] ?? '')).toEqual({
      from: 'hub',
      op: { kind: 'presence', data: { kind: 'poke', feature: 'initiative' } },
    });
    expect(otherRoom.sent).toEqual([]);
  });

  it('does not locally deliver or fan out oversized server-owned presence', () => {
    const publish = vi.fn();
    const hub = new SyncHub({
      maxPresenceBytes: 32,
      fanout: { publish, subscribe: () => () => undefined },
    });
    const recipient = makeConn('recipient', 'R');
    admit(hub, recipient);

    expect(hub.broadcastPresence('R', { big: 'x'.repeat(80) })).toBe(0);
    expect(recipient.sent).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it('fans server-owned presence out to other hub instances without double local delivery', () => {
    const bus = new InMemoryHubFanout();
    const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
    const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
    const local = makeConn('local', 'R');
    const remote = makeConn('remote', 'R');
    admit(hubA, local);
    admit(hubB, remote);

    const sent = hubA.broadcastPresence('R', { kind: 'poke', feature: 'roster' });

    expect(sent).toBe(1);
    expect(local.sent).toHaveLength(1);
    expect(remote.sent).toEqual(local.sent);
    expect(JSON.parse(remote.sent[0] ?? '')).toEqual({
      from: 'hub',
      op: { kind: 'presence', data: { kind: 'poke', feature: 'roster' } },
    });
  });

  it('publishes to remote instances even when the origin has no local room members', () => {
    const bus = new InMemoryHubFanout();
    const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
    const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
    const remote = makeConn('remote', 'R');
    admit(hubB, remote);

    expect(hubA.broadcastPresence('R', { kind: 'poke' })).toBe(0);
    expect(remote.sent).toHaveLength(1);
  });

  it('isolates throwing and disconnected local recipients', () => {
    const hub = new SyncHub();
    const dead: FakeConn = {
      ...makeConn('dead', 'R'),
      send: () => {
        throw new Error('socket closed');
      },
    };
    const alive = makeConn('alive', 'R');
    const disconnected = makeConn('gone', 'R');
    admit(hub, dead);
    admit(hub, alive);
    admit(hub, disconnected);
    hub.removeConnection(disconnected.id);

    expect(hub.broadcastPresence('R', { kind: 'clear' })).toBe(1);
    expect(alive.sent).toHaveLength(1);
    expect(JSON.parse(alive.sent[0] ?? '').op).toEqual({
      kind: 'presence',
      data: { kind: 'clear' },
    });
    expect(disconnected.sent).toEqual([]);
  });

  it('rejects non-serializable data before local delivery or fan-out', () => {
    const publish = vi.fn();
    const hub = new SyncHub({
      fanout: { publish, subscribe: () => () => undefined },
    });
    const recipient = makeConn('recipient', 'R');
    admit(hub, recipient);
    const circular: { self?: unknown } = {};
    circular.self = circular;

    expect(() => hub.broadcastPresence('R', circular)).toThrow(TypeError);
    expect(recipient.sent).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it('broadcasts presence to every member except the sender', async () => {
    const hub = new SyncHub();
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    admit(hub, a);
    admit(hub, b);
    await hub.handleMessage('a', presenceMsg('ca', { x: 1 }));
    expect(a.sent).toEqual([]);
    expect(b.sent).toHaveLength(1);
    expect(JSON.parse(b.sent[0] as string)).toEqual({
      from: 'a',
      op: { kind: 'presence', data: { x: 1 } },
    });
  });

  it('keeps element relations out of caller presence', async () => {
    const hub = new SyncHub();
    const sender = makeConn('sender', 'R');
    const reader = makeConn('reader', 'R');
    admit(hub, sender);
    admit(hub, reader);
    const child = { ...sampleEl(), id: 'child', parentId: 'filtered-parent' };

    await hub.handleMessage(sender.id, envelope(sender.id, { kind: 'upsert', element: child }));
    await hub.handleMessage(
      sender.id,
      presenceMsg(sender.id, { kind: 'cursor', parentId: 'caller-owned', x: 4 }),
    );

    expect(JSON.parse(reader.sent[0] ?? '')).toMatchObject({
      op: { kind: 'upsert', element: { id: 'child', parentId: 'filtered-parent' } },
    });
    expect(JSON.parse(reader.sent[1] ?? '')).toEqual({
      from: sender.id,
      op: { kind: 'presence', data: { kind: 'cursor', parentId: 'caller-owned', x: 4 } },
    });
  });

  it('coalesces rapid presence updates and relays the latest state', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);

      await hub.handleMessage('a', presenceMsg('ca', { x: 1 }));
      await hub.handleMessage('a', presenceMsg('ca', { x: 2 }));
      await hub.handleMessage('a', presenceMsg('ca', { x: 3 }));
      expect(b.sent).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(50);
      expect(b.sent).toHaveLength(2);
      expect(JSON.parse(b.sent[1] as string).op.data).toEqual({ x: 3 });
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('throttles per payload kind: a rapid awareness stream never swallows a ping or a cleared', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);

      await hub.handleMessage(
        'a',
        presenceMsg('ca', { kind: 'awareness', id: 'u', cursor: { x: 1, y: 1 } }),
      );
      await hub.handleMessage(
        'a',
        presenceMsg('ca', { kind: 'awareness', id: 'u', cursor: { x: 2, y: 2 } }),
      );
      // A one-shot ping inside the awareness window must go out at once (its own lane).
      await hub.handleMessage('a', presenceMsg('ca', { kind: 'ping', x: 5, y: 5 }));
      // A path clear inside the window must not be replaced by the next cursor frame.
      await hub.handleMessage(
        'a',
        presenceMsg('ca', { kind: 'path', points: [{ x: 0, y: 0 }], segmentColors: [], feet: 0 }),
      );
      await hub.handleMessage('a', presenceMsg('ca', { kind: 'path', cleared: true }));
      await hub.handleMessage(
        'a',
        presenceMsg('ca', { kind: 'awareness', id: 'u', cursor: { x: 3, y: 3 } }),
      );

      const kinds = () =>
        b.sent.map((m) => (JSON.parse(m) as { op: { data: { kind: string } } }).op.data.kind);
      expect(kinds()).toEqual(['awareness', 'ping', 'path']);

      await vi.advanceTimersByTimeAsync(50);
      expect(kinds()).toEqual(['awareness', 'ping', 'path', 'awareness', 'path']);
      const last = JSON.parse(b.sent[4] as string) as { op: { data: unknown } };
      expect(last.op.data).toEqual({ kind: 'path', cleared: true });
      const cursor = JSON.parse(b.sent[3] as string) as { op: { data: { cursor: { x: number } } } };
      expect(cursor.op.data.cursor.x).toBe(3);
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a newer frame arriving at the throttle-window boundary supersedes the still-pending older frame', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);

      // Frame A: relayed immediately (first frame in the lane).
      await hub.handleMessage(
        'a',
        presenceMsg('ca', { kind: 'awareness', id: 'u', cursor: { x: 1, y: 1 } }),
      );
      // Frame B, +10ms: within the window, so it becomes pending (timer due at +50).
      await vi.advanceTimersByTimeAsync(10);
      await hub.handleMessage(
        'a',
        presenceMsg('ca', { kind: 'awareness', id: 'u', cursor: { x: 2, y: 2 } }),
      );
      // The clock reaches the window boundary, but the pending timer has not run yet.
      vi.setSystemTime(Date.now() + 40);
      // Frame C (cleared) is processed before the stale timer fires: it takes the
      // immediate path and must drain B rather than letting B fire after it.
      await hub.handleMessage(
        'a',
        presenceMsg('ca', { kind: 'awareness', id: 'u', cleared: true }),
      );
      expect(b.sent.map((m) => (JSON.parse(m) as { op: { data: unknown } }).op.data)).toEqual([
        { kind: 'awareness', id: 'u', cursor: { x: 1, y: 1 } },
        { kind: 'awareness', id: 'u', cleared: true },
      ]);

      await vi.advanceTimersByTimeAsync(100);
      expect(b.sent).toHaveLength(2);
      const last = JSON.parse(b.sent[1] as string) as { op: { data: unknown } };
      expect(last.op.data).toEqual({ kind: 'awareness', id: 'u', cleared: true });
      expect(vi.getTimerCount()).toBe(0);
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps lanes per connection: beyond maxPresenceLanes - 1 named kinds everything shares the fallback lane', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50, maxPresenceLanes: 4 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);

      for (const kind of ['k1', 'k2', 'k3', 'k4']) {
        await hub.handleMessage('a', presenceMsg('ca', { kind, n: 1 }));
        await hub.handleMessage('a', presenceMsg('ca', { kind, n: 2 }));
      }
      // Non-object payloads always use the fallback lane, which k4 now shares.
      await hub.handleMessage('a', presenceMsg('ca', 'plain'));
      // 3 named lanes + 1 fallback lane each sent their leading frame; nothing else yet.
      expect(b.sent).toHaveLength(4);
      // Pending timers can never exceed the cap.
      expect(vi.getTimerCount()).toBeLessThanOrEqual(4);

      await vi.advanceTimersByTimeAsync(50);
      const payloads = b.sent.map((m) => (JSON.parse(m) as { op: { data: unknown } }).op.data);
      expect(payloads).toHaveLength(8);
      // The fallback lane's trailing frame is the plain string, which replaced k4's second frame.
      expect(payloads.slice(4)).toEqual([
        { kind: 'k1', n: 2 },
        { kind: 'k2', n: 2 },
        { kind: 'k3', n: 2 },
        'plain',
      ]);
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats an over-long kind as the fallback lane', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);
      const longKind = 'k'.repeat(65);
      await hub.handleMessage('a', presenceMsg('ca', { kind: longKind, n: 1 }));
      await hub.handleMessage('a', presenceMsg('ca', 'plain'));
      // Same (fallback) lane: the string is queued behind the long-kind frame, not sent at once.
      expect(b.sent).toHaveLength(1);
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a 64-character kind gets its own lane; 65 characters falls back (boundary)', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);
      const boundaryKind = 'k'.repeat(64);
      await hub.handleMessage('a', presenceMsg('ca', { kind: boundaryKind, n: 1 }));
      await hub.handleMessage('a', presenceMsg('ca', 'plain'));
      // Distinct lanes: both the named-kind frame and the fallback string relay at once.
      expect(b.sent).toHaveLength(2);
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the default lane cap is 16: a 16th named kind and a plain string share the fallback lane', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);

      const namedKinds = Array.from({ length: 15 }, (_, i) => `kind-${i}`);
      for (const kind of namedKinds) {
        await hub.handleMessage('a', presenceMsg('ca', { kind, n: 1 }));
        await hub.handleMessage('a', presenceMsg('ca', { kind, n: 2 }));
      }
      // The 16th named kind exceeds the 15 dedicated named lanes (cap 16 minus the
      // reserved fallback lane), so it shares the fallback lane with the plain string.
      await hub.handleMessage('a', presenceMsg('ca', { kind: 'kind-15', n: 1 }));
      await hub.handleMessage('a', presenceMsg('ca', { kind: 'kind-15', n: 2 }));
      await hub.handleMessage('a', presenceMsg('ca', 'plain'));

      // 15 named lanes + 1 fallback lane each sent their leading frame.
      expect(b.sent).toHaveLength(16);
      expect(vi.getTimerCount()).toBeLessThanOrEqual(16);

      await vi.advanceTimersByTimeAsync(50);
      const payloads = b.sent.map((m) => (JSON.parse(m) as { op: { data: unknown } }).op.data);
      expect(payloads).toHaveLength(32);
      // The fallback lane's trailing frame is the plain string, which replaced kind-15's
      // second frame.
      expect(payloads[payloads.length - 1]).toBe('plain');
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears every lane timer when the connection is removed mid-window', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({ presenceThrottleMs: 50 });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(hub, a);
      admit(hub, b);
      for (const kind of ['awareness', 'laser', 'ping']) {
        await hub.handleMessage('a', presenceMsg('ca', { kind, n: 1 }));
        await hub.handleMessage('a', presenceMsg('ca', { kind, n: 2 }));
      }
      expect(b.sent).toHaveLength(3);
      hub.removeConnection('a');
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(100);
      // 3 leading frames + the leave; no trailing frames after removal.
      expect(b.sent).toHaveLength(4);
      expect(JSON.parse(b.sent[3] as string)).toEqual({
        from: 'a',
        op: { kind: 'presence-leave' },
      });
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a non-positive maxPresenceLanes', () => {
    expect(() => new SyncHub({ maxPresenceLanes: 0 })).toThrow(RangeError);
    expect(() => new SyncHub({ maxPresenceLanes: Number.NaN })).toThrow(RangeError);
  });

  it('uses the connection identity when a client forges another sender', async () => {
    const hub = new SyncHub();
    const attacker = makeConn('attacker', 'R');
    const victim = makeConn('victim', 'R');
    admit(hub, attacker);
    admit(hub, victim);

    await hub.handleMessage('attacker', presenceMsg('victim', { x: 1 }));

    expect(JSON.parse(victim.sent[0] as string)).toEqual({
      from: 'attacker',
      op: { kind: 'presence', data: { x: 1 } },
    });
    victim.sent.length = 0;
    hub.removeConnection('attacker');
    expect(JSON.parse(victim.sent[0] as string)).toEqual({
      from: 'attacker',
      op: { kind: 'presence-leave' },
    });
  });

  it('never touches the backend (not persisted, off-queue)', async () => {
    let calls = 0;
    const inner = new MemoryHubBackend();
    const backend: HubBackend = {
      snapshot: (r) => {
        calls++;
        return inner.snapshot(r);
      },
      applyElement: (r, write, expected) => {
        calls++;
        return inner.applyElement(r, write, expected);
      },
      getRecord: (r, id) => {
        calls++;
        return inner.getRecord(r, id);
      },
    };
    const hub = new SyncHub({ backend });
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    admit(hub, a);
    admit(hub, b);
    await hub.handleMessage('a', presenceMsg('ca', { x: 1 }));
    expect(calls).toBe(0);
    expect(b.sent).toHaveLength(1);
  });

  it('is not canRead-filtered — a player receives a dm-role peer presence and vice versa', async () => {
    const canRead = ({
      role,
      audience,
    }: {
      role?: string;
      audience: string | undefined;
    }): boolean => audience !== 'dm' || role === 'dm';
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead,
    });
    const dm = conn('dm', 'R', 'dm');
    const player = conn('pl', 'R', 'player');
    admit(hub, dm);
    admit(hub, player);
    await hub.handleMessage('dm', presenceMsg('cdm', { x: 1 }));
    await hub.handleMessage('pl', presenceMsg('cpl', { x: 2 }));
    expect(player.sent).toHaveLength(1);
    expect(dm.sent).toHaveLength(1);
  });

  it('does NOT relay a client-sent presence-leave (anti-forgery)', async () => {
    const hub = new SyncHub();
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    admit(hub, a);
    admit(hub, b);
    await hub.handleMessage('a', JSON.stringify({ from: 'ca', op: { kind: 'presence-leave' } }));
    expect(b.sent).toEqual([]);
  });

  it('emits presence-leave on disconnect for a conn that sent presence; none otherwise', () => {
    const hub = new SyncHub();
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    const c = makeConn('c', 'R');
    admit(hub, a);
    admit(hub, b);
    admit(hub, c);
    void hub.handleMessage('a', presenceMsg('ca', { x: 1 }));
    b.sent.length = 0;
    hub.removeConnection('a');
    expect(b.sent).toHaveLength(1);
    expect(JSON.parse(b.sent[0] as string)).toEqual({ from: 'a', op: { kind: 'presence-leave' } });
    b.sent.length = 0;
    hub.removeConnection('c');
    expect(b.sent).toEqual([]);
  });

  it('relays presence and leave across instances via a shared fanout', async () => {
    const bus = new InMemoryHubFanout();
    const hubA = new SyncHub({ instanceId: 'A', fanout: bus });
    const hubB = new SyncHub({ instanceId: 'B', fanout: bus });
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    admit(hubA, a);
    admit(hubB, b);
    await hubA.handleMessage('a', presenceMsg('ca', { x: 9 }));
    expect(b.sent).toHaveLength(1);
    expect(JSON.parse(b.sent[0] as string)).toEqual({
      from: 'a',
      op: { kind: 'presence', data: { x: 9 } },
    });
    b.sent.length = 0;
    hubA.removeConnection('a');
    expect(b.sent).toHaveLength(1);
    expect(JSON.parse(b.sent[0] as string)).toEqual({ from: 'a', op: { kind: 'presence-leave' } });
  });
});

describe('layer-definition sync', () => {
  function layerDef(overrides: Partial<Layer> = {}): Layer {
    return {
      id: 'layer-x',
      name: 'Layer X',
      visible: true,
      locked: false,
      order: 100,
      opacity: 1,
      ...overrides,
    };
  }

  function layerUpsert(version: number, editor: string, overrides: Partial<Layer> = {}): SyncOp {
    return { kind: 'layer-upsert', layer: layerDef(overrides), version, editor };
  }

  function parsed(conn: FakeConn): { from: string; op: SyncOp }[] {
    return conn.sent.map((m) => JSON.parse(m) as { from: string; op: SyncOp });
  }

  it('stores a layer upsert and relays it to other room members only', async () => {
    const hub = new SyncHub();
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    const c = makeConn('C', 'R2');
    admit(hub, a);
    admit(hub, b);
    admit(hub, c);

    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));

    expect(parsed(b)).toEqual([{ from: 'A', op: layerUpsert(1, 'clientA') }]);
    expect(a.sent).toEqual([]);
    expect(c.sent).toEqual([]);

    // A later joiner's snapshot carries the stored record.
    const late = makeConn('L', 'R');
    admit(hub, late);
    await hub.handleMessage('L', envelope('clientL', { kind: 'request-snapshot' }));
    const reply = parsed(late)[0];
    expect(reply?.op).toEqual({
      kind: 'snapshot',
      to: 'clientL',
      elements: [],
      layers: [{ id: 'layer-x', version: 1, editor: 'clientA', definition: layerDef() }],
      layerStoreId: expect.any(String),
    });
    hub.close();
  });

  it('omits the snapshot layers field for rooms that never used layer sync', async () => {
    const hub = new SyncHub();
    const a = makeConn('A', 'R');
    admit(hub, a);
    await hub.handleMessage('A', envelope('clientA', { kind: 'request-snapshot' }));
    const reply = JSON.parse(a.sent[0] ?? '') as { op: Record<string, unknown> };
    expect('layers' in reply.op).toBe(false);
    hub.close();
  });

  it('stores removal tombstones and serves them to late joiners', async () => {
    const hub = new SyncHub();
    const a = makeConn('A', 'R');
    admit(hub, a);
    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));
    await hub.handleMessage(
      'A',
      envelope('clientA', { kind: 'layer-remove', id: 'layer-x', version: 2, editor: 'clientA' }),
    );

    const late = makeConn('L', 'R');
    admit(hub, late);
    await hub.handleMessage('L', envelope('clientL', { kind: 'request-snapshot' }));
    const reply = parsed(late)[0];
    expect(reply?.op).toEqual({
      kind: 'snapshot',
      to: 'clientL',
      elements: [],
      layers: [{ id: 'layer-x', version: 2, editor: 'clientA' }],
      layerStoreId: expect.any(String),
    });
    hub.close();
  });

  it('answers a stale edit with an authoritative correction to the sender only, without broadcast', async () => {
    const hub = new SyncHub();
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    await hub.handleMessage(
      'A',
      envelope('clientA', layerUpsert(3, 'clientA', { name: 'current' })),
    );
    b.sent.length = 0;

    await hub.handleMessage('B', envelope('clientB', layerUpsert(2, 'clientB', { name: 'stale' })));

    expect(a.sent).toEqual([]); // no broadcast of the stale edit
    expect(parsed(b)).toEqual([
      { from: 'hub', op: layerUpsert(3, 'clientA', { name: 'current' }) },
    ]);
    hub.close();
  });

  it('resolves an equal-version tie by editor regardless of arrival order', async () => {
    const hub = new SyncHub();
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    // Higher editor arrives first; the lower one is stale despite arriving second.
    await hub.handleMessage(
      'B',
      envelope('clientB', layerUpsert(2, 'clientB', { name: 'from B' })),
    );
    await hub.handleMessage(
      'A',
      envelope('clientA', layerUpsert(2, 'clientA', { name: 'from A' })),
    );

    const late = makeConn('L', 'R');
    admit(hub, late);
    await hub.handleMessage('L', envelope('clientL', { kind: 'request-snapshot' }));
    const reply = parsed(late)[0]?.op;
    if (reply?.kind !== 'snapshot') throw new Error('expected a snapshot reply');
    expect(reply.layers?.[0]?.definition?.name).toBe('from B');
    hub.close();
  });

  it('authorizeLayer denies an edit with a correction and no broadcast or storage', async () => {
    const denials: string[] = [];
    const hub = new SyncHub({
      authorizeLayer: ({ role, op }) => {
        if (role === 'dm') return true;
        denials.push(op.kind);
        return false;
      },
    });
    const dm: FakeConn = { ...makeConn('dm', 'R'), role: 'dm' };
    const player: FakeConn = { ...makeConn('pl', 'R'), role: 'player' };
    admit(hub, dm);
    admit(hub, player);

    await hub.handleMessage('dm', envelope('dmUser', layerUpsert(1, 'dmUser', { name: 'real' })));
    player.sent.length = 0;

    await hub.handleMessage('pl', envelope('plUser', layerUpsert(2, 'plUser', { name: 'hijack' })));
    expect(denials).toEqual(['layer-upsert']);
    expect(dm.sent).toEqual([]); // denied edit never broadcast
    // The sender is corrected back to the room's record.
    expect(parsed(player)).toEqual([
      { from: 'hub', op: layerUpsert(1, 'dmUser', { name: 'real' }) },
    ]);

    // Denied edit of an unknown layer corrects with a hub tombstone.
    await hub.handleMessage(
      'pl',
      envelope('plUser', {
        kind: 'layer-upsert',
        layer: layerDef({ id: 'layer-new', name: 'sneaky' }),
        version: 1,
        editor: 'plUser',
      }),
    );
    const second = parsed(player)[1];
    expect(second).toEqual({
      from: 'hub',
      op: { kind: 'layer-remove', id: 'layer-new', version: 1, editor: 'hub' },
    });
    hub.close();
  });

  it('drops a client layer op claiming the hub editor', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    // `editor: 'hub'` is the hub's own correction marker: clients apply it authoritatively,
    // bypassing the (version, editor) tie-break, so a client must never be able to claim it.
    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'hub')));

    expect(await backend.layerRecords('R')).toEqual([]);
    expect(b.sent).toEqual([]);
    expect(a.sent).toEqual([]);
    hub.close();
  });

  it('uses backend layer persistence when provided', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend });
    const a = makeConn('A', 'R');
    admit(hub, a);

    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));
    expect(await backend.layerRecords('R')).toEqual([
      { id: 'layer-x', version: 1, editor: 'clientA', definition: layerDef() },
    ]);
    hub.close();
  });

  it('falls back to hub memory for backends without layer persistence', async () => {
    const minimal: HubBackend = {
      snapshot: async () => ({ elements: [], tombstones: [] }),
      getRecord: async () => undefined,
      applyElement: async () => ({ ok: true }),
    };
    const hub = new SyncHub({ backend: minimal });
    const a = makeConn('A', 'R');
    admit(hub, a);

    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));
    const late = makeConn('L', 'R');
    admit(hub, late);
    await hub.handleMessage('L', envelope('clientL', { kind: 'request-snapshot' }));
    const reply = JSON.parse(late.sent[0] ?? '') as { op: { layers?: unknown[] } };
    expect(reply.op.layers).toEqual([
      { id: 'layer-x', version: 1, editor: 'clientA', definition: layerDef() },
    ]);
    hub.close();
  });

  it('an element clear does not touch stored layer records', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend });
    const a = makeConn('A', 'R');
    admit(hub, a);
    await hub.handleMessage('A', envelope('clientA', { kind: 'upsert', element: sampleEl() }));
    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));

    await hub.handleMessage('A', envelope('clientA', { kind: 'clear' }));
    expect((await backend.snapshot('R')).elements).toEqual([]);
    expect(await backend.layerRecords('R')).toHaveLength(1);
    hub.close();
  });

  it('fans layer ops out across hub instances and converges their ledgers', async () => {
    const fanout = new InMemoryHubFanout();
    const hub1 = new SyncHub({ fanout, instanceId: 'i1' });
    const hub2 = new SyncHub({ fanout, instanceId: 'i2' });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub1, a);
    admit(hub2, b);

    await hub1.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));
    expect(parsed(b)).toEqual([{ from: 'A', op: layerUpsert(1, 'clientA') }]);

    // applyFanoutLayerOp persists asynchronously off the queue; let it settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A late joiner on the OTHER instance still receives the record.
    const late = makeConn('L', 'R');
    admit(hub2, late);
    await hub2.handleMessage('L', envelope('clientL', { kind: 'request-snapshot' }));
    const reply = JSON.parse(late.sent[0] ?? '') as { op: { layers?: unknown[] } };
    expect(reply.op.layers).toEqual([
      { id: 'layer-x', version: 1, editor: 'clientA', definition: layerDef() },
    ]);
    hub1.close();
    hub2.close();
  });

  it('never carries element bytes on the layer path, even with canRead configured', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead: ({ role, audience }) => audience === undefined || role === 'dm',
    });
    const dm: FakeConn = { ...makeConn('dm', 'R'), role: 'dm' };
    const player: FakeConn = { ...makeConn('pl', 'R'), role: 'player' };
    admit(hub, dm);
    admit(hub, player);

    const secret: SyncElement = { ...sampleEl(), audience: 'dm' };
    await hub.handleMessage('dm', envelope('dmUser', { kind: 'upsert', element: secret }));
    await hub.handleMessage(
      'dm',
      envelope('dmUser', layerUpsert(1, 'dmUser', { name: 'Fog prep' })),
    );
    await hub.handleMessage('pl', envelope('plUser', { kind: 'request-snapshot' }));

    // The player received the layer op and a snapshot, none of which contain the secret element.
    expect(player.sent.length).toBeGreaterThan(0);
    for (const frame of player.sent) {
      expect(frame).not.toContain(secret.id);
    }
    const snapshotFrame = player.sent
      .map(
        (m) => JSON.parse(m) as { op: { kind: string; layers?: unknown[]; elements?: unknown[] } },
      )
      .find((e) => e.op.kind === 'snapshot');
    expect(snapshotFrame?.op.elements).toEqual([]);
    expect(snapshotFrame?.op.layers).toHaveLength(1);
    hub.close();
  });

  it('corrects a sender whose layer write lost to a newer stored record and relays nothing', async () => {
    const backend = new MemoryHubBackend();
    const apply = backend.applyLayerRecord.bind(backend);
    const newer = { id: 'layer-x', version: 3, editor: 'other', definition: layerDef() };
    backend.applyLayerRecord = async (room, record) => {
      await apply(room, newer);
      return apply(room, record);
    };
    const hub = new SyncHub({ backend });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    await hub.handleMessage('A', envelope('clientA', layerUpsert(2, 'clientA', { name: 'Late' })));

    expect(parsed(a)).toEqual([{ from: 'hub', op: layerUpsert(3, 'other') }]);
    expect(b.sent).toEqual([]);
    expect(await backend.getLayerRecord('R', 'layer-x')).toEqual(newer);
    hub.close();
  });

  it('relays without a correction when the backend resolves to a record with the same stamp', async () => {
    const backend = new MemoryHubBackend();
    const apply = backend.applyLayerRecord.bind(backend);
    backend.applyLayerRecord = async (room, record) => {
      await apply(room, record);
      return record;
    };
    const hub = new SyncHub({ backend });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));

    expect(parsed(b)).toEqual([{ from: 'A', op: layerUpsert(1, 'clientA') }]);
    expect(a.sent).toEqual([]);
    hub.close();
  });

  function plainLayerBackend(beforeWrite?: (record: LayerRecord) => Promise<void>): HubBackend {
    const layers = new Map<string, LayerRecord>();
    return {
      snapshot: async () => ({ elements: [], tombstones: [] }),
      getRecord: async () => undefined,
      applyElement: async () => ({ ok: true }),
      layerRecords: async () => [...layers.values()],
      getLayerRecord: async (_room, id) => layers.get(id),
      applyLayerRecord: async (_room, record): Promise<void> => {
        await beforeWrite?.(record);
        layers.set(record.id, record);
      },
    };
  }

  it('stores and relays through a backend whose applyLayerRecord resolves to nothing', async () => {
    const backend = plainLayerBackend();
    const hub = new SyncHub({ backend });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    await hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));

    expect(parsed(b)).toEqual([{ from: 'A', op: layerUpsert(1, 'clientA') }]);
    expect(a.sent).toEqual([]);
    expect(await backend.getLayerRecord?.('R', 'layer-x')).toEqual({
      id: 'layer-x',
      version: 1,
      editor: 'clientA',
      definition: layerDef(),
    });
    hub.close();
  });

  it('keeps a newer local layer op over a slower earlier fanout write on a plain backend', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const backend = plainLayerBackend(async (record) => {
      if (record.version === 1) await gate;
    });
    const fanout = new InMemoryHubFanout();
    const hub1 = new SyncHub({ fanout, instanceId: 'i1' });
    const hub2 = new SyncHub({ backend, fanout, instanceId: 'i2' });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub1, a);
    admit(hub2, b);

    await hub1.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA')));
    const local = hub2.handleMessage('B', envelope('clientB', layerUpsert(2, 'clientB')));
    // Let every unblocked step run before the fanout write finishes.
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await local;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(await backend.getLayerRecord?.('R', 'layer-x')).toMatchObject({
      version: 2,
      editor: 'clientB',
    });
    hub1.close();
    hub2.close();
  });

  it('a failed layer publish persists nothing and corrects the sender', async () => {
    const error = new Error('fanout unavailable');
    const fanout = {
      publish: vi.fn(() => Promise.reject(error)),
      subscribe: () => () => undefined,
    };
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend, fanout, instanceId: 'i1' });
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    await expect(
      hub.handleMessage('A', envelope('clientA', layerUpsert(1, 'clientA'))),
    ).rejects.toBe(error);

    // Publish-then-apply (S7): a rejected publication stores nothing, so the sender is
    // reverted to a hub tombstone exactly as a denied edit would be.
    expect(await backend.layerRecords('R')).toEqual([]);
    expect(parsed(a)).toEqual([
      { from: 'hub', op: { kind: 'layer-remove', id: 'layer-x', version: 1, editor: 'hub' } },
    ]);
    expect(b.sent).toEqual([]);
    hub.close();
  });

  it('rejects malformed layer ops at the envelope gate', async () => {
    const hub = new SyncHub();
    const a = makeConn('A', 'R');
    const b = makeConn('B', 'R');
    admit(hub, a);
    admit(hub, b);

    await hub.handleMessage(
      'A',
      JSON.stringify({
        from: 'clientA',
        op: { kind: 'layer-upsert', layer: { id: 'x' }, version: 1, editor: 'clientA' },
      }),
    );
    await hub.handleMessage(
      'A',
      JSON.stringify({
        from: 'clientA',
        op: { kind: 'layer-remove', id: 'layer-x', version: 0, editor: 'clientA' },
      }),
    );
    expect(b.sent).toEqual([]);
    hub.close();
  });
});

describe('layer store id', () => {
  function snapshotOps(conn: FakeConn): Record<string, unknown>[] {
    return conn.sent
      .map((m) => (JSON.parse(m) as { op: Record<string, unknown> }).op)
      .filter((op) => op['kind'] === 'snapshot');
  }

  function elementsOnly(memory: MemoryHubBackend): HubBackend {
    return {
      snapshot: (room) => memory.snapshot(room),
      getRecord: (room, id) => memory.getRecord(room, id),
      applyElement: (room, write, expected) => memory.applyElement(room, write, expected),
    };
  }

  it('sends the backend id with a requested snapshot and a clear correction', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend, authorize: ({ op }) => op.kind !== 'clear' });
    const a = admit(hub, makeConn('A', 'R'));

    await hub.handleMessage('A', envelope('clientA', { kind: 'request-snapshot' }));
    await hub.handleMessage('A', envelope('clientA', { kind: 'clear' }));

    const id = await backend.layerStoreId('R');
    expect(snapshotOps(a).map((op) => op['layerStoreId'])).toEqual([id, id]);
    hub.close();
  });

  it('reads the id after the layer records', async () => {
    const memory = new MemoryHubBackend();
    let losses = 0;
    const backend: HubBackend = {
      ...elementsOnly(memory),
      layerRecords: async (room) => {
        losses++;
        return memory.layerRecords(room);
      },
      getLayerRecord: (room, id) => memory.getLayerRecord(room, id),
      applyLayerRecord: (room, record) => memory.applyLayerRecord(room, record),
      layerStoreId: async () => `store-${losses}`,
    };
    const hub = new SyncHub({ backend });
    const a = admit(hub, makeConn('A', 'R'));

    await hub.handleMessage('A', envelope('clientA', { kind: 'request-snapshot' }));

    expect(snapshotOps(a).map((op) => op['layerStoreId'])).toEqual(['store-1']);
    hub.close();
  });

  it('omits the id for a layer-capable backend without layerStoreId', async () => {
    const memory = new MemoryHubBackend();
    const hub = new SyncHub({
      backend: {
        ...elementsOnly(memory),
        layerRecords: (room) => memory.layerRecords(room),
        getLayerRecord: (room, id) => memory.getLayerRecord(room, id),
        applyLayerRecord: (room, record) => memory.applyLayerRecord(room, record),
      },
    });
    const a = admit(hub, makeConn('A', 'R'));

    await hub.handleMessage('A', envelope('clientA', { kind: 'request-snapshot' }));

    expect(snapshotOps(a).map((op) => 'layerStoreId' in op)).toEqual([false]);
    hub.close();
  });

  it('sends the id of its own layer store for a backend without layer methods, new after idle eviction', async () => {
    vi.useFakeTimers();
    try {
      const hub = new SyncHub({
        backend: elementsOnly(new MemoryHubBackend()),
        roomIdleTimeoutMs: 1000,
      });
      const a = admit(hub, makeConn('A', 'R'));
      await hub.handleMessage('A', envelope('clientA', { kind: 'request-snapshot' }));
      hub.removeConnection('A');
      await vi.advanceTimersByTimeAsync(1000);
      const b = admit(hub, makeConn('B', 'R'));
      await hub.handleMessage('B', envelope('clientB', { kind: 'request-snapshot' }));

      const [before] = snapshotOps(a).map((op) => op['layerStoreId']);
      const [after] = snapshotOps(b).map((op) => op['layerStoreId']);
      expect(before).toEqual(expect.any(String));
      expect(after).toEqual(expect.any(String));
      expect(after).not.toBe(before);
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('fanout sync limits', () => {
  it('drops a fanout upsert whose element id exceeds SYNC_LIMITS', async () => {
    const bus = new InMemoryHubFanout();
    const hub = new SyncHub({ instanceId: 'B', fanout: bus });
    const b = makeConn('b', 'R');
    admit(hub, b);
    const publish = (id: string) =>
      bus.publish(
        JSON.stringify({
          o: 'A',
          room: 'R',
          from: 'a',
          op: { kind: 'upsert', element: { ...sampleEl(), id } },
        }),
      );

    publish('x'.repeat(257));
    publish('x'.repeat(256));

    expect(b.sent.map((m) => JSON.parse(m).op.element.id)).toEqual(['x'.repeat(256)]);
    hub.close();
  });
});

describe('idle-room eviction', () => {
  const upsertMsg = (id: string): string =>
    envelope('client', { kind: 'upsert', element: { ...sampleEl(), id } });
  const layerMsg = envelope('client', {
    kind: 'layer-upsert',
    layer: { id: 'L1', name: 'L', visible: true, locked: false, order: 1, opacity: 1 },
    version: 1,
    editor: 'client',
  });

  async function snapshotFor(hub: SyncHub, id: string): Promise<Record<string, unknown>> {
    const conn = makeConn(id, 'R');
    admit(hub, conn);
    await hub.handleMessage(id, envelope(id, { kind: 'request-snapshot' }));
    hub.removeConnection(id);
    return JSON.parse(conn.sent[0] ?? '').op;
  }

  async function seeded(options: ConstructorParameters<typeof SyncHub>[0]): Promise<SyncHub> {
    const hub = new SyncHub(options);
    admit(hub, makeConn('A', 'R'));
    await hub.handleMessage('A', upsertMsg('e1'));
    await hub.handleMessage('A', layerMsg);
    hub.removeConnection('A');
    return hub;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  it('evicts an idle room after roomIdleTimeoutMs', async () => {
    const backend = new MemoryHubBackend();
    const hub = await seeded({ backend, roomIdleTimeoutMs: 1000 });

    await vi.advanceTimersByTimeAsync(999);
    expect((await backend.snapshot('R')).elements.map((el) => el.id)).toEqual(['e1']);

    await vi.advanceTimersByTimeAsync(1);
    const snapshot = await snapshotFor(hub, 'late');
    expect(snapshot['elements']).toEqual([]);
    expect(snapshot['layers']).toBeUndefined();
    hub.close();
  });

  it('evicts hub-held layer memory when the backend keeps no layer records', async () => {
    const memory = new MemoryHubBackend();
    const hub = await seeded({
      backend: {
        snapshot: (room) => memory.snapshot(room),
        getRecord: (room, id) => memory.getRecord(room, id),
        applyElement: (room, write, expected) => memory.applyElement(room, write, expected),
      },
      roomIdleTimeoutMs: 1000,
    });
    expect((await snapshotFor(hub, 'early'))['layers']).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect((await snapshotFor(hub, 'late'))['layers']).toBeUndefined();
    hub.close();
  });

  it('a reconnect before the timeout cancels eviction', async () => {
    const backend = new MemoryHubBackend();
    const hub = await seeded({ backend, roomIdleTimeoutMs: 1000 });

    await vi.advanceTimersByTimeAsync(500);
    admit(hub, makeConn('A2', 'R'));
    await vi.advanceTimersByTimeAsync(5000);

    expect((await backend.snapshot('R')).elements.map((el) => el.id)).toEqual(['e1']);
    hub.close();
  });

  it('no option, no eviction', async () => {
    const backend = new MemoryHubBackend();
    const hub = await seeded({ backend });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);

    expect((await backend.snapshot('R')).elements.map((el) => el.id)).toEqual(['e1']);
    expect((await snapshotFor(hub, 'late'))['layers']).toHaveLength(1);
    hub.close();
  });

  it('evicts server-plugin memory', async () => {
    const evictRoom = vi.fn();
    const hub = await seeded({ plugins: [{ name: 'probe', evictRoom }], roomIdleTimeoutMs: 1000 });

    await vi.advanceTimersByTimeAsync(999);
    expect(evictRoom).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(evictRoom.mock.calls).toEqual([['R']]);
    hub.close();
  });

  it('a throwing evictor does not skip the others', async () => {
    const backend = new MemoryHubBackend();
    const backendEvict = vi.spyOn(backend, 'evictRoom');
    const second = vi.fn();
    const hub = await seeded({
      backend,
      plugins: [
        {
          name: 'broken',
          evictRoom: () => {
            throw new Error('evict failed');
          },
        },
        { name: 'probe', evictRoom: second },
      ],
      roomIdleTimeoutMs: 1000,
    });

    await vi.advanceTimersByTimeAsync(1000);

    expect(second.mock.calls).toEqual([['R']]);
    expect(backendEvict.mock.calls).toEqual([['R']]);
    hub.close();
  });

  it.each([
    ['layer', 'layers', JSON.parse(layerMsg).op],
    [
      'fog',
      'extensions',
      {
        kind: 'fog-meta',
        record: {
          version: 1,
          editor: 'a',
          definition: {
            version: 1,
            generation: 'gen-1',
            bounds: { x: 0, y: 0, w: 256, h: 128 },
            cellSize: 1,
            tileCells: 128,
            base: 'covered',
          },
        },
      },
    ],
  ])('%s fanout into a room with no local connection schedules eviction', async (_, field, op) => {
    const bus = new InMemoryHubFanout();
    const memory = new MemoryHubBackend();
    const hub = new SyncHub({
      instanceId: 'B',
      fanout: bus,
      backend: {
        snapshot: (room) => memory.snapshot(room),
        getRecord: (room, id) => memory.getRecord(room, id),
        applyElement: (room, write, expected) => memory.applyElement(room, write, expected),
      },
      plugins: [createFogServerPlugin({ allowAnyWriter: true })],
      roomIdleTimeoutMs: 1000,
    });
    bus.publish(JSON.stringify({ o: 'A', room: 'R', from: 'a', op }));

    await vi.advanceTimersByTimeAsync(1000);

    expect((await snapshotFor(hub, 'late'))[field]).toBeUndefined();
    hub.close();
  });

  it('skips a queued eviction when a connection joined while it waited', async () => {
    let release: (() => void) | undefined;
    const evictRoom = vi.fn();
    const hub = new SyncHub({
      roomIdleTimeoutMs: 1000,
      plugins: [
        {
          name: 'blocker',
          evictRoom,
          async process(op, context, next) {
            await new Promise<void>((resolve) => (release = resolve));
            return next(op, context);
          },
        },
      ],
    });
    admit(hub, makeConn('A', 'R'));
    const pending = hub.handleMessage('A', upsertMsg('e1'));
    hub.removeConnection('A');
    await vi.advanceTimersByTimeAsync(999);
    hub.addConnection(makeConn('B', 'R'));
    await vi.advanceTimersByTimeAsync(1);

    release?.();
    await pending;
    await vi.advanceTimersByTimeAsync(0);

    expect(evictRoom).not.toHaveBeenCalled();
    hub.close();
  });

  it('authority rooms are never scheduled', async () => {
    const backend = new MemoryHubBackend();
    const evictRoom = vi.spyOn(backend, 'evictRoom');
    const definition: AuthorityRoomDefinition = {
      id: 'definition',
      extensions: [],
      project: (_context, state) => state,
      canReadOwnerId: () => false,
    };
    const driver = {
      claimPublications: async () => [],
      markPublished: async () => undefined,
    } as unknown as AuthorityDriver;
    const hub = new SyncHub({
      backend,
      roomIdleTimeoutMs: 1000,
      authority: {
        driver,
        resolveRoom: () => definition,
        resolveIdentity: () => ({ actorId: 'a', ownershipId: 'o' }),
      },
    });
    const connection: Connection = {
      id: 'guarded',
      room: 'table',
      signal: new AbortController().signal,
      send: vi.fn(),
      close: vi.fn(),
    };
    registerAuthorityConnection(connection, {
      sendTracked: () => ({ completion: Promise.resolve(), settled: Promise.resolve() }),
    });
    hub.addConnection(connection);
    hub.removeConnection(connection.id);

    await vi.advanceTimersByTimeAsync(5000);

    expect(connection.close).not.toHaveBeenCalled();
    expect(evictRoom).not.toHaveBeenCalled();
    hub.close();
  });

  it('close() cancels pending evictions', async () => {
    const backend = new MemoryHubBackend();
    const evictRoom = vi.spyOn(backend, 'evictRoom');
    const hub = await seeded({ backend, roomIdleTimeoutMs: 1000 });

    hub.close();
    await vi.advanceTimersByTimeAsync(5000);

    expect(evictRoom).not.toHaveBeenCalled();
  });

  it('close() then a disconnect does not schedule eviction', async () => {
    const backend = new MemoryHubBackend();
    const evictRoom = vi.spyOn(backend, 'evictRoom');
    const hub = new SyncHub({ backend, roomIdleTimeoutMs: 1000 });
    hub.addConnection(makeConn('A', 'R'));

    hub.close();
    hub.removeConnection('A');
    await vi.advanceTimersByTimeAsync(5000);

    expect(evictRoom).not.toHaveBeenCalled();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    'rejects roomIdleTimeoutMs %s',
    (roomIdleTimeoutMs) => {
      expect(() => new SyncHub({ roomIdleTimeoutMs })).toThrow(RangeError);
    },
  );

  it('accepts roomIdleTimeoutMs 2_147_483_647', () => {
    expect(() => new SyncHub({ roomIdleTimeoutMs: 2_147_483_647 }).close()).not.toThrow();
  });
});

describe('legacy hierarchy admission', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('admits a heterogeneous extension inventory and replies with the hub capabilities', async () => {
    const hub = new SyncHub();
    const peer = makeConn('peer', 'R');
    hub.addConnection(peer);

    await hub.handleMessage(
      peer.id,
      envelope(peer.id, {
        kind: 'capabilities',
        capabilities: createCurrentCapabilities(['remote:only']),
      }),
    );

    expect(peer.sent.map((message) => JSON.parse(message))).toEqual([
      {
        from: 'hub',
        op: {
          kind: 'capabilities',
          capabilities: {
            ...createCurrentCapabilities([]),
            opBatching: 1,
            tombstoneRetentionMs: 604_800_000,
          },
        },
      },
    ]);
  });

  it('drops every pending application path before it can cause an effect', async () => {
    const backend = new MemoryHubBackend();
    const handled = vi.fn();
    const extension = createExtensionKind<{ value: number }>({
      extensionKind: 'test:pending',
      codec: {
        validate: (payload): payload is { value: number } =>
          typeof payload === 'object' && payload !== null,
      },
    });
    const plugin = {
      name: 'extension',
      registerExtensionKinds(registry: ServerExtensionRegistry) {
        registry.register(extension, async (op) => {
          handled(op.payload);
          return { accepted: op, corrections: [] };
        });
      },
    };
    const hub = new SyncHub({ backend, plugins: [plugin] });
    const pending = makeConn('pending', 'R');
    const peer = admit(hub, makeConn('peer', 'R'));
    hub.addConnection(pending);
    peer.sent.length = 0;

    await hub.handleMessage(
      pending.id,
      envelope(pending.id, { kind: 'upsert', element: sampleEl() }),
    );
    await hub.handleMessage(
      pending.id,
      envelope(pending.id, {
        kind: 'batch',
        ops: [{ kind: 'upsert', element: { ...sampleEl(), id: 'batched' } }],
      }),
    );
    await hub.handleMessage(pending.id, envelope(pending.id, { kind: 'request-snapshot' }));
    await hub.handleMessage(pending.id, envelope(pending.id, { kind: 'presence', data: { x: 1 } }));
    await hub.handleMessage(
      pending.id,
      envelope(pending.id, {
        kind: 'extension',
        extensionKind: 'test:pending',
        payload: { value: 1 },
      }),
    );

    expect(await storedElement(backend, 'R', sampleEl().id)).toBeUndefined();
    expect(handled).not.toHaveBeenCalled();
    expect(peer.sent).toEqual([]);
    expect(pending.sent).toEqual([]);
  });

  it('withholds ordinary room traffic from a clean pending recipient until it requests a snapshot', async () => {
    const extension = createExtensionKind<{ value: number }>({
      extensionKind: 'test:outbound',
      codec: {
        validate: (payload): payload is { value: number } =>
          typeof payload === 'object' && payload !== null,
      },
    });
    const fanout = new InMemoryHubFanout();
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead: ({ audience }) => audience !== 'private',
      fanout,
      plugins: [
        {
          name: 'outbound',
          registerExtensionKinds(registry) {
            registry.register(extension, async (op) => ({ accepted: op, corrections: [] }));
          },
        },
      ],
    });
    const sender = admit(
      hub,
      makeConn('sender', 'R'),
      createCurrentCapabilities(['test:outbound']),
    );
    const control = admit(
      hub,
      makeConn('control', 'R'),
      createCurrentCapabilities(['test:outbound']),
    );
    const pending = makeConn('pending', 'R');
    hub.addConnection(pending);

    await hub.handleMessage(
      sender.id,
      envelope(sender.id, { kind: 'upsert', element: { ...sampleEl(), id: 'current' } }),
    );
    await hub.handleMessage(
      sender.id,
      envelope(sender.id, {
        kind: 'upsert',
        element: { ...sampleEl(), id: 'current', audience: 'private', version: 2 },
      }),
    );
    await hub.handleMessage(
      sender.id,
      envelope(sender.id, {
        kind: 'upsert',
        element: { ...sampleEl(), id: 'current', version: 3 },
      }),
    );
    await hub.handleMessage(
      sender.id,
      envelope(sender.id, {
        kind: 'extension',
        extensionKind: 'test:outbound',
        payload: { value: 1 },
      }),
    );
    await hub.handleMessage(
      sender.id,
      envelope(sender.id, { kind: 'presence', data: { kind: 'peer' } }),
    );
    hub.broadcastPresence('R', { source: 'server' });
    await fanout.publish(
      JSON.stringify({
        o: 'remote',
        room: 'R',
        from: 'remote',
        op: { kind: 'presence', data: { kind: 'remote' } },
      }),
    );

    const controlOps = control.sent.map((message) => (JSON.parse(message) as { op: SyncOp }).op);
    expect(controlOps.some((op) => op.kind === 'upsert' && op.element.id === 'current')).toBe(true);
    expect(controlOps.some((op) => op.kind === 'remove' && op.id === 'current')).toBe(true);
    expect(controlOps.some((op) => op.kind === 'extension')).toBe(true);
    expect(controlOps.filter((op) => op.kind === 'presence').map((op) => op.data)).toEqual(
      expect.arrayContaining([{ kind: 'peer' }, { source: 'server' }, { kind: 'remote' }]),
    );
    expect(pending.sent).toEqual([]);

    await hub.handleMessage(
      pending.id,
      envelope(pending.id, { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );
    pending.sent.length = 0;
    await hub.handleMessage(pending.id, envelope(pending.id, { kind: 'request-snapshot' }));
    expect(
      (JSON.parse(pending.sent[0] ?? '') as { op: { elements: SyncElement[] } }).op.elements,
    ).toEqual([{ ...sampleEl(), id: 'current', version: 3 }]);
  });

  it.each([
    ['protocol 1', { ...createCurrentCapabilities([]), protocolVersion: 1 }],
    ['protocol 2', { ...createCurrentCapabilities([]), protocolVersion: 2 }],
    ['protocol 4', { ...createCurrentCapabilities([]), protocolVersion: 4 }],
    ['missing hierarchy', { protocolVersion: 3, extensionKinds: [], elementEnvelope: true }],
  ] satisfies [string, SyncCapabilities][])(
    'refuses %s before closing 4406',
    async (_name, capabilities) => {
      const hub = new SyncHub();
      const events: unknown[] = [];
      hub.addConnection({
        id: 'peer',
        room: 'R',
        send: (message) => events.push(JSON.parse(message)),
        close: (code) => events.push(code),
      });

      await hub.handleMessage('peer', envelope('peer', { kind: 'capabilities', capabilities }));

      expect(events).toEqual([
        {
          from: 'hub',
          op: {
            kind: 'unsupported',
            protocolVersion: LEGACY_SYNC_PROTOCOL_VERSION,
            minProtocolVersion: LEGACY_SYNC_PROTOCOL_VERSION,
            reason: `protocol version ${LEGACY_SYNC_PROTOCOL_VERSION} with element hierarchy support required`,
          },
        },
        4406,
      ]);
    },
  );

  it('treats reordered identical capabilities as inert and refuses changed capabilities', async () => {
    const hub = new SyncHub();
    const peer = makeConn('peer', 'R');
    const close = vi.fn();
    peer.close = close;
    hub.addConnection(peer);
    const capabilities = createCurrentCapabilities(['one']);
    const reordered: SyncCapabilities = {
      elementHierarchy: 1,
      elementEnvelope: true,
      extensionKinds: ['one'],
      protocolVersion: 3,
    };

    await hub.handleMessage(peer.id, envelope(peer.id, { kind: 'capabilities', capabilities }));
    await hub.handleMessage(
      peer.id,
      envelope(peer.id, { kind: 'capabilities', capabilities: reordered }),
    );
    expect(peer.sent).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();

    await hub.handleMessage(
      peer.id,
      envelope(peer.id, {
        kind: 'capabilities',
        capabilities: createCurrentCapabilities(['changed']),
      }),
    );
    expect(peer.sent.map((message) => (JSON.parse(message) as { op: SyncOp }).op.kind)).toEqual([
      'capabilities',
      'unsupported',
    ]);
    expect(close).toHaveBeenCalledWith(4406);
  });

  it('refuses an unreplaced pending peer exactly at five seconds', async () => {
    vi.useFakeTimers();
    const hub = new SyncHub();
    const events: unknown[] = [];
    hub.addConnection({
      id: 'peer',
      room: 'R',
      send: (message) => events.push(JSON.parse(message)),
      close: (code) => events.push(code),
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual([
      {
        from: 'hub',
        op: {
          kind: 'unsupported',
          protocolVersion: LEGACY_SYNC_PROTOCOL_VERSION,
          minProtocolVersion: LEGACY_SYNC_PROTOCOL_VERSION,
          reason: `protocol version ${LEGACY_SYNC_PROTOCOL_VERSION} with element hierarchy support required`,
        },
      },
      4406,
    ]);
  });

  it('clears pending admission timers on disconnect and hub close', async () => {
    vi.useFakeTimers();
    const disconnected = { ...makeConn('disconnected', 'R'), close: vi.fn() };
    const hub = new SyncHub();
    hub.addConnection(disconnected);
    hub.removeConnection(disconnected.id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(disconnected.close).not.toHaveBeenCalled();

    const closed = { ...makeConn('closed', 'R'), close: vi.fn() };
    const closingHub = new SyncHub();
    closingHub.addConnection(closed);
    closingHub.close();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(closed.close).not.toHaveBeenCalled();
  });

  it('does not let stale timer or queued work affect a same-id replacement', async () => {
    vi.useFakeTimers();
    const hub = new SyncHub();
    const old = { ...makeConn('peer', 'R'), close: vi.fn() };
    hub.addConnection(old);
    let release: () => void = () => undefined;
    const queued = hub.handleMessage(old.id, envelope(old.id, { kind: 'request-snapshot' }), {
      deadlineAt: Date.now() + 10_000,
      signal: new AbortController().signal,
      beforeProcess: () => new Promise<boolean>((resolve) => (release = () => resolve(true))),
    });

    const replacement = { ...makeConn('peer', 'R'), close: vi.fn() };
    hub.addConnection(replacement);
    release();
    await queued;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(old.close).not.toHaveBeenCalled();
    expect(replacement.close).toHaveBeenCalledWith(4406);

    const reconnect = { ...makeConn('peer', 'R'), close: vi.fn() };
    hub.addConnection(reconnect);

    await hub.handleMessage(
      reconnect.id,
      envelope(reconnect.id, {
        kind: 'capabilities',
        capabilities: createCurrentCapabilities([]),
      }),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reconnect.close).not.toHaveBeenCalled();
  });

  it('does not let a policy-denied first frame poison a later admitted capability', async () => {
    const hub = new SyncHub();
    const peer = makeConn('peer', 'R');
    hub.addConnection(peer);
    const denied = new AbortController();
    await hub.handleMessage(peer.id, envelope(peer.id, { kind: 'request-snapshot' }), {
      deadlineAt: Date.now() + 1_000,
      signal: denied.signal,
      beforeProcess: () => false,
    });

    await hub.handleMessage(
      peer.id,
      envelope(peer.id, { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
      {
        deadlineAt: Date.now() + 1_000,
        signal: denied.signal,
        beforeProcess: () => true,
      },
    );
    expect((JSON.parse(peer.sent[0] ?? '') as { op: SyncOp }).op.kind).toBe('capabilities');
  });

  it('drops a pre-capability operation through the policy path and still admits the later capabilities', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend });
    const peer = { ...makeConn('peer', 'R'), close: vi.fn() };
    hub.addConnection(peer);
    const signal = new AbortController().signal;
    const allowed = () => ({ deadlineAt: Date.now() + 1_000, signal, beforeProcess: () => true });
    const element = sampleEl();

    await hub.handleMessage(peer.id, envelope(peer.id, { kind: 'upsert', element }), allowed());
    await hub.handleMessage(peer.id, envelope(peer.id, { kind: 'request-snapshot' }), allowed());
    await hub.handleMessage(
      peer.id,
      envelope(peer.id, { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
      allowed(),
    );

    expect(peer.close).not.toHaveBeenCalled();
    expect(await storedElement(backend, 'R', element.id)).toBeUndefined();
    expect(
      peer.sent.map((message) => JSON.parse(message) as { op: SyncOp }).map(({ op }) => op.kind),
    ).toEqual(['capabilities']);

    const admitted = sampleEl();
    await hub.handleMessage(
      peer.id,
      envelope(peer.id, { kind: 'upsert', element: admitted }),
      allowed(),
    );
    expect(await storedElement(backend, 'R', admitted.id)).toBeDefined();
  });
});

describe('versioned legacy wire after capability admission', () => {
  const v1Shape = {
    id: 'v1',
    type: 'shape',
    position: { x: 0, y: 0 },
    zIndex: 0,
    locked: false,
    layerId: '',
    shape: 'rectangle',
    size: { w: 1, h: 1 },
    strokeColor: '#000000',
    strokeWidth: 1,
    fillColor: 'none',
  };
  let hub: SyncHub;
  let backend: MemoryHubBackend;
  let A: FakeConn;
  let close: Mock<NonNullable<Connection['close']>>;
  let B: FakeConn;

  beforeEach(() => {
    backend = new MemoryHubBackend();
    hub = new SyncHub({ backend });
    close = vi.fn();
    A = { ...makeConn('A', 'R'), close };
    B = makeConn('B', 'R');
    admit(hub, A);
    admit(hub, B);
  });

  it('refuses protocol 1 capabilities with 4406 and ignores the connection afterwards', async () => {
    const capabilities = { ...createCurrentCapabilities([]), protocolVersion: 1 };
    await hub.handleMessage('A', envelope('A', { kind: 'capabilities', capabilities }));
    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: sampleEl() }));

    expect(close).toHaveBeenCalledWith(4406);
    expect(A.sent.map((m) => (JSON.parse(m) as { op: SyncOp }).op.kind)).toEqual(['unsupported']);
    expect(B.sent).toEqual([]);
  });

  it('applies and relays a versioned upsert after capability admission', async () => {
    const el = sampleEl();
    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: el }));

    expect(JSON.parse(B.sent[0] ?? '')).toEqual({ from: 'A', op: { kind: 'upsert', element: el } });
    expect(await storedElement(backend, 'R', el.id)).toEqual(el);
  });

  it('drops a v1-shaped upsert sent after capability admission without closing', async () => {
    await hub.handleMessage(
      'A',
      JSON.stringify({ from: 'A', op: { kind: 'upsert', element: v1Shape } }),
    );

    expect(B.sent).toEqual([]);
    expect(close).not.toHaveBeenCalled();
    expect(await backend.getRecord('R', 'v1')).toBeUndefined();
  });

  it('drops an unversioned remove', async () => {
    const el = sampleEl();
    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: el }));
    B.sent.length = 0;
    await hub.handleMessage('A', envelope('A', { kind: 'remove', id: el.id }));

    expect(B.sent).toEqual([]);
    expect(await storedElement(backend, 'R', el.id)).toEqual(el);
  });

  it.each([
    ['upsert', { kind: 'upsert', element: { ...sampleEl(), id: 'e1', editor: 'hub' } }],
    ['remove', v2Remove('e1', 2, 'hub')],
  ] as const)('drops a client %s claiming editor hub', async (_kind, op) => {
    await hub.handleMessage(
      'B',
      envelope('B', { kind: 'upsert', element: { ...sampleEl(), id: 'e1' } }),
    );
    A.sent.length = 0;
    await hub.handleMessage('B', envelope('B', op));

    expect(A.sent).toEqual([]);
    expect((await storedElement(backend, 'R', 'e1'))?.editor).toBeUndefined();
  });

  it('relays a client envelope claiming from hub under the connection id', async () => {
    const el = sampleEl();
    await hub.handleMessage('A', envelope('hub', { kind: 'upsert', element: el }));

    expect(JSON.parse(B.sent[0] ?? '')).toEqual({ from: 'A', op: { kind: 'upsert', element: el } });
  });

  it('corrects a denied upsert of a tombstoned id with the tombstone version', async () => {
    const hub = new SyncHub({ authorize: () => false, backend });
    const p = makeConn('p', 'R');
    admit(hub, p);
    const el = { ...sampleEl(), id: 'gone' };
    await backend.applyElement('R', { kind: 'upsert', element: el }, null);
    const tombstone = { id: 'gone', version: 4, editor: 'dm', removedAt: Date.now() };
    await backend.applyElement('R', { kind: 'remove', tombstone }, { version: 1 });

    await hub.handleMessage('p', envelope('p', { kind: 'upsert', element: { ...el, version: 9 } }));

    expect(JSON.parse(p.sent[0] ?? '')).toEqual({
      from: 'hub',
      op: { kind: 'remove', id: 'gone', version: 4, editor: 'hub' },
    });
  });
});

describe('authority connections and the legacy admission gate', () => {
  it('admits an authority peer advertising capability revision 2 without a 4406', async () => {
    const definition: AuthorityRoomDefinition = {
      id: 'definition',
      extensions: [],
      project: (_context, state) => state,
      canReadOwnerId: () => false,
    };
    const head = vi.fn(async () => ({ generation: 'g', revision: 'r' }));
    const driver = {
      head,
      claimPublications: async () => [],
      markPublished: async () => undefined,
    } as unknown as AuthorityDriver;
    const hub = new SyncHub({
      authority: {
        driver,
        resolveRoom: () => definition,
        resolveIdentity: () => ({ actorId: 'a', ownershipId: 'o' }),
      },
    });
    const close = vi.fn();
    const connection: Connection = {
      id: 'authority',
      room: 'table',
      signal: new AbortController().signal,
      send: vi.fn(),
      close,
    };
    registerAuthorityConnection(connection, {
      sendTracked: () => ({ completion: Promise.resolve(), settled: Promise.resolve() }),
    });
    hub.addConnection(connection);
    try {
      await hub.handleMessage(
        connection.id,
        envelope(connection.id, {
          kind: 'capabilities',
          capabilities: createAuthorityCapabilities([]),
        }),
      );
      expect(head).toHaveBeenCalled();
      expect(close).not.toHaveBeenCalledWith(4406);
    } finally {
      hub.close();
    }
  });
});

describe('versioned element pipeline (D5)', () => {
  const canRead = ({ role, audience }: { role?: string; audience: string | undefined }): boolean =>
    audience !== 'gm' || role === 'gm';
  const gmOrOwner: Authorize = ({ role, op, currentElement, userId }) => {
    if (role === 'gm') return true;
    if (op.kind === 'clear') return false;
    return !currentElement || currentElement.ownerId === userId;
  };
  const user = (id: string, role: string): FakeConn => ({ ...makeConn(id, 'R'), userId: id, role });
  const frames = (conn: FakeConn): { from: string; op: SyncOp }[] =>
    conn.sent.map((message) => JSON.parse(message));
  const el = (
    id: string,
    version = 1,
    extra: { audience?: string; position?: { x: number; y: number } } = {},
  ): SyncElement => ({
    ...sampleEl(),
    id,
    version,
    ...extra,
  });
  const upsert = (element: SyncElement): string => envelope('client', { kind: 'upsert', element });

  let backend: MemoryHubBackend;
  let hub: SyncHub;
  let gm: FakeConn;
  let p1: FakeConn;
  let p2: FakeConn;

  beforeEach(() => {
    backend = new MemoryHubBackend();
    hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      backend,
      authorize: gmOrOwner,
      canRead,
    });
    gm = user('gm', 'gm');
    p1 = user('p1', 'player');
    p2 = user('p2', 'player');
    admit(hub, gm);
    admit(hub, p1);
    admit(hub, p2);
  });

  const reset = (): void => {
    for (const conn of [gm, p1, p2]) conn.sent.length = 0;
  };

  it('answers a stale upsert with a correction to the sender only and relays nothing', async () => {
    await hub.handleMessage('p1', upsert(el('e', 3)));
    reset();

    await hub.handleMessage('p1', upsert(el('e', 3, { position: { x: 9, y: 9 } })));

    expect(frames(p1)).toEqual([
      { from: 'hub', op: { kind: 'upsert', element: publicView(el('e', 3)) } },
    ]);
    expect(gm.sent).toEqual([]);
    expect(p2.sent).toEqual([]);
    expect((await storedElement(backend, 'R', 'e'))?.position).toEqual({ x: 1, y: 2 });
  });

  it.each([
    ['above current + 1_000_000', 2, 1_000_003],
    ['above 1_000_000 with no record', undefined, 1_000_001],
  ])('corrects a version jump %s', async (_name, existing, version) => {
    if (existing !== undefined) await hub.handleMessage('p1', upsert(el('e', existing)));
    reset();

    await hub.handleMessage('p1', upsert(el('e', version)));

    expect(frames(p1)).toEqual([
      {
        from: 'hub',
        op:
          existing === undefined
            ? { kind: 'remove', id: 'e', version, editor: 'hub' }
            : { kind: 'upsert', element: publicView(el('e', existing)) },
      },
    ]);
    expect(gm.sent).toEqual([]);
  });

  it('an equal-version write that lost a race to another instance is corrected, not stored', async () => {
    await backend.applyElement(
      'R',
      { kind: 'upsert', element: { ...el('e', 5), editor: 'a' } },
      null,
    );
    const winner = { ...el('e', 5), editor: 'z' };
    const read = backend.getRecord.bind(backend);
    backend.getRecord = async (room, id) => {
      const record = await read(room, id);
      backend.getRecord = read;
      await backend.applyElement(
        room,
        { kind: 'upsert', element: winner },
        { version: 5, editor: 'a' },
      );
      return record;
    };

    await hub.handleMessage('gm', upsert({ ...el('e', 5), editor: 'm' }));

    expect(await storedElement(backend, 'R', 'e')).toEqual(winner);
    expect(frames(gm)).toEqual([{ from: 'hub', op: { kind: 'upsert', element: winner } }]);
    expect(p1.sent).toEqual([]);
  });

  it('accepts a version exactly 1_000_000 above the current one', async () => {
    await hub.handleMessage('p1', upsert(el('e', 2)));
    reset();

    await hub.handleMessage('p1', upsert(el('e', 1_000_002)));

    expect(p1.sent).toEqual([]);
    expect((await storedElement(backend, 'R', 'e'))?.version).toBe(1_000_002);
  });

  it('does not relay or store a remove of an unknown id', async () => {
    await hub.handleMessage('gm', envelope('client', v2Remove('ghost')));

    expect(frames(gm)).toEqual([]);
    expect(p1.sent).toEqual([]);
    expect(await backend.getRecord('R', 'ghost')).toBeUndefined();
  });

  it('stores a remove as a tombstone carrying owner, audience and remover', async () => {
    await hub.handleMessage('p1', upsert(el('t')));
    await hub.handleMessage('gm', envelope('client', v2Remove('t', 2, 'gmPeer')));

    expect(await backend.getRecord('R', 't')).toEqual({
      kind: 'tombstone',
      tombstone: {
        id: 't',
        version: 2,
        editor: 'gmPeer',
        removedAt: expect.any(Number),
        ownerId: 'p1',
        audience: undefined,
        removedBy: 'gm',
      },
    });
  });

  it('answers a remove of a tombstoned id with the tombstone and relays nothing', async () => {
    await hub.handleMessage('gm', upsert(el('t')));
    await hub.handleMessage('gm', envelope('client', v2Remove('t', 2)));
    reset();

    await hub.handleMessage('gm', envelope('client', v2Remove('t', 5)));

    expect(frames(gm)).toEqual([
      { from: 'hub', op: { kind: 'remove', id: 't', version: 2, editor: 'hub' } },
    ]);
    expect(p1.sent).toEqual([]);
  });

  it('rejects a player recreating a GM-deleted GM-owned id', async () => {
    await hub.handleMessage('gm', upsert(el('x')));
    await hub.handleMessage('gm', envelope('client', v2Remove('x', 2)));
    reset();

    await hub.handleMessage('p1', upsert(el('x', 3)));

    expect(frames(p1)).toEqual([
      { from: 'hub', op: { kind: 'remove', id: 'x', version: 2, editor: 'hub' } },
    ]);
    expect(gm.sent).toEqual([]);
    expect((await backend.getRecord('R', 'x'))?.kind).toBe('tombstone');
  });

  it('restores a player token on GM undo of its deletion, still owned by the player', async () => {
    await hub.handleMessage('p1', upsert(el('tok')));
    await hub.handleMessage('gm', envelope('client', v2Remove('tok', 2)));
    reset();

    await hub.handleMessage('gm', upsert(el('tok', 3)));

    expect(frames(p1)).toEqual([{ from: 'gm', op: { kind: 'upsert', element: el('tok', 3) } }]);
    expect((await storedElement(backend, 'R', 'tok'))?.ownerId).toBe('p1');
  });

  it('lets the owner recreate its own token after a GM deleted it', async () => {
    await hub.handleMessage('p1', upsert(el('tok')));
    await hub.handleMessage('gm', envelope('client', v2Remove('tok', 2)));
    reset();

    await hub.handleMessage('p1', upsert(el('tok', 3)));

    expect(p1.sent).toEqual([]);
    expect((await storedElement(backend, 'R', 'tok'))?.ownerId).toBe('p1');
  });

  it('relays a clear to each reader with only the tombstones it may read', async () => {
    const host: FakeConn = { ...makeConn('c7', 'R'), userId: 'gm', role: 'gm' };
    admit(hub, host);
    await hub.handleMessage('gm', upsert(el('open', 4)));
    await hub.handleMessage('gm', upsert(el('secret', 2, { audience: 'gm' })));
    reset();

    const bogus = [{ id: 'bogus', version: 9, editor: 'x' }];
    await hub.handleMessage('c7', envelope('gmPeer', { kind: 'clear', tombstones: bogus }));

    expect(frames(p1)).toEqual([
      {
        from: 'c7',
        op: { kind: 'clear', tombstones: [{ id: 'open', version: 5, editor: 'gmPeer' }] },
      },
    ]);
    expect(p1.sent.join('')).not.toMatch(/secret|bogus/);
    expect(await backend.getRecord('R', 'bogus')).toBeUndefined();
    expect(await backend.getRecord('R', 'secret')).toEqual({
      kind: 'tombstone',
      tombstone: {
        id: 'secret',
        version: 3,
        editor: 'gmPeer',
        removedAt: expect.any(Number),
        ownerId: 'gm',
        audience: 'gm',
        removedBy: 'gm',
      },
    });
  });

  it('drops a clear whose sender claims the hub id', async () => {
    await hub.handleMessage('gm', upsert(el('open')));
    reset();

    await hub.handleMessage('gm', envelope('hub', { kind: 'clear' }));

    expect(p1.sent).toEqual([]);
    expect((await backend.getRecord('R', 'open'))?.kind).toBe('element');
  });

  it('lets anyone recreate a deleted owned element when no authorize hook is set', async () => {
    const open = new SyncHub({ backend });
    const other = user('p2x', 'player');
    const peer = user('peer', 'player');
    admit(open, other);
    admit(open, peer);
    const tombstone = { id: 't', version: 2, editor: 'x', removedAt: Date.now(), ownerId: 'p1' };
    await backend.applyElement('R', { kind: 'upsert', element: el('t') }, null);
    await backend.applyElement('R', { kind: 'remove', tombstone }, { version: 1 });

    await open.handleMessage('p2x', upsert(el('t', 3)));

    expect(other.sent).toEqual([]);
    expect(frames(peer)).toEqual([{ from: 'p2x', op: { kind: 'upsert', element: el('t', 3) } }]);
    expect((await storedElement(backend, 'R', 't'))?.ownerId).toBeUndefined();
  });

  it('denies recreating an owned tombstone to a connection without a userId', async () => {
    const anonymous = makeConn('anon', 'R');
    admit(hub, anonymous);
    const tombstone = { id: 't', version: 2, editor: 'x', removedAt: Date.now(), ownerId: 'p1' };
    await backend.applyElement('R', { kind: 'upsert', element: el('t') }, null);
    await backend.applyElement('R', { kind: 'remove', tombstone }, { version: 1 });

    await hub.handleMessage('anon', upsert(el('t', 3)));

    expect(frames(anonymous)).toEqual([
      { from: 'hub', op: { kind: 'remove', id: 't', version: 2, editor: 'hub' } },
    ]);
    expect(gm.sent).toEqual([]);
  });

  it('filters a fanned-out clear per member on the receiving instance', async () => {
    const bus = new InMemoryHubFanout();
    const shared = new MemoryHubBackend();
    const origin = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      backend: shared,
      fanout: bus,
      instanceId: 'A',
      canRead,
    });
    const remote = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      backend: shared,
      fanout: bus,
      instanceId: 'B',
      canRead,
    });
    const host = user('gm', 'gm');
    const player = user('p1', 'player');
    const remoteGm = user('gm2', 'gm');
    admit(origin, host);
    admit(remote, player);
    admit(remote, remoteGm);
    await origin.handleMessage('gm', upsert(el('open')));
    await origin.handleMessage('gm', upsert(el('secret', 1, { audience: 'gm' })));
    player.sent.length = 0;
    remoteGm.sent.length = 0;

    await origin.handleMessage('gm', envelope('gmPeer', { kind: 'clear' }));

    expect(frames(player)).toEqual([
      {
        from: 'gm',
        op: { kind: 'clear', tombstones: [{ id: 'open', version: 2, editor: 'gmPeer' }] },
      },
    ]);
    expect(player.sent.join('')).not.toContain('secret');
    expect(frames(remoteGm)[0]?.op).toEqual({
      kind: 'clear',
      tombstones: [
        { id: 'open', version: 2, editor: 'gmPeer' },
        { id: 'secret', version: 2, editor: 'gmPeer' },
      ],
    });
  });

  it('re-filters an allowed orphan on the receiving hub without hierarchy authorization', async () => {
    const bus = new InMemoryHubFanout();
    const shared = new MemoryHubBackend();
    const origin = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      backend: shared,
      fanout: bus,
      instanceId: 'A',
      canRead,
    });
    const remote = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      backend: shared,
      fanout: bus,
      instanceId: 'B',
      canRead,
    });
    const host = user('gm', 'gm');
    const player = user('player', 'player');
    admit(origin, host);
    admit(remote, player);
    const parent = {
      ...el('private-parent', 1, { audience: 'gm' }),
      data: { label: 'private-parent-sentinel' },
    };
    const child = { ...el('public-child'), parentId: parent.id };

    await origin.handleMessage('gm', upsert(parent));
    await origin.handleMessage('gm', upsert(child));

    expect(frames(player)).toEqual([
      { from: 'gm', op: { kind: 'upsert', element: publicView(child) } },
    ]);
    expect(player.sent.join('')).not.toContain('private-parent-sentinel');
  });

  it.each([
    ['without audiences', undefined],
    ['with mismatched audiences', [null, null]],
    ['with a non-string audience', [7]],
  ])('drops a fanout clear %s', async (_name, audiences) => {
    const bus = new InMemoryHubFanout();
    const remote = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      fanout: bus,
      instanceId: 'B',
      canRead,
    });
    const player = user('p1', 'player');
    admit(remote, player);

    bus.publish(
      JSON.stringify({
        o: 'A',
        room: 'R',
        from: 'x',
        op: { kind: 'clear', tombstones: [{ id: 'secret', version: 2, editor: 'x' }] },
        audiences,
      }),
    );

    expect(player.sent).toEqual([]);
  });

  it('drops a versionless remove from the fanout channel', async () => {
    const bus = new InMemoryHubFanout();
    const remote = new SyncHub({ fanout: bus, instanceId: 'B' });
    const peer = makeConn('b', 'R');
    admit(remote, peer);

    bus.publish(
      JSON.stringify({
        o: 'A',
        room: 'R',
        from: 'x',
        op: { kind: 'remove', id: 'e' },
        existed: true,
      }),
    );
    bus.publish(JSON.stringify({ o: 'A', room: 'R', from: 'x', op: v2Remove('e'), existed: true }));

    expect(frames(peer)).toEqual([{ from: 'x', op: v2Remove('e') }]);
  });

  it('stamps a version and editor hub on a plugin bare-remove correction', async () => {
    const rejecting = new SyncHub({
      backend,
      plugins: [
        {
          name: 'reject',
          async process(op) {
            const id = op.kind === 'upsert' ? op.element.id : '';
            return { accepted: null, corrections: [{ kind: 'remove', id }] };
          },
        },
      ],
    });
    const sender = makeConn('s', 'R');
    admit(rejecting, sender);
    await backend.applyElement('R', { kind: 'upsert', element: el('e', 4) }, null);

    await rejecting.handleMessage('s', upsert(el('e', 5)));

    expect(frames(sender)).toEqual([
      { from: 'hub', op: { kind: 'remove', id: 'e', version: 4, editor: 'hub' } },
    ]);
  });

  it('sends a reader only the tombstones it may read in a snapshot, without server fields', async () => {
    await hub.handleMessage('gm', upsert(el('open')));
    await hub.handleMessage('gm', upsert(el('secret', 1, { audience: 'gm' })));
    await hub.handleMessage('gm', envelope('client', v2Remove('open', 2, 'gmPeer')));
    await hub.handleMessage('gm', envelope('client', v2Remove('secret', 2, 'gmPeer')));
    reset();

    await hub.handleMessage('p1', envelope('p1c', { kind: 'request-snapshot' }));
    await hub.handleMessage('gm', envelope('gmc', { kind: 'request-snapshot' }));

    expect(frames(p1)[0]?.op).toEqual({
      kind: 'snapshot',
      to: 'p1c',
      elements: [],
      tombstones: [{ id: 'open', version: 2, editor: 'gmPeer' }],
      layerStoreId: expect.any(String),
    });
    expect(p1.sent[0]).not.toContain('secret');
    expect(frames(gm)[0]?.op).toMatchObject({
      tombstones: [
        { id: 'open', version: 2, editor: 'gmPeer' },
        { id: 'secret', version: 2, editor: 'gmPeer' },
      ],
    });
    expect(gm.sent[0]).not.toMatch(/ownerId|removedBy|removedAt|audience/);
  });

  describe('compare-and-set conflicts', () => {
    class ConflictingBackend extends MemoryHubBackend {
      calls = 0;
      reads = 0;
      override async getRecord(
        ...args: Parameters<HubBackend['getRecord']>
      ): ReturnType<HubBackend['getRecord']> {
        this.reads++;
        return super.getRecord(...args);
      }
      constructor(private conflicts: number) {
        super();
      }
      override async applyElement(
        ...args: Parameters<HubBackend['applyElement']>
      ): ReturnType<HubBackend['applyElement']> {
        this.calls++;
        if (this.conflicts-- > 0) return { ok: false, current: undefined };
        return super.applyElement(...args);
      }
    }

    it('retries a conflicting write once and succeeds', async () => {
      const conflicting = new ConflictingBackend(1);
      let authorized = 0;
      let processed = 0;
      const h = new SyncHub({
        backend: conflicting,
        authorize: () => ++authorized > 0,
        plugins: [
          {
            name: 'count',
            process: (op, context, next) => {
              processed++;
              return next(op, context);
            },
          },
        ],
      });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(h, a);
      admit(h, b);

      await h.handleMessage('a', upsert(el('e')));

      expect(conflicting.calls).toBe(2);
      expect([conflicting.reads, authorized, processed]).toEqual([2, 2, 2]);
      expect(a.sent).toEqual([]);
      expect(frames(b)).toEqual([{ from: 'a', op: { kind: 'upsert', element: el('e') } }]);
    });

    it('corrects the sender after the third conflict', async () => {
      const conflicting = new ConflictingBackend(5);
      const h = new SyncHub({ backend: conflicting });
      const a = makeConn('a', 'R');
      const b = makeConn('b', 'R');
      admit(h, a);
      admit(h, b);

      await h.handleMessage('a', upsert(el('e')));

      expect(conflicting.calls).toBe(3);
      expect(frames(a)).toEqual([
        { from: 'hub', op: { kind: 'remove', id: 'e', version: 1, editor: 'hub' } },
      ]);
      expect(b.sent).toEqual([]);
    });
  });

  it('writes before publishing and delivers locally without a correction when publish fails', async () => {
    const error = new Error('fanout unavailable');
    let storedWhenPublished: SyncElement | undefined;
    const fanout = {
      publish: vi.fn(async () => {
        storedWhenPublished = await storedElement(backend, 'R', 'e');
        throw error;
      }),
      subscribe: () => () => undefined,
    };
    const h = new SyncHub({ backend, fanout, instanceId: 'A' });
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    admit(h, a);
    admit(h, b);

    await expect(h.handleMessage('a', upsert(el('e')))).rejects.toBe(error);

    expect(storedWhenPublished).toEqual(el('e'));
    expect(a.sent).toEqual([]);
    expect(frames(b)).toEqual([{ from: 'a', op: { kind: 'upsert', element: el('e') } }]);
  });

  it('delivers a written remove locally and rethrows without a correction when publish fails', async () => {
    const error = new Error('fanout unavailable');
    let failPublish = false;
    const fanout = {
      publish: vi.fn(() => (failPublish ? Promise.reject(error) : Promise.resolve())),
      subscribe: () => () => undefined,
    };
    const h = new SyncHub({ backend, fanout, instanceId: 'A' });
    const a = makeConn('a', 'R');
    const b = makeConn('b', 'R');
    admit(h, a);
    admit(h, b);
    await h.handleMessage('a', upsert(el('e')));
    b.sent.length = 0;
    failPublish = true;

    await expect(h.handleMessage('a', envelope('a', v2Remove('e')))).rejects.toBe(error);

    expect((await backend.getRecord('R', 'e'))?.kind).toBe('tombstone');
    expect(a.sent).toEqual([]);
    expect(frames(b)).toEqual([{ from: 'a', op: v2Remove('e') }]);
  });
});

describe('element op batches', () => {
  const batching = { ...createCurrentCapabilities([]), opBatching: 1 as const };
  const hubBatching = { ...batching, tombstoneRetentionMs: 604_800_000 };
  const shape = (id: string, version = 1, audience?: string): SyncElement => ({
    ...v2Shape({ position: { x: version, y: 0 }, size: { w: 1, h: 1 } }),
    id,
    version,
    ...(audience === undefined ? {} : { audience }),
  });
  const batch = (...ops: BatchOp[]): SyncOp => ({ kind: 'batch', ops });
  const up = (element: SyncElement): BatchOp => ({ kind: 'upsert', element });
  const gone = (id: string, version = 2): BatchOp => ({
    kind: 'remove',
    id,
    version,
    editor: 'client',
  });
  const frames = (conn: FakeConn): unknown[] => conn.sent.map((m) => JSON.parse(m) as unknown);

  async function join(hub: SyncHub, id: string, capabilities?: SyncCapabilities, role?: string) {
    const conn: FakeConn = { ...makeConn(id, 'R'), role, userId: id };
    admit(hub, conn, capabilities);
    conn.sent.length = 0;
    return conn;
  }

  it('advertises opBatching in the capabilities reply', async () => {
    const hub = new SyncHub();
    const conn = makeConn('A', 'R');
    admit(hub, conn, batching, false);
    expect(frames(conn)).toEqual([
      { from: 'hub', op: { kind: 'capabilities', capabilities: hubBatching } },
    ]);
  });

  it.each([
    ['maxMessageBytes below a full batch frame', { maxMessageBytes: 512 * 1024 }],
    ['opBurst below a full batch', { opBurst: 500 }],
    ['maxJsonDepth below the batch frame depth', { maxJsonDepth: 16 }],
  ])('omits opBatching from the capabilities reply with %s', async (_name, options) => {
    const hub = new SyncHub(options);
    const conn = makeConn('A', 'R');
    admit(hub, conn, batching, false);
    expect(frames(conn)).toEqual([
      {
        from: 'hub',
        op: {
          kind: 'capabilities',
          capabilities: { ...createCurrentCapabilities([]), tombstoneRetentionMs: 604_800_000 },
        },
      },
    ]);
  });

  it.each([0, -1, Number.NaN])('rejects maxMessageBytes %s', (maxMessageBytes) => {
    expect(() => new SyncHub({ maxMessageBytes })).toThrow(RangeError);
  });

  it('advertises opBatching with an unbounded maxMessageBytes', async () => {
    const hub = new SyncHub({ maxMessageBytes: Infinity });
    const conn = makeConn('A', 'R');
    admit(hub, conn, batching, false);
    expect(frames(conn)).toEqual([
      { from: 'hub', op: { kind: 'capabilities', capabilities: hubBatching } },
    ]);
  });

  it('relays accepted ops in order and corrects a stale middle op only to the sender', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend });
    const sender = await join(hub, 'S', batching);
    await hub.handleMessage('S', envelope('S', up(shape('m', 5))));
    const modern = await join(hub, 'N', batching);
    const legacy = await join(hub, 'L', createCurrentCapabilities([]));
    const silent = await join(hub, 'Q');
    sender.sent.length = 0;

    await hub.handleMessage(
      'S',
      envelope('S', batch(up(shape('a')), up(shape('m', 3)), up(shape('b')))),
    );

    expect(frames(modern)).toEqual([
      { from: 'S', op: { kind: 'batch', ops: [up(shape('a')), up(shape('b'))] } },
    ]);
    for (const peer of [legacy, silent]) {
      expect(frames(peer)).toEqual([
        { from: 'S', op: up(shape('a')) },
        { from: 'S', op: up(shape('b')) },
      ]);
    }
    expect(frames(sender)).toEqual([{ from: 'hub', op: up(shape('m', 5)) }]);
    expect(await storedElement(backend, 'R', 'b')).toEqual(shape('b'));
  });

  it('fans out one payload per accepted op', async () => {
    const fanout = new InMemoryHubFanout();
    const published: { op: SyncOp }[] = [];
    fanout.subscribe((payload) => published.push(JSON.parse(payload) as { op: SyncOp }));
    const hub = new SyncHub({ fanout });
    await join(hub, 'S', batching);
    await hub.handleMessage('S', envelope('S', up(shape('m', 5))));
    published.length = 0;

    await hub.handleMessage(
      'S',
      envelope('S', batch(up(shape('a')), up(shape('m', 3)), gone('m', 6))),
    );

    expect(published.map((payload) => payload.op)).toEqual([up(shape('a')), v2Remove('m', 6)]);
  });

  it('filters every batch per recipient: audience, ownerId and hide-on-retag removes', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      authorize: () => true,
      canRead: ({ role, userId, audience }) =>
        audience === undefined || role === 'gm' || audience === userId,
      canReadOwnerId: ({ role }) => role === 'gm',
    });
    const gm = await join(hub, 'gm', batching, 'gm');
    await hub.handleMessage('gm', envelope('gm', up(shape('z'))));
    const watcher = await join(hub, 'gm2', batching, 'gm');
    const p1 = await join(hub, 'p1', batching, 'player');
    const p2 = await join(hub, 'p2', batching, 'player');

    await hub.handleMessage(
      'gm',
      envelope(
        'gm',
        batch(
          up(shape('open')),
          up(shape('secret', 1, 'gm')),
          up(shape('note', 1, 'p1')),
          up(shape('z', 2, 'gm')),
          up(shape('tail')),
        ),
      ),
    );

    const run = (...ids: string[]) => ({
      from: 'gm',
      op: {
        kind: 'batch',
        ops: ids.map((id) => up(id === 'note' ? shape(id, 1, 'p1') : shape(id))),
      },
    });
    const hide = { from: 'hub', op: { kind: 'remove', id: 'z', version: 2, editor: 'hub' } };
    expect(frames(p1)).toEqual([run('open', 'note'), hide, run('tail')]);
    expect(frames(p2)).toEqual([run('open'), hide, run('tail')]);
    expect(p2.sent.join('')).not.toMatch(/secret|note|ownerId/);
    expect(p1.sent.join('')).not.toMatch(/secret|ownerId/);
    const gmOps = (frames(watcher)[0] as { op: { ops: { element: SyncElement }[] } }).op.ops;
    expect(gmOps.map(({ element }) => [element.id, element.ownerId])).toEqual([
      ['open', 'gm'],
      ['secret', 'gm'],
      ['note', 'gm'],
      ['z', 'gm'],
      ['tail', 'gm'],
    ]);
    expect(gm.sent).toEqual([]);
  });

  it('omits a forbidden child payload from a batched relay', async () => {
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      canRead: ({ role, audience }) => audience !== 'private' || role === 'gm',
    });
    await join(hub, 'gm', batching, 'gm');
    const player = await join(hub, 'player', batching, 'player');
    const parent = shape('public-parent');
    const child = {
      ...shape('private-child', 1, 'private'),
      parentId: parent.id,
      data: { label: 'private-child-sentinel' },
    };

    await hub.handleMessage('gm', envelope('gm', batch(up(parent), up(child))));

    expect(frames(player)).toEqual([{ from: 'gm', op: { kind: 'batch', ops: [up(parent)] } }]);
    expect(player.sent.join('')).not.toContain('private-child-sentinel');
    player.sent.length = 0;
    await hub.handleMessage('player', envelope('player', { kind: 'request-snapshot' }));
    expect(player.sent.join('')).toContain('public-parent');
    expect(player.sent.join('')).not.toContain('private-child-sentinel');
  });

  it('drops a batch op claiming the hub editor without stopping the others', async () => {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend });
    await join(hub, 'S', batching);
    const peer = await join(hub, 'N', batching);

    await hub.handleMessage(
      'S',
      envelope('S', batch(up(shape('a')), up({ ...shape('h'), editor: 'hub' }), up(shape('b')))),
    );

    expect(frames(peer)).toEqual([
      { from: 'S', op: { kind: 'batch', ops: [up(shape('a')), up(shape('b'))] } },
    ]);
    expect(await backend.getRecord('R', 'h')).toBeUndefined();
  });

  it('stops a batch when its sender is aborted and delivers the ops already written', async () => {
    const backend = new MemoryHubBackend();
    const controller = new AbortController();
    const hub = new SyncHub({
      backend,
      plugins: [
        {
          name: 'abort-after-a',
          async process(op, context, next) {
            const result = await next(op, context);
            if (op.kind === 'upsert' && op.element.id === 'a') controller.abort();
            return result;
          },
        },
      ],
    });
    await join(hub, 'S', batching);
    const peer = await join(hub, 'N', batching);

    await hub.handleMessage(
      'S',
      envelope('S', batch(up(shape('a')), up(shape('b')), up(shape('c')))),
      { deadlineAt: Date.now() + 10_000, signal: controller.signal, beforeProcess: () => true },
    );

    expect(frames(peer)).toEqual([{ from: 'S', op: { kind: 'batch', ops: [up(shape('a'))] } }]);
    expect(await backend.getRecord('R', 'b')).toBeUndefined();
    expect(await backend.getRecord('R', 'c')).toBeUndefined();
  });

  it('delivers ops already written when a later op of the batch fails to publish', async () => {
    const error = new Error('fanout unavailable');
    const fanout = {
      publish: vi.fn((payload: string) =>
        payload.includes('"id":"b"') ? Promise.reject(error) : Promise.resolve(),
      ),
      subscribe: () => () => undefined,
    };
    const hub = new SyncHub({ fanout });
    await join(hub, 'S', batching);
    const peer = await join(hub, 'N', batching);

    await expect(
      hub.handleMessage('S', envelope('S', batch(up(shape('a')), up(shape('b')), up(shape('c'))))),
    ).rejects.toBe(error);

    expect(frames(peer)).toEqual([
      { from: 'S', op: { kind: 'batch', ops: [up(shape('a')), up(shape('b'))] } },
    ]);
  });
});

describe('element op budget', () => {
  const shape = (id: string, version = 1): SyncElement => ({ ...sampleEl(), id, version });
  const gone = (id: string): BatchOp => ({ kind: 'remove', id, version: 2, editor: 'client' });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts batched and single element ops against one per-connection budget', async () => {
    const hub = new SyncHub({ opsPerSecond: 1, opBurst: 3 });
    const close = vi.fn();
    admit(hub, { ...makeConn('A', 'R'), close });
    const B = makeConn('B', 'R');
    admit(hub, B);

    await hub.handleMessage('A', envelope('A', { kind: 'batch', ops: [gone('x'), gone('y')] }));
    await hub.handleMessage('A', envelope('A', { kind: 'request-snapshot' }));
    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: shape('a') }));
    expect(close).not.toHaveBeenCalled();
    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: shape('b') }));

    expect(close).toHaveBeenCalledWith(4408);
    expect(
      B.sent.map((m) => (JSON.parse(m) as { op: { element: SyncElement } }).op.element.id),
    ).toEqual(['a']);
  });

  it('closes a batch storm over the default budget with 4408', async () => {
    vi.useFakeTimers();
    const hub = new SyncHub();
    const close = vi.fn();
    admit(hub, { ...makeConn('A', 'R'), close });
    const storm = {
      kind: 'batch' as const,
      ops: Array.from({ length: 1000 }, (_, i) => gone(`gone-${i}`)),
    };
    for (let i = 0; i < 4; i++) await hub.handleMessage('A', envelope('A', storm));
    expect(close).not.toHaveBeenCalled();
    await hub.handleMessage('A', envelope('A', storm));
    expect(close).toHaveBeenCalledWith(4408);
  });

  it('admits a 50-element drag flushed at 20 Hz under the default budget', async () => {
    vi.useFakeTimers();
    const hub = new SyncHub();
    const close = vi.fn();
    admit(hub, { ...makeConn('A', 'R'), close });
    for (let flush = 1; flush <= 100; flush++) {
      const ops = Array.from({ length: 50 }, (_, i) => ({
        kind: 'upsert' as const,
        element: shape(`e${i}`, flush),
      }));
      await hub.handleMessage('A', envelope('A', { kind: 'batch', ops }));
      vi.advanceTimersByTime(50);
    }
    expect(close).not.toHaveBeenCalled();
  });

  it.each([
    ['opsPerSecond', { opsPerSecond: 0 }],
    ['opBurst', { opBurst: Infinity }],
  ])('rejects a non-positive or infinite %s', (_name, options) => {
    expect(() => new SyncHub(options)).toThrow(RangeError);
  });
});

describe('snapshot budget', () => {
  const request = envelope('A', { kind: 'request-snapshot' });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts snapshot requests and denied clears against one budget and closes 4408', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const hub = new SyncHub({
      snapshotsPerSecond: 1,
      snapshotBurst: 2,
      authorize: () => false,
      onEvent: (event) => events.push(event.type === 'limit' ? event.kind : event.type),
    });
    const close = vi.fn();
    const A = admit(hub, { ...makeConn('A', 'R'), close });

    await hub.handleMessage('A', request);
    await hub.handleMessage('A', envelope('A', { kind: 'clear' }));
    vi.advanceTimersByTime(1000);
    await hub.handleMessage('A', request);
    expect(A.sent).toHaveLength(3);
    expect(close).not.toHaveBeenCalled();

    await hub.handleMessage('A', envelope('A', { kind: 'clear' }));
    expect(A.sent).toHaveLength(3);
    expect(close).toHaveBeenCalledWith(4408);
    expect(events).toContain('snapshot-rate');
  });

  it('closes a flood that is still queued behind a slow snapshot read', async () => {
    const backend = new MemoryHubBackend();
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    const read = vi.spyOn(backend, 'snapshot').mockImplementation(async () => {
      await blocked;
      return { elements: [], tombstones: [] };
    });
    const hub = new SyncHub({ backend, snapshotBurst: 3 });
    const close = vi.fn();
    admit(hub, { ...makeConn('A', 'R'), close });

    const flood = Array.from({ length: 20 }, () => hub.handleMessage('A', request));

    expect(close).toHaveBeenCalledExactlyOnceWith(4408);
    release();
    await Promise.all(flood);
    expect(read.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('leaves the other members of the room their own budget', async () => {
    vi.useFakeTimers();
    const hub = new SyncHub({ snapshotBurst: 1 });
    admit(hub, makeConn('A', 'R'));
    const B = admit(hub, makeConn('B', 'R'));
    for (let i = 0; i < 3; i++) await hub.handleMessage('A', request);

    await hub.handleMessage('B', envelope('B', { kind: 'request-snapshot' }));

    expect(B.sent).toHaveLength(1);
  });

  it.each([
    ['snapshotsPerSecond', { snapshotsPerSecond: 0 }],
    ['snapshotBurst', { snapshotBurst: 0.5 }],
  ])('rejects an out-of-range %s', (_name, options) => {
    expect(() => new SyncHub(options)).toThrow(RangeError);
  });
});

describe('unsupported reply', () => {
  const v1 = envelope('A', {
    kind: 'capabilities',
    capabilities: { ...createCurrentCapabilities([]), protocolVersion: 1 },
  });
  const reply = {
    from: 'hub',
    op: {
      kind: 'unsupported',
      protocolVersion: LEGACY_SYNC_PROTOCOL_VERSION,
      minProtocolVersion: LEGACY_SYNC_PROTOCOL_VERSION,
      reason: `protocol version ${LEGACY_SYNC_PROTOCOL_VERSION} with element hierarchy support required`,
    },
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the reply before closing 4406 without a frame policy', async () => {
    const hub = new SyncHub();
    const events: unknown[] = [];
    hub.addConnection({
      id: 'A',
      room: 'R',
      send: (m) => events.push(JSON.parse(m)),
      close: (code) => events.push(code),
    });
    await hub.handleMessage('A', v1);
    expect(events).toEqual([reply, 4406]);
  });

  it('awaits the guarded send before closing 4406', async () => {
    const hub = new SyncHub();
    const events: unknown[] = [];
    let delivered: () => void = () => undefined;
    hub.addConnection({
      id: 'A',
      room: 'R',
      send: () => events.push('sync send'),
      sendAsync: (m) => {
        events.push(JSON.parse(m));
        return new Promise<void>((resolve) => (delivered = resolve));
      },
      close: (code) => events.push(code),
    });
    const done = hub.handleMessage('A', v1);
    await vi.waitFor(() => expect(events).toEqual([reply]));
    delivered();
    await done;
    expect(events).toEqual([reply, 4406]);
  });

  it('closes 4406 after 1000 ms when the guarded send never settles', async () => {
    vi.useFakeTimers();
    const hub = new SyncHub();
    const close = vi.fn();
    hub.addConnection({
      id: 'A',
      room: 'R',
      send: () => undefined,
      sendAsync: () => new Promise<void>(() => undefined),
      close,
    });
    const done = hub.handleMessage('A', v1);
    await vi.advanceTimersByTimeAsync(999);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(close).toHaveBeenCalledWith(4406);
  });
});

describe('element link sanitization', () => {
  function relayedElements(sent: string[]): SyncElement[] {
    return sent.flatMap((message) => {
      const op = parseLegacyEnvelope(message)?.op;
      if (op?.kind === 'upsert') return [op.element];
      if (op?.kind === 'snapshot') return op.elements;
      if (op?.kind === 'batch') {
        return op.ops.flatMap((inner) => (inner.kind === 'upsert' ? [inner.element] : []));
      }
      return [];
    });
  }

  async function relay(link: string): Promise<{ stored?: SyncElement; received: FakeConn }> {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ backend });
    const a = admit(hub, makeConn('A', 'R'));
    const b = admit(hub, makeConn('B', 'R'));
    const element = { ...sampleEl(), version: 1, link };
    await hub.handleMessage(a.id, envelope(a.id, { kind: 'upsert', element }));
    return { stored: await storedElement(backend, 'R', element.id), received: b };
  }

  it('strips a javascript: link on admission and in the relayed frame', async () => {
    const { stored, received } = await relay('javascript:alert(1)');

    expect(stored).toBeDefined();
    expect(stored).not.toHaveProperty('link');
    expect(relayedElements(received.sent)).toHaveLength(1);
    expect(relayedElements(received.sent).every((el) => !('link' in el))).toBe(true);
    expect(JSON.stringify(received.sent)).not.toContain('javascript:');
  });

  it('keeps an https link end to end', async () => {
    const { stored, received } = await relay('https://example.com');

    expect(stored?.link).toBe('https://example.com');
    expect(relayedElements(received.sent).map((el) => el.link)).toEqual(['https://example.com']);
  });

  describe('upgrade: a stored element with a javascript: link is sent without it on every path', () => {
    const old = (): SyncElement => ({
      ...sampleEl(),
      id: 'old',
      version: 1,
      link: 'javascript:alert(1)',
    });

    async function seeded(): Promise<MemoryHubBackend> {
      const backend = new MemoryHubBackend();
      await backend.applyElement('R', { kind: 'upsert', element: old() }, null);
      return backend;
    }

    it('snapshot', async () => {
      const hub = new SyncHub({ backend: await seeded() });
      const conn = admit(hub, makeConn('A', 'R'));

      await hub.handleMessage(conn.id, envelope(conn.id, { kind: 'request-snapshot' }));

      expect(relayedElements(conn.sent).map((el) => el.id)).toEqual(['old']);
      expect(relayedElements(conn.sent)[0]).not.toHaveProperty('link');
      expect(JSON.stringify(conn.sent)).not.toContain('javascript:');
    });

    it('correction', async () => {
      const hub = new SyncHub({ backend: await seeded() });
      const conn = admit(hub, makeConn('A', 'R'));
      const stale = { ...old(), link: undefined };

      await hub.handleMessage(conn.id, envelope(conn.id, { kind: 'upsert', element: stale }));

      expect(relayedElements(conn.sent).map((el) => el.id)).toEqual(['old']);
      expect(relayedElements(conn.sent)[0]).not.toHaveProperty('link');
      expect(JSON.stringify(conn.sent)).not.toContain('javascript:');
    });

    it('cross-instance fan-out from an instance that did not sanitize', async () => {
      const bus = new InMemoryHubFanout();
      const hub = new SyncHub({ instanceId: 'B', fanout: bus });
      const conn = admit(hub, makeConn('b', 'R'));

      bus.publish(
        JSON.stringify({ o: 'A', room: 'R', from: 'a', op: { kind: 'upsert', element: old() } }),
      );

      await vi.waitFor(() => expect(relayedElements(conn.sent)).toHaveLength(1));
      expect(relayedElements(conn.sent)[0]).not.toHaveProperty('link');
      expect(JSON.stringify(conn.sent)).not.toContain('javascript:');
      hub.close();
    });

    it('a batch a plugin relays from a foreign fan-out', async () => {
      const bus = new InMemoryHubFanout();
      const kind = createExtensionKind<true>({
        extensionKind: 'test:batch',
        codec: { validate: (payload): payload is true => payload === true },
      });
      const hub = new SyncHub({
        instanceId: 'B',
        fanout: bus,
        plugins: [
          {
            name: 'batcher',
            registerExtensionKinds(registry) {
              registry.register(kind, async () => ({ accepted: null, corrections: [] }));
            },
            async applyFanout() {
              return { kind: 'batch', ops: [{ kind: 'upsert', element: old() }] };
            },
          },
        ],
      });
      const conn = admit(hub, makeConn('b', 'R'));

      bus.publish(
        JSON.stringify({
          o: 'A',
          room: 'R',
          from: 'a',
          op: { kind: 'extension', extensionKind: 'test:batch', payload: true },
        }),
      );

      await vi.waitFor(() => expect(relayedElements(conn.sent)).toHaveLength(1));
      expect(relayedElements(conn.sent)[0]).not.toHaveProperty('link');
      expect(JSON.stringify(conn.sent)).not.toContain('javascript:');
      hub.close();
    });
  });
});

describe('image source schemes', () => {
  const image = (id: string, src: string, version = 1): SyncElement => ({
    ...createImage({ index: 'a0', position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, src }),
    id,
    version,
  });
  const shape = (id: string): SyncElement => ({ ...sampleEl(), id, version: 1 });
  const frames = (conn: FakeConn): unknown[] => conn.sent.map((m) => JSON.parse(m) as unknown);
  const join = (hub: SyncHub, id: string, role?: string): FakeConn =>
    admit(hub, { ...makeConn(id, 'R'), userId: id, role });
  const refusal = (id: string, version = 1) => ({
    from: 'hub',
    op: { kind: 'remove', id, version, editor: 'hub' },
  });

  async function upsertImage(options: ConstructorParameters<typeof SyncHub>[0], src: string) {
    const backend = new MemoryHubBackend();
    const hub = new SyncHub({ ...options, backend });
    const a = join(hub, 'A', 'dm');
    const b = join(hub, 'B');
    const element = image('i', src);
    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element }));
    return { a, b, element, stored: await storedElement(backend, 'R', 'i') };
  }

  async function seeded(...elements: SyncElement[]): Promise<MemoryHubBackend> {
    const backend = new MemoryHubBackend();
    for (const element of elements) {
      await backend.applyElement('R', { kind: 'upsert', element }, null);
    }
    return backend;
  }

  it('refuses a javascript: image: not stored, not relayed, sender gets the denied-edit remove', async () => {
    const { a, b, stored } = await upsertImage({}, 'javascript:alert(1)');

    expect(stored).toBeUndefined();
    expect(JSON.stringify(b.sent)).not.toContain('javascript:alert(1)');
    expect(frames(a)).toEqual([refusal('i')]);
  });

  it('refuses an image the allowImageSrc hook rejects', async () => {
    const allowImageSrc = ({ src }: { src: string }) => src.startsWith('data:image/');
    const { a, b, stored } = await upsertImage({ allowImageSrc }, 'https://cdn.example/a.png');

    expect(stored).toBeUndefined();
    expect(JSON.stringify(b.sent)).not.toContain('https://cdn.example/a.png');
    expect(frames(a)).toEqual([refusal('i')]);
  });

  it('relays an image the allowImageSrc hook accepts', async () => {
    const allowImageSrc = ({ src }: { src: string }) => src.startsWith('data:image/');
    const { b, element } = await upsertImage({ allowImageSrc }, 'data:image/png;base64,AAAA');

    expect(frames(b)).toEqual([{ from: 'A', op: { kind: 'upsert', element } }]);
  });

  it('refuses an image when allowImageSrc throws', async () => {
    const allowImageSrc = () => {
      throw new Error('policy down');
    };
    const { a, b, stored } = await upsertImage({ allowImageSrc }, 'https://cdn.example/t.png');

    expect(stored).toBeUndefined();
    expect(JSON.stringify(b.sent)).not.toContain('https://cdn.example/t.png');
    expect(frames(a)).toEqual([refusal('i')]);
  });

  it('refuses an image when allowImageSrc returns a Promise', async () => {
    const allowImageSrc = (() => Promise.resolve(true)) as unknown as AllowImageSrc;
    const { a, b, stored } = await upsertImage({ allowImageSrc }, 'https://cdn.example/p.png');

    expect(stored).toBeUndefined();
    expect(JSON.stringify(b.sent)).not.toContain('https://cdn.example/p.png');
    expect(frames(a)).toEqual([refusal('i')]);
  });

  it('passes the connection identity and room to allowImageSrc', async () => {
    const allowImageSrc = vi.fn(() => true);
    await upsertImage({ allowImageSrc }, 'https://cdn.example/a.png');

    expect(allowImageSrc).toHaveBeenCalledWith({
      src: 'https://cdn.example/a.png',
      userId: 'A',
      role: 'dm',
      room: 'R',
    });
  });

  it('relays a good-scheme image and a non-image element unchanged without a hook', async () => {
    const hub = new SyncHub();
    join(hub, 'A');
    const b = join(hub, 'B');
    const good = image('i', 'https://cdn.example/a.png');

    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: good }));
    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: shape('s') }));

    expect(b.sent).toEqual([
      JSON.stringify({ from: 'A', op: { kind: 'upsert', element: good } }),
      JSON.stringify({ from: 'A', op: { kind: 'upsert', element: shape('s') } }),
    ]);
  });

  it('does not call allowImageSrc for a non-image element', async () => {
    const allowImageSrc = vi.fn(() => false);
    const hub = new SyncHub({ allowImageSrc });
    join(hub, 'A');
    const b = join(hub, 'B');

    await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: shape('s') }));

    expect(allowImageSrc).not.toHaveBeenCalled();
    expect(frames(b)).toEqual([{ from: 'A', op: { kind: 'upsert', element: shape('s') } }]);
  });

  it('does not call allowImageSrc outbound: a stored good-src image reaches a joiner snapshot', async () => {
    const good = image('i', 'https://cdn.example/a.png');
    const allowImageSrc = vi.fn(() => false);
    const hub = new SyncHub({ allowImageSrc, backend: await seeded(good) });
    const conn = join(hub, 'J');

    await hub.handleMessage('J', envelope('J', { kind: 'request-snapshot' }));

    expect(frames(conn)).toEqual([
      {
        from: 'hub',
        op: { kind: 'snapshot', to: 'J', elements: [good], layerStoreId: expect.any(String) },
      },
    ]);
    expect(allowImageSrc).not.toHaveBeenCalled();
  });

  describe('a stored blob: image never leaves the hub', () => {
    it('is absent from a joiner snapshot', async () => {
      const hub = new SyncHub({ backend: await seeded(image('b', 'blob:x'), shape('s')) });
      const conn = join(hub, 'J');

      await hub.handleMessage('J', envelope('J', { kind: 'request-snapshot' }));

      expect(frames(conn)).toEqual([
        {
          from: 'hub',
          op: {
            kind: 'snapshot',
            to: 'J',
            elements: [shape('s')],
            layerStoreId: expect.any(String),
          },
        },
      ]);
      expect(JSON.stringify(conn.sent)).not.toContain('blob:x');
    });

    it('yields no frame from an injected fan-out upsert', async () => {
      const bus = new InMemoryHubFanout();
      const hub = new SyncHub({ instanceId: 'B', fanout: bus });
      const conn = join(hub, 'b');

      bus.publish(
        JSON.stringify({
          o: 'A',
          room: 'R',
          from: 'a',
          op: { kind: 'upsert', element: image('b', 'blob:x') },
        }),
      );
      await Promise.resolve();

      expect(conn.sent).toEqual([]);
      hub.close();
    });

    it.each([
      ['loses the image from a batch', [shape('s'), image('b', 'blob:x')], [shape('s')]],
      ['sends no frame for a batch holding only the image', [image('b', 'blob:x')], []],
    ])('%s a plugin relays from a foreign fan-out', async (_name, elements, expected) => {
      const bus = new InMemoryHubFanout();
      const kind = createExtensionKind<true>({
        extensionKind: 'test:batch',
        codec: { validate: (payload): payload is true => payload === true },
      });
      // The second relay is a fence: the plugin queue is serial, so the first has run by then.
      const relays = [elements, [shape('fence')]];
      const hub = new SyncHub({
        instanceId: 'B',
        fanout: bus,
        plugins: [
          {
            name: 'batcher',
            registerExtensionKinds(registry) {
              registry.register(kind, async () => ({ accepted: null, corrections: [] }));
            },
            async applyFanout() {
              const ops = (relays.shift() ?? []).map((element): BatchOp => ({
                kind: 'upsert',
                element,
              }));
              return { kind: 'batch', ops };
            },
          },
        ],
      });
      const conn = join(hub, 'b');
      const extension = JSON.stringify({
        o: 'A',
        room: 'R',
        from: 'a',
        op: { kind: 'extension', extensionKind: 'test:batch', payload: true },
      });

      bus.publish(extension);
      bus.publish(extension);

      await vi.waitFor(() => expect(JSON.stringify(conn.sent)).toContain('fence'));
      const batchOf = (els: SyncElement[]) => ({
        from: 'a',
        op: { kind: 'batch', ops: els.map((element) => ({ kind: 'upsert', element })) },
      });
      const relayed = expected.length > 0 ? [batchOf(expected)] : [];
      expect(frames(conn)).toEqual([...relayed, batchOf([shape('fence')])]);
      expect(JSON.stringify(conn.sent)).not.toContain('blob:x');
      hub.close();
    });

    it.each([
      ['a stale edit', image('b', 'https://cdn.example/a.png', 1)],
      ['a refused-scheme edit', image('b', 'javascript:alert(1)', 2)],
    ])('answers %s with a remove at the stored version', async (_name, edit) => {
      const hub = new SyncHub({ backend: await seeded(image('b', 'blob:x', 1)) });
      const conn = join(hub, 'A');

      await hub.handleMessage('A', envelope('A', { kind: 'upsert', element: edit }));

      expect(frames(conn)).toEqual([refusal('b', 1)]);
      expect(JSON.stringify(conn.sent)).not.toContain('blob:x');
    });
  });
});

describe('presence audience (resolvePresenceAudience)', () => {
  const canRead = ({ role, audience }: { role?: string; audience: string | undefined }): boolean =>
    audience !== 'dm' || role === 'dm';
  const resolvePresenceAudience: ResolvePresenceAudience = ({ role }) =>
    role === 'dm' ? 'dm' : undefined;
  const presenceMsg = (from: string, data: unknown): string =>
    JSON.stringify({ from, op: { kind: 'presence', data } });
  const has = (c: FakeConn, marker: string): boolean => c.sent.some((m) => m.includes(marker));

  function conn(id: string, role: string, userId?: string): FakeConn {
    return { ...makeConn(id, 'R'), role, userId };
  }

  function dmRoom(options: SyncHubOptions = {}) {
    const hub = new SyncHub({
      ...trustClients,
      canReadLayer: () => true,
      presenceThrottleMs: 0,
      canRead,
      resolvePresenceAudience,
      ...options,
    });
    const dm = admit(hub, conn('dm', 'dm'));
    const dm2 = admit(hub, conn('dm2', 'dm'));
    const pl = admit(hub, conn('pl', 'player'));
    return { hub, dm, dm2, pl };
  }

  it('relays DM presence to another DM but never to a player; player presence reaches both', async () => {
    const { hub, dm, dm2, pl } = dmRoom();

    await hub.handleMessage('dm', presenceMsg('dm', { kind: 'cursor', note: 'dm-secret' }));
    await hub.handleMessage('pl', presenceMsg('pl', { kind: 'cursor', note: 'player-open' }));

    expect(has(dm2, 'dm-secret')).toBe(true);
    expect(has(pl, 'dm-secret')).toBe(false);
    expect(has(dm, 'player-open')).toBe(true);
    expect(has(dm2, 'player-open')).toBe(true);
  });

  it('filters the frame the throttle timer sends later the same way', async () => {
    vi.useFakeTimers();
    try {
      const { hub, dm, dm2, pl } = dmRoom({ presenceThrottleMs: 50 });

      await hub.handleMessage('dm', presenceMsg('dm', { kind: 'cursor', note: 'dm-first' }));
      await hub.handleMessage('dm', presenceMsg('dm', { kind: 'cursor', note: 'dm-late' }));
      await hub.handleMessage('pl', presenceMsg('pl', { kind: 'cursor', note: 'pl-first' }));
      await hub.handleMessage('pl', presenceMsg('pl', { kind: 'cursor', note: 'pl-late' }));
      expect(has(dm2, 'dm-late')).toBe(false);
      await vi.advanceTimersByTimeAsync(50);

      expect(has(dm2, 'dm-late')).toBe(true);
      expect(has(pl, 'dm-late')).toBe(false);
      expect(has(pl, 'dm-first')).toBe(false);
      expect(has(dm, 'pl-late')).toBe(true);
      expect(has(dm2, 'pl-late')).toBe(true);
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes the presence lane and the connection identity to the hook', async () => {
    const hook = vi.fn(resolvePresenceAudience);
    const hub = new SyncHub({ presenceThrottleMs: 0, resolvePresenceAudience: hook });
    admit(hub, conn('dm', 'dm', 'u-dm'));
    admit(hub, conn('pl', 'player'));

    await hub.handleMessage('dm', presenceMsg('dm', { kind: 'ping', x: 1 }));
    await hub.handleMessage('dm', presenceMsg('dm', 'plain'));

    expect(hook.mock.calls).toEqual([
      [{ userId: 'u-dm', role: 'dm', room: 'R', lane: 'ping', data: { kind: 'ping', x: 1 } }],
      [{ userId: 'u-dm', role: 'dm', room: 'R', lane: '', data: 'plain' }],
    ]);
  });

  it('drops a fan-out envelope with a non-string audience and relays one without audience to everyone', async () => {
    const bus = new InMemoryHubFanout();
    const hub = new SyncHub({
      ...trustClients,
      resolvePresenceAudience: () => undefined,
      canReadLayer: () => true,
      instanceId: 'local',
      fanout: bus,
      canRead,
    });
    const dm = admit(hub, conn('dm', 'dm'));
    const pl = admit(hub, conn('pl', 'player'));
    const publish = (note: string, extra: Record<string, unknown>): void =>
      bus.publish(
        JSON.stringify({
          o: 'remote',
          room: 'R',
          from: 'x',
          op: { kind: 'presence', data: { note } },
          ...extra,
        }),
      );

    publish('bad-audience', { audience: 42 });
    publish('null-audience', { audience: null });
    publish('dm-remote', { audience: 'dm' });
    publish('open-remote', {});

    await vi.waitFor(() => expect(has(pl, 'open-remote')).toBe(true));
    expect(has(dm, 'open-remote')).toBe(true);
    expect(has(dm, 'dm-remote')).toBe(true);
    expect(has(pl, 'dm-remote')).toBe(false);
    expect(has(dm, 'bad-audience') || has(pl, 'bad-audience')).toBe(false);
    expect(has(dm, 'null-audience') || has(pl, 'null-audience')).toBe(false);
  });

  it('drops the frame for everyone when the hook throws, also from the throttle timer', async () => {
    vi.useFakeTimers();
    try {
      const published: string[] = [];
      const { hub, dm2, pl } = dmRoom({
        presenceThrottleMs: 50,
        fanout: { publish: (p) => void published.push(p), subscribe: () => () => undefined },
        resolvePresenceAudience: () => {
          throw new Error('hook failed');
        },
      });

      await hub.handleMessage('dm', presenceMsg('dm', { kind: 'cursor', note: 'boom-now' }));
      await hub.handleMessage('dm', presenceMsg('dm', { kind: 'cursor', note: 'boom-late' }));
      await vi.advanceTimersByTimeAsync(50);

      for (const marker of ['boom-now', 'boom-late']) {
        expect(has(dm2, marker)).toBe(false);
        expect(has(pl, marker)).toBe(false);
        expect(published.some((p) => p.includes(marker))).toBe(false);
      }
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the frame for everyone when a JS host hook returns a non-string audience', async () => {
    const published: string[] = [];
    const hook = (): string | undefined => JSON.parse('42');
    const { hub, dm2, pl } = dmRoom({
      fanout: { publish: (p) => void published.push(p), subscribe: () => () => undefined },
      resolvePresenceAudience: hook,
    });

    await hub.handleMessage('dm', presenceMsg('dm', { kind: 'cursor', note: 'bad-return' }));

    expect(has(dm2, 'bad-return')).toBe(false);
    expect(has(pl, 'bad-return')).toBe(false);
    expect(published.some((p) => p.includes('bad-return'))).toBe(false);
  });

  it('keeps delivering to the other viewers when canRead throws for one', async () => {
    const hub = new SyncHub({
      ...trustClients,
      canReadLayer: () => true,
      presenceThrottleMs: 0,
      resolvePresenceAudience,
      canRead: (ctx) => {
        if (ctx.userId === 'bad') throw new Error('policy failed');
        return canRead(ctx);
      },
    });
    admit(hub, conn('sender', 'dm'));
    const v1 = admit(hub, conn('v1', 'dm'));
    const bad = admit(hub, conn('bad', 'dm', 'bad'));
    const v3 = admit(hub, conn('v3', 'dm'));

    await hub.handleMessage('sender', presenceMsg('sender', { kind: 'cursor', note: 'dm-mark' }));

    expect(has(v1, 'dm-mark')).toBe(true);
    expect(has(bad, 'dm-mark')).toBe(false);
    expect(has(v3, 'dm-mark')).toBe(true);
  });

  it('sends hub-authored presence with an audience only to readers, counts real sends, skips the hook', () => {
    const hook = vi.fn(resolvePresenceAudience);
    const { hub, dm, dm2, pl } = dmRoom({ resolvePresenceAudience: hook });

    expect(hub.broadcastPresence('R', { note: 'hub-dm' }, { audience: 'dm' })).toBe(2);
    expect(hub.broadcastPresence('R', { note: 'hub-all' })).toBe(3);

    expect(has(dm, 'hub-dm')).toBe(true);
    expect(has(dm2, 'hub-dm')).toBe(true);
    expect(has(pl, 'hub-dm')).toBe(false);
    expect(has(pl, 'hub-all')).toBe(true);
    expect(hook).not.toHaveBeenCalled();
  });

  it('passes untagged presence through canRead, locally and from the fan-out', async () => {
    const bus = new InMemoryHubFanout();
    const strict: SyncHubOptions['canRead'] = ({ role, audience }) =>
      role !== 'banned' && (audience !== 'dm' || role === 'dm');
    const hub = new SyncHub({
      ...trustClients,
      canReadLayer: () => true,
      instanceId: 'local',
      fanout: bus,
      canRead: strict,
      resolvePresenceAudience,
      presenceThrottleMs: 0,
    });
    const pl = admit(hub, conn('pl', 'player'));
    const banned = admit(hub, conn('banned', 'banned'));

    await hub.handleMessage('pl', presenceMsg('pl', { kind: 'cursor', note: 'untagged-local' }));
    bus.publish(
      JSON.stringify({
        o: 'remote',
        room: 'R',
        from: 'x',
        op: { kind: 'presence', data: { note: 'untagged-remote' } },
      }),
    );

    await vi.waitFor(() => expect(has(pl, 'untagged-remote')).toBe(true));
    expect(has(banned, 'untagged-local')).toBe(false);
    expect(has(banned, 'untagged-remote')).toBe(false);
  });

  it('never writes the audience into a client frame', async () => {
    const { hub, dm2 } = dmRoom();

    await hub.handleMessage('dm', presenceMsg('dm', { kind: 'cursor', x: 1 }));
    hub.broadcastPresence('R', { kind: 'poke' }, { audience: 'dm' });

    expect(dm2.sent).toEqual([
      JSON.stringify({ from: 'dm', op: { kind: 'presence', data: { kind: 'cursor', x: 1 } } }),
      JSON.stringify({ from: 'hub', op: { kind: 'presence', data: { kind: 'poke' } } }),
    ]);
  });

  it('adds audience to the fan-out payload only when one is resolved', async () => {
    const published: string[] = [];
    const fanout = {
      publish: (p: string) => void published.push(p),
      subscribe: () => () => undefined,
    };
    const { hub } = dmRoom({ instanceId: 'A', fanout });

    await hub.handleMessage('pl', presenceMsg('pl', { x: 1 }));
    await hub.handleMessage('dm', presenceMsg('dm', { x: 2 }));
    hub.broadcastPresence('R', { x: 3 });
    hub.broadcastPresence('R', { x: 4 }, { audience: 'dm' });

    const op = (x: number) => ({ kind: 'presence', data: { x } });
    expect(published).toEqual([
      JSON.stringify({ o: 'A', room: 'R', from: 'pl', op: op(1) }),
      JSON.stringify({ o: 'A', room: 'R', from: 'dm', op: op(2), audience: 'dm' }),
      JSON.stringify({ o: 'A', room: 'R', from: 'hub', op: op(3) }),
      JSON.stringify({ o: 'A', room: 'R', from: 'hub', op: op(4), audience: 'dm' }),
    ]);
  });
});

describe('layer read filter (canReadLayer)', () => {
  const canReadLayer: CanReadLayer = ({ role, layer }) =>
    role === 'dm' || layer.name !== 'DM Secret';
  const def = (name: string, id = 'L1'): Layer => ({
    id,
    name,
    visible: true,
    locked: false,
    order: 0,
    opacity: 1,
  });
  const upsert = (version: number, editor: string, name: string, id = 'L1'): SyncOp => ({
    kind: 'layer-upsert',
    layer: def(name, id),
    version,
    editor,
  });
  const has = (c: FakeConn, marker: string): boolean => c.sent.some((m) => m.includes(marker));
  const frames = (c: FakeConn): { from: string; op: SyncOp }[] =>
    c.sent.map((m) => JSON.parse(m) as { from: string; op: SyncOp });

  function conn(id: string, role: string, userId?: string): FakeConn {
    return { ...makeConn(id, 'R'), role, userId };
  }

  function dmRoom(options: SyncHubOptions = {}) {
    const hub = new SyncHub({ canReadLayer, ...options });
    const dm = admit(hub, conn('dm', 'dm'));
    const dm2 = admit(hub, conn('dm2', 'dm'));
    const pl = admit(hub, conn('pl', 'player'));
    return { hub, dm, dm2, pl };
  }

  async function snapshot(hub: SyncHub, c: FakeConn): Promise<string> {
    c.sent.length = 0;
    await hub.handleMessage(c.id, envelope(c.id, { kind: 'request-snapshot' }));
    return c.sent.join('\n');
  }

  it('keeps a hidden layer from a player live and in the snapshot; a second DM gets both', async () => {
    const { hub, dm2, pl } = dmRoom();

    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'DM Secret')));

    expect(has(dm2, 'DM Secret')).toBe(true);
    expect(pl.sent).toEqual([]);
    const late = admit(hub, conn('late', 'player'));
    expect(await snapshot(hub, late)).not.toContain('DM Secret');
    expect(await snapshot(hub, dm2)).toContain('DM Secret');
    hub.close();
  });

  it('sends a player who loses access a layer-remove with the upsert version and editor, then nothing until access returns', async () => {
    const { hub, dm2, pl } = dmRoom();
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'Open')));
    pl.sent.length = 0;

    await hub.handleMessage('dm', envelope('dm', upsert(2, 'dm', 'DM Secret')));
    expect(frames(pl)).toEqual([
      { from: 'dm', op: { kind: 'layer-remove', id: 'L1', version: 2, editor: 'dm' } },
    ]);

    pl.sent.length = 0;
    await hub.handleMessage('dm', envelope('dm', upsert(3, 'dm', 'DM Secret')));
    expect(pl.sent).toEqual([]);
    expect(has(dm2, 'DM Secret')).toBe(true);

    await hub.handleMessage('dm', envelope('dm', upsert(4, 'dm', 'Open again')));
    expect(frames(pl)).toEqual([{ from: 'dm', op: upsert(4, 'dm', 'Open again') }]);
    hub.close();
  });

  it('sends a hidden layer remove to nobody who could not read it', async () => {
    const { hub, dm2, pl } = dmRoom();
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'DM Secret')));
    dm2.sent.length = 0;

    await hub.handleMessage(
      'dm',
      envelope('dm', { kind: 'layer-remove', id: 'L1', version: 2, editor: 'dm' }),
    );

    expect(pl.sent).toEqual([]);
    expect(frames(dm2)).toEqual([
      { from: 'dm', op: { kind: 'layer-remove', id: 'L1', version: 2, editor: 'dm' } },
    ]);
    hub.close();
  });

  it.each([
    ['rename', upsert(5, 'pl', 'Mine')],
    ['remove', { kind: 'layer-remove', id: 'L1', version: 5, editor: 'pl' } as const],
  ])('without authorizeLayer, refuses a player %s of a layer it cannot read', async (_name, op) => {
    const { hub, dm2, pl } = dmRoom();
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'DM Secret')));
    dm2.sent.length = 0;

    await hub.handleMessage('pl', envelope('pl', op));

    expect(frames(pl)).toEqual([
      { from: 'hub', op: { kind: 'layer-remove', id: 'L1', version: 5, editor: 'hub' } },
    ]);
    expect(dm2.sent).toEqual([]);
    expect(await snapshot(hub, dm2)).toContain('DM Secret');
    hub.close();
  });

  it('answers a denied player edit of a hidden layer exactly as for an unknown id', async () => {
    const authorizeLayer = ({ role }: { role?: string }): boolean => role === 'dm';
    const { hub, pl } = dmRoom({ authorizeLayer });
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'DM Secret')));
    const fresh = new SyncHub({ canReadLayer, authorizeLayer });
    const freshPl = admit(fresh, conn('pl', 'player'));

    await hub.handleMessage('pl', envelope('pl', upsert(5, 'pl', 'Mine')));
    await fresh.handleMessage('pl', envelope('pl', upsert(5, 'pl', 'Mine')));

    expect(pl.sent).toEqual(freshPl.sent);
    expect(frames(pl)).toEqual([
      { from: 'hub', op: { kind: 'layer-remove', id: 'L1', version: 5, editor: 'hub' } },
    ]);
    hub.close();
    fresh.close();
  });

  it('without authorizeLayer, answers a player removal of a hidden and an unknown layer alike', async () => {
    const { hub, dm2, pl } = dmRoom();
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'DM Secret')));
    dm2.sent.length = 0;
    const remove = (id: string): SyncOp => ({ kind: 'layer-remove', id, version: 5, editor: 'pl' });

    await hub.handleMessage('pl', envelope('pl', remove('L1')));
    await hub.handleMessage('pl', envelope('pl', remove('L9')));

    expect(pl.sent).toEqual([
      '{"from":"hub","op":{"kind":"layer-remove","id":"L1","version":5,"editor":"hub"}}',
      '{"from":"hub","op":{"kind":"layer-remove","id":"L9","version":5,"editor":"hub"}}',
    ]);
    expect(dm2.sent).toEqual([]);
    hub.close();
  });

  it('leaves a client that removed an unknown layer holding the hub record, not re-pushing it', async () => {
    const hub = new SyncHub({});
    const handlers: ((message: string) => void)[] = [];
    const pending: Promise<void>[] = [];
    const sent: string[] = [];
    hub.addConnection({
      ...makeConn('pl', 'R'),
      send: (m) => handlers.forEach((h) => h(m)),
    });
    const ledger = new LayerLedger();
    const client = new SyncClient({
      store: new ElementStore(),
      clientId: 'pl',
      layers: { ledger, applyLayer: () => undefined },
      transport: {
        send: (m) => {
          sent.push(m);
          pending.push(hub.handleMessage('pl', m));
        },
        onMessage: (h) => {
          handlers.push(h);
          return () => undefined;
        },
        close: () => undefined,
      },
    });
    const settle = async (): Promise<void> => {
      while (pending.length > 0) await pending.shift();
    };
    client.start();
    await settle();

    client.publishLayerRemove('L9');
    await settle();
    expect(ledger.get('L9')).toEqual({ id: 'L9', version: 1, editor: 'hub' });

    sent.length = 0;
    await hub.handleMessage('pl', envelope('pl', { kind: 'request-snapshot' }));
    await settle();
    expect(sent.filter((m) => m.includes('L9'))).toEqual([]);
    client.stop();
    hub.close();
  });

  it('answers a failed publish of a player edit to a hidden layer exactly as for an unknown id', async () => {
    let fail = false;
    const failing = (): HubFanout => ({
      publish: () => (fail ? Promise.reject(new Error('down')) : undefined),
      subscribe: () => () => undefined,
    });
    const { hub, pl } = dmRoom({ fanout: failing(), authorizeLayer: () => true });
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'DM Secret')));
    const fresh = new SyncHub({ canReadLayer, fanout: failing() });
    const freshPl = admit(fresh, conn('pl', 'player'));
    fail = true;

    await expect(hub.handleMessage('pl', envelope('pl', upsert(5, 'pl', 'Mine')))).rejects.toThrow(
      'down',
    );
    await expect(
      fresh.handleMessage('pl', envelope('pl', upsert(5, 'pl', 'Mine'))),
    ).rejects.toThrow('down');

    expect(pl.sent).toEqual(freshPl.sent);
    expect(pl.sent).toHaveLength(1);
    hub.close();
    fresh.close();
  });

  it('answers a stale player edit of a hidden layer without its definition', async () => {
    const { hub, pl } = dmRoom();
    await hub.handleMessage('dm', envelope('dm', upsert(3, 'dm', 'DM Secret')));

    await hub.handleMessage('pl', envelope('pl', upsert(2, 'pl', 'Mine')));

    expect(frames(pl)).toEqual([
      { from: 'hub', op: { kind: 'layer-remove', id: 'L1', version: 2, editor: 'hub' } },
    ]);
    expect(has(pl, 'DM Secret')).toBe(false);
    hub.close();
  });

  it('stores and relays nothing when a player re-pushes the synthetic remove after reconnecting', async () => {
    const backend = new MemoryHubBackend();
    const { hub, dm, dm2, pl } = dmRoom({ backend });
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'Open')));
    await hub.handleMessage('dm', envelope('dm', upsert(2, 'dm', 'DM Secret')));
    hub.removeConnection('pl');
    const back = admit(hub, conn('pl2', 'player'));

    expect(await snapshot(hub, back)).not.toContain('DM Secret');
    dm.sent.length = 0;
    dm2.sent.length = 0;
    back.sent.length = 0;
    await hub.handleMessage(
      'pl2',
      envelope('pl2', { kind: 'layer-remove', id: 'L1', version: 2, editor: 'dm' }),
    );

    expect(await backend.getLayerRecord('R', 'L1')).toEqual({
      id: 'L1',
      version: 2,
      editor: 'dm',
      definition: def('DM Secret'),
    });
    expect(dm.sent).toEqual([]);
    expect(dm2.sent).toEqual([]);
    expect(has(back, 'DM Secret')).toBe(false);
    expect(pl.sent.some((m) => m.includes('DM Secret'))).toBe(false);
    hub.close();
  });

  it('keeps layer tombstones in every viewer snapshot', async () => {
    const { hub, dm2, pl } = dmRoom();
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'Gone', 'L0')));
    await hub.handleMessage(
      'dm',
      envelope('dm', { kind: 'layer-remove', id: 'L0', version: 2, editor: 'dm' }),
    );
    await hub.handleMessage('dm', envelope('dm', upsert(1, 'dm', 'DM Secret')));

    const layersOf = async (c: FakeConn): Promise<unknown> =>
      (JSON.parse(await snapshot(hub, c)) as { op: { layers?: unknown } }).op.layers;
    expect(await layersOf(pl)).toEqual([{ id: 'L0', version: 2, editor: 'dm' }]);
    expect(await layersOf(dm2)).toEqual([
      { id: 'L0', version: 2, editor: 'dm' },
      { id: 'L1', version: 1, editor: 'dm', definition: def('DM Secret') },
    ]);
    hub.close();
  });

  it('keeps delivering to the other viewers when canReadLayer throws for one', async () => {
    const hub = new SyncHub({
      canReadLayer: (ctx) => {
        if (ctx.userId === 'bad') throw new Error('policy failed');
        return canReadLayer(ctx);
      },
    });
    admit(hub, conn('sender', 'dm'));
    const v1 = admit(hub, conn('v1', 'dm'));
    const bad = admit(hub, conn('bad', 'dm', 'bad'));
    const v3 = admit(hub, conn('v3', 'dm'));

    await hub.handleMessage('sender', envelope('sender', upsert(1, 'sender', 'Open')));

    expect(has(v1, 'Open')).toBe(true);
    expect(bad.sent).toEqual([]);
    expect(has(v3, 'Open')).toBe(true);
    hub.close();
  });

  it('hides a layer from a viewer whose canReadLayer returns a Promise', async () => {
    const hub = new SyncHub({
      canReadLayer: ((ctx: Parameters<CanReadLayer>[0]) =>
        ctx.userId === 'async' ? Promise.resolve(true) : true) as unknown as CanReadLayer,
    });
    admit(hub, conn('sender', 'dm'));
    const v1 = admit(hub, conn('v1', 'dm'));
    const asyncViewer = admit(hub, conn('async', 'dm', 'async'));

    await hub.handleMessage('sender', envelope('sender', upsert(1, 'sender', 'Open')));

    expect(has(v1, 'Open')).toBe(true);
    expect(has(asyncViewer, 'Open')).toBe(false);
    expect(await snapshot(hub, asyncViewer)).not.toContain('Open');
    hub.close();
  });

  it('sends a layer-remove, never the new definition, to a viewer whose hook throws on a rename', async () => {
    const hub = new SyncHub({
      canReadLayer: (ctx) => {
        if (ctx.userId === 'bad' && ctx.layer.name === 'Renamed') throw new Error('policy failed');
        return canReadLayer(ctx);
      },
    });
    admit(hub, conn('sender', 'dm'));
    const v1 = admit(hub, conn('v1', 'dm'));
    const bad = admit(hub, conn('bad', 'dm', 'bad'));
    await hub.handleMessage('sender', envelope('sender', upsert(1, 'sender', 'Open')));
    bad.sent.length = 0;

    await hub.handleMessage('sender', envelope('sender', upsert(2, 'sender', 'Renamed')));

    expect(has(v1, 'Renamed')).toBe(true);
    expect(frames(bad)).toEqual([
      { from: 'sender', op: { kind: 'layer-remove', id: 'L1', version: 2, editor: 'sender' } },
    ]);
    hub.close();
  });

  it('answers a sender whose write lost to a hidden newer record as an unknown id', async () => {
    const backend = new MemoryHubBackend();
    const apply = backend.applyLayerRecord.bind(backend);
    backend.applyLayerRecord = async (room, record) => {
      // Another relay stores a newer hidden record between this hub's read and its write.
      await apply(room, { id: 'L1', version: 3, editor: 'dm', definition: def('DM Secret') });
      return apply(room, record);
    };
    const { hub, dm, pl } = dmRoom({ backend });
    await apply('R', { id: 'L1', version: 1, editor: 'dm', definition: def('Open') });

    await hub.handleMessage('pl', envelope('pl', upsert(2, 'pl', 'Open')));

    expect(frames(pl)).toEqual([
      { from: 'hub', op: { kind: 'layer-remove', id: 'L1', version: 2, editor: 'hub' } },
    ]);
    expect(has(pl, 'DM Secret')).toBe(false);
    expect(dm.sent).toEqual([]);
    hub.close();
  });
});

describe('plugin op filter', () => {
  const stub = (filterOp?: ServerSyncPlugin['filterOp']): ServerSyncPlugin => ({
    name: 'fog',
    ownedLegacyKinds: ['fog-meta', 'fog-patch'],
    async process(op, context, next) {
      if (op.kind !== 'fog-meta' && op.kind !== 'fog-patch') return next(op, context);
      return { accepted: op, corrections: [], locality: 'shared' };
    },
    filterOp,
  });
  const meta = (version: number): SyncOp => ({
    kind: 'fog-meta',
    record: { version, editor: 'gm' },
  });
  const withRole = (id: string, role: string, userId?: string): FakeConn => ({
    ...makeConn(id, 'R'),
    role,
    userId,
  });
  const ops = (conn: FakeConn): SyncOp[] =>
    conn.sent.map((frame) => (JSON.parse(frame) as { op: SyncOp }).op);
  const hideFromPlayer: ServerSyncPlugin['filterOp'] = (op, viewer) =>
    viewer.role === 'player' ? null : op;

  it('withholds a plugin op from a recipient whose filterOp returns null', async () => {
    const hub = new SyncHub({ plugins: [stub(hideFromPlayer)] });
    const gm = admit(hub, withRole('gm', 'gm'));
    const peer = admit(hub, withRole('gm2', 'gm'));
    const player = admit(hub, withRole('player', 'player'));

    await hub.handleMessage('gm', envelope('gm', meta(1)));

    expect(ops(peer).map((op) => op.kind)).toEqual(['fog-meta']);
    expect(player.sent).toEqual([]);
    expect(gm.sent).toEqual([]);
    hub.close();
  });

  it.each([
    ['before', true],
    ['after', false],
  ])(
    'sends a rewritten op to one role without changing another role bytes (player joins %s the gm peer)',
    async (_order, playerFirst) => {
      const rewrite: ServerSyncPlugin['filterOp'] = (op, viewer) =>
        viewer.role === 'player' && op.kind === 'fog-meta'
          ? { ...op, record: { ...op.record, version: 999 } }
          : op;
      const hub = new SyncHub({ plugins: [stub(rewrite)] });
      admit(hub, withRole('gm', 'gm'));
      const join = (id: string, role: string): FakeConn => admit(hub, withRole(id, role));
      let player: FakeConn;
      let peer: FakeConn;
      if (playerFirst) {
        player = join('player', 'player');
        peer = join('gm2', 'gm');
      } else {
        peer = join('gm2', 'gm');
        player = join('player', 'player');
      }

      await hub.handleMessage('gm', envelope('gm', meta(3)));

      expect(ops(player)).toEqual([{ kind: 'fog-meta', record: { version: 999, editor: 'gm' } }]);
      expect(ops(peer)).toEqual([meta(3)]);
      hub.close();
    },
  );

  it('skips only the recipient whose filterOp throws', async () => {
    const throwing: ServerSyncPlugin['filterOp'] = (op, viewer) => {
      if (viewer.role === 'player') throw new Error('boom');
      return op;
    };
    const hub = new SyncHub({ plugins: [stub(throwing)] });
    admit(hub, withRole('gm', 'gm'));
    const peer = admit(hub, withRole('gm2', 'gm'));
    const player = admit(hub, withRole('player', 'player'));

    await hub.handleMessage('gm', envelope('gm', meta(1)));
    await hub.handleMessage('gm', envelope('gm', meta(2)));

    expect(player.sent).toEqual([]);
    expect(ops(peer)).toEqual([meta(1), meta(2)]);
    hub.close();
  });

  it.each([
    [
      'a promise',
      (async (op: SyncOp) => op) as unknown as NonNullable<ServerSyncPlugin['filterOp']>,
    ],
    [
      'a thenable of the same kind',
      ((op: SyncOp) => ({ ...op, then: () => undefined })) as unknown as NonNullable<
        ServerSyncPlugin['filterOp']
      >,
    ],
    [
      'an op of another kind',
      ((): SyncOp => ({ kind: 'fog-patch', generation: 'g', tiles: [] })) as NonNullable<
        ServerSyncPlugin['filterOp']
      >,
    ],
  ])('withholds the frame when filterOp returns %s', async (_label, filterOp) => {
    const hub = new SyncHub({ plugins: [stub(filterOp)] });
    admit(hub, withRole('gm', 'gm'));
    const peer = admit(hub, withRole('gm2', 'gm'));

    await hub.handleMessage('gm', envelope('gm', meta(1)));

    expect(peer.sent).toEqual([]);
    hub.close();
  });

  it('filters per local peer on fanout', async () => {
    const bus = new InMemoryHubFanout();
    const hubA = new SyncHub({ instanceId: 'A', fanout: bus, plugins: [stub(hideFromPlayer)] });
    const hubB = new SyncHub({ instanceId: 'B', fanout: bus, plugins: [stub(hideFromPlayer)] });
    admit(hubA, withRole('gm', 'gm'));
    const peer = admit(hubB, withRole('gm2', 'gm'));
    const player = admit(hubB, withRole('player', 'player'));

    await hubA.handleMessage('gm', envelope('gm', meta(1)));
    await vi.waitFor(() => expect(peer.sent).toHaveLength(1));

    expect(ops(peer)).toEqual([meta(1)]);
    expect(player.sent).toEqual([]);
    hubA.close();
    hubB.close();
  });

  it('sends a denied writer correction through filterOp', async () => {
    const denying: ServerSyncPlugin = {
      ...stub(hideFromPlayer),
      async process(op) {
        return { accepted: null, corrections: [op] };
      },
    };
    const hub = new SyncHub({ plugins: [denying] });
    const gm = admit(hub, withRole('gm', 'gm'));
    const player = admit(hub, withRole('player', 'player'));

    await hub.handleMessage('player', envelope('player', meta(1)));
    await hub.handleMessage('gm', envelope('gm', meta(2)));

    expect(player.sent).toEqual([]);
    expect(gm.sent).toEqual([envelope('hub', meta(2))]);
    hub.close();
  });

  it('passes room to filterOp and filterSnapshot', async () => {
    const viewers: PluginViewer[] = [];
    const hub = new SyncHub({
      plugins: [
        {
          ...stub((op, viewer) => {
            viewers.push(viewer);
            return op;
          }),
          snapshot: async () => ({ pluginName: 'fog', version: 1, data: {} }),
          filterSnapshot: (snapshot, viewer) => {
            viewers.push(viewer);
            return snapshot;
          },
        },
      ],
    });
    admit(hub, withRole('gm', 'gm', 'u-gm'));
    admit(hub, withRole('player', 'player', 'u-player'));

    await hub.handleMessage('gm', envelope('gm', meta(1)));
    await hub.handleMessage('player', envelope('player', { kind: 'request-snapshot' }));

    const expected = { userId: 'u-player', role: 'player', room: 'R' };
    expect(viewers).toEqual([expected, expected]);
    hub.close();
  });

  it('sends identical frames when the owner has no filterOp', async () => {
    const hub = new SyncHub({ plugins: [stub(undefined)] });
    admit(hub, withRole('gm', 'gm'));
    const peer = admit(hub, withRole('gm2', 'gm'));
    const player = admit(hub, withRole('player', 'player'));
    const op = meta(1);

    await hub.handleMessage('gm', envelope('gm', op));

    const expected = JSON.stringify({ from: 'gm', op });
    expect(peer.sent).toEqual([expected]);
    expect(player.sent).toEqual([expected]);
    hub.close();
  });

  it('withholds a relayed extension op from a recipient whose filterOp returns null', async () => {
    const kind = createExtensionKind<{ value: number }>({
      extensionKind: 'test:filtered',
      codec: {
        validate: (payload): payload is { value: number } =>
          typeof payload === 'object' &&
          payload !== null &&
          typeof (payload as { value?: unknown }).value === 'number',
      },
    });
    const hub = new SyncHub({
      plugins: [
        {
          name: 'filtered',
          registerExtensionKinds(registry) {
            registry.register(kind, async (op) => ({ accepted: op, corrections: [] }));
          },
          filterOp: hideFromPlayer,
        },
      ],
    });
    const capabilities = createCurrentCapabilities(['test:filtered']);
    admit(hub, withRole('gm', 'gm'), capabilities);
    const peer = admit(hub, withRole('gm2', 'gm'), capabilities);
    const player = admit(hub, withRole('player', 'player'), capabilities);
    const op: SyncOp = { kind: 'extension', extensionKind: 'test:filtered', payload: { value: 1 } };

    await hub.handleMessage('gm', envelope('gm', op));

    expect(ops(peer)).toEqual([op]);
    expect(player.sent).toEqual([]);
    hub.close();
  });
});

describe('a throwing write hook denies its op', () => {
  const batching = { ...createCurrentCapabilities([]), opBatching: 1 as const };
  const canRead = ({ role, audience }: { role?: string; audience: string | undefined }): boolean =>
    audience !== 'dm' || role === 'dm';
  const canReadLayer: CanReadLayer = ({ role, layer }) =>
    role === 'dm' || layer.name !== 'DM Secret';
  const shape = (
    id: string,
    version = 1,
    extra: Partial<Extract<SyncElement, { type: 'shape' }>> = {},
  ): SyncElement => ({
    ...v2Shape({ position: { x: version, y: 0 }, size: { w: 1, h: 1 } }),
    id,
    version,
    ...extra,
  });
  const up = (element: SyncElement): BatchOp => ({ kind: 'upsert', element });
  const frames = (c: FakeConn): unknown[] => c.sent.map((m) => JSON.parse(m) as unknown);
  const boom = new Error('hook failed');
  const fail = (how: 'throws' | 'rejects'): Promise<boolean> => {
    if (how === 'throws') throw boom;
    return Promise.reject(boom);
  };
  const layerDef = (id: string, name: string): Layer => ({
    id,
    name,
    visible: true,
    locked: false,
    order: 0,
    opacity: 1,
  });
  const layerUpsert = (id: string, name: string, version: number, editor: string): SyncOp => ({
    kind: 'layer-upsert',
    layer: layerDef(id, name),
    version,
    editor,
  });
  const secret = shape('secret', 1, { audience: 'dm', ownerId: 'dm-owner', fillColor: '#c0ffee' });

  function room(options: SyncHubOptions) {
    const backend = new MemoryHubBackend();
    const fanout = new InMemoryHubFanout();
    const published: { op: SyncOp }[] = [];
    fanout.subscribe((payload) => published.push(JSON.parse(payload) as { op: SyncOp }));
    const errors: { where: string; error: unknown }[] = [];
    const hub = new SyncHub({
      backend,
      fanout,
      onEvent: (event) => {
        if (event.type === 'error') errors.push({ where: event.where, error: event.error });
      },
      ...options,
    });
    const sender = admit(hub, { ...makeConn('S', 'R'), userId: 'S', role: 'player' }, batching);
    const peer = admit(hub, { ...makeConn('P', 'R'), userId: 'P', role: 'dm' }, batching);
    return { hub, backend, published, errors, sender, peer };
  }

  const readFiltered = {
    canRead,
    canReadLayer,
    resolvePresenceAudience: () => undefined,
  } satisfies SyncHubOptions;

  it.each([
    ['throws', false],
    ['throws', true],
    ['rejects', false],
    ['rejects', true],
  ] as const)(
    'an authorize that %s denies only its op of a batch (stored before: %s)',
    async (how, existing) => {
      const { hub, backend, published, errors, sender, peer } = room({
        authorize: ({ op }) => (op.kind === 'upsert' && op.element.id === 'bad' ? fail(how) : true),
      });
      const stored = shape('bad', 1, { ownerId: 'O' });
      if (existing) await backend.applyElement('R', { kind: 'upsert', element: stored }, null);

      await expect(
        hub.handleMessage(
          'S',
          envelope('S', {
            kind: 'batch',
            ops: [up(shape('a')), up(shape('bad', 2)), up(shape('b'))],
          }),
        ),
      ).resolves.toBeUndefined();

      expect(await storedElement(backend, 'R', 'a')).toEqual(shape('a', 1, { ownerId: 'S' }));
      expect(await storedElement(backend, 'R', 'b')).toEqual(shape('b', 1, { ownerId: 'S' }));
      expect(await storedElement(backend, 'R', 'bad')).toEqual(existing ? stored : undefined);
      expect(frames(peer)).toEqual([
        { from: 'S', op: { kind: 'batch', ops: [up(shape('a')), up(shape('b'))] } },
      ]);
      expect(published.map(({ op }) => (op.kind === 'upsert' ? op.element.id : op.kind))).toEqual([
        'a',
        'b',
      ]);
      expect(frames(sender)).toEqual([
        {
          from: 'hub',
          op: existing
            ? { kind: 'upsert', element: publicView(stored) }
            : { kind: 'remove', id: 'bad', version: 2, editor: 'hub' },
        },
      ]);
      expect(errors).toEqual([{ where: 'authorize', error: boom }]);
      hub.close();
    },
  );

  it.each([
    ['throws', () => boom, false],
    ['returns a promise', () => expect.any(TypeError), true],
    ['returns a rejecting promise', () => expect.any(TypeError), false],
  ] as const)(
    'a resolveAudience that %s denies only its op of a batch',
    async (how, expectedError, resolves) => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      const resolveAudience = (({ element }: { element: SyncElement }) => {
        if (element.id !== 'bad') return element.audience;
        if (how === 'throws') throw boom;
        return resolves ? Promise.resolve('dm') : Promise.reject(boom);
      }) as unknown as ResolveAudience;
      const { hub, backend, published, errors, sender, peer } = room({
        authorize: () => true,
        resolveAudience,
      });

      await expect(
        hub.handleMessage(
          'S',
          envelope('S', {
            kind: 'batch',
            ops: [up(shape('a')), up(shape('bad', 2)), up(shape('b'))],
          }),
        ),
      ).resolves.toBeUndefined();
      await new Promise((resolve) => setImmediate(resolve));
      process.off('unhandledRejection', onUnhandled);

      expect(unhandled).toEqual([]);
      expect(await storedElement(backend, 'R', 'bad')).toBeUndefined();
      expect(await storedElement(backend, 'R', 'b')).toEqual(shape('b', 1, { ownerId: 'S' }));
      expect(frames(peer)).toEqual([
        { from: 'S', op: { kind: 'batch', ops: [up(shape('a')), up(shape('b'))] } },
      ]);
      expect(published).toHaveLength(2);
      expect(frames(sender)).toEqual([
        { from: 'hub', op: { kind: 'remove', id: 'bad', version: 2, editor: 'hub' } },
      ]);
      expect(errors).toEqual([{ where: 'resolveAudience', error: expectedError() }]);
      hub.close();
    },
  );

  it.each([
    [
      'authorize',
      {
        authorize: (): Promise<boolean> => fail('throws'),
        resolveAudience: (): undefined => undefined,
      },
    ],
    [
      'resolveAudience',
      {
        authorize: (): boolean => true,
        resolveAudience: () => {
          throw boom;
        },
      },
    ],
  ] as const)(
    'a throwing %s answers an element the sender cannot read with a bare remove',
    async (where, hooks) => {
      const { hub, backend, errors, sender } = room({ ...readFiltered, ...hooks });
      await backend.applyElement('R', { kind: 'upsert', element: secret }, null);

      await hub.handleMessage('S', envelope('S', { kind: 'upsert', element: shape('secret', 2) }));

      expect(frames(sender)).toEqual([
        { from: 'hub', op: { kind: 'remove', id: 'secret', version: 1, editor: 'hub' } },
      ]);
      const raw = sender.sent.join('');
      expect(raw).not.toContain('#c0ffee');
      expect(raw).not.toContain('"audience"');
      expect(raw).not.toContain('dm-owner');
      expect(await storedElement(backend, 'R', 'secret')).toEqual(secret);
      expect(errors).toEqual([{ where, error: boom }]);
      hub.close();
    },
  );

  it.each(['throws', 'rejects'] as const)(
    'an authorize that %s keeps a removed element and a cleared room',
    async (how) => {
      const { hub, backend, published, errors, sender, peer } = room({
        ...readFiltered,
        ...trustClients,
        authorize: () => fail(how),
      });
      const kept = shape('kept', 1, { ownerId: 'O' });
      await backend.applyElement('R', { kind: 'upsert', element: kept }, null);
      await backend.applyElement('R', { kind: 'upsert', element: secret }, null);

      await hub.handleMessage('S', envelope('S', v2Remove('kept')));
      await expect(
        hub.handleMessage('S', envelope('S-clear', { kind: 'clear' })),
      ).resolves.toBeUndefined();

      expect((await backend.snapshot('R')).elements).toEqual([kept, secret]);
      expect(frames(sender)).toEqual([
        { from: 'hub', op: { kind: 'upsert', element: publicView(kept) } },
        {
          from: 'hub',
          op: {
            kind: 'snapshot',
            to: 'S-clear',
            elements: [publicView(kept)],
            layerStoreId: expect.any(String),
          },
        },
      ]);
      expect(peer.sent).toEqual([]);
      expect(published).toEqual([]);
      expect(errors).toEqual([
        { where: 'authorize', error: boom },
        { where: 'authorize', error: boom },
      ]);
      hub.close();
    },
  );

  it.each(['throws', 'rejects'] as const)(
    'an authorizeLayer that %s stores, publishes and relays nothing and corrects the sender',
    async (how) => {
      const { hub, backend, published, errors, sender, peer } = room({
        canReadLayer,
        authorizeLayer: () => fail(how),
      });
      const open = { id: 'L1', version: 1, editor: 'dm', definition: layerDef('L1', 'Open') };
      const hidden = {
        id: 'L2',
        version: 1,
        editor: 'dm',
        definition: layerDef('L2', 'DM Secret'),
      };
      await backend.applyLayerRecord('R', open);
      await backend.applyLayerRecord('R', hidden);
      const fresh = room({ canReadLayer, authorizeLayer: () => fail(how) });

      await hub.handleMessage('S', envelope('S', layerUpsert('L1', 'Mine', 2, 'S')));
      await hub.handleMessage('S', envelope('S', layerUpsert('L9', 'New', 1, 'S')));
      await expect(
        hub.handleMessage('S', envelope('S', layerUpsert('L2', 'Mine', 5, 'S'))),
      ).resolves.toBeUndefined();
      await fresh.hub.handleMessage('S', envelope('S', layerUpsert('L2', 'Mine', 5, 'S')));

      expect(frames(sender)).toEqual([
        { from: 'hub', op: layerUpsert('L1', 'Open', 1, 'dm') },
        { from: 'hub', op: { kind: 'layer-remove', id: 'L9', version: 1, editor: 'hub' } },
        { from: 'hub', op: { kind: 'layer-remove', id: 'L2', version: 5, editor: 'hub' } },
      ]);
      expect(sender.sent[2]).toEqual(fresh.sender.sent[0]);
      expect(await backend.layerRecords('R')).toEqual([open, hidden]);
      expect(peer.sent).toEqual([]);
      expect(published).toEqual([]);
      expect(errors).toEqual([
        { where: 'authorizeLayer', error: boom },
        { where: 'authorizeLayer', error: boom },
        { where: 'authorizeLayer', error: boom },
      ]);
      hub.close();
      fresh.hub.close();
    },
  );

  it('denies the same way when the onEvent hook throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { hub, backend, sender, peer } = room({
      authorize: ({ op }) =>
        op.kind === 'upsert' && op.element.id === 'bad' ? fail('throws') : true,
      onEvent: () => {
        throw new Error('host hook');
      },
    });

    await expect(
      hub.handleMessage(
        'S',
        envelope('S', { kind: 'batch', ops: [up(shape('a')), up(shape('bad')), up(shape('b'))] }),
      ),
    ).resolves.toBeUndefined();

    expect(await storedElement(backend, 'R', 'bad')).toBeUndefined();
    expect(await storedElement(backend, 'R', 'b')).toEqual(shape('b', 1, { ownerId: 'S' }));
    expect(frames(peer)).toEqual([
      { from: 'S', op: { kind: 'batch', ops: [up(shape('a')), up(shape('b'))] } },
    ]);
    expect(frames(sender)).toEqual([
      { from: 'hub', op: { kind: 'remove', id: 'bad', version: 1, editor: 'hub' } },
    ]);
    error.mockRestore();
    hub.close();
  });
});

describe('layer record limits', () => {
  const def = (id: string, name = id): Layer => ({
    id,
    name,
    visible: true,
    locked: false,
    order: 0,
    opacity: 1,
  });
  const create = (id: string, version = 1, name = id): SyncOp => ({
    kind: 'layer-upsert',
    layer: def(id, name),
    version,
    editor: 'ca',
  });
  const drop = (id: string, version: number): SyncOp => ({
    kind: 'layer-remove',
    id,
    version,
    editor: 'ca',
  });
  const stored = (id: string, version = 1, name = id): LayerRecord => ({
    id,
    version,
    editor: 'ca',
    definition: def(id, name),
  });
  const refusal = (id: string, version = 1) => ({
    from: 'hub',
    op: { kind: 'layer-remove', id, version, editor: 'hub' },
  });
  const elementOp: SyncOp = { kind: 'upsert', element: sampleEl() };
  const frames = (conn: FakeConn) =>
    conn.sent.map((m) => JSON.parse(m) as { from: string; op: SyncOp });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const elementsOnly = (inner = new MemoryHubBackend()): HubBackend => ({
    snapshot: (r) => inner.snapshot(r),
    getRecord: (r, id) => inner.getRecord(r, id),
    applyElement: (r, write, expected) => inner.applyElement(r, write, expected),
  });

  function room(options: SyncHubOptions = {}, backend = new MemoryHubBackend()) {
    const published: string[] = [];
    const bus = new InMemoryHubFanout();
    const fanout: HubFanout = {
      publish: (payload) => {
        published.push(payload);
        bus.publish(payload);
      },
      subscribe: (handler) => bus.subscribe(handler),
    };
    const events: unknown[] = [];
    const hub = new SyncHub({
      backend,
      fanout,
      instanceId: 'self',
      onEvent: (event) => events.push(event),
      ...options,
    });
    const a = admit(hub, makeConn('A', 'R'));
    const b = admit(hub, makeConn('B', 'R'));
    const send = (op: SyncOp) => hub.handleMessage('A', envelope('ca', op));
    const fromFanout = (op: unknown) =>
      bus.publish(JSON.stringify({ o: 'other', room: 'R', from: 'x', op }));
    const quotas = () =>
      events.filter((event) => (event as { type: string }).type === 'layer-quota');
    const clearSent = (): void => {
      a.sent.length = 0;
      b.sent.length = 0;
      published.length = 0;
      events.length = 0;
    };
    return { hub, backend, a, b, send, fromFanout, published, events, quotas, clearSent };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['two layer upserts', create('L1'), create('L2')],
    ['two layer removes', drop('L1', 2), drop('L2', 2)],
    ['a layer op after an element op', elementOp, create('L1')],
    ['an element op after a layer op', create('L1'), elementOp],
  ])('charges layer ops against the op budget: %s', async (_name, first, second) => {
    vi.useFakeTimers();
    const events: unknown[] = [];
    const hub = new SyncHub({ opsPerSecond: 1, opBurst: 1, onEvent: (e) => events.push(e) });
    const close = vi.fn();
    admit(hub, { ...makeConn('A', 'R'), close });

    await hub.handleMessage('A', envelope('ca', first));
    expect(close).not.toHaveBeenCalled();
    await hub.handleMessage('A', envelope('ca', second));

    expect(close).toHaveBeenCalledWith(4408);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'limit', kind: 'op-rate', connectionId: 'A', room: 'R' }),
    );
    hub.close();
  });

  it('refuses a new layer id past maxLayersPerRoom to the sender only', async () => {
    const { hub, backend, a, b, send, published, quotas, clearSent } = room({
      maxLayersPerRoom: 2,
    });
    await send(create('L1'));
    await send(create('L2'));
    clearSent();

    await send(create('L3'));

    expect(await backend.getLayerRecord('R', 'L3')).toBeUndefined();
    expect(b.sent).toEqual([]);
    expect(published).toEqual([]);
    expect(frames(a)).toEqual([refusal('L3')]);
    expect(quotas()).toEqual([
      { type: 'layer-quota', connectionId: 'A', room: 'R', count: 2, at: expect.any(Number) },
    ]);
    hub.close();
  });

  it('updates, removes and re-creates stored ids at the cap', async () => {
    const { hub, backend, b, send, quotas } = room({ maxLayersPerRoom: 2 });
    await send(create('L1'));
    await send(create('L2'));
    b.sent.length = 0;

    await send(create('L1', 2, 'renamed'));
    await send(drop('L2', 2));
    await send(create('L2', 3, 'back'));

    expect(frames(b).map((f) => f.op)).toEqual([
      create('L1', 2, 'renamed'),
      drop('L2', 2),
      create('L2', 3, 'back'),
    ]);
    expect(await backend.layerRecords('R')).toEqual([
      stored('L1', 2, 'renamed'),
      stored('L2', 3, 'back'),
    ]);
    expect(quotas()).toEqual([]);
    hub.close();
  });

  it('bounds create/remove churn over new ids by the cap', async () => {
    const { hub, backend, send } = room({ maxLayersPerRoom: 2 });
    for (let i = 0; i < 10; i++) {
      await send(create(`n${i}`));
      await send(drop(`n${i}`, 2));
    }
    expect(await backend.layerRecords('R')).toEqual([
      { id: 'n0', version: 2, editor: 'ca' },
      { id: 'n1', version: 2, editor: 'ca' },
    ]);
    hub.close();
  });

  it.each([
    ['below the cap', []],
    ['at the cap', ['L1', 'L2']],
  ])('answers a layer-remove of an id with no record %s and keeps nothing', async (_name, ids) => {
    const { hub, backend, a, b, send, published, events, clearSent } = room({
      maxLayersPerRoom: 2,
    });
    for (const id of ids) await send(create(id));
    clearSent();

    await send(drop('ghost', 7));

    expect(await backend.getLayerRecord('R', 'ghost')).toBeUndefined();
    expect(frames(a)).toEqual([refusal('ghost', 7)]);
    expect(b.sent).toEqual([]);
    expect(published).toEqual([]);
    expect(events).toEqual([]);
    hub.close();
  });

  it('stores a fanout removal of an unknown id below the cap only, and relays both', async () => {
    const { hub, backend, b, send, fromFanout } = room({ maxLayersPerRoom: 2 });
    await send(create('L1'));
    b.sent.length = 0;

    fromFanout(drop('Z1', 3));
    await vi.waitFor(async () => expect(await backend.getLayerRecord('R', 'Z1')).toBeDefined());
    fromFanout(drop('Z2', 3));
    fromFanout(create('Z3'));
    await settle();

    expect(await backend.layerRecords('R')).toEqual([
      stored('L1'),
      { id: 'Z1', version: 3, editor: 'ca' },
    ]);
    expect(frames(b).map((f) => f.op)).toEqual([drop('Z1', 3), drop('Z2', 3), create('Z3')]);
    hub.close();
  });

  it('accepts a create at the cap once a stored removal has expired, without a snapshot', async () => {
    let now = 0;
    const backend = new MemoryHubBackend({ tombstoneRetentionMs: 1000, now: () => now });
    const { hub, b, send, quotas } = room({ maxLayersPerRoom: 2 }, backend);
    await send(create('L1'));
    await send(create('L2'));
    await send(drop('L2', 2));
    now = 1001;
    b.sent.length = 0;

    await send(create('L3'));

    expect(frames(b).map((f) => f.op)).toEqual([create('L3')]);
    expect(await backend.getLayerRecord('R', 'L3')).toBeDefined();
    expect(quotas()).toEqual([]);
    hub.close();
  });

  it('reads all layer records at most once per 10 s per room while refusing creates', async () => {
    vi.useFakeTimers();
    const backend = new MemoryHubBackend();
    const { hub, send, quotas } = room({ maxLayersPerRoom: 2 }, backend);
    await send(create('L1'));
    await send(create('L2'));
    const reads = vi.spyOn(backend, 'layerRecords');

    for (let i = 0; i < 5; i++) await send(create(`x${i}`));
    expect(reads).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(9_999);
    await send(create('y'));
    expect(reads).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await send(create('z'));
    expect(reads).toHaveBeenCalledTimes(2);

    hub.removeConnection('A');
    hub.removeConnection('B');
    admit(hub, makeConn('A', 'R'));
    await send(create('w'));
    expect(reads).toHaveBeenCalledTimes(3);
    expect(quotas()).toHaveLength(8);
    hub.close();
  });

  it('keeps the next sweep due after refusing a fanout op at the cap in a room without members', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let now = 0;
    const backend = new MemoryHubBackend({ tombstoneRetentionMs: 1000, now: () => now });
    await backend.applyLayerRecord('R', stored('L1'));
    await backend.applyLayerRecord('R', stored('L2'));
    const bus = new InMemoryHubFanout();
    const hub = new SyncHub({ backend, fanout: bus, instanceId: 'self', maxLayersPerRoom: 2 });

    bus.publish(JSON.stringify({ o: 'other', room: 'R', from: 'x', op: create('Z1') }));
    await settle();
    expect(await backend.getLayerRecord('R', 'Z1')).toBeUndefined();
    await backend.applyLayerRecord('R', { id: 'L2', version: 2, editor: 'ca' });
    now = 1001;
    admit(hub, makeConn('A', 'R'));

    await hub.handleMessage('A', envelope('ca', create('L3')));

    expect(await backend.getLayerRecord('R', 'L3')).toBeDefined();
    hub.close();
  });

  it('caps layers across two hubs on one backend and keeps one record of a relayed update', async () => {
    const backend = new MemoryHubBackend();
    const bus = new InMemoryHubFanout();
    const hubs = ['h1', 'h2'].map(
      (instanceId) => new SyncHub({ backend, fanout: bus, instanceId, maxLayersPerRoom: 2 }),
    );
    const [h1, h2] = hubs;
    if (!h1 || !h2) throw new Error('two hubs');
    const a = admit(h1, makeConn('A', 'R'));
    const b = admit(h2, makeConn('B', 'R'));
    const layersSeenBy = async (hub: SyncHub, conn: FakeConn) => {
      conn.sent.length = 0;
      await hub.handleMessage(conn.id, envelope(conn.id, { kind: 'request-snapshot' }));
      return frames(conn).flatMap((f) => (f.op.kind === 'snapshot' ? (f.op.layers ?? []) : []));
    };

    await h1.handleMessage('A', envelope('ca', create('L1')));
    await h2.handleMessage('B', envelope('cb', create('L2')));
    await settle();
    const both = [stored('L1'), stored('L2')];
    expect(await layersSeenBy(h1, a)).toEqual(both);
    expect(await layersSeenBy(h2, b)).toEqual(both);

    a.sent.length = 0;
    b.sent.length = 0;
    await h1.handleMessage('A', envelope('ca', create('L3')));
    await h2.handleMessage('B', envelope('cb', create('L4')));
    await settle();
    expect(frames(a)).toEqual([refusal('L3')]);
    expect(frames(b)).toEqual([refusal('L4')]);

    b.sent.length = 0;
    await h1.handleMessage('A', envelope('ca', create('L1', 2, 'renamed')));
    await settle();
    expect(frames(b).map((f) => f.op)).toEqual([create('L1', 2, 'renamed')]);
    expect(await backend.layerRecords('R')).toEqual([stored('L1', 2, 'renamed'), stored('L2')]);
    for (const hub of hubs) hub.close();
  });

  it('refuses layer record 1001 by default', async () => {
    const { hub, backend, send, quotas } = room();
    for (let i = 0; i < 1001; i++) await send(create(`L${i}`));
    expect(await backend.getLayerRecord('R', 'L999')).toBeDefined();
    expect(await backend.getLayerRecord('R', 'L1000')).toBeUndefined();
    expect(quotas()).toHaveLength(1);
    hub.close();
  });

  it('accepts maxLayersPerRoom Infinity', async () => {
    const { hub, backend, send, quotas } = room({ maxLayersPerRoom: Infinity });
    for (let i = 0; i < 1001; i++) await send(create(`L${i}`));
    expect(await backend.getLayerRecord('R', 'L1000')).toBeDefined();
    expect(quotas()).toEqual([]);
    hub.close();
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects maxLayersPerRoom %s', (value) => {
    expect(() => new SyncHub({ maxLayersPerRoom: value })).toThrow(RangeError);
  });

  it('caps layers with a backend that has no layer methods', async () => {
    const { hub, a, b, send, quotas, clearSent } = room({
      backend: elementsOnly(),
      maxLayersPerRoom: 2,
    });
    await send(create('L1'));
    await send(drop('L1', 2));
    await send(create('L2'));
    clearSent();

    await send(create('L3'));

    expect(b.sent).toEqual([]);
    expect(frames(a)).toEqual([refusal('L3')]);
    expect(quotas()).toHaveLength(1);
    hub.close();
  });

  it('keeps a removal in its own layer store past 7 days and refuses an older upsert', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { hub, a, b, send, clearSent } = room({ backend: elementsOnly() });
    await send(create('L1'));
    await send(drop('L1', 2));
    vi.setSystemTime(Date.now() + 8 * 86_400_000);
    clearSent();

    await send({ kind: 'request-snapshot' });
    const snapshot = frames(a).find((f) => f.op.kind === 'snapshot')?.op;
    expect(snapshot?.kind === 'snapshot' ? snapshot.layers : undefined).toEqual([
      { id: 'L1', version: 2, editor: 'ca' },
    ]);
    clearSent();

    await send(create('L1'));

    expect(b.sent).toEqual([]);
    expect(frames(a).map((f) => f.op)).toEqual([drop('L1', 2)]);
    hub.close();
  });

  describe('unknown fields', () => {
    const junk = 'j'.repeat(500_000);
    const padded = {
      kind: 'layer-upsert',
      layer: { ...def('L1'), junk },
      version: 1,
      editor: 'ca',
      junk,
    };

    it('drops them from the stored record, the relay, the fanout payload and snapshots', async () => {
      const { hub, backend, a, b, published } = room();
      await hub.handleMessage('A', JSON.stringify({ from: 'ca', op: padded }));
      await hub.handleMessage('A', envelope('ca', { kind: 'request-snapshot' }));

      expect(await backend.getLayerRecord('R', 'L1')).toEqual(stored('L1'));
      expect(frames(b)).toEqual([{ from: 'A', op: create('L1') }]);
      expect(published.join('')).not.toContain('jjj');
      expect(published).toHaveLength(1);
      expect(a.sent.join('')).not.toContain('jjj');
      expect(a.sent.join('')).toContain('"layers"');
      hub.close();
    });

    it('drops them from records already in the backend', async () => {
      const backend = new MemoryHubBackend();
      const definition = { ...def('L1'), junk };
      const stored: LayerRecord = { id: 'L1', version: 5, editor: 'old', definition };
      const stamped = { ...stored, removedAt: 3 };
      await backend.applyLayerRecord('R', stamped);
      const { hub, a, send } = room({}, backend);

      await send(create('L1', 2));
      await hub.handleMessage('A', envelope('ca', { kind: 'request-snapshot' }));

      expect(frames(a).map((f) => f.op)).toEqual([
        { kind: 'layer-upsert', layer: def('L1'), version: 5, editor: 'old' },
        {
          kind: 'snapshot',
          to: 'ca',
          elements: [],
          layers: [{ id: 'L1', version: 5, editor: 'old', definition: def('L1') }],
          layerStoreId: expect.any(String),
        },
      ]);
      hub.close();
    });

    it('stores a fanout op trimmed, and not at all for a new id at the cap', async () => {
      const { hub, backend, b, send, fromFanout } = room({ maxLayersPerRoom: 2 });
      await send(create('L0'));
      b.sent.length = 0;
      fromFanout(padded);
      await vi.waitFor(async () => expect(await backend.getLayerRecord('R', 'L1')).toBeDefined());
      fromFanout({ ...padded, layer: { ...def('L2'), junk } });
      await settle();

      expect(await backend.layerRecords('R')).toEqual([stored('L0'), stored('L1')]);
      expect(b.sent.join('')).not.toContain('jjj');
      expect(frames(b).map((f) => f.op)).toEqual([create('L1'), create('L2')]);
      hub.close();
    });
  });

  describe('capability frame', () => {
    const capabilityReply = (backend?: HubBackend) => {
      const hub = new SyncHub(backend ? { backend } : {});
      const conn = admit(hub, makeConn('A', 'R'), createCurrentCapabilities([]), false);
      hub.close();
      return (JSON.parse(conn.sent[0] ?? '') as { op: { capabilities: SyncCapabilities } }).op
        .capabilities;
    };
    const inner = new MemoryHubBackend();

    it.each([
      ['the default backend', undefined, 604_800_000],
      ['a memory backend', new MemoryHubBackend({ tombstoneRetentionMs: 1234 }), 1234],
      ['a backend without layer methods', elementsOnly(inner), undefined],
      [
        'a backend with layer methods but no retention',
        {
          ...elementsOnly(inner),
          layerRecords: (r: string) => inner.layerRecords(r),
          getLayerRecord: (r: string, id: string) => inner.getLayerRecord(r, id),
          applyLayerRecord: (r: string, record: LayerRecord) => inner.applyLayerRecord(r, record),
        },
        undefined,
      ],
    ])('advertises tombstoneRetentionMs from %s', (_name, backend, expected) => {
      const capabilities = capabilityReply(backend);
      expect(capabilities.tombstoneRetentionMs).toBe(expected);
      expect('tombstoneRetentionMs' in capabilities).toBe(expected !== undefined);
    });
  });
});
