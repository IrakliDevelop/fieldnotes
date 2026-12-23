import { describe, expect, it } from 'vitest';
import {
  assertValidFogClientId,
  isCanonicalFogTileData,
  isNewerFogRecord,
  isValidFogMetaRecord,
  isValidFogSnapshot,
  isValidFogTileRecord,
} from './fog-sync-types';

// 2048 bytes: a 128x128 bit tile.
const tileData = (fill: (i: number) => number): string =>
  Buffer.from(Uint8Array.from({ length: 2048 }, (_, i) => fill(i))).toString('base64');

const DATA = tileData((i) => (i === 0 ? 0xff : 0));
const ALL_CLEAR = tileData(() => 0);

const definition = {
  version: 1,
  generation: 'g1',
  bounds: { x: 0, y: 0, w: 2560, h: 2560 },
  cellSize: 10,
  tileCells: 128,
  base: 'covered',
};

const meta = { version: 1, editor: 'gm', definition };
const tile = { generation: 'g1', x: 0, y: 0, version: 1, editor: 'gm', data: DATA };

describe('isValidFogMetaRecord', () => {
  it('accepts a meta with and without a definition', () => {
    expect(isValidFogMetaRecord(meta)).toBe(true);
    expect(isValidFogMetaRecord({ version: 1, editor: 'gm' })).toBe(true);
  });

  it.each([
    ['null', null],
    ['an array', [meta]],
    ['version 0', { ...meta, version: 0 }],
    ['a fractional version', { ...meta, version: 1.5 }],
    ['a string version', { ...meta, version: '1' }],
    ['a missing editor', { version: 1 }],
    ['an empty editor', { ...meta, editor: '' }],
    ['a 129-character editor', { ...meta, editor: 'e'.repeat(129) }],
    ['a non-printable editor', { ...meta, editor: 'g\nm' }],
    ['an invalid definition', { ...meta, definition: { ...definition, tileCells: 64 } }],
  ])('rejects %s', (_name, record) => {
    expect(isValidFogMetaRecord(record)).toBe(false);
  });
});

describe('isCanonicalFogTileData', () => {
  it.each([
    ['one byte short', DATA.slice(1)],
    ['without the padding character', `${DATA.slice(0, -1)}A`],
    ['with a character outside base64', `-${DATA.slice(1)}`],
    ['with bits set in the padding', `${DATA.slice(0, -2)}B=`],
  ])('rejects data %s', (_name, data) => {
    expect(isCanonicalFogTileData(data)).toBe(false);
  });
});

describe('isValidFogTileRecord', () => {
  it('accepts a tile with data and a tile reset to the base', () => {
    expect(isValidFogTileRecord(tile)).toBe(true);
    expect(isValidFogTileRecord({ ...tile, data: undefined })).toBe(true);
  });

  it.each([
    ['null', null],
    ['an empty generation', { ...tile, generation: '' }],
    ['a fractional x', { ...tile, x: 0.5 }],
    ['a string y', { ...tile, y: '0' }],
    ['version 0', { ...tile, version: 0 }],
    ['a missing editor', { ...tile, editor: undefined }],
    ['numeric data', { ...tile, data: 7 }],
    ['non-canonical data', { ...tile, data: `${DATA.slice(0, -2)}B=` }],
  ])('rejects %s', (_name, record) => {
    expect(isValidFogTileRecord(record)).toBe(false);
  });
});

describe('isValidFogSnapshot', () => {
  it('accepts a snapshot whose tiles belong to its definition', () => {
    expect(isValidFogSnapshot({ meta, tiles: [tile, { ...tile, x: 1, y: 1 }] })).toBe(true);
  });

  it.each([
    ['null', null],
    ['an invalid meta', { meta: { ...meta, version: 0 }, tiles: [] }],
    ['tiles that are not an array', { meta, tiles: {} }],
    ['more than 256 tiles', { meta, tiles: Array.from({ length: 257 }, () => tile) }],
    ['tiles without a definition', { meta: { version: 1, editor: 'gm' }, tiles: [tile] }],
    ['an invalid tile', { meta, tiles: [{ ...tile, version: 0 }] }],
    ['a tile of another generation', { meta, tiles: [{ ...tile, generation: 'g0' }] }],
    ['a tile right of the bounds', { meta, tiles: [{ ...tile, x: 2 }] }],
    ['a tile above the bounds', { meta, tiles: [{ ...tile, y: -1 }] }],
    ['a tile that only repeats the base', { meta, tiles: [{ ...tile, data: ALL_CLEAR }] }],
    ['the same coordinate twice', { meta, tiles: [tile, { ...tile, editor: 'gm2' }] }],
  ])('rejects %s', (_name, snap) => {
    expect(isValidFogSnapshot(snap)).toBe(false);
  });
});

describe('assertValidFogClientId', () => {
  it('accepts 1 to 128 printable ASCII characters', () => {
    expect(() => assertValidFogClientId('c'.repeat(128))).not.toThrow();
  });

  it.each([
    ['empty', ''],
    ['129 characters', 'c'.repeat(129)],
    ['not ASCII', 'caf\u00e9'],
  ])('rejects an id that is %s', (_name, id) => {
    expect(() => assertValidFogClientId(id)).toThrow(RangeError);
  });
});

describe('isNewerFogRecord', () => {
  it.each([
    [{ version: 2, editor: 'a' }, { version: 1, editor: 'z' }, true],
    [{ version: 1, editor: 'z' }, { version: 2, editor: 'a' }, false],
    [{ version: 1, editor: 'b' }, { version: 1, editor: 'a' }, true],
    [{ version: 1, editor: 'a' }, { version: 1, editor: 'a' }, false],
  ])('%o over %o is %s', (a, b, expected) => {
    expect(isNewerFogRecord(a, b)).toBe(expected);
  });
});
