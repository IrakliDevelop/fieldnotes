/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, it, expect, vi } from 'vitest';
import { templateElementTypeDefinition } from './template/template-definition';
import { ElementRegistry, resolveBoardStrings, resolveTheme } from '@fieldnotes/core';
import type { ExtensionElementEnvelope } from '@fieldnotes/core';
import type { TemplateElement } from './elements/types';

function makeTemplate(overrides: Partial<TemplateElement> = {}): TemplateElement {
  return {
    id: 'tmpl-1',
    type: 'template',
    position: { x: 100, y: 200 },
    index: 'a1',
    version: 1,
    locked: false,
    layerId: 'default',
    templateShape: 'circle',
    radius: 30,
    angle: 0,
    fillColor: 'rgba(255, 87, 34, 0.2)',
    strokeColor: '#FF5722',
    strokeWidth: 2,
    opacity: 0.6,
    ...overrides,
  };
}

function makeEnvelope(overrides: Partial<ExtensionElementEnvelope> = {}): ExtensionElementEnvelope {
  return {
    id: 'tmpl-1',
    type: 'extension',
    extensionType: 'vtt:template',
    position: { x: 100, y: 200 },
    index: 'a1',
    version: 1,
    locked: false,
    layerId: 'default',
    data: {
      templateShape: 'circle',
      radius: 30,
      angle: 0,
      fillColor: 'rgba(255, 87, 34, 0.2)',
      strokeColor: '#FF5722',
      strokeWidth: 2,
      opacity: 0.6,
    },
    ...overrides,
  };
}

