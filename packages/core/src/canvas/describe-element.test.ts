import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBoundText } from '../elements/bound-text';
import {
  createArrow,
  createHtmlElement,
  createImage,
  createNote,
  createShape,
  createStroke,
  createText,
} from '../elements/element-factory';
import { ElementRegistry } from '../elements/element-registry';
import { ElementStore } from '../elements/element-store';
import { getDefaultElementRegistry } from '../elements/default-registry';
import { createFrame } from '../elements/frame-element';
import type {
  ArrowElement,
  CanvasElement,
  ElementTypeDefinition,
  ExtensionElementEnvelope,
} from '../elements/types';
import { DEFAULT_A11Y_STRINGS } from './a11y-strings';
import type { A11yStrings } from './a11y-strings';
import { resolveBoardStrings } from './board-strings';
import { describeElement, describeSelection, excerpt } from './describe-element';
import type { DescribeContext } from './describe-element';

const origin = { x: 0, y: 0 };
const size = { w: 100, h: 50 };

function setup(
  options: {
    hidden?: readonly string[];
    strings?: A11yStrings;
    registry?: ElementRegistry;
  } = {},
) {
  const store = new ElementStore(options.registry);
  const ctx: DescribeContext = {
    store,
    registry: store.elementRegistry,
    isLayerVisible: (layerId) => !options.hidden?.includes(layerId),
    strings: options.strings ?? DEFAULT_A11Y_STRINGS,
  };
  const add = <T extends CanvasElement>(element: T): T => {
    store.add(element);
    return element;
  };
  return { store, ctx, add };
}

function arrowScene(hidden: readonly string[] = []) {
  const { ctx, add } = setup({ hidden });
  const note = add(createNote({ position: origin, text: 'A', layerId: 'notes' }));
  const rectangle = add(
    createShape({ shape: 'rectangle', position: { x: 300, y: 0 }, size, layerId: 'shapes' }),
  );
  add(createBoundText(rectangle, { text: 'B' }));
  const arrow = add(
    createArrow({
      from: origin,
      to: { x: 300, y: 0 },
      fromBinding: { elementId: note.id },
      toBinding: { elementId: rectangle.id },
    }),
  );
  return { ctx, add, arrow };
}

function token(data: Record<string, unknown> = {}): ExtensionElementEnvelope {
  return {
    id: 'token-1',
    type: 'extension',
    extensionType: 'test:token',
    position: origin,
    index: 'a0',
    version: 1,
    locked: false,
    layerId: 'default',
    data,
  };
}

function tokenRegistry(
  extra: Partial<ElementTypeDefinition<ExtensionElementEnvelope>>,
): ElementRegistry {
  const registry = new ElementRegistry(getDefaultElementRegistry());
  registry.register({
    type: 'test:token',
    legacyTypes: [],
    decodeLegacy: () => token(),
    validateData: () => true,
    unwrap: (el) => el,
    wrap: (el) => el,
    bounds: () => null,
    ...extra,
  });
  return registry;
}

describe('excerpt', () => {
  it('collapses whitespace and trims', () => {
    expect(excerpt('  Buy \n milk ')).toBe('Buy milk');
  });

  it('cuts long text at the last space within the limit', () => {
    expect(excerpt(Array(20).fill('word').join(' '))).toBe(`${Array(16).fill('word').join(' ')}…`);
  });

  it('hard cuts text with no space', () => {
    expect(excerpt('x'.repeat(100))).toBe(`${'x'.repeat(80)}…`);
  });

  it('keeps text of exactly the limit', () => {
    expect(excerpt('x'.repeat(80))).toBe('x'.repeat(80));
  });
});

