import { describe, it, expect } from 'vitest';
import {
  createArrow,
  createHtmlElement,
  createImage,
  createNote,
  createShape,
  createStroke,
  createText,
  type CanvasElement,
} from '@fieldnotes/core';
import type { Layer } from '@fieldnotes/core';
import { createGrid, createTemplate, fogEncodeBase64 } from '@fieldnotes/vtt';
import {
  isValidElement,
  isValidEnvelope,
  isValidLayerDefinition,
  isValidLayerRecord,
  isNewerLayerRecord,
  parseEnvelope,
  parseLegacyEnvelope,
  isNewerVersion,
  isWithinSyncLimits,
  elementWithinLimits,
  applyOpToMap,
  type LayerRecord,
  type SyncOp,
  isValidFogTileRecord,
  isValidFogMetaRecord,
  isValidFogSnapshot,
  sanitizeElementLink,
  isAllowedImageSrcScheme,
  type SyncElement,
} from './protocol';
import { SYNC_LIMITS } from './limits';

function shape(x = 0): CanvasElement {
  return createShape({ index: 'a0', position: { x, y: x }, size: { w: 10, h: 10 } });
}

describe('isValidElement', () => {
  it('validates additive elbow routing and fixed segments at the raw boundary', () => {
    const arrow = createArrow({
      index: 'a0',
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      routing: 'elbow',
      fixedSegments: Array.from({ length: 16 }, (_, index) => ({
        axis: index % 2 === 0 ? ('x' as const) : ('y' as const),
        value: 50,
      })),
    });

    const legacy = createArrow({ index: 'a0', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } });
    expect(isValidElement(legacy)).toBe(true);
    expect(legacy).not.toHaveProperty('routing');
    expect(Object.hasOwn(arrow, 'routing')).toBe(true);
    expect(isValidElement(arrow)).toBe(true);
    expect(isValidElement({ ...arrow, routing: 'bezier' })).toBe(true);
    expect(
      isValidElement({
        ...arrow,
        fixedSegments: [
          { axis: 'x', value: 50 },
          { axis: 'x', value: 50 },
        ],
      }),
    ).toBe(true);

    const sparse = JSON.stringify({ ...arrow, fixedSegments: new Array(1) });
    expect(sparse).toContain('"fixedSegments":[null]');
    const rawSparse = { ...arrow, fixedSegments: new Array<unknown>(1) };
    for (const malformed of [
      { ...arrow, routing: 'spline' },
      { ...arrow, fixedSegments: Array.from({ length: 17 }, () => ({ axis: 'x', value: 0 })) },
      { ...arrow, fixedSegments: [{ axis: 'z', value: 0 }] },
      { ...arrow, fixedSegments: [null] },
      { ...arrow, fixedSegments: [0] },
      { ...arrow, fixedSegments: [{}] },
      rawSparse,
      JSON.parse(sparse),
      { ...arrow, fixedSegments: [{ axis: 'x', value: Number.NaN }] },
      { ...arrow, fixedSegments: [{ axis: 'x', value: Number.POSITIVE_INFINITY }] },
    ]) {
      expect(isValidElement(malformed)).toBe(false);
    }
  });

  it('enforces elbow fixed-segment limits independently from structural validation', () => {
    const atLimit = createArrow({
      index: 'a0',
      from: { x: 0, y: 0 },
      to: { x: 100, y: 100 },
      fixedSegments: Array.from({ length: 16 }, () => ({ axis: 'x' as const, value: 0 })),
    });
    const arrow = {
      ...createArrow({
        index: 'a0',
        from: { x: 0, y: 0 },
        to: { x: 100, y: 100 },
      }),
      fixedSegments: Array.from({ length: 17 }, () => ({ axis: 'x' as const, value: 0 })),
    };

    expect(isWithinSyncLimits({ from: 'A', op: { kind: 'upsert', element: atLimit } })).toBe(true);
    expect(isValidElement(arrow)).toBe(false);
    expect(elementWithinLimits(arrow, SYNC_LIMITS)).toBe(false);
    expect(isWithinSyncLimits({ from: 'A', op: { kind: 'upsert', element: arrow } })).toBe(false);
  });

  it('accepts every runtime element variant including extension envelopes', () => {
    const elements: CanvasElement[] = [
      createStroke({ index: 'a0', points: [{ x: 0, y: 0, pressure: 0.5 }] }),
      createNote({ index: 'a0', position: { x: 0, y: 0 } }),
      createArrow({ index: 'a0', from: { x: 0, y: 0 }, to: { x: 10, y: 10 } }),
      createImage({
        index: 'a0',
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        src: '/map.png',
      }),
      createHtmlElement({ index: 'a0', position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
      createText({ index: 'a0', position: { x: 0, y: 0 } }),
      shape(),
    ];

    for (const element of elements) expect(isValidElement(element)).toBe(true);

    // VTT runtime types (grid, template) are not CanvasElement variants — they
    // must be wrapped into extension envelopes before syncing.
    const unwrapped = [
      createGrid({}),
      createTemplate({
        position: { x: 0, y: 0 },
        templateShape: 'cone',
        radius: 30,
      }),
    ];
    for (const element of unwrapped) {
      expect(isValidElement(element)).toBe(false);
    }
  });

  it('rejects a known type whose required fields are missing', () => {
    expect(isValidElement({ id: 'x', type: 'shape' })).toBe(false);
  });

  it('rejects malformed base fields and non-finite geometry', () => {
    const valid = shape();
    expect(isValidElement({ ...valid, position: { x: '0', y: 0 } })).toBe(false);
    expect(isValidElement({ ...valid, locked: 'false' })).toBe(false);
    expect(isValidElement({ ...valid, index: undefined, zIndex: Number.NaN })).toBe(false);
    expect(isValidElement({ ...valid, size: { w: Number.POSITIVE_INFINITY, h: 10 } })).toBe(false);
  });

  it('rejects malformed fields specific to each element variant', () => {
    const malformed: unknown[] = [
      { ...createStroke({ index: 'a0', points: [{ x: 0, y: 0, pressure: 0.5 }] }), points: [{}] },
      { ...createNote({ index: 'a0', position: { x: 0, y: 0 } }), textColor: 42 },
      { ...createArrow({ index: 'a0', from: { x: 0, y: 0 }, to: { x: 10, y: 10 } }), from: null },
      {
        ...createImage({
          index: 'a0',
          position: { x: 0, y: 0 },
          size: { w: 10, h: 10 },
          src: '/map.png',
        }),
        src: 42,
      },
      {
        ...createHtmlElement({ index: 'a0', position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
        interactive: 'yes',
      },
      { ...createText({ index: 'a0', position: { x: 0, y: 0 } }), textAlign: 'justify' },
      { ...shape(), shape: 'triangle' },
    ];

    for (const element of malformed) expect(isValidElement(element)).toBe(false);
  });

  it('accepts a diamond', () => {
    expect(isValidElement({ ...shape(), shape: 'diamond' })).toBe(true);
  });

  it.each([
    ['valid parent id', 'parent', true],
    ['parent id at the limit', 'p'.repeat(SYNC_LIMITS.maxIdLength), true],
    ['empty parent id', '', false],
    ['non-string parent id', 1, false],
    ['parent id one code unit over the limit', 'p'.repeat(SYNC_LIMITS.maxIdLength + 1), false],
  ])('accepts %s: %s', (_name, parentId, expected) => {
    const envelope = { from: 'A', op: { kind: 'upsert', element: { ...shape(), parentId } } };
    expect(parseEnvelope(JSON.stringify(envelope)) !== null).toBe(expected);
  });

  it('keeps parentId within custom element limits', () => {
    const limits = { ...SYNC_LIMITS, maxIdLength: 3 };
    const element = { ...shape(), id: 'id', layerId: 'l' };
    expect(elementWithinLimits({ ...element, parentId: 'top' }, limits)).toBe(true);
    expect(elementWithinLimits({ ...element, parentId: 'root' }, limits)).toBe(false);
  });

  it.each([
    ['containerId is not a string', { containerId: 7 }, false],
    ['containerId is empty', { containerId: '' }, false],
    [
      'containerId exceeds the id limit',
      { containerId: 'c'.repeat(SYNC_LIMITS.maxIdLength + 1) },
      false,
    ],
    ['wrap is not a boolean', { wrap: 'yes' }, false],
    ['autoResize is not a boolean', { autoResize: 1 }, false],
    [
      'bound-text fields are valid',
      { containerId: 'shape_1', wrap: false, autoResize: true },
      true,
    ],
  ])('text %s', (_name, fields, expected) => {
    expect(
      isValidElement({ ...createText({ index: 'a0', position: { x: 0, y: 0 } }), ...fields }),
    ).toBe(expected);
  });

  it.each([
    ['without flip fields is valid', {}, true],
    ['with boolean flip fields is valid', { flipX: true, flipY: false }, true],
    ['with a string flipX is invalid', { flipX: 'yes' }, false],
    ['with a numeric flipY is invalid', { flipY: 1 }, false],
    ['with alt text is valid', { alt: 'A red barn' }, true],
    ['with empty alt is valid', { alt: '' }, true],
    ['with alt at the length limit is valid', { alt: 'x'.repeat(2000) }, true],
    ['with alt over the length limit is invalid', { alt: 'x'.repeat(2001) }, false],
    ['with a numeric alt is invalid', { alt: 3 }, false],
  ])('image %s', (_name, fields, expected) => {
    const image = createImage({
      index: 'a0',
      position: { x: 0, y: 0 },
      size: { w: 10, h: 10 },
      src: 'data:image/png;base64,AAAA',
    });
    expect(isValidElement({ ...image, ...fields })).toBe(expected);
  });

  it('keeps text containerId within the 256-character element limit', () => {
    expect(
      elementWithinLimits(
        { ...createText({ index: 'a0', position: { x: 0, y: 0 } }), containerId: 'c'.repeat(257) },
        SYNC_LIMITS,
      ),
    ).toBe(false);
  });

  it('keeps bound-text fields compatible with the previous text validator', () => {
    const isLegacySize = (value: unknown): boolean => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      if (!('w' in value) || !('h' in value)) return false;
      return (
        typeof value.w === 'number' &&
        Number.isFinite(value.w) &&
        typeof value.h === 'number' &&
        Number.isFinite(value.h)
      );
    };
    const legacyTextCase = (element: Record<string, unknown>): boolean =>
      isLegacySize(element['size']) &&
      typeof element['text'] === 'string' &&
      typeof element['fontSize'] === 'number' &&
      Number.isFinite(element['fontSize']) &&
      typeof element['color'] === 'string' &&
      (element['textAlign'] === 'left' ||
        element['textAlign'] === 'center' ||
        element['textAlign'] === 'right');

    expect(
      legacyTextCase({
        ...createText({ index: 'a0', position: { x: 0, y: 0 } }),
        containerId: 'shape_1',
        wrap: false,
        autoResize: true,
      }),
    ).toBe(true);
  });

  it.each([
    [undefined, true],
    [2, true],
    [0, false],
    [-1, false],
    [1.5, false],
    ['2', false],
  ])('extension dataVersion %j is valid: %s', (dataVersion, expected) => {
    const extension = {
      id: 'e1',
      type: 'extension',
      extensionType: 'app:thing',
      position: { x: 0, y: 0 },
      zIndex: 0,
      locked: false,
      layerId: 'layer-1',
      data: {},
      ...(dataVersion === undefined ? {} : { dataVersion }),
    };
    expect(isValidElement(extension)).toBe(expected);
  });

  it.each([
    [undefined, true],
    [{ w: 10, h: 5 }, true],
    [{ w: 'a' }, false],
    [{ w: 10 }, false],
    [null, false],
  ])('extension size %j is valid: %s', (size, expected) => {
    const extension = {
      id: 'e1',
      type: 'extension',
      extensionType: 'app:thing',
      position: { x: 0, y: 0 },
      zIndex: 0,
      locked: false,
      layerId: 'layer-1',
      data: {},
      size,
    };
    expect(isValidElement(extension)).toBe(expected);
  });

  it('rejects an object with no id', () => {
    expect(isValidElement({})).toBe(false);
  });

  it('rejects an unknown type', () => {
    expect(isValidElement({ id: 'x', type: 'bogus' })).toBe(false);
  });

  it('rejects non-objects', () => {
    expect(isValidElement(null)).toBe(false);
    expect(isValidElement('shape')).toBe(false);
    expect(isValidElement(42)).toBe(false);
  });
});

describe('sanitizeElementLink', () => {
  it('sanitizeElementLink keeps an allowed link and the reference', () => {
    const el = { ...shape(), link: 'https://example.com' };
    expect(sanitizeElementLink(el)).toBe(el);
  });

  it('sanitizeElementLink keeps a link of exactly 2048 characters', () => {
    const el = { ...shape(), link: `https://${'a'.repeat(2040)}` };
    expect(el.link).toHaveLength(2048);
    expect(sanitizeElementLink(el)).toBe(el);
  });

  it.each([
    ['a javascript: link', 'javascript:alert(1)'],
    ['a number', 5],
    ['a 2049-character link', `https://${'a'.repeat(2041)}`],
  ])('sanitizeElementLink drops %s', (_, link) => {
    expect('link' in sanitizeElementLink({ ...shape(), link } as SyncElement)).toBe(false);
  });

  it('isValidElement and elementWithinLimits still accept a stored javascript: link', () => {
    const el = { ...shape(), link: 'javascript:alert(1)' };
    expect(isValidElement(el)).toBe(true);
    expect(elementWithinLimits(el, SYNC_LIMITS)).toBe(true);
  });
});

describe('isValidEnvelope', () => {
  it('rejects upsert with a bad element', () => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'upsert', element: {} } })).toBe(false);
  });

  it('accepts upsert with a valid element', () => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'upsert', element: shape() } })).toBe(true);
  });

  it('accepts remove with an id, rejects without', () => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'remove', id: 'x' } })).toBe(true);
    expect(isValidEnvelope({ from: 'A', op: { kind: 'remove' } })).toBe(false);
  });

  it('accepts clear and request-snapshot', () => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'clear' } })).toBe(true);
    expect(isValidEnvelope({ from: 'A', op: { kind: 'request-snapshot' } })).toBe(true);
  });

  it('accepts the preceding v4 capability shape and requires its envelope marker', () => {
    expect(
      isValidEnvelope({
        from: 'A',
        op: {
          kind: 'capabilities',
          capabilities: { protocolVersion: 1, extensionKinds: [], elementEnvelope: true },
        },
      }),
    ).toBe(true);
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'capabilities', capabilities: { protocolVersion: 1, extensionKinds: [] } },
      }),
    ).toBe(false);
    expect(
      isValidEnvelope({
        from: 'A',
        op: {
          kind: 'capabilities',
          capabilities: { protocolVersion: 1, extensionKinds: [], elementEnvelope: false },
        },
      }),
    ).toBe(false);
  });

  it.each([
    [undefined, true],
    [1, true],
    [0, false],
    [2, false],
    ['1', false],
    [null, false],
  ])('validates an optional elementHierarchy marker of %j as %s', (elementHierarchy, expected) => {
    const capabilities = {
      protocolVersion: 3,
      extensionKinds: [],
      elementEnvelope: true,
      ...(elementHierarchy === undefined ? {} : { elementHierarchy }),
    };
    expect(isValidEnvelope({ from: 'A', op: { kind: 'capabilities', capabilities } })).toBe(
      expected,
    );
  });

  it.each([
    ['missing', {}, true],
    ['a string', { session: 's-1' }, true],
    ['an empty string', { session: '' }, true],
    ['a string at the id limit', { session: 'x'.repeat(256) }, true],
    ['a number', { session: 7 }, false],
    ['null', { session: null }, false],
    ['a string over the id limit', { session: 'x'.repeat(257) }, false],
  ])('validates a capabilities session that is %s', (_name, extra, expected) => {
    const capabilities = { protocolVersion: 3, extensionKinds: [], elementEnvelope: true };
    expect(
      isValidEnvelope({ from: 'A', op: { kind: 'capabilities', capabilities, ...extra } }),
    ).toBe(expected);
  });

  it('accepts snapshot by shape only (even with a bad element inside)', () => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'snapshot', to: 'B', elements: [{}] } })).toBe(
      true,
    );
  });

  it('rejects snapshot missing to or non-array elements', () => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'snapshot', elements: [] } })).toBe(false);
    expect(
      isValidEnvelope({ from: 'A', op: { kind: 'snapshot', to: 'B', elements: 'nope' } }),
    ).toBe(false);
  });

  it('rejects unknown kinds, non-objects, and non-string from', () => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'bogus' } })).toBe(false);
    expect(isValidEnvelope(null)).toBe(false);
    expect(isValidEnvelope('x')).toBe(false);
    expect(isValidEnvelope({ from: 1, op: { kind: 'clear' } })).toBe(false);
  });
});

