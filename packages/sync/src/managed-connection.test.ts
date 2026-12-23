import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ElementStore, createNote, type Layer } from '@fieldnotes/core';
import { FogManager, fogEncodeBase64 } from '@fieldnotes/vtt';
import { createFogClientPlugin } from '@fieldnotes/vtt/sync';
import { createManagedSyncConnection } from './managed-connection';
import type {
  ManagedSyncConnection,
  ManagedSyncConnectionOptions,
  ManagedSyncStatus,
  ManagedSyncTransport,
} from './managed-connection';
import type { RemoteLayerUpdate } from './sync-client';
import type { ClientSyncPlugin } from './sync-plugin';
import type { SyncCapabilities, SyncOp } from './protocol';
import { createCurrentCapabilities } from './capabilities';

class FakeTransport implements ManagedSyncTransport {
  readonly sent: string[] = [];
  closed = false;
  autoAdmit = true;
  private admitted = false;
  private readonly messageHandlers = new Set<(message: string) => void>();
  private readonly reconnectHandlers = new Set<() => void>();
  private readonly closeHandlers = new Set<(code: number, reason: string) => void>();

  constructor(readonly url: string) {}

  send(message: string): void {
    this.sent.push(message);
  }

  onMessage(handler: (message: string) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onReconnect(handler: () => void): () => void {
    this.reconnectHandlers.add(handler);
    return () => this.reconnectHandlers.delete(handler);
  }

  onClose(handler: (code: number, reason: string) => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  close(): void {
    this.closed = true;
    this.messageHandlers.clear();
    this.reconnectHandlers.clear();
    this.closeHandlers.clear();
  }

  emitMessage(raw: string): void {
    const envelope = JSON.parse(raw) as { from: string; op: { kind: string } };
    if (this.autoAdmit && !this.admitted && envelope.op.kind === 'snapshot') {
      this.admitted = true;
      const capabilities = JSON.stringify({
        from: 'hub',
        op: { kind: 'capabilities', capabilities: createCurrentCapabilities([]) },
      });
      for (const handler of [...this.messageHandlers]) handler(capabilities);
    }
    for (const handler of [...this.messageHandlers]) handler(raw);
  }

  emitReconnect(frame?: string): void {
    this.admitted = false;
    for (const handler of [...this.reconnectHandlers]) handler();
    if (frame) this.emitMessage(frame);
  }

  emitClose(code: number, reason = ''): void {
    for (const handler of [...this.closeHandlers]) handler(code, reason);
  }

  /** Snapshot of currently registered close handlers, for stale-event tests. */
  captureCloseHandlers(): ((code: number, reason: string) => void)[] {
    return [...this.closeHandlers];
  }
}

function envelope(from: string, op: SyncOp): string {
  return JSON.stringify({ from, op });
}

function snapshotFor(clientId: string, elements: unknown[] = []): string {
  return envelope('hub', { kind: 'snapshot', to: clientId, elements } as SyncOp);
}

const CLIENT_ID = 'user-1';

describe('createManagedSyncConnection', () => {
  let store: ElementStore;
  let statuses: ManagedSyncStatus[];
  let transports: FakeTransport[];
  let resolveUrl: ReturnType<typeof vi.fn<() => Promise<string | null>>>;
  let connection: ManagedSyncConnection | null;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new ElementStore();
    statuses = [];
    transports = [];
    resolveUrl = vi.fn<() => Promise<string | null>>(() => Promise.resolve('ws://relay/a'));
    connection = null;
  });

  afterEach(() => {
    connection?.stop();
    connection = null;
    vi.useRealTimers();
  });

  it('passes protocols from a structured resolveUrl result to the transport factory', async () => {
    const factory = vi.fn((url: string, protocols?: readonly string[]) => {
      const t = new FakeTransport(url);
      transports.push(t);
      void protocols;
      return t;
    });
    start({
      resolveUrl: () => ({
        url: 'ws://relay/b',
        protocols: ['fieldnotes-sync', 'fieldnotes-bearer.t'],
      }),
      transportFactory: factory,
    });
    await flushAsync();

    expect(factory).toHaveBeenCalledWith('ws://relay/b', [
      'fieldnotes-sync',
      'fieldnotes-bearer.t',
    ]);
  });

  it('keeps accepting a plain URL string from resolveUrl', async () => {
    const factory = vi.fn((url: string, protocols?: readonly string[]) => {
      const t = new FakeTransport(url);
      transports.push(t);
      void protocols;
      return t;
    });
    start({ transportFactory: factory });
    await flushAsync();

    expect(factory).toHaveBeenCalledWith('ws://relay/a', undefined);
  });

  function start(overrides: Partial<ManagedSyncConnectionOptions> = {}): ManagedSyncConnection {
    connection = createManagedSyncConnection({
      store,
      clientId: CLIENT_ID,
      resolveUrl,
      onStatus: (s) => statuses.push(s),
      transportFactory: (url) => {
        const t = new FakeTransport(url);
        transports.push(t);
        return t;
      },
      retryInitialDelayMs: 100,
      retryMaxDelayMs: 400,
      ...overrides,
    });
    return connection;
  }

  async function flushAsync(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
  }

  function currentTransport(): FakeTransport {
    const t = transports[transports.length - 1];
    if (!t) throw new Error('no transport created');
    return t;
  }

  it('emits connecting, then live on the first authoritative snapshot', async () => {
    start();
    expect(statuses).toEqual(['connecting']);

    await flushAsync();
    expect(transports).toHaveLength(1);
    expect(currentTransport().url).toBe('ws://relay/a');

    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(statuses).toEqual(['connecting', 'live']);
    expect(connection?.getStatus()).toBe('live');
  });

  it('starts a SyncClient that requests a snapshot with the stable clientId', async () => {
    start();
    await flushAsync();
    currentTransport().emitMessage(
      envelope('hub', { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );

    const request = currentTransport()
      .sent.map((message) => JSON.parse(message) as { from: string; op: { kind: string } })
      .find((envelope) => envelope.op.kind === 'request-snapshot');
    expect(request).toBeDefined();
    const first = request as {
      from: string;
      op: { kind: string };
    };
    expect(first.from).toBe(CLIENT_ID);
    expect(first.op.kind).toBe('request-snapshot');
  });

  it('ignores snapshots addressed to other clients', async () => {
    start();
    await flushAsync();

    currentTransport().emitMessage(snapshotFor('someone-else'));
    expect(statuses).toEqual(['connecting']);

    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(statuses).toEqual(['connecting', 'live']);
  });

  it('reports offline on a transient close and recovers via transport reconnect', async () => {
    start();
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    currentTransport().emitClose(1006);
    expect(statuses).toEqual(['connecting', 'live', 'offline']);
    // Transient closes belong to the transport: no rebuild, no re-mint.
    expect(transports).toHaveLength(1);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    expect(currentTransport().closed).toBe(false);

    currentTransport().emitReconnect();
    expect(statuses).toEqual(['connecting', 'live', 'offline', 'connecting']);

    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('live');
  });

  it('keeps the SyncClient wired across a transient close', async () => {
    start();
    await flushAsync();
    const transport = currentTransport();
    transport.emitMessage(snapshotFor(CLIENT_ID));

    transport.emitClose(1006);
    transport.emitReconnect();
    transport.emitMessage(snapshotFor(CLIENT_ID));

    const before = transport.sent.length;
    store.add(createNote({ position: { x: 1, y: 2 } }));
    vi.advanceTimersByTime(50);
    expect(transport.sent.length).toBe(before + 1);
    const upsert = JSON.parse(transport.sent[before] ?? '') as { op: { kind: string } };
    expect(upsert.op.kind).toBe('upsert');
  });

  it('requires a fresh hierarchy admission after a terminal credential rebuild', async () => {
    start();
    await flushAsync();
    const first = currentTransport();
    first.autoAdmit = false;
    first.emitMessage(
      envelope('hub', { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );
    first.emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('live');

    first.emitClose(4401);
    await vi.advanceTimersByTimeAsync(100);
    const second = currentTransport();
    second.autoAdmit = false;
    second.emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('connecting');

    second.emitMessage(
      envelope('hub', { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );
    second.emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('live');
  });

  it('rebuilds transport and client with fresh credentials after a terminal auth close', async () => {
    resolveUrl
      .mockResolvedValueOnce('ws://relay/token-1')
      .mockResolvedValueOnce('ws://relay/token-2');
    start();
    await flushAsync();
    const first = currentTransport();
    first.emitMessage(snapshotFor(CLIENT_ID));

    first.emitClose(4401);
    expect(statuses).toEqual(['connecting', 'live', 'offline']);
    expect(first.closed).toBe(true);

    await vi.advanceTimersByTimeAsync(100);
    expect(resolveUrl).toHaveBeenCalledTimes(2);
    expect(transports).toHaveLength(2);
    expect(currentTransport().url).toBe('ws://relay/token-2');

    // The stopped client must not push local ops through the dead transport.
    const deadSends = first.sent.length;
    store.add(createNote({ position: { x: 0, y: 0 } }));
    expect(first.sent.length).toBe(deadSends);

    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('live');
  });

  it('settles on denied after bounded consecutive auth failures and stops retrying', async () => {
    start({ maxAuthFailures: 2 });
    await flushAsync();

    currentTransport().emitClose(4401);
    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(2);

    currentTransport().emitClose(4401);
    expect(connection?.getStatus()).toBe('denied');
    expect(statuses[statuses.length - 1]).toBe('denied');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(resolveUrl).toHaveBeenCalledTimes(2);
    expect(transports).toHaveLength(2);
  });

  it('settles on unsupported after a 4406 close and never reconnects', async () => {
    start();
    await flushAsync();
    const first = currentTransport();

    first.emitClose(4406);
    expect(connection?.getStatus()).toBe('unsupported');
    expect(first.closed).toBe(true);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    expect(transports).toHaveLength(1);
  });

  it.each([
    ['protocol 1', { protocolVersion: 1, extensionKinds: [], elementEnvelope: true }],
    ['protocol 2', { protocolVersion: 2, extensionKinds: [], elementEnvelope: true }],
    [
      'protocol 3 without hierarchy',
      { protocolVersion: 3, extensionKinds: [], elementEnvelope: true },
    ],
    [
      'protocol 4',
      { protocolVersion: 4, extensionKinds: [], elementEnvelope: true, elementHierarchy: 1 },
    ],
  ] satisfies [string, SyncCapabilities][])(
    'settles on unsupported for %s after a pre-admission snapshot',
    async (_name, capabilities) => {
      start();
      await flushAsync();
      const transport = currentTransport();
      transport.autoAdmit = false;
      transport.emitMessage(snapshotFor(CLIENT_ID));
      expect(connection?.getStatus()).toBe('connecting');

      transport.emitMessage(envelope('hub', { kind: 'capabilities', capabilities }));
      expect(connection?.getStatus()).toBe('unsupported');
      expect(transport.closed).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(resolveUrl).toHaveBeenCalledTimes(1);
      expect(transports).toHaveLength(1);
    },
  );

  it('requires a hub capability before a later addressed snapshot can go live', async () => {
    start();
    await flushAsync();
    const transport = currentTransport();
    transport.autoAdmit = false;
    const note = createNote({ index: 'a0', position: { x: 2, y: 2 } });

    transport.emitMessage(snapshotFor(CLIENT_ID, [note]));
    expect(connection?.getStatus()).toBe('connecting');
    expect(store.getById(note.id)).toBeUndefined();

    transport.emitMessage(
      envelope('hub', { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );
    expect(
      transport.sent.map((raw) => (JSON.parse(raw) as { op: { kind: string } }).op.kind),
    ).toContain('request-snapshot');
    transport.emitMessage(snapshotFor(CLIENT_ID, [note]));
    expect(connection?.getStatus()).toBe('live');
    expect(store.getById(note.id)).toBeDefined();
  });

  it('requires a fresh hub capability after a transient reconnect', async () => {
    start();
    await flushAsync();
    const transport = currentTransport();
    transport.autoAdmit = false;
    transport.emitMessage(
      envelope('hub', { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );
    transport.emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('live');

    const stale = createNote({ index: 'a0', position: { x: 3, y: 3 } });
    transport.emitClose(1006);
    transport.emitReconnect(snapshotFor(CLIENT_ID, [stale]));
    expect(connection?.getStatus()).toBe('connecting');
    expect(store.getById(stale.id)).toBeUndefined();

    transport.emitMessage(
      envelope('hub', { kind: 'capabilities', capabilities: createCurrentCapabilities([]) }),
    );
    transport.emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('live');
  });

  it('settles on unsupported and keeps the reason from a hub unsupported reply', async () => {
    start();
    await flushAsync();
    const first = currentTransport();

    first.emitMessage(
      envelope('hub', {
        kind: 'unsupported',
        protocolVersion: 3,
        minProtocolVersion: 3,
        reason: 'client too old',
      }),
    );
    first.emitClose(4406);

    expect(statuses).toEqual(['connecting', 'unsupported']);
    expect(connection?.getUnsupportedReason()).toBe('client too old');
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(transports).toHaveLength(1);
  });

  it('has no unsupported reason when the 4406 close arrives first', async () => {
    start();
    await flushAsync();

    currentTransport().emitClose(4406);

    expect(connection?.getStatus()).toBe('unsupported');
    expect(connection?.getUnsupportedReason()).toBeUndefined();
  });

  it('ignores an unsupported op sent by a peer', async () => {
    start();
    await flushAsync();
    const first = currentTransport();
    first.emitMessage(snapshotFor(CLIENT_ID));

    first.emitMessage(
      envelope('peer', {
        kind: 'unsupported',
        protocolVersion: 3,
        minProtocolVersion: 3,
        reason: 'spoofed',
      }),
    );

    expect(connection?.getStatus()).toBe('live');
    expect(connection?.getUnsupportedReason()).toBeUndefined();
    expect(first.closed).toBe(false);
  });

  it('stays live when the hub advertises the hierarchy capability', async () => {
    start();
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    currentTransport().emitMessage(
      envelope('hub', {
        kind: 'capabilities',
        capabilities: createCurrentCapabilities([]),
      }),
    );
    expect(connection?.getStatus()).toBe('live');
    expect(currentTransport().closed).toBe(false);
  });

  it('resets the auth-failure budget after a successful authoritative snapshot', async () => {
    start({ maxAuthFailures: 2 });
    await flushAsync();

    currentTransport().emitClose(4401); // failure 1 of 2
    await vi.advanceTimersByTimeAsync(100);
    currentTransport().emitMessage(snapshotFor(CLIENT_ID)); // resets the budget

    currentTransport().emitClose(4401); // failure 1 of 2 again — not denied
    expect(connection?.getStatus()).toBe('offline');
    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(3);

    currentTransport().emitClose(4401); // failure 2 of 2
    expect(connection?.getStatus()).toBe('denied');
  });

  it('backs off exponentially on mint failure and caps the delay', async () => {
    resolveUrl.mockResolvedValue(null);
    start(); // retryInitialDelayMs 100, retryMaxDelayMs 400
    await flushAsync();
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    expect(connection?.getStatus()).toBe('offline');

    await vi.advanceTimersByTimeAsync(99);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // 100ms
    expect(resolveUrl).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(200); // 200ms
    expect(resolveUrl).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(400); // 400ms
    expect(resolveUrl).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(400); // capped at 400ms
    expect(resolveUrl).toHaveBeenCalledTimes(5);

    expect(transports).toHaveLength(0);
  });

  it('treats a rejected resolveUrl as a mint failure', async () => {
    resolveUrl.mockRejectedValueOnce(new Error('mint down')).mockResolvedValueOnce('ws://relay/b');
    start();
    await flushAsync();
    expect(connection?.getStatus()).toBe('offline');
    expect(transports).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(1);
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(connection?.getStatus()).toBe('live');
  });

  it('resets the retry backoff after a successful authoritative snapshot', async () => {
    resolveUrl
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue('ws://relay/c');
    start();
    await flushAsync();
    await vi.advanceTimersByTimeAsync(100); // attempt 1 retry
    await vi.advanceTimersByTimeAsync(200); // attempt 2 retry → connects
    expect(transports).toHaveLength(1);
    currentTransport().emitMessage(snapshotFor(CLIENT_ID)); // resets attempt

    currentTransport().emitClose(4402); // terminal, non-auth
    await vi.advanceTimersByTimeAsync(99);
    expect(transports).toHaveLength(1); // still waiting: delay is back to 100ms…
    await vi.advanceTimersByTimeAsync(1);
    expect(transports).toHaveLength(2); // …not 400ms
  });

  it('stop during async URL resolution invalidates the in-flight result', async () => {
    const pending: { resolve?: (url: string) => void } = {};
    resolveUrl.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          pending.resolve = resolve;
        }),
    );
    const managed = start();
    managed.stop();

    if (!pending.resolve) throw new Error('resolveUrl never started resolving a URL');
    pending.resolve('ws://relay/late');
    await flushAsync();
    expect(transports).toHaveLength(0);
    expect(statuses).toEqual(['connecting']);
  });

  it('stop cancels a scheduled retry', async () => {
    resolveUrl.mockResolvedValue(null);
    const managed = start();
    await flushAsync();
    expect(connection?.getStatus()).toBe('offline');

    managed.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    expect(transports).toHaveLength(0);
  });

  it('stop tears down the client, transport, and store subscriptions', async () => {
    const managed = start();
    await flushAsync();
    const transport = currentTransport();
    transport.emitMessage(snapshotFor(CLIENT_ID));

    managed.stop();
    expect(transport.closed).toBe(true);

    const sends = transport.sent.length;
    store.add(createNote({ position: { x: 3, y: 4 } }));
    expect(transport.sent.length).toBe(sends);
  });

  it('ignores close events from a stale transport generation', async () => {
    start();
    await flushAsync();
    const first = currentTransport();
    // Capture the manager's close handler before teardown unsubscribes it.
    const staleHandlers = first.captureCloseHandlers();

    first.emitClose(4401);
    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(2);
    const callsAfterRebuild = resolveUrl.mock.calls.length;

    // A late event replayed into the old generation's handler must not
    // schedule anything or count as another auth failure.
    for (const handler of staleHandlers) handler(4401, '');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resolveUrl.mock.calls.length).toBe(callsAfterRebuild);
    expect(transports).toHaveLength(2);
    expect(connection?.getStatus()).not.toBe('denied');
  });

  it('delivers raw frames to onTransportMessage before the SyncClient applies them', async () => {
    const note = createNote({ index: 'a0', position: { x: 9, y: 9 } });
    let sizeWhenObserved = -1;
    start({
      onTransportMessage: () => {
        sizeWhenObserved = store.snapshot().length;
      },
    });
    await flushAsync();

    currentTransport().emitMessage(snapshotFor(CLIENT_ID, [note]));
    expect(store.getById(note.id)).toBeDefined(); // client applied it…
    expect(sizeWhenObserved).toBe(0); // …after the host observer ran
    expect(connection?.getStatus()).toBe('live');
  });

  it('re-subscribes onTransportMessage on every rebuilt transport', async () => {
    const seen: string[] = [];
    start({ onTransportMessage: (raw) => seen.push(raw) });
    await flushAsync();

    currentTransport().emitClose(4401);
    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(2);

    currentTransport().emitMessage(envelope('hub', { kind: 'presence', data: { kind: 'poke' } }));
    expect(seen).toHaveLength(1);
  });

  it('does not re-emit duplicate consecutive statuses', async () => {
    start();
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(statuses).toEqual(['connecting', 'live']);
  });

  it('passes resolveLocalOnly through to the SyncClient (bootstrap preserve re-pushes)', async () => {
    const seed = createNote({ position: { x: 1, y: 1 } });
    store.add(seed);
    const phases: string[] = [];
    start({
      resolveLocalOnly: (context) => {
        phases.push(context.phase);
        return { preserve: context.localOnly.map((entry) => entry.element.id) };
      },
    });
    await flushAsync();

    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    expect(phases).toEqual(['bootstrap']);
    expect(store.getById(seed.id)).toBeDefined();
    vi.advanceTimersByTime(50);
    const upserts = currentTransport()
      .sent.map((m) => JSON.parse(m) as { op: { kind: string; element?: { id: string } } })
      .filter((e) => e.op.kind === 'upsert');
    expect(upserts.map((e) => e.op.element?.id)).toEqual([seed.id]);
  });

  it('rebuilt clients reconcile their first snapshot with hub knowledge persisted across cycles', async () => {
    const known = createNote({ index: 'a0', position: { x: 0, y: 0 } });
    const contexts: { phase: string; localOnly: { id: string; hubKnown: boolean }[] }[] = [];
    start({
      resolveLocalOnly: (context) => {
        contexts.push({
          phase: context.phase,
          localOnly: context.localOnly.map((entry) => ({
            id: entry.element.id,
            hubKnown: entry.hubKnown,
          })),
        });
        return {
          preserve: context.localOnly
            .filter((entry) => !entry.hubKnown)
            .map((entry) => entry.element.id),
        };
      },
    });
    await flushAsync();
    // Cycle 1: the hub knows `known`.
    currentTransport().emitMessage(snapshotFor(CLIENT_ID, [known]));
    expect(store.getById(known.id)).toBeDefined();

    // Terminal close; during the gap the host adds a local element, held until admission.
    currentTransport().emitClose(4401);
    const offline = createNote({ position: { x: 5, y: 5 } });
    store.add(offline);

    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(2);
    // The hub deleted `known` while we were away.
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    expect(contexts[1]?.phase).toBe('reconcile');
    expect(contexts[1]?.localOnly).toEqual([{ id: known.id, hubKnown: true }]);
    expect(store.getById(known.id)).toBeUndefined(); // deleted-while-away, even across a rebuild
    expect(store.getById(offline.id)).toBeDefined(); // a gap edit, sent on admission
    vi.advanceTimersByTime(50);
    const upserts = currentTransport()
      .sent.map((m) => JSON.parse(m) as { op: { kind: string; element?: { id: string } } })
      .filter((e) => e.op.kind === 'upsert');
    expect(upserts.map((e) => e.op.element?.id)).toEqual([offline.id]);
  });

  it('without a hook, a rebuilt client still removes hub-deleted elements on its first snapshot', async () => {
    const stale = createNote({ index: 'a0', position: { x: 2, y: 2 } });
    start();
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID, [stale]));
    expect(store.getById(stale.id)).toBeDefined();

    currentTransport().emitClose(4401);
    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(2);

    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(store.getById(stale.id)).toBeUndefined();
  });

  it('ignores a snapshot echoed back with our own clientId as sender', async () => {
    start();
    await flushAsync();
    currentTransport().emitMessage(
      envelope(CLIENT_ID, { kind: 'snapshot', to: CLIENT_ID, elements: [] }),
    );
    expect(connection?.getStatus()).toBe('connecting');
  });

  const hubCapabilities = envelope('hub', {
    kind: 'capabilities',
    capabilities: createCurrentCapabilities([]),
  });

  function sentOps(t: FakeTransport): SyncOp[] {
    return t.sent.flatMap((raw) => {
      const op = (JSON.parse(raw) as { op: SyncOp }).op;
      return op.kind === 'batch' ? op.ops : [op];
    });
  }

  it.each([
    ['the first retry', 0, 100],
    ['two failed mints', 2, 700],
  ])(
    'sends edits made between a terminal close and %s once the hub admits the client',
    async (_name, failedMints, gapMs) => {
      const y = createNote({ index: 'a0', position: { x: 0, y: 0 } });
      const z = createNote({ index: 'a1', position: { x: 1, y: 1 } });
      start();
      await flushAsync();
      const first = currentTransport();
      first.emitMessage(snapshotFor(CLIENT_ID, [y, z]));
      resolveUrl.mockClear();
      for (let i = 0; i < failedMints; i++) resolveUrl.mockResolvedValueOnce(null);

      first.emitClose(4401);
      const x = createNote({ position: { x: 5, y: 5 } });
      store.add(x);
      store.update(y.id, { position: { x: 7, y: 7 } });
      store.remove(z.id);
      await vi.advanceTimersByTimeAsync(gapMs);
      expect(resolveUrl).toHaveBeenCalledTimes(failedMints + 1);
      const second = currentTransport();
      expect(second).not.toBe(first);
      second.autoAdmit = false;
      expect(sentOps(second).map((op) => op.kind)).toEqual(['capabilities']);

      second.emitMessage(hubCapabilities);
      const ops = sentOps(second);
      expect(ops).toContainEqual(
        expect.objectContaining({ kind: 'upsert', element: expect.objectContaining({ id: x.id }) }),
      );
      expect(ops).toContainEqual(
        expect.objectContaining({
          kind: 'upsert',
          element: expect.objectContaining({ id: y.id, position: { x: 7, y: 7 } }),
        }),
      );
      expect(ops).toContainEqual(expect.objectContaining({ kind: 'remove', id: z.id }));

      second.emitMessage(snapshotFor(CLIENT_ID, [y, z]));
      expect(connection?.getStatus()).toBe('live');
      expect(store.getById(x.id)).toBeDefined();
      expect(store.getById(y.id)?.position).toEqual({ x: 7, y: 7 });
      expect(store.getById(z.id)).toBeUndefined();
    },
  );

  it.each([
    ['stop()', 4000, (managed: ManagedSyncConnection) => managed.stop()],
    ['denied', 4401, () => undefined],
  ])(
    'restarts plugins around a rebuild and %s does not clean up a detached plugin again',
    async (_name, secondClose, finish) => {
      const events: string[] = [];
      const plugin: ClientSyncPlugin = {
        name: 'probe',
        start: () => {
          events.push('start');
          return () => events.push('cleanup');
        },
        onReconnect: () => events.push('reconnect'),
      };
      const managed = start({ plugins: [plugin], maxAuthFailures: 2 });
      await flushAsync();
      currentTransport().emitMessage(snapshotFor(CLIENT_ID));
      currentTransport().emitClose(4401);
      expect(events).toEqual(['start', 'cleanup']);

      await vi.advanceTimersByTimeAsync(100);
      expect(transports).toHaveLength(2);
      expect(events).toEqual(['start', 'cleanup', 'start', 'reconnect']);

      currentTransport().emitClose(secondClose);
      finish(managed);
      expect(events).toEqual(['start', 'cleanup', 'start', 'reconnect', 'cleanup']);
    },
  );

  it.each([
    [
      'denied',
      async (t: FakeTransport) => {
        t.emitClose(4401);
        await vi.advanceTimersByTimeAsync(100);
        currentTransport().emitClose(4401);
      },
    ],
    ['unsupported', (t: FakeTransport) => t.emitClose(4406)],
    ['stop()', () => connection?.stop()],
  ])('after %s store edits send nothing and leave no store listener', async (_name, end) => {
    let listeners = 0;
    const on = store.on.bind(store);
    vi.spyOn(store, 'on').mockImplementation((event, listener) => {
      listeners++;
      const off = on(event, listener);
      return () => {
        listeners--;
        off();
      };
    });
    start({ maxAuthFailures: 2 });
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    expect(listeners).toBeGreaterThan(0);

    await end(currentTransport());
    const sends = transports.map((t) => t.sent.length);
    store.add(createNote({ position: { x: 4, y: 4 } }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(transports.map((t) => t.sent.length)).toEqual(sends);
    expect(listeners).toBe(0);
  });

  it('does not send an edit made before the first resolveUrl settles on its own', async () => {
    start();
    const early = createNote({ position: { x: 6, y: 6 } });
    store.add(early);
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    await vi.advanceTimersByTimeAsync(100);

    expect(store.getById(early.id)).toBeDefined();
    expect(JSON.stringify(sentOps(currentTransport()))).not.toContain(early.id);
  });

  it('ignores close events the detached transport delivers after the rebuild', async () => {
    start();
    await flushAsync();
    const first = currentTransport();
    first.emitMessage(snapshotFor(CLIENT_ID));
    const staleHandlers = first.captureCloseHandlers();
    first.emitClose(4401);
    await vi.advanceTimersByTimeAsync(100);
    const second = currentTransport();
    second.emitMessage(snapshotFor(CLIENT_ID));

    for (const handler of staleHandlers) handler(1006, '');
    const note = createNote({ position: { x: 8, y: 8 } });
    store.add(note);
    await vi.advanceTimersByTimeAsync(50);

    expect(connection?.getStatus()).toBe('live');
    expect(sentOps(second)).toContainEqual(
      expect.objectContaining({
        kind: 'upsert',
        element: expect.objectContaining({ id: note.id }),
      }),
    );
  });

  it('sends a store load made during the rebuild gap as removes and upserts, never a clear', async () => {
    const a = createNote({ index: 'a0', position: { x: 0, y: 0 } });
    const b = createNote({ index: 'a1', position: { x: 1, y: 1 } });
    const peerAdded = createNote({ index: 'a2', position: { x: 2, y: 2 } });
    start();
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID, [a]));

    currentTransport().emitClose(4401);
    store.loadSnapshot([b]);
    await vi.advanceTimersByTimeAsync(100);
    const second = currentTransport();
    second.autoAdmit = false;
    second.emitMessage(hubCapabilities);
    const ops = sentOps(second);
    expect(ops).toContainEqual(
      expect.objectContaining({ kind: 'upsert', element: expect.objectContaining({ id: b.id }) }),
    );
    expect(ops).toContainEqual(expect.objectContaining({ kind: 'remove', id: a.id }));
    expect(ops.map((op) => op.kind)).not.toContain('clear');

    second.emitMessage(snapshotFor(CLIENT_ID, [a, peerAdded]));
    expect(
      store
        .getAll()
        .map((element) => element.id)
        .sort(),
    ).toEqual([b.id, peerAdded.id].sort());
  });
});

describe('createManagedSyncConnection presence passthrough', () => {
  let store: ElementStore;
  let transports: FakeTransport[];
  let connection: ManagedSyncConnection | null;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new ElementStore();
    transports = [];
    connection = null;
  });

  afterEach(() => {
    connection?.stop();
    connection = null;
    vi.useRealTimers();
  });

  function start(overrides: Partial<ManagedSyncConnectionOptions> = {}): ManagedSyncConnection {
    connection = createManagedSyncConnection({
      store,
      clientId: CLIENT_ID,
      resolveUrl: () => Promise.resolve('ws://relay/a'),
      transportFactory: (url) => {
        const t = new FakeTransport(url);
        transports.push(t);
        return t;
      },
      retryInitialDelayMs: 100,
      retryMaxDelayMs: 400,
      ...overrides,
    });
    return connection;
  }

  async function flushAsync(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
  }

  function currentTransport(): FakeTransport {
    const t = transports[transports.length - 1];
    if (!t) throw new Error('no transport created');
    return t;
  }

  function sentPresence(t: FakeTransport): unknown[] {
    return t.sent
      .map((m) => JSON.parse(m) as { op: { kind: string; data?: unknown } })
      .filter((e) => e.op.kind === 'presence')
      .map((e) => e.op.data);
  }

  it('sendPresence delivers only while live and DROPS (not queues) otherwise', async () => {
    const managed = start();
    managed.sendPresence({ kind: 'laser', points: [] }); // connecting: no transport yet
    await flushAsync();
    managed.sendPresence({ kind: 'laser', points: [{ x: 1, y: 1 }] }); // connecting: no snapshot yet
    expect(sentPresence(currentTransport())).toEqual([]);

    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    managed.sendPresence({ kind: 'laser', points: [{ x: 2, y: 2 }] });
    expect(sentPresence(currentTransport())).toEqual([{ kind: 'laser', points: [{ x: 2, y: 2 }] }]);

    // Transient drop: offline until the resync snapshot lands.
    currentTransport().emitClose(1006);
    managed.sendPresence({ kind: 'laser', points: [{ x: 3, y: 3 }] });
    currentTransport().emitReconnect();
    managed.sendPresence({ kind: 'laser', points: [{ x: 4, y: 4 }] });
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    // Nothing dropped while offline/connecting ever reaches the wire.
    expect(sentPresence(currentTransport())).toEqual([{ kind: 'laser', points: [{ x: 2, y: 2 }] }]);
  });

  it('forwards presence and presence-leave frames with the envelope sender key', async () => {
    const presence: [string, unknown][] = [];
    const leaves: string[] = [];
    const managed = start();
    managed.onPresence((from, data) => presence.push([from, data]));
    managed.onPresenceLeave((from) => leaves.push(from));
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    currentTransport().emitMessage(
      envelope('conn-7', { kind: 'presence', data: { kind: 'laser', points: [] } } as SyncOp),
    );
    currentTransport().emitMessage(envelope('conn-7', { kind: 'presence-leave' } as SyncOp));

    expect(presence).toEqual([['conn-7', { kind: 'laser', points: [] }]]);
    expect(leaves).toEqual(['conn-7']);
  });

  it('handlers survive a credential rebuild and unsubscribe stops delivery', async () => {
    const seen: unknown[] = [];
    const managed = start();
    const unsubscribe = managed.onPresence((_from, data) => seen.push(data));
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    currentTransport().emitClose(4401); // terminal auth close → rebuild
    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(2);
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    currentTransport().emitMessage(
      envelope('conn-9', { kind: 'presence', data: { n: 1 } } as SyncOp),
    );
    expect(seen).toEqual([{ n: 1 }]); // still attached after the rebuild

    unsubscribe();
    currentTransport().emitMessage(
      envelope('conn-9', { kind: 'presence', data: { n: 2 } } as SyncOp),
    );
    expect(seen).toEqual([{ n: 1 }]);
  });

  it("a dead cycle's transport cannot deliver presence after a rebuild (no leaks)", async () => {
    const seen: unknown[] = [];
    const managed = start();
    managed.onPresence((_from, data) => seen.push(data));
    await flushAsync();
    const first = currentTransport();
    first.emitMessage(snapshotFor(CLIENT_ID));

    first.emitClose(4401);
    await vi.advanceTimersByTimeAsync(100);
    expect(transports).toHaveLength(2);

    // The torn-down transport clears its handlers on close(); even a raw
    // late frame through it must not reach the manager's handlers.
    first.emitMessage(envelope('conn-1', { kind: 'presence', data: { stale: true } } as SyncOp));
    expect(seen).toEqual([]);
  });

  it('subscribing before any client exists still delivers once connected', async () => {
    const seen: unknown[] = [];
    const managed = start();
    managed.onPresence((_from, data) => seen.push(data)); // no transport yet
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    currentTransport().emitMessage(
      envelope('conn-2', { kind: 'presence', data: { hello: 1 } } as SyncOp),
    );
    expect(seen).toEqual([{ hello: 1 }]);
  });
});

describe('createManagedSyncConnection layer sync', () => {
  let store: ElementStore;
  let transports: FakeTransport[];
  let connection: ManagedSyncConnection | null;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new ElementStore();
    transports = [];
    connection = null;
  });

  afterEach(() => {
    connection?.stop();
    connection = null;
    vi.useRealTimers();
  });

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

  function start(
    updates: RemoteLayerUpdate[],
    overrides: Partial<ManagedSyncConnectionOptions> = {},
  ): ManagedSyncConnection {
    connection = createManagedSyncConnection({
      store,
      clientId: CLIENT_ID,
      resolveUrl: () => Promise.resolve('ws://relay/a'),
      layers: { applyLayer: (u) => updates.push(u) },
      transportFactory: (url) => {
        const t = new FakeTransport(url);
        transports.push(t);
        return t;
      },
      retryInitialDelayMs: 100,
      retryMaxDelayMs: 400,
      ...overrides,
    });
    return connection;
  }

  async function flushAsync(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
  }

  function currentTransport(): FakeTransport {
    const t = transports[transports.length - 1];
    if (!t) throw new Error('no transport created');
    return t;
  }

  function sentLayerOps(t: FakeTransport): { kind: string; version?: number; layer?: Layer }[] {
    return t.sent
      .map((m) => JSON.parse(m) as { op: { kind: string; version?: number; layer?: Layer } })
      .map((e) => e.op)
      .filter((op) => op.kind === 'layer-upsert' || op.kind === 'layer-remove');
  }

  it('forwards layer options to the client and publishes through it', async () => {
    const updates: RemoteLayerUpdate[] = [];
    const managed = start(updates);
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    managed.publishLayerUpsert(layerDef());
    expect(sentLayerOps(currentTransport())).toEqual([
      { kind: 'layer-upsert', layer: layerDef(), version: 1, editor: CLIENT_ID },
    ]);

    currentTransport().emitMessage(
      envelope('hub', {
        kind: 'layer-upsert',
        layer: layerDef({ id: 'layer-remote' }),
        version: 3,
        editor: 'other',
      } as SyncOp),
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]?.record.id).toBe('layer-remote');
  });

