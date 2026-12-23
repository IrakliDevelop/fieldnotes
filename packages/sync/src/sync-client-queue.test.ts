import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ElementRegistry, ElementStore, createHtmlElement, createShape } from '@fieldnotes/core';
import type { CanvasElement, Layer } from '@fieldnotes/core';
import {
  createTemplate,
  registerVttElementTypes,
  templateElementTypeDefinition,
} from '@fieldnotes/vtt';
import { SyncClient } from './sync-client';
import type { LayerSyncOptions, RemoteLayerUpdate } from './sync-client';
import { LayerLedger } from './layer-ledger';
import { createCurrentCapabilities } from './capabilities';
import { SYNC_LIMITS, hasJsonDepthAtMost } from './limits';
import type { LayerRecord, SyncOp } from './protocol';
import type { SyncTransport } from './sync-transport';

const REMOTE = { origin: 'remote' };
/** Loses an equal-version tie to this client, whose id is 'A'. */
const LOSING_EDITOR = '0';

function shape(id: string, version = 1, editor = 'B'): CanvasElement {
  const base = createShape({
    index: 'a0',
    version,
    position: { x: 0, y: 0 },
    size: { w: 10, h: 10 },
  });
  return { ...base, id, editor };
}

interface Frame {
  readonly at: number;
  readonly raw: string;
  readonly op: SyncOp;
}

function setup(
  options: {
    flushIntervalMs?: number;
    registry?: ElementRegistry;
    echo?: boolean;
    capabilityQueueLimit?: number;
    layers?: boolean | LayerSyncOptions;
    firstSnapshot?: 'merge' | 'reconcile';
  } = {},
) {
  const store = new ElementStore();
  const frames: Frame[] = [];
  let receive: (message: string) => void = () => undefined;
  let reconnect: () => void = () => undefined;
  let closed: () => void = () => undefined;
  let closeOnNextOp = false;
  const echoes: string[] = [];
  const transport: SyncTransport = {
    send: (raw) => {
      const op = (JSON.parse(raw) as { op: SyncOp }).op;
      frames.push({ at: Date.now(), raw, op });
      if (closeOnNextOp && op.kind !== 'capabilities') {
        closeOnNextOp = false;
        closed();
      }
      const reply = echoes.shift();
      if (options.echo && reply !== undefined) receive(reply);
    },
    onMessage: (handler) => {
      receive = handler;
      return () => undefined;
    },
    onReconnect: (handler) => {
      reconnect = handler;
      return () => undefined;
    },
    onClose: (handler) => {
      closed = handler;
      return () => undefined;
    },
    close: () => undefined,
  };
  const client = new SyncClient({
    store,
    transport,
    clientId: 'A',
    flushIntervalMs: options.flushIntervalMs,
    elementRegistry: options.registry,
    capabilityQueueLimit: options.capabilityQueueLimit,
    layers: options.layers === true ? { applyLayer: () => undefined } : options.layers || undefined,
    firstSnapshot: options.firstSnapshot,
  });
  client.start();
  const deliver = (from: string, op: SyncOp | Record<string, unknown>): void =>
    receive(JSON.stringify({ from, op }));
  const capabilities = (from: string, opBatching = false): void =>
    deliver(from, {
      kind: 'capabilities',
      capabilities: { ...createCurrentCapabilities([]), ...(opBatching ? { opBatching: 1 } : {}) },
    });
  /** Element-bearing frames sent so far, dropping handshake and snapshot traffic. */
  const elementFrames = (): Frame[] =>
    frames.filter(({ op }) => op.kind === 'upsert' || op.kind === 'remove' || op.kind === 'batch');
  const sentKinds = (): string[] => frames.map(({ op }) => op.kind);
  return {
    store,
    client,
    frames,
    deliver,
    capabilities,
    elementFrames,
    sentKinds,
    reconnect: () => reconnect(),
    socketClosed: () => closed(),
    /** The socket closes right after writing the next non-capabilities frame. */
    closeAfterNextOp: () => (closeOnNextOp = true),
    queueEcho: (from: string, op: SyncOp) => echoes.push(JSON.stringify({ from, op })),
  };
}

