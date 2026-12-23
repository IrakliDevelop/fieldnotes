import { describe, expect, it } from 'vitest';
import { createShape, ElementStore, type CanvasElement } from '@fieldnotes/core';
import { BroadcastChannelTransport } from './broadcast-channel-transport';
import { createCurrentCapabilities } from './capabilities';
import { SyncClient, type SyncClientOptions } from './sync-client';

interface Frame {
  from: string;
  op: { kind: string; to?: string; session?: unknown; capabilities?: unknown };
}

const MAX_FRAMES = 2000;
const SEEDS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/**
 * A shared bus. Async delivery queues every frame; seed 0 delivers in send order, any
 * other seed interleaves senders at random while keeping each sender-to-receiver order.
 */
function createBus({ sync = false, seed = 0 } = {}) {
  const channels = new Set<FakeChannel>();
  const queue: { from: FakeChannel; to: FakeChannel; data: string }[] = [];
  const frames: Frame[] = [];
  let state = seed;
  const random = (): number => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };

  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;

    constructor() {
      channels.add(this);
    }

    postMessage(data: string): void {
      if (frames.length >= MAX_FRAMES) throw new Error('unbounded frames');
      frames.push(JSON.parse(data) as Frame);
      for (const to of [...channels]) {
        if (to === this) continue;
        if (sync) to.onmessage?.({ data } as MessageEvent);
        else queue.push({ from: this, to, data });
      }
    }

    close(): void {
      channels.delete(this);
    }
  }

  return {
    BroadcastChannel: FakeChannel as unknown as typeof BroadcastChannel,
    frames,
    capabilityFrames: () => frames.filter((f) => f.op.kind === 'capabilities').length,
    drain(): void {
      while (queue.length > 0) {
        let index = 0;
        if (seed !== 0) {
          const picked = queue[Math.floor(random() * queue.length)];
          index = queue.findIndex((d) => d.from === picked?.from && d.to === picked.to);
        }
        const [delivery] = queue.splice(index, 1);
        if (delivery && channels.has(delivery.to)) {
          delivery.to.onmessage?.({ data: delivery.data } as MessageEvent);
        }
      }
    },
  };
}

type Bus = ReturnType<typeof createBus>;

function shape(id: string, x = 0): CanvasElement {
  return { ...createShape({ index: 'a0', position: { x, y: 0 }, size: { w: 10, h: 10 } }), id };
}

function peer(
  bus: Bus,
  clientId: string,
  elements: CanvasElement[] = [],
  options: Partial<SyncClientOptions> = {},
) {
  const store = new ElementStore();
  for (const element of elements) store.add(element);
  const transport = new BroadcastChannelTransport('board', {
    BroadcastChannel: bus.BroadcastChannel,
  });
  const client = new SyncClient({ store, transport, clientId, flushIntervalMs: 0, ...options });
  return {
    store,
    transport,
    client,
    ids: () =>
      store
        .getAll()
        .map((e) => e.id)
        .sort(),
  };
}

function startAll(bus: Bus, peers: { client: SyncClient }[]): void {
  for (const p of peers) {
    p.client.start();
    bus.drain();
  }
}

describe.each([
  ['async', false],
  ['sync', true],
])('a restarted client on a %s bus', (_mode, sync) => {
  it('a new instance with the same id syncs both ways', () => {
    const bus = createBus({ sync });
    const a = peer(bus, 'A', [shape('a0')]);
    const b = peer(bus, 'B');
    startAll(bus, [a, b]);
    b.client.stop();

    const b2 = peer(bus, 'B');
    b2.client.start();
    bus.drain();
    a.store.add(shape('a1'));
    b2.store.add(shape('b1'));
    bus.drain();

    expect(a.ids()).toEqual(['a0', 'a1', 'b1']);
    expect(b2.ids()).toEqual(['a0', 'a1', 'b1']);
  });

  it('stop() then start() sends edits made while stopped and takes the peer deletion', () => {
    const bus = createBus({ sync });
    const a = peer(bus, 'A', [shape('kept'), shape('gone')]);
    const b = peer(bus, 'B', [shape('edited')]);
    startAll(bus, [a, b]);

    b.client.stop();
    b.store.add(shape('offline'));
    b.store.update('edited', { position: { x: 5, y: 0 } });
    a.store.remove('gone');
    bus.drain();
    b.client.start();
    bus.drain();

    expect(a.ids()).toEqual(['edited', 'kept', 'offline']);
    expect(b.ids()).toEqual(['edited', 'kept', 'offline']);
    expect(a.store.getById('edited')?.position.x).toBe(5);
  });

  it('a reload that cut the old channel off without stop() syncs both ways', () => {
    const bus = createBus({ sync });
    const a = peer(bus, 'A', [shape('a0')]);
    const b = peer(bus, 'B');
    startAll(bus, [a, b]);
    b.transport.close();

    const b2 = peer(bus, 'B');
    b2.client.start();
    bus.drain();
    a.store.add(shape('a1'));
    b2.store.add(shape('b1'));
    bus.drain();

    expect(a.ids()).toEqual(['a0', 'a1', 'b1']);
    expect(b2.ids()).toEqual(['a0', 'a1', 'b1']);
  });

  it('a clear before the first snapshot does not hide the board after stop() and start()', () => {
    const bus = createBus({ sync });
    const b = peer(bus, 'B', [shape('mine')]);
    b.client.start();
    b.store.clear();
    b.client.stop();
    const a = peer(bus, 'A', [shape('a0')]);
    a.client.start();
    bus.drain();

    b.client.start();
    bus.drain();

    expect(b.ids()).toEqual(['a0']);
    expect(a.ids()).toEqual(['a0']);
  });
});

