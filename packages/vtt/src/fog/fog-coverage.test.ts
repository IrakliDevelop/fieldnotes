import { createShape } from '@fieldnotes/core';
import type { Bounds, ExtensionElementEnvelope, Point } from '@fieldnotes/core';
import type { SyncElement } from '@fieldnotes/sync';
import { describe, expect, it, vi } from 'vitest';
import { createGrid, createTemplate } from '../elements/element-factory';
import { gridElementTypeDefinition } from '../grid/grid-definition';
import { createMovementRecord, movementRecordTypeDefinition } from '../movement/movement-record';
import { templateElementTypeDefinition } from '../template/template-definition';
import { isCoveredByFog, isElementCoveredByFog } from './fog-coverage';
import type { FogSnapshot, FogTileRecord } from './fog-sync-types';
import { createTileBytes, decodeBase64, encodeBase64, setBit } from './tile-codec';
import type { FogBase, FogDefinitionV1 } from './types';

function getBit(bytes: Uint8Array, col: number, row: number): boolean {
  const index = row * 128 + col;
  return (((bytes[index >> 3] ?? 0) >> (7 - (index & 7))) & 1) === 1;
}

function snap(base: FogBase, tiles: readonly FogTileRecord[] = []): FogSnapshot {
  return {
    meta: {
      version: 1,
      editor: 'gm',
      definition: {
        version: 1,
        generation: 'g1',
        bounds: { x: 0, y: 0, w: 2000, h: 2000 },
        cellSize: 10,
        tileCells: 128,
        base,
      },
    },
    tiles,
  };
}

/** A tile with every cell covered except `revealed` (col, row pairs). */
function tile(x: number, y: number, revealed: readonly (readonly [number, number])[] = []) {
  const bytes = createTileBytes(false);
  for (const [col, row] of revealed) setBit(bytes, col, row, true);
  return { generation: 'g1', x, y, version: 1, editor: 'gm', data: encodeBase64(bytes) };
}

const holeAt12 = (): FogSnapshot => snap('covered', [tile(0, 0, [[12, 12]])]);

describe('isCoveredByFog', () => {
  it.each<[string, FogSnapshot, Bounds, boolean]>([
    ['base covered without tiles', snap('covered'), { x: 100, y: 100, w: 40, h: 40 }, true],
    ['base revealed without tiles', snap('revealed'), { x: 100, y: 100, w: 40, h: 40 }, false],
    ['bounds over the revealed cell', holeAt12(), { x: 115, y: 115, w: 10, h: 10 }, false],
    ['bounds exactly on the revealed cell', holeAt12(), { x: 120, y: 120, w: 10, h: 10 }, false],
    ['bounds right of the revealed cell', holeAt12(), { x: 130, y: 120, w: 10, h: 10 }, true],
    ['bounds ending at the revealed cell edge', holeAt12(), { x: 110, y: 120, w: 10, h: 10 }, true],
    [
      'a dataless tile on base covered',
      snap('covered', [{ generation: 'g1', x: 0, y: 0, version: 2, editor: 'gm' }]),
      { x: 100, y: 100, w: 40, h: 40 },
      true,
    ],
    [
      'a dataless tile on base revealed',
      snap('revealed', [{ generation: 'g1', x: 0, y: 0, version: 2, editor: 'gm' }]),
      { x: 100, y: 100, w: 40, h: 40 },
      false,
    ],
    [
      'a tile edge with both sides covered',
      snap('revealed', [tile(0, 0), tile(1, 0)]),
      { x: 1270, y: 100, w: 30, h: 10 },
      true,
    ],
    [
      'a tile edge with the right tile missing',
      snap('revealed', [tile(0, 0)]),
      { x: 1270, y: 100, w: 30, h: 10 },
      false,
    ],
    [
      'a tile edge with the left tile missing',
      snap('revealed', [tile(1, 0)]),
      { x: 1270, y: 100, w: 30, h: 10 },
      false,
    ],
    [
      'a tile edge with one cell revealed in the right tile',
      snap('covered', [tile(1, 0, [[1, 10]])]),
      { x: 1270, y: 100, w: 30, h: 10 },
      false,
    ],
    ['bounds partly right of the fog', snap('covered'), { x: 1990, y: 100, w: 20, h: 10 }, false],
    ['bounds partly left of the fog', snap('covered'), { x: -5, y: 100, w: 20, h: 10 }, false],
    ['bounds fully outside the fog', snap('covered'), { x: 3000, y: 3000, w: 10, h: 10 }, false],
    ['a point on the revealed cell', holeAt12(), { x: 120, y: 120, w: 0, h: 0 }, false],
    ['a point inside the revealed cell', holeAt12(), { x: 125, y: 129, w: 0, h: 0 }, false],
    ['a point next to the revealed cell', holeAt12(), { x: 130, y: 125, w: 0, h: 0 }, true],
    [
      'no fog definition',
      { meta: { version: 1, editor: 'hub' }, tiles: [] },
      { x: 100, y: 100, w: 40, h: 40 },
      false,
    ],
  ])('%s', (_, snapshot, bounds, covered) => {
    expect(isCoveredByFog(snapshot, bounds)).toBe(covered);
  });
});

