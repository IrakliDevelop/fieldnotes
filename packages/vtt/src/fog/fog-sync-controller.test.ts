import { describe, it, expect } from 'vitest';
import type { ClientSyncPlugin, SyncOp } from '@fieldnotes/sync';
import { createFogClientPlugin } from '../sync';
import { FogManager } from './fog-manager';
import { encodeBase64 } from './tile-codec';
import type { FogSnapshot } from './fog-sync-types';
import type { FogDefinitionV1, FogStateV1, FogTileV1 } from './types';

const definition: FogDefinitionV1 = {
  version: 1,
  generation: 'g',
  bounds: { x: 0, y: 0, w: 384, h: 128 },
  cellSize: 1,
  tileCells: 128,
  base: 'covered',
};

function tile(x: number, byte: number): FogTileV1 {
  return { x, y: 0, data: encodeBase64(new Uint8Array(2048).fill(byte)) };
}

const A = tile(0, 0x0f);
const B = tile(1, 0xf0);
const A2 = tile(0, 0x33);
const C = tile(2, 0x55);

const hub: FogSnapshot = {
  meta: { version: 1, editor: 'gm', definition },
  tiles: [
    { generation: 'g', ...A, version: 1, editor: 'gm' },
    { generation: 'g', ...B, version: 1, editor: 'gm' },
  ],
};

interface Client {
  readonly manager: FogManager;
  readonly plugin: ClientSyncPlugin;
  readonly sent: SyncOp[];
  stop: (() => void) | undefined;
}

function client(clientId: string): Client {
  let id = 0;
  const manager = new FogManager({ idFactory: () => `${clientId}-gen-${++id}` });
  const plugin = createFogClientPlugin({ manager });
  const sent: SyncOp[] = [];
  return { manager, plugin, sent, stop: undefined };
}

function start(c: Client, clientId: string): void {
  c.stop = c.plugin.start?.({ clientId, send: (op) => c.sent.push(op) });
}

function applyHub(c: Client, data: FogSnapshot): void {
  c.plugin.applySnapshot?.({ pluginName: 'fog', version: 1, data }, { phase: 'initial' });
}

function settled(): { gm: Client; player: Client } {
  const gm = client('gm');
  const player = client('player');
  start(gm, 'gm');
  start(player, 'player');
  applyHub(gm, hub);
  applyHub(player, hub);
  gm.sent.length = 0;
  return { gm, player };
}

function deliver(ops: readonly SyncOp[], to: Client): void {
  for (const op of ops) to.plugin.handleOp?.(op, { sender: 'gm', isLocal: false, phase: 'live' });
}

function patchedTiles(ops: readonly SyncOp[]): { x: number; data?: string; version: number }[] {
  return ops
    .flatMap((op) =>
      op.kind === 'fog-patch'
        ? (op.tiles as { x: number; data?: string; version: number }[]).map(
            ({ x, data, version }) => ({ x, version, ...(data === undefined ? {} : { data }) }),
          )
        : [],
    )
    .sort((a, b) => a.x - b.x);
}

