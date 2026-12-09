import { describe, expect, it, vi } from 'vitest';
import { flipElementPatch } from './selection-flip';
import {
  createArrow,
  createImage,
  createNote,
  createShape,
  createStroke,
  createText,
} from '../elements/element-factory';
import { getElementBounds } from '../elements/element-bounds';
import { getArrowControlPoint } from '../elements/arrow-geometry';
import { ElementRegistry } from '../elements/element-registry';
import type { CanvasElement, ExtensionElementEnvelope, FlipAxis } from '../elements/types';

function patchOf(el: CanvasElement, axis: FlipAxis, line = 50, registry?: ElementRegistry) {
  const bounds = getElementBounds(el, registry);
  if (!bounds) throw new Error('element has no bounds');
  return flipElementPatch(el, bounds, axis, line, registry);
}

function envelope(extensionType: string): ExtensionElementEnvelope {
  return {
    id: 'ext',
    type: 'extension',
    extensionType,
    position: { x: 0, y: 0 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
  };
}

function registryWith(
  type: string,
  flip?: (el: ExtensionElementEnvelope, axis: FlipAxis) => ExtensionElementEnvelope,
) {
  const registry = new ElementRegistry();
  registry.register<ExtensionElementEnvelope>({
    type,
    legacyTypes: [],
    decodeLegacy: () => envelope(type),
    validateData: () => true,
    unwrap: (element) => element,
    wrap: (element) => element,
    bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 10, h: 10 }),
    ...(flip ? { interaction: { flip } } : {}),
    renderMode: 'canvas',
  });
  return registry;
}

describe('flipElementPatch', () => {
  it('mirrors a rotated rectangle horizontally and negates its rotation', () => {
    const rect = createShape({ position: { x: 0, y: 0 }, size: { w: 40, h: 20 } });
    const patch = patchOf({ ...rect, rotation: 0.3 }, 'horizontal');
    expect(patch.position).toEqual({ x: 60, y: 0 });
    expect(patch.rotation).toBeCloseTo(-0.3);
  });

  it('mirrors a rectangle vertically about y = 50', () => {
    const rect = createShape({ position: { x: 0, y: 0 }, size: { w: 40, h: 20 } });
    expect(patchOf(rect, 'vertical').position).toEqual({ x: 0, y: 80 });
  });

  it('mirrors stroke points into a new array without mutating the input', () => {
    const points = [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 10, y: 0, pressure: 0.5 },
      { x: 10, y: 20, pressure: 0.5 },
    ];
    const stroke = createStroke({ position: { x: 10, y: 10 }, points });
    const patch = patchOf(stroke, 'horizontal', 15);
    expect(patch).toMatchObject({
      position: { x: 10, y: 10 },
      points: [
        { x: 10, y: 0, pressure: 0.5 },
        { x: 0, y: 0, pressure: 0.5 },
        { x: 0, y: 20, pressure: 0.5 },
      ],
    });
    expect(points).toEqual([
      { x: 0, y: 0, pressure: 0.5 },
      { x: 10, y: 0, pressure: 0.5 },
      { x: 10, y: 20, pressure: 0.5 },
    ]);
  });

  it('swaps arrow ends across the line and negates the bend so the curve mirrors', () => {
    const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, bend: 20 });
    const patch = patchOf(arrow, 'horizontal');
    expect(patch).toMatchObject({ from: { x: 100, y: 0 }, to: { x: 0, y: 0 }, bend: -20 });
    const flipped = { ...arrow, ...patch };
    if (flipped.type !== 'arrow') throw new Error('not an arrow');
    expect(getArrowControlPoint(flipped.from, flipped.to, flipped.bend)).toEqual({ x: 50, y: 20 });
  });

  it('mirrors only the fixed elbow segments on the flipped axis', () => {
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 100, y: 40 },
      routing: 'elbow',
      fixedSegments: [
        { axis: 'x', value: 30 },
        { axis: 'y', value: 7 },
      ],
    });
    expect(patchOf(arrow, 'horizontal')).toMatchObject({
      fixedSegments: [
        { axis: 'x', value: 70 },
        { axis: 'y', value: 7 },
      ],
    });
  });

  it('toggles a line shape flip', () => {
    const line = createShape({ shape: 'line', position: { x: 0, y: 0 }, size: { w: 40, h: 20 } });
    expect(patchOf(line, 'horizontal')).toMatchObject({ flip: true });
  });

  it('sets image flipX for horizontal and flipY for vertical', () => {
    const image = createImage({ position: { x: 0, y: 0 }, size: { w: 40, h: 20 }, src: 'a.png' });
    expect(patchOf(image, 'horizontal')).toMatchObject({ flipX: true });
    expect(patchOf(image, 'vertical')).toMatchObject({ flipY: true });
  });

  it.each([
    ['note', createNote({ position: { x: 0, y: 0 } })],
    ['text', createText({ position: { x: 0, y: 0 }, text: 'hi' })],
  ])('changes only position and rotation of a %s', (_name, el) => {
    expect(Object.keys(patchOf({ ...el, rotation: 0.2 }, 'horizontal')).sort()).toEqual([
      'position',
      'rotation',
    ]);
  });

  it('hands the position-patched extension to its flip adapter', () => {
    const flip = vi.fn((el: ExtensionElementEnvelope) => el);
    const registry = registryWith('test:flippable', flip);
    patchOf(envelope('test:flippable'), 'horizontal', 50, registry);
    expect(flip).toHaveBeenCalledTimes(1);
    expect(flip.mock.calls[0]).toEqual([
      expect.objectContaining({ position: { x: 90, y: 0 } }),
      'horizontal',
    ]);
  });

  it('moves an extension without a flip adapter by position only', () => {
    const registry = registryWith('test:plain');
    expect(patchOf(envelope('test:plain'), 'horizontal', 50, registry)).toEqual({
      position: { x: 90, y: 0 },
    });
  });
});
