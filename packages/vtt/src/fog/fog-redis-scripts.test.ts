import { describe, expect, it } from 'vitest';
import {
  parseFogRedisMetaResult,
  parseFogRedisPatchResult,
  tileIntersectsDefinition,
} from './fog-redis-scripts';
import { isValidFogMetaRecord } from './fog-sync-types';
import { encodeBase64 } from './tile-codec';

const tile = (x: number) => ({ generation: 'g', x, y: 0, version: 1, editor: 'dm' });
const raw = (x: number) => JSON.stringify(tile(x));
// Final sextet 'B' sets a padding bit: the right length, decodable, but not canonical.
const paddingBitsSet = `${encodeBase64(new Uint8Array(2048).fill(0xff)).slice(0, -2)}B=`;

describe('parseFogRedisMetaResult', () => {
  const parse = (reply: unknown) => parseFogRedisMetaResult(reply, isValidFogMetaRecord);

  it.each([
    ['not an array', 'OK'],
    ['empty', []],
    ['an unknown status', [2]],
    ['a string status', ['1']],
  ])('throws on a reply that is %s, never reading it as accepted', (_name, reply) => {
    expect(() => parse(reply)).toThrow('invalid fog apply result');
  });

  it('accepts on status 1 and ignores anything after it', () => {
    expect(parse([1, '{"hostile":true}'])).toEqual({ accepted: true });
  });

  it.each([
    ['no correction', [0]],
    ['an empty correction', [0, '']],
    ['a non-string correction', [0, 7]],
  ])('rejects without a correction for %s', (_name, reply) => {
    expect(parse(reply)).toEqual({ accepted: false });
  });

  it.each([
    ['unparseable', '{"version":'],
    ['not a meta record', JSON.stringify({ version: 0, editor: 'dm' })],
    ['an oversized editor', JSON.stringify({ version: 1, editor: 'x'.repeat(129) })],
  ])('throws on a correction that is %s instead of passing it on', (_name, correction) => {
    expect(() => parse([0, correction])).toThrow('invalid fog correction');
  });

  it('returns a valid correction', () => {
    const correction = { version: 3, editor: 'dm' };
    expect(parse([0, JSON.stringify(correction)])).toEqual({ accepted: false, correction });
  });
});

describe('parseFogRedisPatchResult', () => {
  it('reads accepted then corrected records', () => {
    expect(parseFogRedisPatchResult([2, raw(0), raw(1), 1, raw(2)])).toEqual({
      accepted: [tile(0), tile(1)],
      corrections: [tile(2)],
    });
  });

  it.each([
    ['not an array', 'OK'],
    ['empty', []],
    ['a string count', ['1', raw(0), 0]],
    ['a negative accepted count', [-1, 0]],
    ['a fractional accepted count', [0.5, 0]],
    ['a missing correction count', [0]],
    ['a negative correction count', [0, -1]],
    ['a string correction count', [0, '0']],
    ['a trailing record', [0, 0, raw(0)]],
  ])('throws on a reply with %s', (_name, reply) => {
    expect(() => parseFogRedisPatchResult(reply)).toThrow('invalid fog patch result');
  });

  it.each([
    ['fewer records than the count', [2, raw(0), 0]],
    ['a count no reply could hold', [Number.MAX_SAFE_INTEGER]],
    ['a non-string record', [1, 5, 0]],
    ['an unparseable record', [1, '{"x":', 0]],
    ['a record with version 0', [1, JSON.stringify({ ...tile(0), version: 0 }), 0]],
    ['a non-canonical tile payload', [0, 1, JSON.stringify({ ...tile(0), data: 'AB=' })]],
    [
      'a full-length tile payload with padding bits set',
      [1, JSON.stringify({ ...tile(0), data: paddingBitsSet }), 0],
    ],
  ])('throws on %s instead of returning it', (_name, reply) => {
    expect(() => parseFogRedisPatchResult(reply)).toThrow('invalid fog patch record');
  });
});

describe('tileIntersectsDefinition', () => {
  const definition = (bounds: { x: number; y: number; w: number; h: number }, cellSize = 1) => ({
    version: 1 as const,
    generation: 'g',
    bounds,
    cellSize,
    tileCells: 128 as const,
    base: 'covered' as const,
  });

  it.each([
    // Tiles are 128 world units at cell size 1; bounds span [0, 256) x [0, 128).
    [0, 0, true],
    [1, 0, true],
    [2, 0, false], // starts exactly at the right edge
    [0, 1, false], // starts exactly at the bottom edge
    [-1, 0, false], // ends exactly at the left edge
    [0, -1, false], // ends exactly at the top edge
    [9, 9, false],
  ])('tile (%i,%i) against bounds at the origin: %s', (x, y, expected) => {
    expect(tileIntersectsDefinition(x, y, definition({ x: 0, y: 0, w: 256, h: 128 }))).toBe(
      expected,
    );
  });

  it.each([
    // Bounds span [-200, -100) x [-10, 10).
    [-2, -1, true],
    [-1, 0, true],
    [0, 0, false],
    [-3, 0, false],
    [-1, 1, false],
  ])('tile (%i,%i) against bounds with a negative origin: %s', (x, y, expected) => {
    expect(tileIntersectsDefinition(x, y, definition({ x: -200, y: -10, w: 100, h: 20 }))).toBe(
      expected,
    );
  });

  it('scales tile size by cell size', () => {
    // At cell size 2 a tile spans 256 world units, so tile 1 starts at the bounds' right edge.
    const wide = definition({ x: 0, y: 0, w: 256, h: 256 }, 2);
    expect(tileIntersectsDefinition(0, 0, wide)).toBe(true);
    expect(tileIntersectsDefinition(1, 0, wide)).toBe(false);
  });
});