describe('FogSyncController board loads', () => {
  it('sends the changed tiles of a same-generation load to the other clients', () => {
    const { gm, player } = settled();
    const saved: FogStateV1 = { definition, tiles: [A2, C] };

    gm.manager.loadState(saved);
    deliver(gm.sent, player);

    expect(gm.manager.getState()).toEqual(saved);
    expect(player.manager.getState()).toEqual(saved);
  });

  it('replays a same-generation load made while disconnected, including removed tiles', () => {
    const { gm, player } = settled();
    gm.stop?.();
    const saved: FogStateV1 = { definition, tiles: [A2, C] };

    gm.manager.loadState(saved);
    gm.plugin.onReconnect?.();
    start(gm, 'gm');
    applyHub(gm, hub);
    deliver(gm.sent, player);

    expect(patchedTiles(gm.sent)).toEqual([
      { x: 0, version: 2, data: A2.data },
      { x: 1, version: 2 },
      { x: 2, version: 1, data: C.data },
    ]);
    expect(gm.manager.getState()).toEqual(saved);
    expect(player.manager.getState()).toEqual(saved);
  });

  it('sends only the meta when the bounds grow in the same generation', () => {
    const { gm } = settled();

    gm.manager.setBounds({ x: 0, y: 0, w: 512, h: 128 });

    expect(gm.sent.map((op) => op.kind)).toEqual(['fog-meta']);
  });

  it('sends every tile of a load with a new generation exactly once', () => {
    const { gm, player } = settled();
    const saved: FogStateV1 = { definition: { ...definition, generation: 'h' }, tiles: [A, C] };

    gm.manager.loadState(saved);
    deliver(gm.sent, player);

    expect(patchedTiles(gm.sent)).toEqual([
      { x: 0, version: 1, data: A.data },
      { x: 2, version: 1, data: C.data },
    ]);
    expect(player.manager.getState()).toEqual(saved);
  });

  it('publishes an offline load of a shrunk saved board over the old hub fog', () => {
    const { gm, player } = settled();
    gm.stop?.();

    gm.manager.loadState(null);
    gm.manager.loadState({
      definition: { ...definition, bounds: { x: 0, y: 0, w: 256, h: 128 } },
      tiles: [A],
    });
    gm.plugin.onReconnect?.();
    start(gm, 'gm');
    applyHub(gm, hub);
    deliver(gm.sent, player);

    const gmState = gm.manager.getState();
    expect(gmState?.tiles).toEqual([A]);
    expect(gmState?.definition.bounds).toEqual({ x: 0, y: 0, w: 256, h: 128 });
    expect(player.manager.getState()).toEqual(gmState);
  });

  it('sends the tiles of a board loaded before the first start over a different hub generation', () => {
    const gm = client('gm');
    const player = client('player');
    start(player, 'player');
    applyHub(player, hub);
    const board: FogStateV1 = { definition: { ...definition, generation: 'h' }, tiles: [A2, C] };

    gm.manager.loadState(board);
    start(gm, 'gm');
    applyHub(gm, hub);
    deliver(gm.sent, player);

    expect(patchedTiles(gm.sent)).toEqual([
      { x: 0, version: 1, data: A2.data },
      { x: 2, version: 1, data: C.data },
    ]);
    expect(gm.manager.getState()).toEqual(board);
    expect(player.manager.getState()).toEqual(board);
  });
});

describe('FogSyncController: what a player is shown', () => {
  it('lifts the fog for players when the game master turns it off', () => {
    const { gm, player } = settled();

    gm.manager.disable();
    deliver(gm.sent, player);

    expect(gm.sent).toEqual([{ kind: 'fog-meta', record: { version: 2, editor: 'gm' } }]);
    expect(player.manager.getState()).toBeNull();
  });

  it('ignores a malformed meta and a malformed tile from a peer, but applies the valid tile', () => {
    const { player } = settled();
    const revealed = encodeBase64(new Uint8Array(2048).fill(0xff));

    deliver(
      [
        { kind: 'fog-meta', record: { version: 5, editor: '' } },
        {
          kind: 'fog-patch',
          generation: 'g',
          tiles: [
            { generation: 'g', x: 0, y: 0, version: 5, editor: '', data: revealed },
            { generation: 'g', ...C, version: 1, editor: 'gm' },
          ],
        },
      ],
      player,
    );

    expect(player.manager.getState()).toEqual({ definition, tiles: [A, B, C] });
  });

  it('clears a player fog the hub no longer holds after a reconnect', () => {
    const { player } = settled();

    player.plugin.onReconnect?.();
    player.plugin.applySnapshot?.(
      { pluginName: 'fog', version: 1, data: null },
      { phase: 'initial' },
    );

    expect(player.manager.getState()).toBeNull();
  });

  it.each([
    [false, []],
    [true, ['fog-meta', 'fog-patch']],
  ])(
    'with preserveLocalWhenRemoteMissing %s, a game master republishes a board the hub lost',
    (preserve, kinds) => {
      const manager = new FogManager({ idFactory: () => 'gen' });
      const board: FogStateV1 = { definition, tiles: [A] };
      // Loaded before the plugin exists, so it is the start state, not an offline edit.
      manager.loadState(board);
      const plugin = createFogClientPlugin({ manager, preserveLocalWhenRemoteMissing: preserve });
      const sent: SyncOp[] = [];
      plugin.start?.({ clientId: 'gm', send: (op) => sent.push(op) });

      plugin.applySnapshot?.({ pluginName: 'fog', version: 1, data: null }, { phase: 'initial' });

      expect(sent.map((op) => op.kind)).toEqual(kinds);
      expect(manager.getState()).toEqual(preserve ? board : null);
    },
  );
});