describe('fog wire validation', () => {
  const definition = {
    version: 1 as const,
    generation: 'gen-1',
    bounds: { x: 0, y: 0, w: 256, h: 256 },
    cellSize: 1,
    tileCells: 128 as const,
    base: 'covered' as const,
  };
  const data = fogEncodeBase64(new Uint8Array(2048).fill(0xff));
  const tile = {
    generation: 'gen-1',
    x: 0,
    y: 0,
    version: 1,
    editor: 'A',
    data,
  };

  it('requires exact canonical tile bytes, including padding bits', () => {
    expect(isValidFogTileRecord(tile)).toBe(true);
    expect(isValidFogTileRecord({ ...tile, data: data.slice(0, -1) + 'A' })).toBe(false);
    expect(isValidFogTileRecord({ ...tile, data: data.slice(0, -2) + 'B=' })).toBe(false);
    expect(isValidFogTileRecord({ ...tile, data: data.slice(0, -2) + '==' })).toBe(false);
  });

  it('rejects snapshot tiles when fog is disabled or coordinates miss the definition', () => {
    expect(isValidFogSnapshot({ meta: { version: 1, editor: 'A' }, tiles: [tile] })).toBe(false);
    expect(
      isValidFogSnapshot({
        meta: { version: 1, editor: 'A', definition },
        tiles: [{ ...tile, x: 2 }],
      }),
    ).toBe(false);
  });

  it('preserves v3 snapshot canonicalization checks without importing VTT at runtime', () => {
    const baseValue = fogEncodeBase64(new Uint8Array(2048));
    expect(
      isValidFogSnapshot({
        meta: { version: 1, editor: 'A', definition },
        tiles: [{ ...tile, data: baseValue }],
      }),
    ).toBe(false);
    expect(
      isValidFogSnapshot({
        meta: {
          version: 1,
          editor: 'A',
          definition: { ...definition, bounds: { x: 0, y: 0, w: 64, h: 64 } },
        },
        tiles: [tile],
      }),
    ).toBe(false);
  });

  it('requires every patch record to match the outer generation', () => {
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'fog-patch', generation: 'gen-2', tiles: [tile] },
      }),
    ).toBe(false);
  });

  it('rejects non-ASCII ordering identifiers so JS and Redis tie-break identically', () => {
    expect(isValidFogMetaRecord({ version: 1, editor: '😀', definition })).toBe(false);
    expect(isValidFogTileRecord({ ...tile, editor: '\ue000' })).toBe(false);
  });
});