/** Mulberry32: a deterministic PRNG so the property run is reproducible. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Mask {
  readonly snapshot: FogSnapshot;
  readonly bytes: ReadonlyMap<string, Uint8Array>;
}

function randomMask(random: () => number): Mask {
  const cellSize = random() < 0.5 ? 4 : 10;
  const base: FogBase = random() < 0.5 ? 'covered' : 'revealed';
  const fog = { x: -700 - Math.floor(random() * 600), y: -300, w: 1700, h: 1400 };
  const span = 128 * cellSize;
  const bytes = new Map<string, Uint8Array>();
  const tiles: FogTileRecord[] = [];
  for (let ty = Math.floor(fog.y / span); ty <= Math.floor((fog.y + fog.h) / span); ty++) {
    for (let tx = Math.floor(fog.x / span); tx <= Math.floor((fog.x + fog.w) / span); tx++) {
      const roll = random();
      if (roll < 0.2) continue;
      if (roll < 0.3) {
        tiles.push({ generation: 'g1', x: tx, y: ty, version: 1, editor: 'gm' });
        continue;
      }
      const data = new Uint8Array(2048);
      for (let i = Math.floor(random() * 4); i > 0; i--) {
        const cell = Math.floor(random() * 128 * 128);
        data[cell >> 3] = (data[cell >> 3] ?? 0) | (0x80 >> (cell & 7));
      }
      bytes.set(`${tx},${ty}`, data);
      tiles.push({
        generation: 'g1',
        x: tx,
        y: ty,
        version: 1,
        editor: 'gm',
        data: encodeBase64(data),
      });
    }
  }
  const definition: FogDefinitionV1 = {
    version: 1,
    generation: 'g1',
    bounds: fog,
    cellSize,
    tileCells: 128,
    base,
  };
  return { snapshot: { meta: { version: 1, editor: 'gm', definition }, tiles }, bytes };
}

/** Walks every touched cell and reads its bit straight from the raw tile bytes. */
function naiveCovered({ snapshot, bytes }: Mask, b: Bounds): boolean {
  const def = snapshot.meta.definition;
  if (!def) return false;
  const f = def.bounds;
  if (!(b.x >= f.x && b.y >= f.y && b.x + b.w <= f.x + f.w && b.y + b.h <= f.y + f.h)) return false;
  const cs = def.cellSize;
  const lastCell = (start: number, size: number) =>
    size === 0 ? Math.floor(start / cs) : Math.ceil((start + size) / cs) - 1;
  for (let cy = Math.floor(b.y / cs); cy <= lastCell(b.y, b.h); cy++) {
    for (let cx = Math.floor(b.x / cs); cx <= lastCell(b.x, b.w); cx++) {
      const tx = Math.floor(cx / 128);
      const ty = Math.floor(cy / 128);
      const data = bytes.get(`${tx},${ty}`);
      const cell = (cy - ty * 128) * 128 + (cx - tx * 128);
      const revealed = data
        ? ((data[cell >> 3] ?? 0) & (0x80 >> (cell & 7))) !== 0
        : def.base === 'revealed';
      if (revealed) return false;
    }
  }
  return true;
}