describe('describeElement', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('describes notes and text by their plain text', () => {
    const { ctx } = setup();
    expect(describeElement(createNote({ position: origin, text: 'Buy milk' }), ctx)).toBe(
      'Note: Buy milk',
    );
    expect(describeElement(createNote({ position: origin, text: '' }), ctx)).toBe('Note');
    expect(describeElement(createText({ position: origin, text: 'Hello' }), ctx)).toBe(
      'Text: Hello',
    );
  });

  it('describes shapes with their bound text', () => {
    const { ctx, add } = setup();
    const plain = add(createShape({ shape: 'rectangle', position: origin, size }));
    const labelled = add(createShape({ shape: 'rectangle', position: origin, size }));
    add(createBoundText(labelled, { text: 'Start' }));
    expect(describeElement(plain, ctx)).toBe('Rectangle');
    expect(describeElement(labelled, ctx)).toBe('Rectangle: Start');
    expect(describeElement(createShape({ shape: 'ellipse', position: origin, size }), ctx)).toBe(
      'Ellipse',
    );
    expect(describeElement(createShape({ shape: 'line', position: origin, size }), ctx)).toBe(
      'Line',
    );
    expect(describeElement(createShape({ shape: 'diamond', position: origin, size }), ctx)).toBe(
      'Diamond',
    );
    expect(DEFAULT_A11Y_STRINGS.kinds.diamond).toBe('Diamond');
  });

  it('describes an unbound arrow by its bound text, not its deprecated label', () => {
    const { ctx, add } = setup();
    const arrow = add(createArrow({ from: origin, to: { x: 10, y: 0 }, label: 'old' }));
    add(createBoundText(arrow, { text: 'yes' }));
    expect(describeElement(arrow, ctx)).toBe('Arrow: yes');
  });

  it('describes a bound arrow by its ends', () => {
    const { ctx, arrow } = arrowScene();
    expect(describeElement(arrow, ctx)).toBe('Arrow from Note: A to Rectangle: B');
  });

  it('describes a bound arrow with bound text', () => {
    const { ctx, add, arrow } = arrowScene();
    add(createBoundText(arrow, { text: 'yes' }));
    expect(describeElement(arrow, ctx)).toBe('Arrow: yes, from Note: A to Rectangle: B');
  });

  it('describes an end that is an arrow by its kind only', () => {
    const { ctx, add } = setup();
    const end = add(createArrow({ from: origin, to: { x: 10, y: 0 } }));
    add(createBoundText(end, { text: 'no' }));
    const arrow: ArrowElement = add(
      createArrow({ from: origin, to: { x: 10, y: 0 }, toBinding: { elementId: end.id } }),
    );
    expect(describeElement(arrow, ctx)).toBe('Arrow to Arrow');
  });

  it('leaves out an end on a hidden layer', () => {
    const { ctx, arrow } = arrowScene(['notes']);
    expect(describeElement(arrow, ctx)).toBe('Arrow to Rectangle: B');
    const both = arrowScene(['notes', 'shapes']);
    expect(describeElement(both.arrow, both.ctx)).toBe('Arrow');
  });

  it('describes images by their alt text', () => {
    const { ctx } = setup();
    const image = createImage({ position: origin, size, src: 'barn.png' });
    expect(describeElement({ ...image, alt: 'A red barn' }, ctx)).toBe('Image: A red barn');
    expect(describeElement(image, ctx)).toBe('Image');
    expect(describeElement({ ...image, alt: '' }, ctx)).toBe('Image');
    expect(describeElement({ ...image, alt: '   ' }, ctx)).toBe('Image');
    expect(describeElement({ ...image, alt: ' A red\n barn ' }, ctx)).toBe('Image: A red barn');
  });

  it('describes frames, strokes and html', () => {
    const { ctx } = setup();
    expect(describeElement(createFrame({ position: origin, size, title: 'Plan' }), ctx)).toBe(
      'Frame: Plan',
    );
    expect(describeElement(createStroke({ points: [] }), ctx)).toBe('Drawing');
    expect(describeElement(createHtmlElement({ position: origin, size }), ctx)).toBe(
      'Embedded content',
    );
  });

  it('uses an extension describe verbatim', () => {
    const { ctx } = setup({ registry: tokenRegistry({ describe: () => 'Goblin, 7 hit points' }) });
    expect(describeElement(token(), ctx)).toBe('Goblin, 7 hit points');
  });

  it('falls back to the kind and searchText', () => {
    const searchable = tokenRegistry({ searchText: () => 'Goblin' });
    expect(describeElement(token(), setup({ registry: searchable }).ctx)).toBe('Token: Goblin');
    expect(describeElement(token(), setup({ registry: tokenRegistry({}) }).ctx)).toBe('Token');
    const strings = resolveBoardStrings({ a11y: { kinds: { 'test:token': 'Creature' } } }).a11y;
    expect(describeElement(token(), setup({ registry: searchable, strings }).ctx)).toBe(
      'Creature: Goblin',
    );
  });

  it('reports a throwing describe and falls back to searchText', () => {
    const reportError = vi.fn();
    vi.stubGlobal('reportError', reportError);
    const registry = tokenRegistry({
      describe: () => {
        throw new Error('boom');
      },
      searchText: () => 'Goblin',
    });
    expect(describeElement(token(), setup({ registry }).ctx)).toBe('Token: Goblin');
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe('describeSelection', () => {
  it('describes nothing, one element or a count', () => {
    const { ctx, add } = setup();
    const note = add(createNote({ position: origin, text: 'Buy milk' }));
    const second = add(createNote({ position: origin }));
    const third = add(createNote({ position: origin }));
    expect(describeSelection([], ctx)).toBe('Selection cleared');
    expect(describeSelection([note.id], ctx)).toBe('Note: Buy milk');
    expect(describeSelection([note.id, second.id, third.id], ctx)).toBe('3 elements selected');
    expect(describeSelection(['missing', note.id], ctx)).toBe('Note: Buy milk');
  });
});