function layerDef(overrides: Partial<Layer> = {}): Layer {
  return {
    id: 'layer-a',
    name: 'Layer A',
    visible: true,
    locked: false,
    order: 100,
    opacity: 1,
    ...overrides,
  };
}

describe('layer definition and record validation', () => {
  it('accepts a complete layer definition', () => {
    expect(isValidLayerDefinition(layerDef())).toBe(true);
  });

  it('rejects missing or malformed definition fields', () => {
    expect(isValidLayerDefinition({ ...layerDef(), name: 42 })).toBe(false);
    expect(isValidLayerDefinition({ ...layerDef(), visible: 'yes' })).toBe(false);
    expect(isValidLayerDefinition({ ...layerDef(), order: Number.NaN })).toBe(false);
    expect(isValidLayerDefinition({ ...layerDef(), opacity: Number.POSITIVE_INFINITY })).toBe(
      false,
    );
    const withoutLocked: Partial<Layer> = { ...layerDef() };
    delete withoutLocked.locked;
    expect(isValidLayerDefinition(withoutLocked)).toBe(false);
    expect(isValidLayerDefinition(null)).toBe(false);
  });

  it('accepts records with and without a definition (tombstone)', () => {
    expect(
      isValidLayerRecord({ id: 'layer-a', version: 1, editor: 'A', definition: layerDef() }),
    ).toBe(true);
    expect(isValidLayerRecord({ id: 'layer-a', version: 3, editor: 'A' })).toBe(true);
  });

  it('rejects records with bad versions, missing editor, or mismatched definition id', () => {
    expect(isValidLayerRecord({ id: 'layer-a', version: 0, editor: 'A' })).toBe(false);
    expect(isValidLayerRecord({ id: 'layer-a', version: 1.5, editor: 'A' })).toBe(false);
    expect(isValidLayerRecord({ id: 'layer-a', version: Number.NaN, editor: 'A' })).toBe(false);
    expect(isValidLayerRecord({ id: 'layer-a', version: 1 })).toBe(false);
    expect(
      isValidLayerRecord({
        id: 'layer-b',
        version: 1,
        editor: 'A',
        definition: layerDef(), // definition.id is 'layer-a'
      }),
    ).toBe(false);
  });

  it('orders records by version, then lexicographic editor — deterministic ties', () => {
    const v1A: LayerRecord = { id: 'l', version: 1, editor: 'A' };
    const v2A: LayerRecord = { id: 'l', version: 2, editor: 'A' };
    const v2B: LayerRecord = { id: 'l', version: 2, editor: 'B' };
    expect(isNewerLayerRecord(v2A, v1A)).toBe(true);
    expect(isNewerLayerRecord(v1A, v2A)).toBe(false);
    expect(isNewerLayerRecord(v2B, v2A)).toBe(true);
    expect(isNewerLayerRecord(v2A, v2B)).toBe(false);
    expect(isNewerLayerRecord(v2A, v2A)).toBe(false); // equal is not newer — idempotent re-apply
  });
});