function randomBounds(random: () => number, mask: Mask): Bounds {
  const def = mask.snapshot.meta.definition;
  if (!def) throw new Error('mask without definition');
  const f = def.bounds;
  const coordinate = (start: number, size: number) => {
    const value = start - 20 + random() * (size + 40);
    return random() < 0.4 ? Math.round(value / def.cellSize) * def.cellSize : value;
  };
  const x = coordinate(f.x, f.w);
  const y = coordinate(f.y, f.h);
  const roll = random();
  if (roll < 0.15) return { x, y, w: 0, h: 0 };
  if (roll < 0.2) return { x, y, w: 1e-16, h: 1e-16 };
  const size = () => (random() < 0.4 ? Math.ceil(random() * 40) * def.cellSize : random() * 300);
  return { x, y, w: size(), h: size() };
}

describe('isCoveredByFog against the per-cell rule', () => {
  it('matches a naive per-cell walk on random masks and bounds', () => {
    const random = prng(278);
    const outcomes = new Set<boolean>();
    for (let m = 0; m < 60; m++) {
      const mask = randomMask(random);
      for (let i = 0; i < 100; i++) {
        const bounds = randomBounds(random, mask);
        const expected = naiveCovered(mask, bounds);
        outcomes.add(expected);
        expect(isCoveredByFog(mask.snapshot, bounds), JSON.stringify(bounds)).toBe(expected);
      }
    }
    expect([...outcomes].sort()).toEqual([false, true]);
  });

  it('judges a map-sized covered element without visiting every cell', () => {
    const data = encodeBase64(createTileBytes(false));
    const tiles: FogTileRecord[] = [];
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++)
        tiles.push({ generation: 'g1', x, y, version: 1, editor: 'gm', data });
    }
    const bounds = { x: 0, y: 0, w: 20480, h: 20480 };
    const definition: FogDefinitionV1 = {
      version: 1,
      generation: 'g1',
      bounds,
      cellSize: 10,
      tileCells: 128,
      base: 'revealed',
    };
    const fresh: FogSnapshot = { meta: { version: 1, editor: 'gm', definition }, tiles };
    // Fog tiles and their tables are typed arrays, so their reads measure the work without a clock.
    let reads = 0;
    const counted = (type: Uint8ArrayConstructor | Uint16ArrayConstructor) =>
      new Proxy(type, {
        construct: (target, args) =>
          new Proxy(Reflect.construct(target, args) as object, {
            get(array, key) {
              reads++;
              return Reflect.get(array, key);
            },
          }),
      });
    vi.stubGlobal('Uint8Array', counted(Uint8Array));
    vi.stubGlobal('Uint16Array', counted(Uint16Array));
    let covered: boolean;
    try {
      covered = isCoveredByFog(fresh, bounds);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(covered).toBe(true);
    // Zero reads would mean the tiles are no longer counted.
    expect(reads).toBeGreaterThan(0);
    const cells = 2048 * 2048;
    expect(reads).toBeLessThan(cells / 2);
  });
});

function tinyCells(base: FogBase, tiles: readonly FogTileRecord[] = []): FogSnapshot {
  const fog = snap(base, tiles);
  const definition = fog.meta.definition;
  if (!definition) throw new Error('snap without definition');
  return { ...fog, meta: { ...fog.meta, definition: { ...definition, cellSize: 1e-9 } } };
}

describe('isCoveredByFog with a cellSize of 1e-9', () => {
  const bounds = { x: 100, y: 100, w: 100, h: 100 };
  // Bounds start at cell 1e11, tile 781,250,000.
  const tx = 781_250_000;

  it.each<[string, FogSnapshot, boolean]>([
    ['base covered, no tiles', tinyCells('covered'), true],
    ['base revealed, no tiles', tinyCells('revealed'), false],
    [
      'base covered, a stored tile revealing a cell in range',
      tinyCells('covered', [tile(tx, tx, [[0, 0]])]),
      false,
    ],
    [
      'base revealed, a stored tile revealing a cell in range',
      tinyCells('revealed', [tile(tx, tx, [[0, 0]])]),
      false,
    ],
    [
      'base covered, a stored tile revealing a cell out of range',
      tinyCells('covered', [tile(0, 0, [[0, 0]])]),
      true,
    ],
  ])('%s', (_, snapshot, covered) => {
    expect(isCoveredByFog(snapshot, bounds)).toBe(covered);
  });
});