function idsOf(op: SyncOp): string[] {
  if (op.kind === 'upsert') return [op.element.id];
  if (op.kind === 'remove') return [op.id];
  if (op.kind === 'batch') return op.ops.flatMap(idsOf);
  return [];
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SyncClient outgoing queue', () => {
  it('coalesces 100 updates to one element within 50 ms into one upsert of the final state', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    for (let i = 1; i <= 100; i++) store.update('x', { position: { x: i, y: 0 } });
    vi.advanceTimersByTime(50);

    const frames = elementFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0]?.op).toMatchObject({
      kind: 'upsert',
      element: { id: 'x', version: 101, editor: 'A', position: { x: 100, y: 0 } },
    });
  });

  it.each([
    ['an opBatching hub', true],
    ['a hub without opBatching', false],
  ] as const)('drags 50 elements for 1 s at 120 Hz to %s in at most 21 flushes', (_, batching) => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('hub', batching);
    for (let i = 0; i < 50; i++) store.add(shape(`e${String(i)}`), REMOTE);

    for (let tick = 1; tick <= 120; tick++) {
      for (let i = 0; i < 50; i++) store.update(`e${String(i)}`, { position: { x: tick, y: 0 } });
      vi.advanceTimersByTime(1000 / 120);
    }
    vi.advanceTimersByTime(50);

    const frames = elementFrames();
    const flushes = new Set(frames.map(({ at }) => at));
    expect(flushes.size).toBeLessThanOrEqual(21);
    if (batching) {
      expect(frames.length).toBe(flushes.size);
      expect(frames.every(({ op }) => op.kind === 'batch')).toBe(true);
    } else {
      expect(frames.length).toBe(flushes.size * 50);
      expect(frames.every(({ op }) => op.kind === 'upsert')).toBe(true);
    }
    expect(store.getById('e7')).toMatchObject({ position: { x: 120, y: 0 } });
  });

  it('does not re-send an element a remote remove deleted during a pending drag', () => {
    const { store, deliver, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 5, y: 0 } });
    deliver('B', { kind: 'remove', id: 'x', version: 3, editor: 'B' });
    vi.advanceTimersByTime(50);

    expect(store.getById('x')).toBeUndefined();
    expect(elementFrames()).toEqual([]);
  });

  it('drops a queued upsert when a winning remote upsert of the same id is applied', () => {
    const { store, deliver, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 5, y: 0 } });
    deliver('B', { kind: 'upsert', element: shape('x', 5, 'B') });
    vi.advanceTimersByTime(50);

    expect(store.getById('x')).toMatchObject({ version: 5, editor: 'B' });
    expect(elementFrames()).toEqual([]);
  });

  it('sends only the remove for an id removed after a pending upsert, after earlier queued ops', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);
    store.add(shape('y'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    store.update('y', { position: { x: 1, y: 0 } });
    store.remove('x');
    vi.advanceTimersByTime(50);

    expect(elementFrames().map(({ op }) => op)).toEqual([
      expect.objectContaining({ kind: 'upsert', element: expect.objectContaining({ id: 'y' }) }),
      { kind: 'remove', id: 'x', version: 3, editor: 'A' },
    ]);
  });

  it('appends an upsert queued after a queued remove of the same id', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.remove('x');
    store.add(shape('x', 1, 'A'));
    vi.advanceTimersByTime(50);

    expect(elementFrames().map(({ op }) => op.kind)).toEqual(['remove', 'upsert']);
    expect(elementFrames()[1]?.op).toMatchObject({ element: { id: 'x', version: 3 } });
  });

  it('keeps order and dedupes past 1000 queued ids', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('P');
    const ids = Array.from({ length: 1000 }, (_, i) => `e${String(i)}`);
    for (const id of ids) store.add(shape(id), REMOTE);

    for (const id of ids) store.update(id, { position: { x: 1, y: 0 } });
    store.update('e500', { position: { x: 2, y: 0 } });
    store.remove('e3');
    store.add(shape('e1000', 1, 'A'));
    vi.advanceTimersByTime(50);

    const sent = elementFrames().map(({ op }) => `${op.kind}:${idsOf(op).join()}`);
    expect(sent).toEqual([
      ...ids.filter((id) => id !== 'e3').map((id) => `upsert:${id}`),
      'remove:e3',
      'upsert:e1000',
    ]);
    expect(elementFrames()[499]?.op).toMatchObject({ element: { id: 'e500', position: { x: 2 } } });
  });

  it('flushes the queue before a clear', () => {
    const { store, capabilities, sentKinds } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);
    store.add(shape('y'), REMOTE);

    store.remove('x');
    store.clear();

    expect(sentKinds().slice(-2)).toEqual(['remove', 'clear']);
  });

  it('holds queued work and the snapshot request until reconnect admission', () => {
    const { store, capabilities, reconnect, sentKinds } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    reconnect();

    expect(sentKinds().slice(-1)).toEqual(['capabilities']);
    capabilities('P');
    expect(sentKinds().slice(-2)).toEqual(['upsert', 'request-snapshot']);
  });

  it('batches queued element edits after the queued snapshot request on opBatching admission', () => {
    const { store, capabilities, frames } = setup();
    store.add(shape('x'));
    store.add(shape('y'));
    vi.advanceTimersByTime(50);

    capabilities('hub', true);

    expect(frames.map(({ op }) => op)).toContainEqual({ kind: 'request-snapshot' });
    expect(frames.map(({ op }) => op)).toContainEqual({
      kind: 'batch',
      ops: [
        expect.objectContaining({ kind: 'upsert', element: expect.objectContaining({ id: 'x' }) }),
        expect.objectContaining({ kind: 'upsert', element: expect.objectContaining({ id: 'y' }) }),
      ],
    });
    expect(frames.map(({ op }) => op.kind).slice(-2)).toEqual(['request-snapshot', 'batch']);
  });

  it('flushes the queue before answering a snapshot request', () => {
    const { store, deliver, capabilities, sentKinds } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    deliver('P', { kind: 'request-snapshot' });

    expect(sentKinds().slice(-2)).toEqual(['upsert', 'snapshot']);
  });

  it('flushes the queue on stop and sends nothing afterwards', () => {
    const { store, client, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    client.stop();
    expect(elementFrames()).toHaveLength(1);

    vi.advanceTimersByTime(1000);
    expect(elementFrames()).toHaveLength(1);
  });

  it('keeps an edit queued just before a reconcile snapshot by the live tie-break', () => {
    const { store, deliver, capabilities, reconnect, elementFrames } = setup();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('x', 5, 'B')] });
    reconnect();
    capabilities('hub');

    store.update('x', { position: { x: 9, y: 0 } });
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('x', 6, LOSING_EDITOR)] });
    vi.advanceTimersByTime(50);

    expect(store.getById('x')).toMatchObject({ version: 6, position: { x: 9, y: 0 } });
    expect(elementFrames().at(-1)?.op).toMatchObject({
      kind: 'upsert',
      element: { id: 'x', version: 6, editor: 'A', position: { x: 9, y: 0 } },
    });
  });

  it('shields an upsert queued before a reconnect from the reconcile snapshot', () => {
    const { store, deliver, capabilities, reconnect, elementFrames } = setup();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('x', 5, 'B')] });

    store.update('x', { position: { x: 9, y: 0 } });
    reconnect();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('x', 6, LOSING_EDITOR)] });

    expect(store.getById('x')).toMatchObject({ version: 6, position: { x: 9, y: 0 } });
    expect(elementFrames().at(-1)?.op).toMatchObject({
      kind: 'upsert',
      element: { id: 'x', version: 6, editor: 'A', position: { x: 9, y: 0 } },
    });
  });

  it('sends individual ops after reconnecting to a hub without opBatching', () => {
    const { store, capabilities, reconnect, elementFrames } = setup();
    capabilities('hub', true);
    store.add(shape('x'), REMOTE);
    store.update('x', { position: { x: 1, y: 0 } });
    vi.advanceTimersByTime(50);
    expect(elementFrames().map(({ op }) => op.kind)).toEqual(['batch']);

    reconnect();
    capabilities('hub', false);
    store.update('x', { position: { x: 2, y: 0 } });
    vi.advanceTimersByTime(50);

    expect(elementFrames().map(({ op }) => op.kind)).toEqual(['batch', 'upsert']);
  });

  it('sends an element created while the socket is down as a single upsert a 0.28 hub keeps', () => {
    const { store, deliver, capabilities, reconnect, socketClosed, elementFrames } = setup();
    capabilities('hub', true);
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [] });

    socketClosed();
    store.add(shape('n', 1, 'A'));
    vi.advanceTimersByTime(50);
    reconnect();
    capabilities('hub', false);
    // A 0.28 hub drops batch frames, so its snapshot holds only the single upserts.
    const accepted = elementFrames().flatMap(({ op }) =>
      op.kind === 'upsert' ? [op.element] : [],
    );
    deliver('hub', { kind: 'snapshot', to: 'A', elements: accepted });

    expect(elementFrames().map(({ op }) => op.kind)).toEqual(['upsert']);
    expect(store.getById('n')).toBeDefined();
  });

  it('batches again once a reconnected hub confirms opBatching', () => {
    const { store, capabilities, reconnect, socketClosed, elementFrames } = setup();
    capabilities('hub', true);
    store.add(shape('x'), REMOTE);

    socketClosed();
    reconnect();
    capabilities('hub', true);
    store.update('x', { position: { x: 1, y: 0 } });
    vi.advanceTimersByTime(50);

    expect(elementFrames().map(({ op }) => op.kind)).toEqual(['batch']);
  });

  it('drops the queue instead of flushing it to a peer below protocol 2', () => {
    const { store, deliver, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    deliver('Q', {
      kind: 'capabilities',
      capabilities: { ...createCurrentCapabilities([]), protocolVersion: 1 },
    });
    vi.advanceTimersByTime(50);

    expect(elementFrames()).toEqual([]);
  });

  it('does not batch for a peer that advertised opBatching', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('P', true);
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    vi.advanceTimersByTime(50);

    expect(elementFrames().map(({ op }) => op.kind)).toEqual(['upsert']);
  });

  it('never applies a queued op to the store twice', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('hub', true);
    store.add(shape('x'), REMOTE);
    let updates = 0;
    store.on('update', () => updates++);

    store.update('x', { position: { x: 1, y: 0 } });
    vi.advanceTimersByTime(50);
    store.update('x', { position: { x: 2, y: 0 } });
    vi.advanceTimersByTime(50);
    expect(updates).toBe(2);

    // Re-adding over the remove's tombstone takes the flush-time version lift: one store write.
    store.remove('x');
    store.add(shape('x', 1, 'A'));
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);

    expect(updates).toBe(3);
    expect(store.getById('x')).toMatchObject({ version: 5 });
    expect(elementFrames().at(-1)?.op).toEqual({
      kind: 'batch',
      ops: [
        { kind: 'remove', id: 'x', version: 4, editor: 'A' },
        { kind: 'upsert', element: expect.objectContaining({ id: 'x', version: 5, editor: 'A' }) },
      ],
    });
  });

  it('splits a batch by UTF-8 bytes and sends an op too large for a batch alone', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('hub', true);
    const text = (id: string, chars: number): CanvasElement => ({
      ...createHtmlElement({
        position: { x: 0, y: 0 },
        size: { w: 1, h: 1 },
        data: { s: 'é'.repeat(chars) },
      }),
      id,
    });

    for (const id of ['a', 'b', 'c']) store.add(text(id, 200_000));
    store.add(text('huge', 524_280));
    store.add(text('d', 10));
    vi.advanceTimersByTime(50);

    const frames = elementFrames();
    expect(frames.map(({ op }) => [op.kind, idsOf(op)])).toEqual([
      ['batch', ['a', 'b']],
      ['batch', ['c']],
      ['upsert', ['huge']],
      ['batch', ['d']],
    ]);
    for (const frame of frames.filter(({ op }) => op.kind === 'batch')) {
      expect(new TextEncoder().encode(frame.raw).length).toBeLessThanOrEqual(
        SYNC_LIMITS.maxFrameBytes,
      );
    }
  });

  it('sends an element too deep for a batch frame as a single op, in order', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('hub', true);
    let data: Record<string, unknown> = {};
    for (let i = 0; i < 27; i++) data = { n: data };
    const deep: CanvasElement = {
      ...createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 1, h: 1 }, data }),
      id: 'deep',
    };

    store.add(shape('a', 1, 'A'));
    store.add(deep);
    store.add(shape('b', 1, 'A'));
    vi.advanceTimersByTime(50);

    const frames = elementFrames();
    expect(frames.map(({ op }) => [op.kind, idsOf(op)])).toEqual([
      ['batch', ['a']],
      ['upsert', ['deep']],
      ['batch', ['b']],
    ]);
    for (const { raw } of frames) {
      expect(hasJsonDepthAtMost(raw, SYNC_LIMITS.maxFrameJsonDepth)).toBe(true);
    }
  });

  it('caps a batch at maxBatchOps ops', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('hub', true);

    for (let i = 0; i < SYNC_LIMITS.maxBatchOps + 1; i++) store.add(shape(`e${String(i)}`, 1, 'A'));
    vi.advanceTimersByTime(50);

    expect(elementFrames().map(({ op }) => idsOf(op).length)).toEqual([SYNC_LIMITS.maxBatchOps, 1]);
  });

  it('sends a remove issued from a store listener during a synchronous flush once, in order', () => {
    const { store, capabilities, queueEcho, elementFrames } = setup({
      flushIntervalMs: 0,
      echo: true,
    });
    capabilities('P');
    store.add(shape('c'), REMOTE);
    store.add(shape('d'), REMOTE);
    store.add(shape('x'), REMOTE);
    store.on('update', ({ current }, meta) => {
      if (current.id === 'c' && meta.origin === 'remote') store.remove('d');
    });
    queueEcho('P', { kind: 'upsert', element: shape('c', 4, 'P') });

    store.update('x', { position: { x: 1, y: 0 } });

    expect(elementFrames().map(({ op }) => [op.kind, idsOf(op)])).toEqual([
      ['upsert', ['x']],
      ['remove', ['d']],
    ]);
  });
});