describe('isValidEnvelope layer ops', () => {
  it('accepts layer-upsert with a valid definition, version, and editor', () => {
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'layer-upsert', layer: layerDef(), version: 1, editor: 'A' },
      }),
    ).toBe(true);
  });

  it('rejects layer-upsert with malformed pieces', () => {
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'layer-upsert', layer: {}, version: 1, editor: 'A' },
      }),
    ).toBe(false);
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'layer-upsert', layer: layerDef(), version: 0, editor: 'A' },
      }),
    ).toBe(false);
    expect(
      isValidEnvelope({ from: 'A', op: { kind: 'layer-upsert', layer: layerDef(), version: 1 } }),
    ).toBe(false);
  });

  it('accepts layer-remove with id/version/editor, rejects without', () => {
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'layer-remove', id: 'l', version: 2, editor: 'A' },
      }),
    ).toBe(true);
    expect(
      isValidEnvelope({ from: 'A', op: { kind: 'layer-remove', version: 2, editor: 'A' } }),
    ).toBe(false);
    expect(isValidEnvelope({ from: 'A', op: { kind: 'layer-remove', id: 'l', editor: 'A' } })).toBe(
      false,
    );
  });

  it('accepts snapshot with a layers array by shape, rejects a non-array layers field', () => {
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'snapshot', to: 'B', elements: [], layers: [{ bogus: true }] },
      }),
    ).toBe(true);
    expect(
      isValidEnvelope({
        from: 'A',
        op: { kind: 'snapshot', to: 'B', elements: [], layers: 'nope' },
      }),
    ).toBe(false);
  });

  it('layer ops fail the pre-layer-sync envelope validator (old clients drop them)', () => {
    // Frozen copy of the isValidEnvelope switch as released in
    // @fieldnotes/sync 0.9.0 — the compatibility contract this feature relies
    // on: peers that predate layer sync must reject the new kinds outright.
    function legacyIsValidEnvelope(env: unknown): boolean {
      if (typeof env !== 'object' || env === null) return false;
      const e = env as {
        from?: unknown;
        op?: { kind?: unknown; id?: unknown; to?: unknown; elements?: unknown; element?: unknown };
      };
      if (typeof e.from !== 'string' || typeof e.op !== 'object' || e.op === null) return false;
      const op = e.op;
      switch (op.kind) {
        case 'upsert':
          return isValidElement(op.element);
        case 'remove':
          return typeof op.id === 'string';
        case 'clear':
        case 'request-snapshot':
        case 'presence':
        case 'presence-leave':
          return true;
        case 'snapshot':
          return typeof op.to === 'string' && Array.isArray(op.elements);
        default:
          return false;
      }
    }

    expect(
      legacyIsValidEnvelope({
        from: 'A',
        op: { kind: 'layer-upsert', layer: layerDef(), version: 1, editor: 'A' },
      }),
    ).toBe(false);
    expect(
      legacyIsValidEnvelope({
        from: 'A',
        op: { kind: 'layer-remove', id: 'l', version: 2, editor: 'A' },
      }),
    ).toBe(false);
    // A snapshot that carries layers still passes the legacy validator: old
    // clients apply its elements and ignore the extra field.
    expect(
      legacyIsValidEnvelope({
        from: 'A',
        op: { kind: 'snapshot', to: 'B', elements: [], layers: [] },
      }),
    ).toBe(true);
    expect(
      legacyIsValidEnvelope({
        from: 'A',
        op: { kind: 'batch', ops: [{ kind: 'remove', id: 'e', version: 2, editor: 'A' }] },
      }),
    ).toBe(false);
    expect(
      legacyIsValidEnvelope({
        from: 'hub',
        op: {
          kind: 'unsupported',
          protocolVersion: 2,
          minProtocolVersion: 2,
          reason: 'protocol version 2 required',
        },
      }),
    ).toBe(false);
  });
});