function oddFog(
  base: FogBase,
  cellSize: number,
  bounds: Bounds,
  tiles: readonly FogTileRecord[] = [],
): FogSnapshot {
  const definition: FogDefinitionV1 = {
    version: 1,
    generation: 'g1',
    bounds,
    cellSize,
    tileCells: 128,
    base,
  };
  return { meta: { version: 1, editor: 'gm', definition }, tiles };
}

describe('isCoveredByFog with tile indices that floats cannot count', () => {
  const small = { x: 0, y: 0, w: 2000, h: 2000 };
  const wide = { x: 0, y: 0, w: 1e300, h: 2000 };
  const tall = { x: 0, y: 0, w: 2000, h: 1e300 };
  const negative = { x: -1e300, y: -1e300, w: 1e300, h: 1e300 };
  const point = (x: number, y: number): Bounds => ({ x, y, w: 0, h: 0 });
  const cases: [string, number, Bounds, Bounds, FogTileRecord[]][] = [
    ['a cellSize of 5e-324, no tiles', 5e-324, small, { x: 1, y: 1, w: 1, h: 1 }, []],
    ['a cellSize of 1e-300, one stored tile', 1e-300, small, point(1, 1), [tile(0, 0)]],
    ['a huge x only, one stored tile', 10, wide, point(1e299, 5), [tile(0, 0)]],
    ['a huge y only, one stored tile', 10, tall, point(5, 1e299), [tile(0, 0)]],
    ['huge negative x and y, one stored tile', 10, negative, point(-1e299, -1e299), [tile(0, 0)]],
  ];

  it.each(cases)('%s on base covered is covered', (_, cellSize, fog, bounds, tiles) => {
    expect(isCoveredByFog(oddFog('covered', cellSize, fog, tiles), bounds)).toBe(true);
  });

  it.each(cases)('%s on base revealed is not covered', (_, cellSize, fog, bounds, tiles) => {
    expect(isCoveredByFog(oddFog('revealed', cellSize, fog, tiles), bounds)).toBe(false);
  });

  it('judges a point element at (1, 1) with a cellSize of 1e-300', () => {
    const fog = oddFog('covered', 1e-300, small, [tile(0, 0)]);
    expect(isElementCoveredByFog(fog, movement([[{ x: 1, y: 1 }]]))).toBe(true);
  });
});

/** The tile-range loop isCoveredByFog used before it judged by stored tiles. */
function oldIsCoveredByFog(snapshot: FogSnapshot, bounds: Bounds): boolean {
  const definition = snapshot.meta.definition;
  if (!definition) return false;
  const { bounds: fog, cellSize } = definition;
  const { x, y, w, h } = bounds;
  if (!(x >= fog.x && y >= fog.y && x + w <= fog.x + fog.w && y + h <= fog.y + fog.h)) {
    return false;
  }
  const last = (start: number, size: number): number =>
    size === 0 ? Math.floor(start / cellSize) : Math.ceil((start + size) / cellSize) - 1;
  const firstX = Math.floor(x / cellSize);
  const firstY = Math.floor(y / cellSize);
  const lastX = last(x, w);
  const lastY = last(y, h);
  if (lastX < firstX || lastY < firstY) return true;
  const tiles = new Map<string, Uint8Array>();
  for (const t of snapshot.tiles) {
    if (t.data !== undefined) tiles.set(`${t.x},${t.y}`, decodeBase64(t.data));
  }
  const baseRevealed = definition.base === 'revealed';
  for (let ty = Math.floor(firstY / 128); ty <= Math.floor(lastY / 128); ty++) {
    const top = Math.max(firstY - ty * 128, 0);
    const bottom = Math.min(lastY - ty * 128, 127) + 1;
    for (let tx = Math.floor(firstX / 128); tx <= Math.floor(lastX / 128); tx++) {
      const bytes = tiles.get(`${tx},${ty}`);
      if (!bytes) {
        if (baseRevealed) return false;
        continue;
      }
      const left = Math.max(firstX - tx * 128, 0);
      const right = Math.min(lastX - tx * 128, 127) + 1;
      // A direct scan stands in for the summed-area table; both count revealed cells in the rect.
      for (let row = top; row < bottom; row++) {
        for (let col = left; col < right; col++) if (getBit(bytes, col, row)) return false;
      }
    }
  }
  return true;
}