  it('keeps the ledger across credential rebuilds and re-pushes newer local records', async () => {
    const updates: RemoteLayerUpdate[] = [];
    const managed = start(updates);
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));
    managed.publishLayerUpsert(layerDef({ name: 'v1' }));
    managed.publishLayerUpsert(layerDef({ name: 'v2' }));

    // Terminal close forces a rebuild with a new transport and client.
    currentTransport().emitClose(4000);
    await vi.advanceTimersByTimeAsync(100);
    await flushAsync();
    expect(transports).toHaveLength(2);

    // The rebuilt client's reconcile snapshot carries a stale layer record;
    // the shared ledger keeps v2 and re-pushes it.
    currentTransport().emitMessage(
      envelope('hub', {
        kind: 'snapshot',
        to: CLIENT_ID,
        elements: [],
        layers: [
          { id: 'layer-x', version: 1, editor: CLIENT_ID, definition: layerDef({ name: 'v1' }) },
        ],
      } as SyncOp),
    );

    const repushed = sentLayerOps(currentTransport());
    expect(repushed).toEqual([
      { kind: 'layer-upsert', layer: layerDef({ name: 'v2' }), version: 2, editor: CLIENT_ID },
    ]);
    // The stale record must not fire the host hook.
    expect(updates).toHaveLength(0);
  });

  it('records an offline publish in the ledger and delivers it after the next snapshot', async () => {
    const updates: RemoteLayerUpdate[] = [];
    const managed = start(updates);
    await flushAsync();
    currentTransport().emitMessage(snapshotFor(CLIENT_ID));

    // Terminal close: the client is torn down while the retry timer runs.
    currentTransport().emitClose(4000);
    managed.publishLayerUpsert(layerDef({ name: 'edited offline' }));

    await vi.advanceTimersByTimeAsync(100);
    await flushAsync();
    expect(transports).toHaveLength(2);
    // Like the real hub, the snapshot already holds the record the client sent on admission.
    currentTransport().emitMessage(
      envelope('hub', {
        kind: 'snapshot',
        to: CLIENT_ID,
        elements: [],
        layers: [
          {
            id: 'layer-x',
            version: 1,
            editor: CLIENT_ID,
            definition: layerDef({ name: 'edited offline' }),
          },
        ],
      } as SyncOp),
    );

    expect(sentLayerOps(currentTransport())).toEqual([
      {
        kind: 'layer-upsert',
        layer: layerDef({ name: 'edited offline' }),
        version: 1,
        editor: CLIENT_ID,
      },
    ]);
  });

  it('publish methods throw when the layers option is absent', async () => {
    const managed = createManagedSyncConnection({
      store,
      clientId: CLIENT_ID,
      resolveUrl: () => Promise.resolve('ws://relay/a'),
      transportFactory: (url) => {
        const t = new FakeTransport(url);
        transports.push(t);
        return t;
      },
    });
    connection = managed;
    await flushAsync();
    expect(() => managed.publishLayerUpsert(layerDef())).toThrow(/not enabled/);
    expect(() => managed.publishLayerRemove('layer-x')).toThrow(/not enabled/);
  });
});