describe('parseEnvelope', () => {
  it('rejects an unsupported authority capability while accepting legacy omission', () => {
    const legacy = {
      from: 'A',
      op: {
        kind: 'capabilities',
        capabilities: {
          protocolVersion: 1,
          extensionKinds: [],
          elementEnvelope: true,
        },
      },
    };
    expect(parseEnvelope(JSON.stringify(legacy))).toEqual(legacy);
    expect(
      parseEnvelope(
        JSON.stringify({
          ...legacy,
          op: {
            ...legacy.op,
            capabilities: { ...legacy.op.capabilities, authority: 2 },
          },
        }),
      ),
    ).toBeNull();
  });

  it('accepts exact authority extension inventory only with authority opt-in', () => {
    const capabilities = {
      protocolVersion: 1,
      extensionKinds: [],
      elementEnvelope: true,
      authority: 1,
      authorityExtensions: [{ key: 'fog', pluginName: 'vtt', version: 1 }],
    };
    const frame = { from: 'actor', op: { kind: 'capabilities', capabilities } };
    expect(isValidEnvelope(frame)).toBe(true);
    expect(
      isValidEnvelope({
        ...frame,
        op: {
          ...frame.op,
          capabilities: {
            ...capabilities,
            authority: undefined,
          },
        },
      }),
    ).toBe(false);
    expect(
      isValidEnvelope({
        ...frame,
        op: {
          ...frame.op,
          capabilities: {
            ...capabilities,
            authorityExtensions: [
              ...capabilities.authorityExtensions,
              capabilities.authorityExtensions[0],
            ],
          },
        },
      }),
    ).toBe(false);
  });

  it('returns null for malformed JSON', () => {
    expect(parseEnvelope('{bad')).toBeNull();
    expect(parseEnvelope('')).toBeNull();
  });

  it('returns null for valid JSON that fails validation', () => {
    expect(parseEnvelope(JSON.stringify({ from: 'A', op: { kind: 'bogus' } }))).toBeNull();
  });

  it('returns the envelope for valid input', () => {
    const env = { from: 'A', op: { kind: 'clear' as const } };
    expect(parseEnvelope(JSON.stringify(env))).toEqual(env);
  });
});