describe('SyncClient flush cadence', () => {
  it('sends synchronously with flushIntervalMs 0', () => {
    const { store, capabilities, elementFrames } = setup({ flushIntervalMs: 0 });
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    store.update('x', { position: { x: 2, y: 0 } });

    expect(elementFrames().map(({ op }) => op.kind)).toEqual(['upsert', 'upsert']);
  });

  it('flushes the first op of an idle period on the next tick and waits the interval after', () => {
    const { store, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    expect(elementFrames()).toHaveLength(0);
    vi.advanceTimersByTime(0);
    expect(elementFrames()).toHaveLength(1);

    vi.advanceTimersByTime(20);
    store.update('x', { position: { x: 2, y: 0 } });
    vi.advanceTimersByTime(29);
    expect(elementFrames()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(elementFrames()).toHaveLength(2);
  });

  it('flush() sends the queue immediately', () => {
    const { store, client, capabilities, elementFrames } = setup();
    capabilities('P');
    store.add(shape('x'), REMOTE);

    store.update('x', { position: { x: 1, y: 0 } });
    client.flush();

    expect(elementFrames()).toHaveLength(1);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects flushIntervalMs %s',
    (flushIntervalMs) => {
      expect(
        () =>
          new SyncClient({
            store: new ElementStore(),
            transport: {
              send: () => undefined,
              onMessage: () => () => undefined,
              close: () => undefined,
            },
            flushIntervalMs,
          }),
      ).toThrow(RangeError);
    },
  );

  it('advertises opBatching in its capabilities', () => {
    const { frames } = setup();
    expect(frames[0]?.op).toMatchObject({ kind: 'capabilities', capabilities: { opBatching: 1 } });
  });
});

describe('SyncClient incoming batch', () => {
  it('applies the ops of a batch in order', () => {
    const { store, deliver, capabilities } = setup();
    capabilities('hub', true);

    deliver('hub', {
      kind: 'batch',
      ops: [
        { kind: 'upsert', element: shape('x', 1, 'B') },
        { kind: 'remove', id: 'x', version: 2, editor: 'B' },
        { kind: 'upsert', element: shape('y', 1, 'B') },
      ],
    });

    expect(store.getById('x')).toBeUndefined();
    expect(store.getById('y')).toMatchObject({ version: 1 });
  });

  it('drops a pre-admission batch carrying an extension upsert', () => {
    const registry = new ElementRegistry();
    registerVttElementTypes(registry);
    const { store, deliver, capabilities } = setup({ registry });
    const template = templateElementTypeDefinition.wrap(
      createTemplate({ position: { x: 0, y: 0 }, index: 'a0', templateShape: 'circle', radius: 3 }),
    );

    deliver('hub', { kind: 'batch', ops: [{ kind: 'upsert', element: template }] });
    expect(store.getById(template.id)).toBeUndefined();
    capabilities('hub');

    expect(store.getById(template.id)).toBeUndefined();
  });

  it('applies a batch remove after the held upsert it targets', () => {
    const registry = new ElementRegistry();
    registerVttElementTypes(registry);
    const { store, deliver, capabilities } = setup({ registry });
    const template = templateElementTypeDefinition.wrap(
      createTemplate({ position: { x: 0, y: 0 }, index: 'a0', templateShape: 'circle', radius: 3 }),
    );

    deliver('hub', { kind: 'upsert', element: template });
    deliver('hub', {
      kind: 'batch',
      ops: [{ kind: 'remove', id: template.id, version: template.version + 1, editor: 'hub' }],
    });
    capabilities('hub');

    expect(store.getById(template.id)).toBeUndefined();
  });
});

function layerDef(name: string): Layer {
  return { id: 'layer-x', name, visible: true, locked: false, order: 100, opacity: 1 };
}

function sentOps(frames: readonly Frame[]): string[] {
  return frames.map(({ op }) => [op.kind, ...idsOf(op)].join(':'));
}

describe('SyncClient offline hold', () => {
  it('writes nothing while the socket is down and sends capabilities first on reconnect', () => {
    const { store, client, deliver, capabilities, frames, reconnect, socketClosed } = setup();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('k')] });
    const before = frames.length;

    socketClosed();
    store.add(shape('n', 1, 'A'));
    store.remove('k');
    client.sendPresence({ x: 1 });
    vi.advanceTimersByTime(50);
    expect(frames).toHaveLength(before);

    reconnect();
    expect(sentOps(frames.slice(before))).toEqual(['capabilities']);
    capabilities('hub');
    expect(sentOps(frames.slice(before + 1))).toEqual([
      'capabilities',
      'upsert:n',
      'remove:k',
      'request-snapshot',
    ]);
  });

  it('sends 1,500 edits made before the first admission exactly once', () => {
    const { store, capabilities, elementFrames } = setup();
    const ids = Array.from({ length: 1500 }, (_, i) => `e${String(i)}`);

    for (const id of ids) store.add(shape(id, 1, 'A'));
    vi.advanceTimersByTime(50);
    capabilities('hub');

    expect(elementFrames().flatMap(({ op }) => idsOf(op))).toEqual(ids);
  });

  it('sends one upsert of the final state for an element edited in two flushes while down', () => {
    const { store, capabilities, reconnect, socketClosed, elementFrames } = setup();
    capabilities('hub');
    store.add(shape('x'), REMOTE);

    socketClosed();
    store.update('x', { position: { x: 1, y: 0 } });
    vi.advanceTimersByTime(50);
    store.update('x', { position: { x: 2, y: 0 } });
    vi.advanceTimersByTime(50);
    reconnect();
    capabilities('hub');

    expect(elementFrames()).toHaveLength(1);
    expect(elementFrames()[0]?.op).toMatchObject({
      kind: 'upsert',
      element: { id: 'x', version: 3, position: { x: 2, y: 0 } },
    });
  });

  it.each([
    [
      'clear',
      (store: ElementStore) => {
        store.add(shape('a', 1, 'A'));
        store.clear();
        store.add(shape('b', 1, 'A'));
      },
    ],
    [
      'loadSnapshot',
      (store: ElementStore) => {
        store.add(shape('a', 1, 'A'));
        store.loadSnapshot([shape('b', 1, 'A')]);
      },
    ],
  ])('sends removes, not a clear, for a %s made while down', (_, wipe) => {
    const { store, deliver, capabilities, frames, reconnect, socketClosed } = setup();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('k')] });
    const before = frames.length;

    socketClosed();
    wipe(store);
    vi.advanceTimersByTime(50);
    expect(frames).toHaveLength(before);

    reconnect();
    capabilities('hub');
    const sent = sentOps(frames.slice(before));
    expect(sent).not.toContain('clear');
    expect(sent).not.toContain('upsert:a');
    expect(sent).toContain('remove:k');
    expect(sent).toContain('upsert:b');

    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('k'), shape('p', 1, 'P')] });
    expect(
      store
        .getAll()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['b', 'p']);
  });

  it('sends a clear made before the first admission ahead of a later upsert', () => {
    const { store, capabilities, sentKinds } = setup();
    store.add(shape('k'), REMOTE);

    store.clear();
    store.add(shape('b', 1, 'A'));
    vi.advanceTimersByTime(50);
    capabilities('hub');

    expect(sentKinds().filter((kind) => kind === 'clear' || kind === 'upsert')).toEqual([
      'clear',
      'upsert',
    ]);
  });

  it('drops the oldest held layer op past capabilityQueueLimit and reports it', () => {
    const reportError = vi.fn();
    vi.stubGlobal('reportError', reportError);
    const { client, capabilities, frames, reconnect, socketClosed } = setup({
      capabilityQueueLimit: 2,
      layers: true,
    });
    capabilities('hub');

    socketClosed();
    expect(() => {
      for (const name of ['v1', 'v2', 'v3']) client.publishLayerUpsert(layerDef(name));
    }).not.toThrow();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(String(reportError.mock.calls[0]?.[0])).toContain('layer-upsert');

    reconnect();
    capabilities('hub');
    expect(frames.flatMap(({ op }) => (op.kind === 'layer-upsert' ? [op.layer.name] : []))).toEqual(
      ['v2', 'v3'],
    );
  });

  it('sends a clear held before the first admission ahead of more layer ops than the limit', () => {
    vi.stubGlobal('reportError', vi.fn());
    const { store, client, capabilities, sentKinds } = setup({
      capabilityQueueLimit: 2,
      layers: true,
    });
    store.add(shape('k'), REMOTE);

    store.clear();
    for (const name of ['v1', 'v2', 'v3']) client.publishLayerUpsert(layerDef(name));
    capabilities('hub');

    expect(sentKinds().filter((kind) => kind === 'clear' || kind === 'layer-upsert')).toEqual([
      'clear',
      'layer-upsert',
      'layer-upsert',
    ]);
  });

  it('sends one snapshot request after two reconnects without admission', () => {
    const { capabilities, frames, reconnect, socketClosed } = setup();
    capabilities('hub');
    const before = frames.length;

    socketClosed();
    reconnect();
    socketClosed();
    reconnect();
    capabilities('hub');

    expect(sentOps(frames.slice(before)).filter((op) => op === 'request-snapshot')).toHaveLength(1);
  });

  it('keeps an element edited while down when the reconcile snapshot lacks it', () => {
    const { store, deliver, capabilities, reconnect, socketClosed } = setup();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('x', 5, 'B')] });

    socketClosed();
    store.update('x', { position: { x: 9, y: 0 } });
    vi.advanceTimersByTime(50);
    reconnect();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [] });

    expect(store.getById('x')).toMatchObject({ position: { x: 9, y: 0 } });
  });

  it.each([
    ['with', true, ['capabilities', 'batch:n1:n2:n3', 'request-snapshot']],
    ['without', false, ['capabilities', 'upsert:n1', 'upsert:n2', 'upsert:n3', 'request-snapshot']],
  ])(
    'sends the held ops a close interrupted on the next admission, %s opBatching',
    (_, opBatching, expected) => {
      const { store, client, capabilities, frames, reconnect, socketClosed, closeAfterNextOp } =
        setup({ layers: true });
      capabilities('hub', opBatching);

      socketClosed();
      client.publishLayerUpsert(layerDef('v1'));
      for (const id of ['n1', 'n2', 'n3']) store.add(shape(id, 1, 'A'));
      vi.advanceTimersByTime(50);
      reconnect();
      closeAfterNextOp();
      capabilities('hub', opBatching);
      expect(frames.filter(({ op }) => op.kind === 'layer-upsert')).toHaveLength(1);

      reconnect();
      const before = frames.length;
      capabilities('hub', opBatching);
      expect(sentOps(frames.slice(before))).toEqual(expected);
    },
  );

  it('sends a clear, not removes, for a clear after stop and start before admission', () => {
    const { store, client, deliver, capabilities, frames, socketClosed } = setup();
    capabilities('hub');
    deliver('hub', { kind: 'snapshot', to: 'A', elements: [shape('k')] });

    socketClosed();
    client.stop();
    client.start();
    const before = frames.length;
    store.clear();
    vi.advanceTimersByTime(50);
    capabilities('hub');

    const sent = sentOps(frames.slice(before));
    expect(sent).toContain('clear');
    expect(sent).not.toContain('remove:k');
  });
});