describe('createManagedSyncConnection fog lifecycle', () => {
  const definition = {
    version: 1 as const,
    generation: 'gen-1',
    bounds: { x: 0, y: 0, w: 128, h: 128 },
    cellSize: 1,
    tileCells: 128 as const,
    base: 'covered' as const,
  };
  const data = fogEncodeBase64(new Uint8Array(2048).fill(0xff));

  it('rejects an invalid fog ordering identity before starting the async lifecycle', () => {
    const resolveUrl = vi.fn(() => Promise.resolve('ws://relay/a'));
    const transportFactory = vi.fn((url: string) => new FakeTransport(url));

    expect(() =>
      createManagedSyncConnection({
        store: new ElementStore(),
        clientId: '😀',
        resolveUrl,
        plugins: [createFogClientPlugin({ manager: new FogManager() })],
        transportFactory,
      }),
    ).toThrow(/printable ASCII/);
    expect(resolveUrl).not.toHaveBeenCalled();
    expect(transportFactory).not.toHaveBeenCalled();
  });

  it('keeps hub knowledge and shields a fog edit made during a credential rebuild gap', async () => {
    vi.useFakeTimers();
    const store = new ElementStore();
    const manager = new FogManager({ idFactory: () => 'gen-local' });
    manager.loadState({ definition, tiles: [] });
    const transports: FakeTransport[] = [];
    const connection = createManagedSyncConnection({
      store,
      clientId: CLIENT_ID,
      resolveUrl: () => Promise.resolve('ws://relay/a'),
      plugins: [createFogClientPlugin({ manager, preserveLocalWhenRemoteMissing: true })],
      transportFactory: (url) => {
        const transport = new FakeTransport(url);
        transports.push(transport);
        return transport;
      },
      retryInitialDelayMs: 10,
    });
    await vi.advanceTimersByTimeAsync(0);
    transports[0]?.emitMessage(
      envelope('hub', {
        kind: 'snapshot',
        to: CLIENT_ID,
        elements: [],
        extensions: {
          fog: {
            pluginName: 'fog',
            version: 1,
            data: { meta: { version: 1, editor: 'hub', definition }, tiles: [] },
          },
        },
      } as SyncOp),
    );

    transports[0]?.emitClose(4401);
    manager.applyPatchDirect({ tiles: [{ x: 0, y: 0, data }] });
    await vi.advanceTimersByTimeAsync(10);
    const rebuilt = transports[1];
    expect(rebuilt).toBeDefined();
    rebuilt?.emitMessage(
      envelope('hub', {
        kind: 'snapshot',
        to: CLIENT_ID,
        elements: [],
        extensions: {
          fog: {
            pluginName: 'fog',
            version: 1,
            data: {
              meta: { version: 1, editor: 'hub', definition },
              tiles: [{ generation: 'gen-1', x: 0, y: 0, version: 10, editor: 'hub', data }],
            },
          },
        },
      } as SyncOp),
    );
    const patch = rebuilt?.sent
      .map((raw) => JSON.parse(raw).op as SyncOp)
      .find((op) => op.kind === 'fog-patch');
    expect(patch).toMatchObject({
      kind: 'fog-patch',
      tiles: [{ x: 0, y: 0, version: 11, editor: CLIENT_ID }],
    });

    rebuilt?.emitClose(4401);
    await vi.advanceTimersByTimeAsync(10);
    const third = transports[2];
    // Deliver a snapshot with an explicit null fog extension to signal the hub
    // has no fog state — the plugin's applySnapshot is called with null data,
    // which clears the manager.
    third?.emitMessage(
      envelope('hub', {
        kind: 'snapshot',
        to: CLIENT_ID,
        elements: [],
        extensions: {
          fog: { pluginName: 'fog', version: 1, data: null },
        },
      } as SyncOp),
    );
    expect(manager.getState()).toBeNull();
    expect(third?.sent.some((raw) => (JSON.parse(raw).op as SyncOp).kind === 'fog-meta')).toBe(
      false,
    );
    connection.stop();
    vi.useRealTimers();
  });
});