describe('SYNC_LIMITS', () => {
  const ID = 256;
  const SHORT = 256;
  const TEXT = 1_048_576;
  const SRC = 16_777_216;
  const STROKE_POINTS = 100_000;
  const SNAPSHOT_ELEMENTS = 1_000_000;
  const at = (n: number) => 'a'.repeat(n);
  const parse = (env: unknown) => parseEnvelope(JSON.stringify(env));
  const upsert = (element: unknown) => ({ from: 'A', op: { kind: 'upsert', element } });
  const arrow = () => createArrow({ index: 'a0', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } });
  const html = () =>
    createHtmlElement({ index: 'a0', position: { x: 0, y: 0 }, size: { w: 1, h: 1 } });
  const note = () => createNote({ index: 'a0', position: { x: 0, y: 0 } });
  const text = () => createText({ index: 'a0', position: { x: 0, y: 0 } });

  it.each([
    ['element id', ID, (s: string) => ({ ...shape(), id: s })],
    ['layerId', ID, (s: string) => ({ ...shape(), layerId: s })],
    ['groupId', ID, (s: string) => ({ ...shape(), groupId: s })],
    ['arrow binding elementId', ID, (s: string) => ({ ...arrow(), toBinding: { elementId: s } })],
    [
      'arrow fromBinding elementId',
      ID,
      (s: string) => ({ ...arrow(), fromBinding: { elementId: s } }),
    ],
    ['audience', SHORT, (s: string) => ({ ...shape(), audience: s })],
    ['ownerId', SHORT, (s: string) => ({ ...shape(), ownerId: s })],
    [
      'stroke color',
      SHORT,
      (s: string) => ({ ...createStroke({ index: 'a0', points: [] }), color: s }),
    ],
    ['shape fillColor', SHORT, (s: string) => ({ ...shape(), fillColor: s })],
    ['shape strokeColor', SHORT, (s: string) => ({ ...shape(), strokeColor: s })],
    ['note backgroundColor', SHORT, (s: string) => ({ ...note(), backgroundColor: s })],
    ['note textColor', SHORT, (s: string) => ({ ...note(), textColor: s })],
    ['text color', SHORT, (s: string) => ({ ...text(), color: s })],
    ['html htmlType', SHORT, (s: string) => ({ ...html(), htmlType: s })],
    ['html domId', SHORT, (s: string) => ({ ...html(), domId: s })],
    [
      'extension extensionType',
      SHORT,
      (s: string) => ({ ...shape(), type: 'extension', extensionType: s, data: {} }),
    ],
    ['note text', TEXT, (s: string) => ({ ...note(), text: s })],
    ['text text', TEXT, (s: string) => ({ ...text(), text: s })],
    ['arrow label', TEXT, (s: string) => ({ ...arrow(), label: s })],
  ])('parseEnvelope bounds upsert %s at %i UTF-16 code units', (_name, limit, build) => {
    expect(parse(upsert(build(at(limit))))).not.toBeNull();
    expect(parse(upsert(build(at(limit + 1))))).toBeNull();
  });

  it('isWithinSyncLimits bounds image src at 16_777_216 code units', () => {
    const src = at(SRC);
    const image = createImage({
      index: 'a0',
      position: { x: 0, y: 0 },
      size: { w: 1, h: 1 },
      src: '',
    });
    expect(
      isWithinSyncLimits({ from: 'A', op: { kind: 'upsert', element: { ...image, src } } }),
    ).toBe(true);
    expect(
      isWithinSyncLimits({
        from: 'A',
        op: { kind: 'upsert', element: { ...image, src: `${src}a` } },
      }),
    ).toBe(false);
  });

  it('parseEnvelope bounds stroke points at 100_000', () => {
    const points = new Array(STROKE_POINTS).fill({ x: 0, y: 0, pressure: 0.5 });
    const stroke = createStroke({ index: 'a0', points: [] });
    expect(parse(upsert({ ...stroke, points }))).not.toBeNull();
    expect(parse(upsert({ ...stroke, points: [...points, points[0]] }))).toBeNull();
  });

  it.each([
    ['remove.id', (s: string) => ({ from: 'A', op: { kind: 'remove', id: s } })],
    ['envelope from', (s: string) => ({ from: s, op: { kind: 'clear' } })],
    ['snapshot.to', (s: string) => ({ from: 'A', op: { kind: 'snapshot', to: s, elements: [] } })],
    [
      'layer-upsert.editor',
      (s: string) => ({
        from: 'A',
        op: { kind: 'layer-upsert', layer: layerDef(), version: 1, editor: s },
      }),
    ],
    [
      'layer-upsert layer id',
      (s: string) => ({
        from: 'A',
        op: { kind: 'layer-upsert', layer: layerDef({ id: s }), version: 1, editor: 'A' },
      }),
    ],
    [
      'layer-upsert layer name',
      (s: string) => ({
        from: 'A',
        op: { kind: 'layer-upsert', layer: layerDef({ name: s }), version: 1, editor: 'A' },
      }),
    ],
    [
      'layer-remove.id',
      (s: string) => ({ from: 'A', op: { kind: 'layer-remove', id: s, version: 1, editor: 'A' } }),
    ],
    [
      'layer-remove.editor',
      (s: string) => ({ from: 'A', op: { kind: 'layer-remove', id: 'l', version: 1, editor: s } }),
    ],
  ])('parseEnvelope bounds %s at 256 code units', (_name, build) => {
    expect(parse(build(at(ID)))).not.toBeNull();
    expect(parse(build(at(ID + 1)))).toBeNull();
  });

  it('parseEnvelope bounds snapshot elements and layers at 1_000_000 entries', () => {
    const items = new Array(SNAPSHOT_ELEMENTS).fill(null);
    const over = [...items, null];
    const snapshot = (op: Record<string, unknown>) => ({
      from: 'A',
      op: { kind: 'snapshot', to: 'B', elements: [], ...op },
    });
    expect(parse(snapshot({ elements: items }))).not.toBeNull();
    expect(parse(snapshot({ elements: over }))).toBeNull();
    expect(parse(snapshot({ layers: items }))).not.toBeNull();
    expect(parse(snapshot({ layers: over }))).toBeNull();
  });

  it('parseEnvelope accepts JSON depth 64 and rejects 65 (envelope + op + nested data arrays)', () => {
    const frame = (dataDepth: number) =>
      `{"from":"A","op":{"kind":"presence","data":${'['.repeat(dataDepth)}${']'.repeat(dataDepth)}}}`;
    expect(parseEnvelope(frame(62))).not.toBeNull();
    expect(parseEnvelope(frame(63))).toBeNull();
  });

  it('leaves the shared validators uncapped (authority:1 reuses them)', () => {
    const long = { ...note(), text: at(TEXT + 1) };
    expect(isValidElement(long)).toBe(true);
    expect(isValidEnvelope(upsert(long))).toBe(true);
  });
});

describe('applyOpToMap', () => {
  it('upsert sets, remove deletes, clear empties', () => {
    const map = new Map<string, CanvasElement>();
    const el = shape(1);

    applyOpToMap(map, { kind: 'upsert', element: el });
    expect(map.get(el.id)).toBe(el);

    applyOpToMap(map, { kind: 'remove', id: el.id });
    expect(map.has(el.id)).toBe(false);

    map.set(el.id, el);
    applyOpToMap(map, { kind: 'clear' });
    expect(map.size).toBe(0);
  });

  it('treats control ops as no-ops', () => {
    const map = new Map<string, CanvasElement>();
    const el = shape(2);
    map.set(el.id, el);

    const ops: SyncOp[] = [
      { kind: 'request-snapshot' },
      { kind: 'snapshot', to: 'B', elements: [shape(3)] },
      { kind: 'layer-upsert', layer: layerDef(), version: 1, editor: 'A' },
      { kind: 'layer-remove', id: 'layer-a', version: 2, editor: 'A' },
    ];
    for (const op of ops) applyOpToMap(map, op);

    expect(map.size).toBe(1);
    expect(map.get(el.id)).toBe(el);
  });
});

describe('SyncOp public contract', () => {
  it('does not expose the removed top-level fog slot on snapshot operations', () => {
    type SnapshotOp = Extract<SyncOp, { kind: 'snapshot' }>;
    type SnapshotHasNoTopLevelFog = 'fog' extends keyof SnapshotOp ? false : true;
    const snapshotHasNoTopLevelFog: SnapshotHasNoTopLevelFog = true;
    expect(snapshotHasNoTopLevelFog).toBe(true);
  });
});