describe('TemplateElementTypeDefinition', () => {
  it('uses the theme token for selection handle fills', () => {
    const interaction = templateElementTypeDefinition.interaction;
    if (!interaction?.renderSelection) throw new Error('selection renderer is required');
    const fills: string[] = [];
    const ctx = {
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      setLineDash: vi.fn(),
      set fillStyle(value: string) {
        fills.push(value);
      },
    } as unknown as CanvasRenderingContext2D;
    const template = makeTemplate();

    interaction.renderSelection(ctx, template, {
      zoom: 1,
      selectedCount: 1,
      theme: resolveTheme('dark'),
    });
    interaction.renderSelection(ctx, template, {
      zoom: 1,
      selectedCount: 1,
      theme: resolveTheme('light'),
    });

    expect(fills).toEqual(['#1e1f22', '#ffffff']);
  });

  it("render draws the feet label from the context's board strings", () => {
    const fillText = vi.fn();
    const ctx = new Proxy(
      {
        fillText,
        measureText: () => ({ width: 30 }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1 }),
      } as Record<string, unknown>,
      { get: (t, name: string) => t[name] ?? (() => undefined), set: () => true },
    ) as unknown as CanvasRenderingContext2D;

    templateElementTypeDefinition.render?.(
      ctx,
      makeTemplate({ radiusFeet: 15 }),
      [],
      { minX: 0, minY: 0, maxX: 1000, maxY: 1000 },
      {
        theme: resolveTheme('light'),
        strings: resolveBoardStrings({ extra: { 'vtt.distance': '{feet} pi' } }),
      },
    );

    expect(fillText).toHaveBeenCalledWith('15 pi', expect.any(Number), expect.any(Number));
  });

  it('has correct type and legacy types', () => {
    expect(templateElementTypeDefinition.type).toBe('vtt:template');
    expect(templateElementTypeDefinition.legacyTypes).toEqual(['template']);
  });

  describe('wrap / unwrap round-trip', () => {
    it('wrap converts TemplateElement to envelope', () => {
      const tmpl = makeTemplate({ templateShape: 'cone', radius: 50 });
      const envelope = templateElementTypeDefinition.wrap(tmpl);

      expect(envelope.type).toBe('extension');
      expect(envelope.extensionType).toBe('vtt:template');
      expect(envelope.data['templateShape']).toBe('cone');
      expect(envelope.data['radius']).toBe(50);
    });

    it('unwrap converts envelope to TemplateElement', () => {
      const envelope = makeEnvelope({
        data: {
          templateShape: 'rectangle',
          radius: 60,
          angle: 1.5,
          width: 20,
          fillColor: '#ff0000',
          strokeColor: '#000',
          strokeWidth: 1,
          opacity: 0.8,
        },
      });
      const tmpl = templateElementTypeDefinition.unwrap(envelope);

      expect(tmpl.type).toBe('template');
      expect(tmpl.templateShape).toBe('rectangle');
      expect(tmpl.radius).toBe(60);
      expect(tmpl.width).toBe(20);
    });

    it('round-trip preserves all fields including optionals', () => {
      const original = makeTemplate({
        templateShape: 'rectangle',
        radius: 45,
        angle: 0.5,
        width: 15,
        fillColor: '#aabbcc',
        strokeColor: '#112233',
        strokeWidth: 3,
        opacity: 0.9,
        feetPerCell: 5,
        radiusFeet: 30,
        renderStyle: 'geometric',
      });

      const envelope = templateElementTypeDefinition.wrap(original);
      const restored = templateElementTypeDefinition.unwrap(envelope);

      expect(restored).toEqual(original);
    });

    it('wrap(unwrap(envelope)) preserves index, version and editor', () => {
      const envelope = makeEnvelope({ index: 'a5', version: 7, editor: 'peer-2' });
      const rewrapped = templateElementTypeDefinition.wrap(
        templateElementTypeDefinition.unwrap(envelope),
      );

      expect(rewrapped).toMatchObject({ index: 'a5', version: 7, editor: 'peer-2' });
    });

    it('round-trip preserves absence of optional fields', () => {
      const original = makeTemplate();
      const envelope = templateElementTypeDefinition.wrap(original);
      const restored = templateElementTypeDefinition.unwrap(envelope);

      expect(restored.width).toBeUndefined();
      expect(restored.feetPerCell).toBeUndefined();
      expect(restored.radiusFeet).toBeUndefined();
      expect(restored.renderStyle).toBeUndefined();
    });
  });

  describe('legacy codec', () => {
    it('decodeLegacy converts raw wire fields to typed element', () => {
      const raw = {
        id: 't-1',
        position: { x: 5, y: 10 },
        index: 'a0',
        version: 1,
        locked: false,
        layerId: 'tokens',
        templateShape: 'cone',
        radius: 40,
        angle: 1.0,
        fillColor: '#ff0000',
        strokeColor: '#000',
        strokeWidth: 1,
        opacity: 0.5,
      };

      const tmpl = templateElementTypeDefinition.decodeLegacy(raw);

      expect(tmpl.type).toBe('template');
      expect(tmpl.templateShape).toBe('cone');
      expect(tmpl.radius).toBe(40);
    });

    it('decodeLegacy restores all expected fields', () => {
      const raw = {
        id: 't-2',
        position: { x: 10, y: 20 },
        index: 'a3',
        version: 2,
        locked: true,
        layerId: 'default',
        templateShape: 'line',
        radius: 35,
        angle: 2.0,
        fillColor: '#abcdef',
        strokeColor: '#123456',
        strokeWidth: 4,
        opacity: 0.3,
      };

      const tmpl = templateElementTypeDefinition.decodeLegacy(raw);

      expect(tmpl.type).toBe('template');
      expect(tmpl.templateShape).toBe('line');
      expect(tmpl.radius).toBe(35);
      expect(tmpl.angle).toBe(2.0);
      expect(tmpl.fillColor).toBe('#abcdef');
      expect(tmpl.strokeColor).toBe('#123456');
      expect(tmpl.strokeWidth).toBe(4);
      expect(tmpl.opacity).toBe(0.3);
      expect(tmpl.position).toEqual({ x: 10, y: 20 });
      expect(tmpl.index).toBe('a3');
      expect(tmpl.version).toBe(2);
      expect(tmpl.locked).toBe(true);
    });
  });

  describe('validateData', () => {
    it('accepts valid circle template data', () => {
      expect(
        templateElementTypeDefinition.validateData({
          templateShape: 'circle',
          radius: 30,
          angle: 0,
          fillColor: '#fff',
          strokeColor: '#000',
          strokeWidth: 1,
          opacity: 1,
        }),
      ).toBe(true);
    });

    it('accepts all valid template shapes', () => {
      for (const shape of ['circle', 'cone', 'line', 'square', 'rectangle']) {
        expect(
          templateElementTypeDefinition.validateData({
            templateShape: shape,
            radius: 10,
            angle: 0,
            fillColor: '#fff',
            strokeColor: '#000',
            strokeWidth: 1,
            opacity: 1,
          }),
        ).toBe(true);
      }
    });

    it('rejects invalid templateShape', () => {
      expect(
        templateElementTypeDefinition.validateData({
          templateShape: 'triangle',
          radius: 30,
          angle: 0,
          fillColor: '#fff',
          strokeColor: '#000',
          strokeWidth: 1,
          opacity: 1,
        }),
      ).toBe(false);
    });

    it('rejects non-number radius', () => {
      expect(
        templateElementTypeDefinition.validateData({
          templateShape: 'circle',
          radius: 'big',
          angle: 0,
          fillColor: '#fff',
          strokeColor: '#000',
          strokeWidth: 1,
          opacity: 1,
        }),
      ).toBe(false);
    });

    it('accepts optional renderStyle values', () => {
      for (const style of ['cells', 'geometric', undefined]) {
        expect(
          templateElementTypeDefinition.validateData({
            templateShape: 'circle',
            radius: 10,
            angle: 0,
            fillColor: '#fff',
            strokeColor: '#000',
            strokeWidth: 1,
            opacity: 1,
            renderStyle: style,
          }),
        ).toBe(true);
      }
    });

    it('rejects invalid renderStyle', () => {
      expect(
        templateElementTypeDefinition.validateData({
          templateShape: 'circle',
          radius: 10,
          angle: 0,
          fillColor: '#fff',
          strokeColor: '#000',
          strokeWidth: 1,
          opacity: 1,
          renderStyle: 'invalid',
        }),
      ).toBe(false);
    });
  });

  describe('bounds', () => {
    it('returns finite bounds for circle template', () => {
      const tmpl = makeTemplate({
        templateShape: 'circle',
        radius: 30,
        position: { x: 100, y: 200 },
      });
      const b = templateElementTypeDefinition.bounds(tmpl);

      expect(b).toEqual({ x: 70, y: 170, w: 60, h: 60 });
    });

    it('returns finite bounds for square template', () => {
      const tmpl = makeTemplate({ templateShape: 'square', radius: 40, position: { x: 0, y: 0 } });
      const b = templateElementTypeDefinition.bounds(tmpl);

      expect(b).toEqual({ x: -20, y: -20, w: 40, h: 40 });
    });

    it('returns non-null bounds for all shapes', () => {
      for (const shape of ['circle', 'cone', 'line', 'square', 'rectangle'] as const) {
        const tmpl = makeTemplate({ templateShape: shape });
        expect(templateElementTypeDefinition.bounds(tmpl)).not.toBeNull();
      }
    });
  });

  describe('interaction adapter', () => {
    const context = {
      zoom: 1,
      shiftKey: false,
      selectedCount: 1,
      snap: { enabled: false },
    } as const;

    it('owns radius, rectangle, and aim handle hit testing', () => {
      const interaction = templateElementTypeDefinition.interaction;
      if (!interaction?.hitTestHandle) throw new Error('interaction adapter is required');

      expect(interaction.hitTestHandle(makeTemplate(), { x: 130, y: 230 }, context)?.id).toBe(
        'radius',
      );
      const rectangle = makeTemplate({ templateShape: 'rectangle', width: 20 });
      expect(interaction.hitTestHandle(rectangle, { x: 130, y: 200 }, context)?.id).toBe('length');
      expect(interaction.hitTestHandle(rectangle, { x: 115, y: 210 }, context)?.id).toBe('width');
      expect(interaction.hitTestHandle(rectangle, { x: 154, y: 200 }, context)?.id).toBe('aim');
    });

    it('exposes only the radius handle in a multi-selection', () => {
      const interaction = templateElementTypeDefinition.interaction;
      if (!interaction?.hitTestHandle) throw new Error('interaction adapter is required');
      const multi = { ...context, selectedCount: 2 };

      // Undrawn handles must not capture the pointer.
      const rectangle = makeTemplate({ templateShape: 'rectangle', width: 20 });
      expect(interaction.hitTestHandle(rectangle, { x: 130, y: 200 }, multi)).toBeNull();
      expect(interaction.hitTestHandle(rectangle, { x: 115, y: 210 }, multi)).toBeNull();
      expect(interaction.hitTestHandle(rectangle, { x: 154, y: 200 }, multi)).toBeNull();
      expect(interaction.hitTestHandle(makeTemplate(), { x: 154, y: 200 }, multi)).toBeNull();
      // The radius handle is always drawn, so it stays hit-testable.
      expect(interaction.hitTestHandle(makeTemplate(), { x: 130, y: 230 }, multi)?.id).toBe(
        'radius',
      );
    });

    it('recomputes feet from the grid metric even when snapping is off', () => {
      const interaction = templateElementTypeDefinition.interaction;
      if (!interaction?.updateHandle) throw new Error('interaction adapter is required');
      const updated = interaction.updateHandle(
        makeTemplate({ position: { x: 0, y: 0 }, radius: 50, feetPerCell: 5, radiusFeet: 12.5 }),
        'radius',
        { x: 100, y: 0 },
        { ...context, snap: { enabled: false, size: 20, mode: 'square' } },
      );

      expect(updated.radius).toBe(100); // unsnapped
      expect(updated.radiusFeet).toBe(25);
    });

    it('snaps radius and keeps feet metadata in VTT-owned data', () => {
      const interaction = templateElementTypeDefinition.interaction;
      if (!interaction?.updateHandle) throw new Error('interaction adapter is required');
      const updated = interaction.updateHandle(
        makeTemplate({ position: { x: 0, y: 0 }, radius: 30, feetPerCell: 5 }),
        'radius',
        { x: 33, y: 0 },
        { ...context, snap: { enabled: true, size: 20, mode: 'square' } },
      );

      expect(updated.radius).toBe(40);
      expect(updated.radiusFeet).toBe(10);
    });

    it('snaps aim angles and rotates around an arbitrary pivot', () => {
      const interaction = templateElementTypeDefinition.interaction;
      if (!interaction?.updateHandle || !interaction.rotate) {
        throw new Error('interaction adapter is required');
      }
      const aimed = interaction.updateHandle(
        makeTemplate({ position: { x: 0, y: 0 }, angle: 0 }),
        'aim',
        { x: 50, y: 50 },
        { ...context, shiftKey: true, snap: { enabled: false, mode: 'hex' } },
      );
      expect(aimed.angle).toBeCloseTo(Math.PI / 3);

      const rotated = interaction.rotate(
        makeTemplate({ position: { x: 10, y: 0 }, angle: 0 }),
        { x: 0, y: 0 },
        Math.PI / 2,
      );
      expect(rotated.position.x).toBeCloseTo(0);
      expect(rotated.position.y).toBeCloseTo(10);
      expect(rotated.angle).toBeCloseTo(Math.PI / 2);
    });
  });

  describe('renderMode', () => {
    it('is canvas', () => {
      expect(templateElementTypeDefinition.renderMode).toBe('canvas');
    });
  });

  describe('registry integration', () => {
    it('registers and retrieves by extension type', () => {
      const registry = new ElementRegistry();
      registry.register(templateElementTypeDefinition);

      const adapter = registry.getAdapter('vtt:template');
      expect(adapter).toBeDefined();
      expect(adapter!.legacyTypes).toEqual(['template']);
    });

    it('retrieves by legacy type', () => {
      const registry = new ElementRegistry();
      registry.register(templateElementTypeDefinition);

      const adapter = registry.getAdapterByLegacyType('template');
      expect(adapter).toBeDefined();
      expect(adapter!.type).toBe('vtt:template');
    });

    it('adapter validates envelopes', () => {
      const registry = new ElementRegistry();
      registry.register(templateElementTypeDefinition);
      const adapter = registry.getAdapter('vtt:template')!;

      expect(adapter.validateEnvelope(makeEnvelope())).toBe(true);
      expect(adapter.validateEnvelope(makeEnvelope({ extensionType: 'wrong' }))).toBe(false);
    });

    it('adapter bounds delegates through unwrap', () => {
      const registry = new ElementRegistry();
      registry.register(templateElementTypeDefinition);
      const adapter = registry.getAdapter('vtt:template')!;

      const envelope = makeEnvelope({
        position: { x: 50, y: 50 },
        data: {
          templateShape: 'circle',
          radius: 20,
          angle: 0,
          fillColor: '#fff',
          strokeColor: '#000',
          strokeWidth: 1,
          opacity: 1,
        },
      });

      const b = adapter.bounds(envelope);
      expect(b).toEqual({ x: 30, y: 30, w: 40, h: 40 });
    });
  });
});