describe('isCoveredByFog against the tile-range loop it replaced', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('agrees on random boards from seed %d', (seed) => {
    const random = prng(seed);
    const outcomes = new Set<string>();
    for (let m = 0; m < 20; m++) {
      const mask = randomMask(random);
      const def = mask.snapshot.meta.definition;
      if (!def) throw new Error('mask without definition');
      const cases = [def.bounds, ...Array.from({ length: 50 }, () => randomBounds(random, mask))];
      for (const bounds of cases) {
        const expected = oldIsCoveredByFog(mask.snapshot, bounds);
        outcomes.add(`${def.base} ${expected}`);
        expect(isCoveredByFog(mask.snapshot, bounds), JSON.stringify(bounds)).toBe(expected);
      }
    }
    expect([...outcomes].sort()).toEqual([
      'covered false',
      'covered true',
      'revealed false',
      'revealed true',
    ]);
  });
});

function shape(x: number, y: number): SyncElement {
  return createShape({ index: 'a0', position: { x, y }, size: { w: 40, h: 40 } });
}

function template(x: number, y: number, radius: number): ExtensionElementEnvelope {
  return templateElementTypeDefinition.wrap(
    createTemplate({ position: { x, y }, templateShape: 'circle', radius }),
  );
}

function movement(trail: Point[][]): SyncElement {
  const record = createMovementRecord({ target: shape(0, 0), epoch: 'e1', visibility: 'all' });
  return movementRecordTypeDefinition.wrap({ ...record, trail });
}

describe('isElementCoveredByFog', () => {
  const brokenTemplate: SyncElement = {
    ...template(500, 500, 20),
    data: { templateShape: 'blob' },
  };
  const acme: SyncElement = {
    id: 'a1',
    type: 'extension',
    extensionType: 'acme:thing',
    data: {},
    position: { x: 500, y: 500 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
  };

  it.each<[string, FogSnapshot, SyncElement, boolean]>([
    ['a shape under base covered', snap('covered'), shape(100, 100), true],
    ['a shape under base revealed', snap('revealed'), shape(100, 100), false],
    ['a shape over the revealed cell', holeAt12(), shape(100, 100), false],
    ['a template away from the revealed cell', holeAt12(), template(100, 100, 20), true],
    ['a template whose bounds reach the revealed cell', holeAt12(), template(100, 100, 25), false],
    ['a template with invalid data', snap('covered'), brokenTemplate, false],
    [
      'a grid under base covered',
      snap('covered'),
      gridElementTypeDefinition.wrap(createGrid({ position: { x: 500, y: 500 } })),
      false,
    ],
    [
      'a movement record ending on the revealed cell',
      holeAt12(),
      movement([
        [{ x: 500, y: 500 }],
        [
          { x: 600, y: 600 },
          { x: 125, y: 125 },
        ],
      ]),
      false,
    ],
    [
      'a movement record ending under fog after starting in the open',
      holeAt12(),
      movement([[{ x: 125, y: 125 }], [{ x: 500, y: 500 }]]),
      true,
    ],
    ['a movement record with an empty trail', holeAt12(), movement([]), true],
    [
      'a movement record with an empty trail and no fog',
      { meta: { version: 1, editor: 'hub' }, tiles: [] },
      movement([]),
      false,
    ],
    ['an unknown extension type under base covered', snap('covered'), acme, false],
  ])('%s', (_, snapshot, element, covered) => {
    expect(isElementCoveredByFog(snapshot, element)).toBe(covered);
  });
});