describe.each(SEEDS)('three clients, delivery order %i', (seed) => {
  function threeJoined() {
    const bus = createBus({ seed });
    const a = peer(bus, 'A', [shape('a0')]);
    const b = peer(bus, 'B');
    const c = peer(bus, 'C');
    startAll(bus, [a, b, c]);
    return { bus, a, b, c };
  }

  it('a restart converges and syncs again', () => {
    const { bus, a, b, c } = threeJoined();
    b.client.stop();
    const b2 = peer(bus, 'B');
    b2.client.start();
    bus.drain();
    b2.store.add(shape('b1'));
    bus.drain();

    for (const p of [a, b2, c]) expect(p.ids()).toEqual(['a0', 'b1']);
  });

  it('keeps an element the restarted client drew between the two peer snapshots', () => {
    const { bus, a, b, c } = threeJoined();
    b.client.stop();
    const b2 = peer(bus, 'B');
    b2.client.start();
    let drawn = false;
    b2.transport.onMessage((message) => {
      const frame = JSON.parse(message) as Frame;
      if (drawn || frame.op.kind !== 'snapshot' || frame.op.to !== 'B') return;
      drawn = true;
      b2.store.add(shape('drawn'));
    });
    bus.drain();

    expect(drawn).toBe(true);
    for (const p of [a, b2, c]) expect(p.ids()).toEqual(['a0', 'drawn']);
  });

  it('a restarted client keeps an element nobody else has and sends it', () => {
    const { bus, a, b, c } = threeJoined();
    b.client.stop();
    const b2 = peer(bus, 'B', [shape('offline')]);
    b2.client.start();
    bus.drain();

    for (const p of [a, b2, c]) expect(p.ids()).toEqual(['a0', 'offline']);
  });

  it('two clients reloading together with empty stores wipe nobody', () => {
    const { bus, a, b, c } = threeJoined();
    a.client.stop();
    b.client.stop();
    const a2 = peer(bus, 'A');
    const b2 = peer(bus, 'B');
    a2.client.start();
    b2.client.start();
    bus.drain();

    for (const p of [a2, b2, c]) expect(p.ids()).toEqual(['a0']);
  });
});

/** Answers every capabilities frame and never sends a session. */
function answerEverything(bus: Bus, id: string): void {
  const transport = new BroadcastChannelTransport('board', {
    BroadcastChannel: bus.BroadcastChannel,
  });
  const capabilities = createCurrentCapabilities([]);
  transport.onMessage((message) => {
    const frame = JSON.parse(message) as Frame;
    if (frame.op.kind !== 'capabilities') return;
    transport.send(JSON.stringify({ from: id, op: { kind: 'capabilities', capabilities } }));
  });
}

/** A released client: no session, and each id answered once per handshake. */
function releasedPeer(bus: Bus, id: string) {
  const transport = new BroadcastChannelTransport('board', {
    BroadcastChannel: bus.BroadcastChannel,
  });
  const capabilities = createCurrentCapabilities([]);
  const answered = new Set<string>();
  const received: Frame[] = [];
  const send = (op: object): void => transport.send(JSON.stringify({ from: id, op }));
  return {
    received,
    send,
    start(): void {
      transport.onMessage((message) => {
        const frame = JSON.parse(message) as Frame;
        received.push(frame);
        if (frame.op.kind !== 'capabilities' || answered.has(frame.from)) return;
        answered.add(frame.from);
        send({ kind: 'capabilities', capabilities });
      });
      send({ kind: 'capabilities', capabilities });
    },
  };
}

describe.each([
  ['async', false],
  ['sync', true],
])('capability frames on a %s bus', (_mode, sync) => {
  it.each([
    ['two clients', ['A', 'B'], 4],
    ['three clients', ['A', 'B', 'C'], 9],
    ['two ids with two tabs each', ['A', 'A', 'B', 'B'], 12],
  ])('first contact of %s (%j) sends exactly %i', (_name, ids, expected) => {
    const bus = createBus({ sync });
    const peers = ids.map((id) => peer(bus, id));
    for (const p of peers) p.client.start();
    bus.drain();

    expect(bus.capabilityFrames()).toBe(expected);
  });

  it('one restart with one peer sends exactly 3', () => {
    const bus = createBus({ sync });
    const a = peer(bus, 'A');
    const b = peer(bus, 'B');
    startAll(bus, [a, b]);
    const before = bus.capabilityFrames();
    b.client.stop();
    b.client.start();
    bus.drain();

    expect(bus.capabilityFrames() - before).toBe(3);
  });

  it('a peer that answers every capabilities frame without a session stays bounded', () => {
    const bus = createBus({ sync });
    answerEverything(bus, 'P');
    const a = peer(bus, 'A');
    a.client.start();
    bus.drain();

    expect(bus.capabilityFrames()).toBe(4);
  });

  it('a second tab with the same id keeps the first tab unflushed add', () => {
    const bus = createBus({ sync });
    const a = peer(bus, 'A', [shape('a0')]);
    const tab1 = peer(bus, 'B', [], { flushIntervalMs: 50 });
    startAll(bus, [a, tab1]);
    tab1.store.add(shape('unflushed'));

    const tab2 = peer(bus, 'B');
    tab2.client.start();
    bus.drain();
    tab1.client.flush();
    bus.drain();
    tab1.client.stop();

    expect(tab1.ids()).toEqual(['a0', 'unflushed']);
    expect(a.ids()).toEqual(['a0', 'unflushed']);
  });
});