describe('SyncClient layers removed while away', () => {
  const R = 1000;
  const def = (id: string, name = id): Layer => ({
    id,
    name,
    visible: true,
    locked: false,
    order: 100,
    opacity: 1,
  });
  const live = (id: string, version = 1, editor = 'B'): LayerRecord => ({
    id,
    version,
    editor,
    definition: def(id),
  });

  function layerSetup(
    options: {
      caps?: Record<string, unknown>;
      from?: string;
      ledger?: LayerLedger;
      firstSnapshot?: 'merge';
    } = {},
  ) {
    const ledger = options.ledger ?? new LayerLedger();
    const updates: RemoteLayerUpdate[] = [];
    const t = setup({
      layers: { applyLayer: (u) => updates.push(u), ledger },
      firstSnapshot: options.firstSnapshot,
    });
    const from = options.from ?? 'hub';
    const caps = options.caps ?? { tombstoneRetentionMs: R };
    const admit = (): void =>
      t.deliver(from, {
        kind: 'capabilities',
        capabilities: { ...createCurrentCapabilities([]), ...caps },
      });
    const snapshot = (
      layers: LayerRecord[],
      elements = [shape('e')],
      layerStoreId?: unknown,
    ): void => t.deliver(from, { kind: 'snapshot', to: 'A', elements, layers, layerStoreId });
    const leave = (ms: number): void => {
      t.socketClosed();
      vi.advanceTimersByTime(ms);
    };
    const rejoin = (): void => {
      t.reconnect();
      admit();
    };
    const layerOps = (start = 0): string[] =>
      t.frames.slice(start).flatMap(({ op }) => {
        if (op.kind === 'layer-upsert') return [`upsert:${op.layer.id}@${String(op.version)}`];
        if (op.kind === 'layer-remove') return [`remove:${op.id}@${String(op.version)}`];
        return [];
      });
    return { ...t, ledger, updates, admit, snapshot, leave, rejoin, layerOps };
  }

  it.each([
    ['from the relay', 'B', (c: ReturnType<typeof layerSetup>) => c.snapshot([live('L')])],
    [
      'published by this client',
      'A',
      (c: ReturnType<typeof layerSetup>) => {
        c.snapshot([]);
        c.client.publishLayerUpsert(def('L'));
      },
    ],
  ])('forgets a layer %s that a snapshot after an absence of R lacks', (_, editor, hold) => {
    const c = layerSetup();
    c.admit();
    hold(c);
    const before = c.frames.length;

    c.leave(R);
    c.rejoin();
    c.snapshot([]);

    expect(c.layerOps(before)).toEqual([]);
    expect(c.ledger.get('L')).toBeUndefined();
    expect(c.updates.at(-1)).toEqual({
      record: { id: 'L', version: 1, editor },
      source: 'snapshot',
    });
  });

  it('sends nothing for a layer edited offline before or after a snapshot that lacks it', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')]);
    const before = c.frames.length;

    c.leave(R);
    c.client.publishLayerUpsert(def('L', 'offline'));
    c.rejoin();
    expect(c.layerOps(before)).toEqual([]);
    c.snapshot([]);

    expect(c.layerOps(before)).toEqual([]);
    expect(c.ledger.get('L')).toBeUndefined();
  });

  it('sends a layer created while away after the snapshot', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')]);

    c.leave(R);
    c.client.publishLayerUpsert(def('N'));
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([live('L')]);

    expect(c.layerOps(atSnapshot)).toEqual(['upsert:N@1']);
  });

  it.each([
    ['after an absence shorter than 0.9 R', { tombstoneRetentionMs: R }, 0.9 * R - 1],
    ['after any absence from a relay without retention', {}, 100 * R],
  ])('re-pushes a layer the snapshot lacks %s', (_, caps, away) => {
    const c = layerSetup({ caps });
    c.admit();
    c.snapshot([live('L')]);

    c.leave(away);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([]);

    expect(c.layerOps(atSnapshot)).toEqual(['upsert:L@1']);
    expect(c.ledger.get('L')).toEqual(live('L'));
  });

  it('sends a layer edited offline once, after a snapshot holding the old version', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')]);
    const before = c.frames.length;

    c.leave(R);
    c.client.publishLayerUpsert(def('L', 'offline'));
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([live('L')]);

    expect(c.layerOps(before)).toEqual(['upsert:L@2']);
    expect(c.layerOps(atSnapshot)).toEqual(['upsert:L@2']);
  });

  it('applies a version-1 upsert of a forgotten layer from another client', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')]);
    c.leave(R);
    c.rejoin();
    c.snapshot([]);

    c.deliver('C', { kind: 'layer-upsert', layer: def('L'), version: 1, editor: 'C' });

    expect(c.ledger.get('L')).toEqual(live('L', 1, 'C'));
    expect(c.updates.at(-1)).toEqual({ record: live('L', 1, 'C'), source: 'op' });
  });

  it('drops its removal older than R and re-pushes a younger one once', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('old'), live('young')]);
    c.client.publishLayerRemove('old');
    vi.advanceTimersByTime(R / 2);
    c.client.publishLayerRemove('young');
    vi.advanceTimersByTime(R / 2 - 1);
    c.deliver('B', { kind: 'presence', data: null });
    const before = c.frames.length;

    c.leave(2);
    c.rejoin();
    c.snapshot([]);
    expect(c.layerOps(before)).toEqual(['remove:young@2']);
    expect(c.ledger.get('old')).toBeUndefined();

    c.deliver('hub', { kind: 'layer-remove', id: 'young', version: 2, editor: 'hub' });
    const afterAnswer = c.frames.length;
    c.leave(1);
    c.rejoin();
    c.snapshot([]);
    expect(c.layerOps(afterAnswer)).toEqual([]);
  });

  it('sends an offline removal older than R when the snapshot still carries the layer', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')]);
    c.leave(0);
    c.client.publishLayerRemove('L');
    const sinceRemove = c.updates.length;

    vi.advanceTimersByTime(R + 1);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([live('L')]);

    expect(c.layerOps(atSnapshot)).toEqual(['remove:L@2']);
    expect(c.ledger.get('L')).toEqual({ id: 'L', version: 2, editor: 'A' });
    expect(c.updates.slice(sinceRemove).filter(({ record }) => record.definition)).toEqual([]);
  });

  it('counts frames while joined as contact, but not frames before the reconcile snapshot', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L'), live('M')]);
    vi.advanceTimersByTime(R / 2);
    c.deliver('B', { kind: 'presence', data: null });

    c.leave(R / 2);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([live('M')]);
    expect(c.layerOps(atSnapshot)).toEqual(['upsert:L@1']);

    c.leave(R);
    c.rejoin();
    c.deliver('B', { kind: 'presence', data: null });
    c.snapshot([]);
    expect(c.ledger.get('L')).toBeUndefined();
    expect(c.ledger.get('M')).toBeUndefined();
  });

  it('keeps what the relay had across a successor client sharing the ledger', () => {
    const first = layerSetup();
    first.admit();
    first.snapshot([live('L')]);
    first.client.stop();
    vi.advanceTimersByTime(R);

    const next = layerSetup({ ledger: first.ledger, firstSnapshot: 'merge' });
    next.admit();
    next.snapshot([]);

    expect(next.layerOps()).toEqual([]);
    expect(first.ledger.get('L')).toBeUndefined();
  });

  it('sends layers created before admission and before the snapshot of a return after R', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')]);

    c.leave(R);
    c.client.publishLayerUpsert(def('P'));
    c.rejoin();
    c.client.publishLayerUpsert(def('Q'));
    const atSnapshot = c.frames.length;
    c.snapshot([]);

    expect(c.layerOps(atSnapshot)).toEqual(['upsert:P@1', 'upsert:Q@1']);
    expect(c.ledger.get('L')).toBeUndefined();
  });

  it('re-pushes everything to a completely empty snapshot after an absence of R', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')]);

    c.leave(R);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([], []);

    expect(c.layerOps(atSnapshot)).toEqual(['upsert:L@1']);
    expect(c.ledger.get('L')).toEqual(live('L'));
  });

  it.each([
    ['another id', 's1', 's2'],
    ['no id', 's1', undefined],
    ['an id after none', undefined, 's2'],
  ])(
    'keeps and re-sends a layer a snapshot with %s lacks after an absence of R',
    (_, stored, next) => {
      const c = layerSetup();
      c.admit();
      c.snapshot([live('L')], [shape('e')], stored);
      const sinceJoin = c.updates.length;

      c.leave(R);
      c.rejoin();
      const atSnapshot = c.frames.length;
      c.snapshot([], [shape('e')], next);

      expect(c.layerOps(atSnapshot)).toEqual(['upsert:L@1']);
      expect(c.ledger.get('L')).toEqual(live('L'));
      expect(c.updates.slice(sinceJoin)).toEqual([]);
    },
  );

  it.each([
    ['with elements', [shape('e')]],
    ['completely empty', []],
  ])('forgets a layer a same-store snapshot %s lacks after an absence of R', (_, elements) => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')], [shape('e')], 's1');

    c.leave(R);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([], elements, 's1');

    expect(c.layerOps(atSnapshot)).toEqual([]);
    expect(c.ledger.get('L')).toBeUndefined();
    expect(c.updates.at(-1)).toEqual({
      record: { id: 'L', version: 1, editor: 'B' },
      source: 'snapshot',
    });
  });

  it.each([
    ['another store', 's2', ['remove:L@2']],
    ['the same store', 's1', []],
  ])('re-sends a removal older than R only to a snapshot from %s', (_, next, expected) => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')], [shape('e')], 's1');
    c.leave(0);
    c.client.publishLayerRemove('L');

    vi.advanceTimersByTime(R + 1);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([], [shape('e')], next);

    expect(c.layerOps(atSnapshot)).toEqual(expected);
  });

  it('compares a second return with the store id of the first', () => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')], [shape('e')], 's1');
    c.leave(R);
    c.rejoin();
    c.snapshot([], [shape('e')], 's2');
    expect(c.ledger.get('L')).toEqual(live('L'));

    c.leave(R);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([], [shape('e')], 's2');

    expect(c.layerOps(atSnapshot)).toEqual([]);
    expect(c.ledger.get('L')).toBeUndefined();
  });

  it('keeps the store id for a successor client sharing the ledger', () => {
    const first = layerSetup();
    first.admit();
    first.snapshot([live('L')], [shape('e')], 's1');
    first.client.stop();
    vi.advanceTimersByTime(R);

    const next = layerSetup({ ledger: first.ledger, firstSnapshot: 'merge' });
    next.admit();
    next.snapshot([], [], 's1');

    expect(next.layerOps()).toEqual([]);
    expect(first.ledger.get('L')).toBeUndefined();
  });

  it('stores the store id of a snapshot from a relay without retention', () => {
    const c = layerSetup({ caps: {} });
    c.admit();
    c.snapshot([live('L')], [shape('e')], 's1');

    c.leave(R);
    c.reconnect();
    c.deliver('hub', {
      kind: 'capabilities',
      capabilities: { ...createCurrentCapabilities([]), tombstoneRetentionMs: R },
    });
    const atSnapshot = c.frames.length;
    c.snapshot([], [], 's1');

    expect(c.layerOps(atSnapshot)).toEqual([]);
    expect(c.ledger.get('L')).toBeUndefined();
  });

  it.each([
    ['a number', 42, ['upsert:L@1']],
    ['an empty string', '', ['upsert:L@1']],
    ['129 characters', 'x'.repeat(129), ['upsert:L@1']],
    ['128 characters', 'x'.repeat(128), []],
  ])('treats a store id of %s as valid only within 1 to 128 characters', (_, id, expected) => {
    const c = layerSetup();
    c.admit();
    c.snapshot([live('L')], [shape('e')], id);

    c.leave(R);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([], [], id);

    expect(c.layerOps(atSnapshot)).toEqual(expected);
  });

  it('re-pushes a layer the snapshot of a non-hub peer lacks after any absence', () => {
    const c = layerSetup({ from: 'peer' });
    c.admit();
    c.snapshot([live('L')]);

    c.leave(R);
    c.rejoin();
    const atSnapshot = c.frames.length;
    c.snapshot([]);

    expect(c.layerOps(atSnapshot)).toEqual(['upsert:L@1']);
  });
});
