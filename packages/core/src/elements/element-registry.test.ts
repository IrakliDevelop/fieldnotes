/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ElementRegistry, getRegistryToken } from './element-registry';
import { pickBaseFields } from './base-fields';
import { getDefaultElementRegistry } from './default-registry';
import type { ElementTypeDefinition, ExtensionElementEnvelope } from './types';
import { FRAME_ELEMENT_TYPE, frameElementDefinition } from './frame-element';
import { resolveTheme } from '../canvas/theme';

// ─── Test fixture: a minimal extension element type ──────────────────────────

interface MarkerElement {
  id: string;
  type: 'marker';
  position: { x: number; y: number };
  index: string;
  version: number;
  locked: boolean;
  layerId: string;
  label: string;
  color: string;
}

function makeMarkerEnvelope(
  overrides: Partial<ExtensionElementEnvelope> = {},
): ExtensionElementEnvelope {
  return {
    id: 'marker-1',
    type: 'extension',
    extensionType: 'test:marker',
    position: { x: 0, y: 0 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: 'default',
    data: { label: 'hello', color: '#ff0000' },
    ...overrides,
  };
}

const markerDefinition: ElementTypeDefinition<MarkerElement> = {
  type: 'test:marker',
  legacyTypes: ['marker'],
  decodeLegacy: (raw) => ({
    id: raw['id'] as string,
    type: 'marker',
    position: raw['position'] as { x: number; y: number },
    index: raw['index'] as string,
    version: raw['version'] as number,
    locked: raw['locked'] as boolean,
    layerId: raw['layerId'] as string,
    label: raw['label'] as string,
    color: raw['color'] as string,
  }),
  validateData: (data) => typeof data['label'] === 'string' && typeof data['color'] === 'string',
  unwrap: (env) => ({
    id: env.id,
    type: 'marker',
    position: env.position,
    index: env.index,
    version: env.version,
    locked: env.locked,
    layerId: env.layerId,
    label: env.data['label'] as string,
    color: env.data['color'] as string,
  }),
  wrap: (el) => ({
    id: el.id,
    type: 'extension',
    extensionType: 'test:marker',
    position: el.position,
    index: el.index,
    version: el.version,
    locked: el.locked,
    layerId: el.layerId,
    data: { label: el.label, color: el.color },
  }),
  bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 10, h: 10 }),
  hitTest: (el, point) => {
    return (
      point.x >= el.position.x &&
      point.x <= el.position.x + 10 &&
      point.y >= el.position.y &&
      point.y <= el.position.y + 10
    );
  },
  interaction: {
    hitTestHandle: (_el, point) => (point.x === 10 ? { id: 'move', cursor: 'move' } : null),
    updateHandle: (el, _handleId, point) => ({ ...el, position: point }),
    rotate: (el, _pivot, delta) => ({
      ...el,
      position: { x: el.position.x + delta, y: el.position.y },
    }),
  },
  renderMode: 'canvas',
};

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('ElementRegistry', () => {
  it('forwards render and SVG contexts while accepting old signatures', () => {
    const registry = new ElementRegistry();
    const render = vi.fn();
    const emitSvg = vi.fn().mockReturnValue('');
    registry.register({ ...markerDefinition, render, emitSvg });
    const adapter = registry.getAdapter('test:marker');
    if (!adapter?.render || !adapter.emitSvg) throw new Error('missing adapter');
    const context = Object.freeze({ theme: resolveTheme('dark') });
    const envelope = makeMarkerEnvelope();
    adapter.render({} as CanvasRenderingContext2D, envelope, [envelope], undefined, context);
    adapter.emitSvg(envelope, [envelope], { x: 0, y: 0, w: 1, h: 1 }, context);
    expect(render.mock.calls[0]?.[4]).toBe(context);
    expect(emitSvg.mock.calls[0]?.[3]).toBe(context);
    const oldRender = vi.fn((_ctx, _el, _allElements, _bounds) => undefined);
    const oldEmitSvg = vi.fn((_el, _allElements, _viewBox) => '<old/>');
    const old = new ElementRegistry();
    old.register({ ...markerDefinition, type: 'test:old', render: oldRender, emitSvg: oldEmitSvg });
    const oldAdapter = old.getAdapter('test:old');
    if (!oldAdapter?.render || !oldAdapter.emitSvg) throw new Error('missing old adapter');
    oldAdapter.render({} as CanvasRenderingContext2D, envelope, [envelope]);
    expect(oldAdapter.emitSvg(envelope, [envelope], { x: 0, y: 0, w: 1, h: 1 })).toBe('<old/>');
    expect(oldRender).toHaveBeenCalledOnce();
    expect(oldEmitSvg).toHaveBeenCalledOnce();
  });
  it('grows the envelope passed to an erased bound-text layout', () => {
    const registry = new ElementRegistry();
    registry.register({
      ...markerDefinition,
      boundTextLayout: (_element) => ({
        box: { x: 0, y: 0, w: 10, h: 10 },
        grow: (current) => ({ ...current, label: `${current.label}:grown` }),
      }),
    });
    const adapter = registry.getAdapter('test:marker');
    if (!adapter?.boundTextLayout) throw new Error('bound text adapter missing');
    const first = makeMarkerEnvelope({ id: 'first', index: 'a', layerId: 'one' });
    const second = makeMarkerEnvelope({
      id: 'second',
      index: 'b',
      layerId: 'two',
      locked: true,
      data: { label: 'B', color: '#00ff00' },
    });

    const grow = adapter.boundTextLayout(first)?.grow;
    if (!grow) throw new Error('bound text grow missing');
    expect(grow(second, 30)).toEqual({
      ...second,
      data: { label: 'B:grown', color: '#00ff00' },
    });
  });
  it('installs and protects one frame definition in root and child registries', () => {
    const root = new ElementRegistry();
    const child = new ElementRegistry(root);
    const custom = new ElementRegistry(child);

    for (const registry of [root, child, custom]) {
      expect(registry.getTypes().filter((type) => type === FRAME_ELEMENT_TYPE)).toEqual([
        FRAME_ELEMENT_TYPE,
      ]);
      expect(registry.getAdapter(FRAME_ELEMENT_TYPE)).toBeDefined();
      expect(() => registry.register(frameElementDefinition)).toThrow(/already registered/i);
      registry.unregister(FRAME_ELEMENT_TYPE);
      expect(registry.getAdapter(FRAME_ELEMENT_TYPE)).toBeDefined();
    }
  });

  it('adapts typed clipBounds with one unwrap and leaves it absent when unspecified', () => {
    const registry = new ElementRegistry();
    const unwrap = vi.fn(markerDefinition.unwrap);
    registry.register({
      ...markerDefinition,
      unwrap,
      clipBounds: (element) => ({ x: element.position.x + 3, y: 7, w: 11, h: 13 }),
    });
    const adapter = registry.getAdapter('test:marker');
    const envelope = makeMarkerEnvelope({ position: { x: 20, y: 30 } });
    expect(adapter?.clipBounds?.(envelope)).toEqual({ x: 23, y: 7, w: 11, h: 13 });
    expect(unwrap).toHaveBeenCalledTimes(1);
    const noClip = new ElementRegistry();
    noClip.register({ ...markerDefinition, type: 'test:no-clip', legacyTypes: [] });
    expect(noClip.getAdapter('test:no-clip')?.clipBounds).toBeUndefined();
  });

  it('register forwards searchText on the adapter', () => {
    const registry = new ElementRegistry(getDefaultElementRegistry());
    const envelope: ExtensionElementEnvelope = {
      id: 'label-1',
      type: 'extension',
      extensionType: 'test:label',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'default',
      data: { name: 'Alpha' },
    };
    const labelDefinition: ElementTypeDefinition<ExtensionElementEnvelope> = {
      type: 'test:label',
      legacyTypes: [],
      decodeLegacy: () => envelope,
      validateData: () => true,
      unwrap: (el) => el,
      wrap: (el) => el,
      bounds: () => null,
      searchText: (el) => String(el.data['name']),
    };

    registry.register(labelDefinition);
    registry.register({ ...labelDefinition, type: 'test:no-search-text', searchText: undefined });

    expect(registry.getAdapter('test:label')?.searchText?.(envelope)).toBe('Alpha');
    expect(registry.getAdapter('test:no-search-text')?.searchText).toBeUndefined();
  });

  it('register forwards describe with the unwrapped element', () => {
    const registry = new ElementRegistry(getDefaultElementRegistry());
    const envelope: ExtensionElementEnvelope = {
      id: 'token-1',
      type: 'extension',
      extensionType: 'test:token',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'default',
      data: { name: 'Goblin' },
    };
    registry.register<{ id: string; type: string; name: string } & ExtensionElementEnvelope>({
      type: 'test:token',
      legacyTypes: [],
      decodeLegacy: () => ({ ...envelope, name: 'Goblin' }),
      validateData: () => true,
      unwrap: (el) => ({ ...el, name: String(el.data['name']) }),
      wrap: (el) => el,
      bounds: () => null,
      describe: (el) => `${el.name}, unwrapped`,
    });

    expect(registry.getAdapter('test:token')?.describe?.(envelope)).toBe('Goblin, unwrapped');
  });

  it('keeps cache tokens internal and advances only for successful local or parent changes', () => {
    const parent = new ElementRegistry();
    const child = new ElementRegistry(parent);
    const initial = getRegistryToken(child);
    child.unregister('missing');
    expect(getRegistryToken(child)).toBe(initial);
    parent.register(markerDefinition);
    const inherited = getRegistryToken(child);
    expect(inherited).not.toBe(initial);
    expect('revision' in child).toBe(false);
    child.register({ ...markerDefinition, type: 'test:child', legacyTypes: [] });
    expect(getRegistryToken(child)).not.toBe(inherited);
  });
  describe('register', () => {
    it("register throws for renderMode 'dom' and registers nothing", () => {
      const registry = new ElementRegistry();

      expect(() => registry.register({ ...markerDefinition, renderMode: 'dom' })).toThrow(
        `Element type "test:marker": renderMode 'dom' is not supported for extension elements; draw it on the canvas or use an html element`,
      );
      expect(registry.has('test:marker')).toBe(false);
    });

    it('returns a typed ElementTypeKey', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      expect(key.type).toBe('test:marker');
      expect(typeof key.matches).toBe('function');
      expect(typeof key.unwrap).toBe('function');
      expect(typeof key.wrap).toBe('function');
      expect(typeof key.validateData).toBe('function');
    });

    it('throws on duplicate registration', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);

      expect(() => registry.register(markerDefinition)).toThrow(/already registered/i);
    });

    it.each([0, -1, 1.5, Number.NaN])('throws when dataVersion is %s', (dataVersion) => {
      const registry = new ElementRegistry();
      expect(() => registry.register({ ...markerDefinition, dataVersion })).toThrow(
        /"test:marker".*dataVersion/,
      );
    });

    it('throws when dataVersion is above 1 without migrate', () => {
      const registry = new ElementRegistry();
      expect(() => registry.register({ ...markerDefinition, dataVersion: 2 })).toThrow(
        /"test:marker".*migrate/,
      );
    });

    it('accepts dataVersion 1 without migrate and dataVersion 3 with migrate', () => {
      const registry = new ElementRegistry();
      registry.register({ ...markerDefinition, dataVersion: 1 });
      registry.register({
        ...markerDefinition,
        type: 'test:marker3',
        legacyTypes: [],
        dataVersion: 3,
        migrate: (data) => data,
      });
      expect(registry.getAdapter('test:marker3')?.dataVersion).toBe(3);
    });
  });

  describe('cloneRemap adapter', () => {
    it('replaces data with the remapped data and keeps the clone base fields', () => {
      const registry = new ElementRegistry();
      registry.register({
        ...markerDefinition,
        cloneRemap: (el, idMap) => ({ ...el, label: idMap.get(el.label) ?? 'unmapped' }),
      });
      const adapter = registry.getAdapter('test:marker');
      const clone = makeMarkerEnvelope({
        id: 'clone-1',
        groupId: 'g2',
        position: { x: 20, y: 20 },
        data: { label: 'src', color: '#00f', extra: 1 },
      });

      expect(adapter?.cloneRemap?.(clone, new Map([['src', 'dst']]))).toEqual({
        ...clone,
        data: { label: 'dst', color: '#00f' },
      });
    });

    it('is absent when the definition has no cloneRemap', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      expect(registry.getAdapter('test:marker')?.cloneRemap).toBeUndefined();
    });
  });

  describe('getAdapter', () => {
    it('returns the adapter for a registered extension type', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);

      const adapter = registry.getAdapter('test:marker');
      expect(adapter).toBeDefined();
      expect(adapter!.type).toBe('test:marker');
      expect(adapter!.legacyTypes).toEqual(['marker']);
    });

    it('returns undefined for unregistered type', () => {
      const registry = new ElementRegistry();
      expect(registry.getAdapter('test:nonexistent')).toBeUndefined();
    });
  });

  describe('getAdapterByLegacyType', () => {
    it('finds adapter by legacy type string', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);

      const adapter = registry.getAdapterByLegacyType('marker');
      expect(adapter).toBeDefined();
      expect(adapter!.type).toBe('test:marker');
    });

    it('returns undefined for unregistered legacy type', () => {
      const registry = new ElementRegistry();
      expect(registry.getAdapterByLegacyType('unknown')).toBeUndefined();
    });
  });

  describe('adapter operations', () => {
    it('returns false when unwrap throws during complete validation', () => {
      const registry = new ElementRegistry();
      registry.register({
        ...markerDefinition,
        type: 'test:throws',
        legacyTypes: [],
        unwrap: () => {
          throw new Error('broken');
        },
      });
      const adapter = registry.getAdapter('test:throws');
      if (!adapter) throw new Error('Missing adapter');
      expect(adapter.validateEnvelope(makeMarkerEnvelope({ extensionType: 'test:throws' }))).toBe(
        false,
      );
    });

    it('returns false when complete validation throws', () => {
      const registry = new ElementRegistry();
      registry.register({
        ...markerDefinition,
        type: 'test:validator-throws',
        legacyTypes: [],
        validateElement: () => {
          throw new Error('broken');
        },
      });
      const adapter = registry.getAdapter('test:validator-throws');
      if (!adapter) throw new Error('Missing adapter');
      const envelope = makeMarkerEnvelope({ extensionType: 'test:validator-throws' });

      expect(adapter.validateElement).toBeDefined();
      expect(adapter.validateElement?.(envelope)).toBe(false);
      expect(adapter.validateEnvelope(envelope)).toBe(false);
    });

    it('validateEnvelope checks extensionType and data', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      const adapter = registry.getAdapter('test:marker')!;

      expect(adapter.validateEnvelope(makeMarkerEnvelope())).toBe(true);
      expect(adapter.validateEnvelope(makeMarkerEnvelope({ extensionType: 'other:type' }))).toBe(
        false,
      );
      expect(adapter.validateEnvelope(makeMarkerEnvelope({ data: { invalid: true } }))).toBe(false);
    });

    it('decodeLegacy converts raw fields to envelope', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      const adapter = registry.getAdapter('test:marker')!;

      const envelope = adapter.decodeLegacy({
        id: 'm-1',
        position: { x: 5, y: 10 },
        index: 'a2',
        version: 1,
        locked: false,
        layerId: 'default',
        label: 'test',
        color: '#00ff00',
      });

      expect(envelope.type).toBe('extension');
      expect(envelope.extensionType).toBe('test:marker');
      expect(envelope.data['label']).toBe('test');
      expect(envelope.data['color']).toBe('#00ff00');
    });

    it('decodeLegacy stamps the definition dataVersion', () => {
      const registry = new ElementRegistry();
      registry.register({ ...markerDefinition, dataVersion: 2, migrate: (data) => data });
      const adapter = registry.getAdapter('test:marker')!;

      const envelope = adapter.decodeLegacy({ id: 'm-1', label: 'test', color: '#00ff00' });

      expect(envelope.dataVersion).toBe(2);
    });

    it('bounds delegates through unwrap', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      const adapter = registry.getAdapter('test:marker')!;

      const envelope = makeMarkerEnvelope({ position: { x: 100, y: 200 } });
      const b = adapter.bounds(envelope);

      expect(b).toEqual({ x: 100, y: 200, w: 10, h: 10 });
    });

    it('delegates interaction hooks and preserves unknown envelope data', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      const adapter = registry.getAdapter('test:marker')!;
      const envelope = makeMarkerEnvelope({
        data: { label: 'hello', color: '#ff0000', futureField: 'preserved' },
      });

      expect(
        adapter.hitTestHandle?.(
          envelope,
          { x: 10, y: 0 },
          {
            zoom: 1,
            shiftKey: false,
            selectedCount: 1,
            snap: { enabled: false },
          },
        ),
      ).toEqual({ id: 'move', cursor: 'move' });
      const updated = adapter.updateHandle?.(
        envelope,
        'move',
        { x: 20, y: 30 },
        {
          zoom: 1,
          shiftKey: false,
          selectedCount: 1,
          snap: { enabled: false },
        },
      );
      expect(updated?.position).toEqual({ x: 20, y: 30 });
      expect(updated?.data['futureField']).toBe('preserved');

      const rotated = adapter.rotate?.(envelope, { x: 0, y: 0 }, 2);
      expect(rotated?.position.x).toBe(2);
      expect(rotated?.data['futureField']).toBe('preserved');
    });

    it('rewrap keeps optional base fields a hand-copying wrap drops', () => {
      const registry = new ElementRegistry();
      registry.register({
        ...markerDefinition,
        unwrap: (env) => ({
          ...pickBaseFields(env),
          type: 'marker' as const,
          label: env.data['label'] as string,
          color: env.data['color'] as string,
        }),
      });
      const adapter = registry.getAdapter('test:marker')!;
      const envelope = makeMarkerEnvelope({
        index: 'a3',
        version: 4,
        editor: 'peer',
        groupId: 'g1',
        parentId: 'p1',
        rotation: 0.5,
      });

      const rotated = adapter.rotate?.(envelope, { x: 0, y: 0 }, 2);

      expect(rotated).toMatchObject({
        type: 'extension',
        index: 'a3',
        version: 4,
        editor: 'peer',
        groupId: 'g1',
        parentId: 'p1',
        rotation: 0.5,
        position: { x: 2, y: 0 },
      });
    });
  });

  describe('ElementTypeKey', () => {
    it('matches returns true for valid envelope', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      expect(key.matches(makeMarkerEnvelope())).toBe(true);
    });

    it('matches returns false for wrong extensionType', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      expect(key.matches(makeMarkerEnvelope({ extensionType: 'other:type' }))).toBe(false);
    });

    it('matches returns false for invalid data', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      expect(key.matches(makeMarkerEnvelope({ data: { bad: true } }))).toBe(false);
    });

    it('unwrap returns typed element for valid envelope', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      const marker = key.unwrap(makeMarkerEnvelope());
      expect(marker.type).toBe('marker');
      expect(marker.label).toBe('hello');
      expect(marker.color).toBe('#ff0000');
    });

    it('unwrap throws on extensionType mismatch', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      expect(() => key.unwrap(makeMarkerEnvelope({ extensionType: 'wrong' }))).toThrow(
        /extensionType mismatch/i,
      );
    });

    it('unwrap throws on data validation failure', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      expect(() => key.unwrap(makeMarkerEnvelope({ data: { invalid: true } }))).toThrow(
        /validation failed/i,
      );
    });

    it('wrap converts typed element to envelope', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      const marker: MarkerElement = {
        id: 'm-1',
        type: 'marker',
        position: { x: 5, y: 10 },
        index: 'a1',
        version: 1,
        locked: false,
        layerId: 'default',
        label: 'wrapped',
        color: '#0000ff',
      };

      const envelope = key.wrap(marker);
      expect(envelope.type).toBe('extension');
      expect(envelope.extensionType).toBe('test:marker');
      expect(envelope.data['label']).toBe('wrapped');
      expect(envelope.data['color']).toBe('#0000ff');
    });

    it('validateData checks envelope data contents', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      expect(key.validateData({ label: 'ok', color: '#000' })).toBe(true);
      expect(key.validateData({ bad: true })).toBe(false);
    });
  });

  describe('unregister', () => {
    it('removes the type from all indexes', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);

      registry.unregister('test:marker');

      expect(registry.getAdapter('test:marker')).toBeUndefined();
      expect(registry.getAdapterByLegacyType('marker')).toBeUndefined();
    });

    it('allows re-registration after unregister', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      registry.unregister('test:marker');

      expect(() => registry.register(markerDefinition)).not.toThrow();
    });

    it('is a no-op for unregistered type', () => {
      const registry = new ElementRegistry();
      expect(() => registry.unregister('nonexistent')).not.toThrow();
    });
  });

  describe('getTypes', () => {
    it('returns all registered extension type strings', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);

      expect(registry.getTypes()).toEqual(['core:frame', 'test:marker']);
    });

    it('returns empty array when no types registered', () => {
      const registry = new ElementRegistry();
      expect(registry.getTypes()).toEqual(['core:frame']);
    });
  });

  describe('round-trip', () => {
    it('wrap → unwrap preserves typed data', () => {
      const registry = new ElementRegistry();
      const key = registry.register(markerDefinition);

      const original: MarkerElement = {
        id: 'rt-1',
        type: 'marker',
        position: { x: 42, y: 84 },
        index: 'a5',
        version: 1,
        locked: true,
        layerId: 'bg',
        label: 'round-trip',
        color: '#abcdef',
      };

      const envelope = key.wrap(original);
      const restored = key.unwrap(envelope);

      expect(restored).toEqual(original);
    });

    it('decodeLegacy converts legacy fields to envelope', () => {
      const registry = new ElementRegistry();
      registry.register(markerDefinition);
      const adapter = registry.getAdapter('test:marker')!;

      const legacy = {
        id: 'lr-1',
        type: 'marker',
        position: { x: 1, y: 2 },
        index: 'a0',
        version: 1,
        locked: false,
        layerId: 'default',
        label: 'legacy',
        color: '#123456',
      };

      const envelope = adapter.decodeLegacy(legacy);

      expect(envelope.type).toBe('extension');
      expect(envelope.extensionType).toBe('test:marker');
      expect(envelope.data['label']).toBe('legacy');
      expect(envelope.data['color']).toBe('#123456');
    });
  });

  describe('parent registry', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('has() is true for own and parent types and false otherwise', () => {
      const parent = new ElementRegistry();
      parent.register(markerDefinition);
      const child = new ElementRegistry(parent);
      child.register({ ...markerDefinition, type: 'test:own', legacyTypes: [] });

      expect(child.has('test:marker')).toBe(true);
      expect(child.has('test:own')).toBe(true);
      expect(child.has('test:missing')).toBe(false);
      expect(parent.has('test:own')).toBe(false);
    });

    it('falls back to the parent for getAdapter and getAdapterByLegacyType', () => {
      const parent = new ElementRegistry();
      parent.register(markerDefinition);
      const child = new ElementRegistry(parent);

      expect(child.getAdapter('test:marker')?.type).toBe('test:marker');
      expect(child.getAdapterByLegacyType('marker')?.type).toBe('test:marker');
    });

    it('getTypes() returns own and parent types without duplicates', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const parent = new ElementRegistry();
      parent.register(markerDefinition);
      parent.register({ ...markerDefinition, type: 'test:parent', legacyTypes: [] });
      const child = new ElementRegistry(parent);
      child.register({ ...markerDefinition, type: 'test:own', legacyTypes: [] });
      child.register({ ...markerDefinition, legacyTypes: [] });

      expect(child.getTypes()).toEqual(['core:frame', 'test:own', 'test:marker', 'test:parent']);
    });

    it('unregister on the child never removes a parent type', () => {
      const parent = new ElementRegistry();
      parent.register(markerDefinition);
      const child = new ElementRegistry(parent);

      child.unregister('test:marker');

      expect(parent.has('test:marker')).toBe(true);
      expect(child.getAdapter('test:marker')?.type).toBe('test:marker');
    });

    it('shadows a parent type with the child adapter and warns once', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const parent = new ElementRegistry();
      parent.register(markerDefinition);
      const child = new ElementRegistry(parent);

      child.register({ ...markerDefinition, renderMode: 'hybrid' });

      expect(child.getAdapter('test:marker')?.renderMode).toBe('hybrid');
      expect(parent.getAdapter('test:marker')?.renderMode).toBe('canvas');
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toContain('"test:marker"');
    });

    it('still throws when the child already owns the type', () => {
      const child = new ElementRegistry(new ElementRegistry());
      child.register(markerDefinition);

      expect(() => child.register(markerDefinition)).toThrow(
        'ElementType "test:marker" is already registered',
      );
    });

    it('sees types registered on the parent after the child was created', () => {
      const parent = new ElementRegistry();
      const child = new ElementRegistry(parent);

      parent.register(markerDefinition);

      expect(child.has('test:marker')).toBe(true);
      expect(child.getAdapter('test:marker')?.type).toBe('test:marker');
    });
  });
});