describe('protocol 2 element and tombstone contracts', () => {
  const v2 = () => ({ ...shape(), index: 'a0', version: 3, editor: 'peer-b' });
  const legacy = () => ({ ...shape(), index: undefined, version: undefined, zIndex: 4 });
  const frame = (op: unknown) => JSON.stringify({ from: 'A', op });
  const tomb = (id = 't1') => ({ id, version: 2, editor: 'peer-a' });

  it('isValidElement accepts the v2 shape and the stored legacy shape', () => {
    expect(isValidElement(v2())).toBe(true);
    expect(isValidElement({ ...v2(), editor: undefined })).toBe(true);
    expect(isValidElement(legacy())).toBe(true);
  });

  it.each([
    ['empty index', { index: '' }],
    ['129-char index', { index: 'a' + '1'.repeat(128) }],
    ['malformed index', { index: 'a00' }],
    ['missing version', { version: undefined }],
    ['zero version', { version: 0 }],
    ['fractional version', { version: 1.5 }],
    ['non-string editor', { editor: 7 }],
  ])('isValidElement rejects a v2 element with %s', (_name, patch) => {
    expect(isValidElement({ ...v2(), ...patch })).toBe(false);
  });

  it('parseLegacyEnvelope accepts a v2 upsert but rejects a legacy-shaped one', () => {
    expect(parseLegacyEnvelope(frame({ kind: 'upsert', element: v2() }))).not.toBeNull();
    expect(parseEnvelope(frame({ kind: 'upsert', element: legacy() }))).not.toBeNull();
    expect(parseLegacyEnvelope(frame({ kind: 'upsert', element: legacy() }))).toBeNull();
  });

  it('bounds element editor at 256 code units', () => {
    const at = (n: number) =>
      frame({ kind: 'upsert', element: { ...v2(), editor: 'e'.repeat(n) } });
    expect(parseLegacyEnvelope(at(256))).not.toBeNull();
    expect(parseLegacyEnvelope(at(257))).toBeNull();
  });

  it('parseLegacyEnvelope requires version and editor on remove; parseEnvelope does not', () => {
    const bare = frame({ kind: 'remove', id: 'x' });
    expect(parseEnvelope(bare)).not.toBeNull();
    expect(parseLegacyEnvelope(bare)).toBeNull();
    expect(parseLegacyEnvelope(frame({ kind: 'remove', id: 'x', version: 2 }))).toBeNull();
    expect(parseLegacyEnvelope(frame({ kind: 'remove', id: 'x', editor: 'a' }))).toBeNull();
    expect(
      parseLegacyEnvelope(frame({ kind: 'remove', id: 'x', version: 0, editor: 'a' })),
    ).toBeNull();
    expect(
      parseLegacyEnvelope(frame({ kind: 'remove', id: 'x', version: 2, editor: 'a' })),
    ).not.toBeNull();
    expect(
      parseLegacyEnvelope(frame({ kind: 'remove', id: 'x', version: 2, editor: 'e'.repeat(257) })),
    ).toBeNull();
  });

  it('parseEnvelope rejects a remove whose editor is not a string', () => {
    expect(parseEnvelope(frame({ kind: 'remove', id: 'x', editor: { length: 1 } }))).toBeNull();
  });

  it('parseLegacyEnvelope validates clear and snapshot tombstones when present', () => {
    const snapshot = (tombstones: unknown) =>
      frame({ kind: 'snapshot', to: 'B', elements: [], tombstones });
    expect(parseLegacyEnvelope(frame({ kind: 'clear' }))).not.toBeNull();
    expect(parseLegacyEnvelope(frame({ kind: 'clear', tombstones: [tomb()] }))).not.toBeNull();
    expect(parseLegacyEnvelope(snapshot([tomb()]))).not.toBeNull();
    for (const bad of [
      'nope',
      [{ id: 't1', version: 2 }],
      [{ id: 't1', version: 0, editor: 'a' }],
      [{ ...tomb(), extra: true }],
      [{ ...tomb(), id: 'i'.repeat(257) }],
      [{ ...tomb(), editor: 'e'.repeat(257) }],
    ]) {
      expect(parseLegacyEnvelope(frame({ kind: 'clear', tombstones: bad }))).toBeNull();
      expect(parseLegacyEnvelope(snapshot(bad))).toBeNull();
    }
  });

  it('parseLegacyEnvelope bounds tombstone lists at 1_000_000 entries', () => {
    const full = new Array(1_000_000).fill(tomb());
    expect(parseLegacyEnvelope(frame({ kind: 'clear', tombstones: full }))).not.toBeNull();
    expect(parseLegacyEnvelope(frame({ kind: 'clear', tombstones: [...full, tomb()] }))).toBeNull();
  }, 30_000);

  it.each([
    [{ version: 2, editor: 'a' }, { version: 1, editor: 'z' }, true],
    [{ version: 1, editor: 'z' }, { version: 2, editor: 'a' }, false],
    [{ version: 1, editor: 'b' }, { version: 1, editor: 'a' }, true],
    [{ version: 1, editor: 'a' }, { version: 1, editor: 'b' }, false],
    [{ version: 1, editor: 'a' }, { version: 1 }, true],
    [{ version: 1 }, { version: 1, editor: 'a' }, false],
    [{ version: 1, editor: 'a' }, { version: 1, editor: 'a' }, false],
    [{ version: 1 }, { version: 1 }, false],
    [{ version: 1 }, undefined, true],
  ])('isNewerVersion(%j, %j) is %s', (a, b, expected) => {
    expect(isNewerVersion(a, b)).toBe(expected);
  });
});

