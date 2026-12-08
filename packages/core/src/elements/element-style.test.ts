// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { styleToPatch, getElementStyle, styleKeysOf } from './element-style';
import type { ElementStyle } from './element-style';
import type { CanvasElement } from './types';
import {
  createStroke,
  createArrow,
  createShape,
  createText,
  createNote,
  createImage,
  createHtmlElement,
} from './element-factory';

const FULL = { color: '#f00', fillColor: '#0f0', strokeWidth: 7, opacity: 0.5, fontSize: 22 };

describe('styleToPatch', () => {
  it('stroke → color/width/opacity', () => {
    expect(styleToPatch(createStroke({ points: [{ x: 0, y: 0, pressure: 1 }] }), FULL)).toEqual({
      color: '#f00',
      width: 7,
      opacity: 0.5,
    });
  });
  it('arrow → color/width', () => {
    expect(styleToPatch(createArrow({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }), FULL)).toEqual({
      color: '#f00',
      width: 7,
    });
  });
  it('shape → strokeColor/fillColor/strokeWidth', () => {
    expect(
      styleToPatch(createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }), FULL),
    ).toEqual({ strokeColor: '#f00', fillColor: '#0f0', strokeWidth: 7 });
  });
  it('text → color/fontSize', () => {
    expect(styleToPatch(createText({ position: { x: 0, y: 0 } }), FULL)).toEqual({
      color: '#f00',
      fontSize: 22,
    });
  });
  it('note → textColor/backgroundColor/fontSize', () => {
    expect(styleToPatch(createNote({ position: { x: 0, y: 0 }, text: 'hi' }), FULL)).toEqual({
      textColor: '#f00',
      backgroundColor: '#0f0',
      fontSize: 22,
    });
  });
  it('omits undefined props', () => {
    expect(
      styleToPatch(createStroke({ points: [{ x: 0, y: 0, pressure: 1 }] }), { color: '#abc' }),
    ).toEqual({ color: '#abc' });
  });
});

describe('getElementStyle', () => {
  it('reads note (textColor→color, backgroundColor→fillColor)', () => {
    const el = createNote({ position: { x: 0, y: 0 }, text: 'hi' });
    const s = getElementStyle(el);
    expect(s.color).toBe(el.textColor);
    expect(s.fillColor).toBe(el.backgroundColor);
  });
  it('round-trips a shape', () => {
    const el = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } });
    expect(styleToPatch(el, getElementStyle(el))).toEqual({
      strokeColor: el.strokeColor,
      fillColor: el.fillColor,
      strokeWidth: el.strokeWidth,
    });
  });
});

describe('styleToPatch — remaining types', () => {
  it('image (no style fields) → empty patch', () => {
    const el = createImage({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, src: 'x' });
    expect(styleToPatch(el, FULL)).toEqual({});
  });
});

describe('getElementStyle — round-trips all styled types', () => {
  it.each([
    [
      'stroke',
      () => createStroke({ points: [{ x: 0, y: 0, pressure: 1 }], color: '#123', width: 4 }),
    ],
    [
      'arrow',
      () => createArrow({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, color: '#222', width: 5 }),
    ],
    ['text', () => createText({ position: { x: 0, y: 0 }, color: '#333', fontSize: 15 })],
  ])('re-applying %s style is a no-op patch', (_label, make) => {
    const el = make();
    const patch = styleToPatch(el, getElementStyle(el));
    expect({ ...el, ...patch }).toEqual(el);
  });

  it('image yields an empty style', () => {
    const el = createImage({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, src: 'x' });
    expect(getElementStyle(el)).toEqual({});
  });
});

describe('styleKeysOf', () => {
  const VALUES: Required<ElementStyle> = {
    color: '#f00',
    fillColor: '#0f0',
    strokeWidth: 7,
    opacity: 0.5,
    fontSize: 22,
    strokeStyle: 'dashed',
  };
  const ALL_KEYS = [
    'color',
    'fillColor',
    'strokeWidth',
    'opacity',
    'fontSize',
    'strokeStyle',
  ] as const;
  const extension: CanvasElement = {
    id: 'x',
    type: 'extension',
    extensionType: 'test:box',
    position: { x: 0, y: 0 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
  };

  it.each<[string, CanvasElement, (keyof ElementStyle)[]]>([
    [
      'stroke',
      createStroke({ points: [{ x: 0, y: 0, pressure: 1 }] }),
      ['color', 'strokeWidth', 'opacity'],
    ],
    [
      'arrow',
      createArrow({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }),
      ['color', 'strokeWidth', 'strokeStyle'],
    ],
    [
      'shape',
      createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
      ['color', 'fillColor', 'strokeWidth'],
    ],
    ['text', createText({ position: { x: 0, y: 0 } }), ['color', 'fontSize']],
    [
      'note',
      createNote({ position: { x: 0, y: 0 }, text: 'hi' }),
      ['color', 'fillColor', 'fontSize'],
    ],
    ['image', createImage({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 }, src: 'x' }), []],
    ['html', createHtmlElement({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }), []],
    ['extension', extension, []],
  ])('%s lists exactly the keys styleToPatch applies', (_type, element, keys) => {
    expect(styleKeysOf(element)).toEqual(keys);
    for (const key of ALL_KEYS) {
      const patch = styleToPatch(element, { [key]: VALUES[key] });
      if (keys.includes(key)) expect(patch).not.toEqual({});
      else expect(patch).toEqual({});
    }
  });
});