describe('capabilities session', () => {
  it('is shared by one start, changes on the next, and stays out of the capabilities object', () => {
    const bus = createBus();
    const a = peer(bus, 'A');
    const b = peer(bus, 'B');
    startAll(bus, [a, b]);
    const fromB = () => bus.frames.filter((f) => f.from === 'B' && f.op.kind === 'capabilities');
    const first = fromB();
    b.client.stop();
    b.client.start();
    bus.drain();
    const second = fromB().slice(first.length);

    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    const firstSession = first[0]?.op.session;
    const secondSession = second[0]?.op.session;
    expect(typeof firstSession).toBe('string');
    expect(first[1]?.op.session).toBe(firstSession);
    expect(typeof secondSession).toBe('string');
    expect(second[1]?.op.session).toBe(secondSession);
    expect(secondSession).not.toBe(firstSession);
    for (const frame of [...first, ...second]) {
      expect(frame.op.capabilities).toEqual(first[0]?.op.capabilities);
      expect(frame.op.capabilities).not.toHaveProperty('session');
    }
  });
});

describe('a released peer without sessions', () => {
  it.each([
    ['the new client starts first', true, 4],
    ['the released peer starts first', false, 4],
  ])('completes first contact when %s', (_name, newFirst, frames) => {
    const bus = createBus();
    const a = peer(bus, 'A', [shape('a0')]);
    const released = releasedPeer(bus, 'R');
    if (newFirst) a.client.start();
    else released.start();
    bus.drain();
    if (newFirst) released.start();
    else a.client.start();
    bus.drain();
    released.send({ kind: 'upsert', element: shape('r0') });
    bus.drain();

    expect(bus.capabilityFrames()).toBe(frames);
    expect(released.received.some((f) => f.op.kind === 'request-snapshot')).toBe(true);
    expect(a.ids()).toEqual(['a0', 'r0']);
  });
});

/** A relay connection the test drives: frames from `hub` and reconnects. */
function hubTransport() {
  const handlers = new Set<(message: string) => void>();
  const reconnectHandlers = new Set<() => void>();
  const sent: Frame[] = [];
  return {
    sent,
    send(message: string): void {
      sent.push(JSON.parse(message) as Frame);
    },
    onMessage(handler: (message: string) => void): () => void {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    onReconnect(handler: () => void): () => void {
      reconnectHandlers.add(handler);
      return () => reconnectHandlers.delete(handler);
    },
    close(): void {
      handlers.clear();
    },
    deliver(op: object): void {
      for (const handler of [...handlers]) handler(JSON.stringify({ from: 'hub', op }));
    },
    reconnect(): void {
      for (const handler of [...reconnectHandlers]) handler();
    },
  };
}

describe('restart rules that depend on the sender', () => {
  const capabilities = { kind: 'capabilities', capabilities: createCurrentCapabilities([]) };

  it('a relay client restarted while reconnecting keeps an add the hub never admitted', () => {
    const hub = hubTransport();
    const store = new ElementStore();
    const client = new SyncClient({ store, transport: hub, clientId: 'B', flushIntervalMs: 0 });
    client.start();
    hub.deliver(capabilities);
    hub.deliver({ kind: 'snapshot', to: 'B', elements: [] });
    hub.reconnect();
    store.add(shape('x'));
    client.stop();
    client.start();
    hub.deliver(capabilities);
    hub.deliver({ kind: 'snapshot', to: 'B', elements: [] });

    expect(store.getById('x')).toBeDefined();
  });

  it('a peer snapshot removes what the host discards and sends what it preserves', () => {
    const bus = createBus();
    const a = peer(bus, 'A');
    const b = peer(bus, 'B', [], {
      resolveLocalOnly: () => ({ discard: ['x'], preserve: ['y'] }),
    });
    startAll(bus, [a, b]);
    b.client.stop();
    b.store.add(shape('x'));
    b.store.add(shape('y'));
    b.client.start();
    bus.drain();

    expect(b.ids()).toEqual(['y']);
    expect(a.ids()).toEqual(['y']);
    expect(bus.frames.some((f) => JSON.stringify(f).includes('"id":"x"'))).toBe(false);
  });
});