describe('batch and unsupported ops', () => {
  const v2 = (id = 'e1') => ({ ...shape(), id, index: 'a0', version: 3, editor: 'peer-b' });
  const remove = (id = 'e1') => ({ kind: 'remove', id, version: 4, editor: 'peer-b' });
  const batch = (ops: unknown[]) => ({ from: 'A', op: { kind: 'batch', ops } });
  const upserts = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ kind: 'upsert', element: v2(`e${String(i)}`) }));
  const unsupported = (patch: Record<string, unknown> = {}) => ({
    from: 'hub',
    op: {
      kind: 'unsupported',
      protocolVersion: 2,
      minProtocolVersion: 2,
      reason: 'too old',
      ...patch,
    },
  });

  it.each([
    [1, true],
    [1000, true],
    [0, false],
    [1001, false],
  ])('isValidEnvelope with a batch of %i upserts is %s', (n, expected) => {
    expect(isValidEnvelope(batch(upserts(n)))).toBe(expected);
  });

  it.each([
    ['a non-array ops', 'nope'],
    ['an invalid element', [{ kind: 'upsert', element: {} }]],
    ['a non-batchable kind', [{ kind: 'clear' }]],
    ['a remove without editor', [{ kind: 'remove', id: 'x', version: 2 }]],
    ['a remove with a zero version', [{ ...remove(), version: 0 }]],
  ])('isValidEnvelope rejects a batch with %s', (_name, ops) => {
    expect(isValidEnvelope({ from: 'A', op: { kind: 'batch', ops } })).toBe(false);
  });

  it('parses a batch with a diamond upsert', () => {
    const diamond = { ...v2('d'), shape: 'diamond' };
    const ops = [
      { kind: 'upsert', element: v2() },
      { kind: 'upsert', element: diamond },
    ];
    expect(parseEnvelope(JSON.stringify(batch(ops)))).not.toBeNull();
  });

  it('one unknown shape kind drops the whole batch', () => {
    const ops = [
      { kind: 'upsert', element: v2() },
      { kind: 'upsert', element: { ...v2('h'), shape: 'hexagon' } },
    ];
    expect(parseEnvelope(JSON.stringify(batch(ops)))).toBeNull();
  });

  it('parseLegacyEnvelope accepts a v2 batch and rejects legacy-shaped elements or bare removes', () => {
    const legacy = { ...shape(), index: undefined, version: undefined, zIndex: 4 };
    const parse = (ops: unknown[]) => parseLegacyEnvelope(JSON.stringify(batch(ops)));
    expect(parse([{ kind: 'upsert', element: v2() }, remove()])).not.toBeNull();
    expect(
      parse([
        { kind: 'upsert', element: v2() },
        { kind: 'upsert', element: legacy },
      ]),
    ).toBeNull();
    expect(
      parse([
        { kind: 'upsert', element: v2() },
        { kind: 'remove', id: 'x', editor: 'a' },
      ]),
    ).toBeNull();
  });

  it.each([
    ['element id', [{ kind: 'upsert', element: v2('i'.repeat(257)) }]],
    ['element color', [{ kind: 'upsert', element: { ...v2(), fillColor: 'c'.repeat(257) } }]],
    ['remove id', [remove('i'.repeat(257))]],
    ['remove editor', [{ ...remove(), editor: 'e'.repeat(257) }]],
  ])('isWithinSyncLimits rejects a batch whose %s exceeds its limit', (_name, ops) => {
    const env = batch([{ kind: 'upsert', element: v2() }, ...ops]);
    expect(isValidEnvelope(env)).toBe(true);
    expect(isValidEnvelope(env) && isWithinSyncLimits(env)).toBe(false);
  });

  it('isWithinSyncLimits accepts a batch at its limits', () => {
    const env = batch([{ kind: 'upsert', element: v2('i'.repeat(256)) }, remove('i'.repeat(256))]);
    expect(isValidEnvelope(env) && isWithinSyncLimits(env)).toBe(true);
  });

  it('accepts unsupported with a reason up to 256 chars and rejects 257', () => {
    expect(parseEnvelope(JSON.stringify(unsupported({ reason: 'r'.repeat(256) })))).not.toBeNull();
    const long = unsupported({ reason: 'r'.repeat(257) });
    expect(isValidEnvelope(long)).toBe(true);
    expect(isValidEnvelope(long) && isWithinSyncLimits(long)).toBe(false);
  });

  it.each([
    ['a negative protocolVersion', { protocolVersion: -1 }],
    ['a fractional minProtocolVersion', { minProtocolVersion: 1.5 }],
    ['a string protocolVersion', { protocolVersion: '2' }],
    ['a missing reason', { reason: undefined }],
  ])('isValidEnvelope rejects unsupported with %s', (_name, patch) => {
    expect(isValidEnvelope(unsupported(patch))).toBe(false);
  });

  it('accepts unsupported with zero versions', () => {
    expect(isValidEnvelope(unsupported({ protocolVersion: 0, minProtocolVersion: 0 }))).toBe(true);
  });

  it('applyOpToMap applies batch ops in order and ignores unsupported', () => {
    const map = new Map<string, CanvasElement>();
    const a = shape(1);
    const b = shape(2);
    applyOpToMap(map, {
      kind: 'batch',
      ops: [
        { kind: 'upsert', element: a },
        { kind: 'remove', id: a.id, version: 2, editor: 'x' },
        { kind: 'remove', id: b.id, version: 2, editor: 'x' },
        { kind: 'upsert', element: b },
      ],
    });
    expect([...map.keys()]).toEqual([b.id]);

    applyOpToMap(map, {
      kind: 'unsupported',
      protocolVersion: 1,
      minProtocolVersion: 2,
      reason: 'r',
    });
    expect(map.get(b.id)).toBe(b);
  });
});

describe('isAllowedImageSrcScheme', () => {
  it.each([
    'https://a/b.png',
    'HTTP://a/b.png',
    '  https://a/b.png',
    'data:image/png;base64,AAAA',
    '/uploads/a.png',
    'a.png',
    '//cdn.example/a.png',
  ])('allows %s', (src) => {
    expect(isAllowedImageSrcScheme(src)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'blob:https://a/uuid',
    'file:///etc/passwd',
    'data:text/html,<b>',
    'vbscript:x',
    'ws://a',
    '\tjavascript:x',
  ])('rejects %s', (src) => {
    expect(isAllowedImageSrcScheme(src)).toBe(false);
  });

  it('allows a multi-megabyte data:image/ URL', () => {
    expect(isAllowedImageSrcScheme(`data:image/png;base64,${'A'.repeat(4 * 1024 * 1024)}`)).toBe(
      true,
    );
  });

  it('rejects every control character from 0x00 to 0x1f and 0x7f', () => {
    const codes = [...Array(0x20).keys(), 0x7f];
    for (const code of codes) {
      expect(isAllowedImageSrcScheme(`/a${String.fromCharCode(code)}.png`)).toBe(false);
    }
  });
});
