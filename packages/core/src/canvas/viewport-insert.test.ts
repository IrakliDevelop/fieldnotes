/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Viewport } from './viewport';
import type { ViewportOptions } from './viewport-options';
import type { ImageErrorInfo } from './content-inserter';
import { SelectTool } from '../tools/select-tool';
import { PencilTool } from '../tools/pencil-tool';
import {
  createArrow,
  createImage,
  createNote,
  createShape,
  createText,
} from '../elements/element-factory';
import { createFrame, isFrameElement } from '../elements/frame-element';
import { createBoundText } from '../elements/bound-text';
import { elementLink } from '../elements/link';
import { createTestBoxRegistry } from '../test-helpers/test-box-type';
import type { CanvasElement, ExtensionElementEnvelope } from '../elements/types';
import type { ElementSkeleton } from '../elements/skeleton';
import { getElementsBoundingBox } from '../elements/bounds';

const raw = (value: unknown) => value as never;

let container: HTMLDivElement;
const viewports: Viewport[] = [];

function setup(options: ViewportOptions = {}, tools = { select: true }): Viewport {
  const viewport = new Viewport(container, options);
  viewports.push(viewport);
  if (tools.select) viewport.toolManager.register(new SelectTool());
  viewport.toolManager.register(new PencilTool());
  viewport.setTool(tools.select ? 'select' : 'pencil');
  return viewport;
}

function rect(x: number, y: number, w = 100, h = 100) {
  return createShape({ position: { x, y }, size: { w, h } });
}

function byId(viewport: Viewport, id: string | undefined): CanvasElement {
  const el = id === undefined ? undefined : viewport.store.getById(id);
  if (!el) throw new Error(`missing ${String(id)}`);
  return el;
}

function startPencilGesture(viewport: Viewport): void {
  viewport.setTool('pencil');
  const wrapper = container.firstElementChild;
  if (!(wrapper instanceof HTMLDivElement)) throw new Error('viewport wrapper not found');
  wrapper.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      pointerId: 1,
      button: 0,
      pointerType: 'mouse',
      clientX: 20,
      clientY: 20,
    }),
  );
}

/** Board state a refused or no-op insert must leave alone. */
function snapshot(viewport: Viewport) {
  return {
    count: viewport.store.count,
    state: viewport.exportState(),
    undo: viewport.history.undoCount,
    selection: viewport.getSelectedIds(),
  };
}

/** A viewport with one selected rectangle, so selection changes are observable. */
function seeded(options: ViewportOptions = {}): Viewport {
  const viewport = setup(options);
  const existing = rect(0, 0);
  viewport.store.add(existing);
  viewport.setSelection([existing.id]);
  return viewport;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function stubFetch(): void {
  vi.stubGlobal('fetch', () =>
    Promise.resolve({ blob: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })) }),
  );
}

const dataImage = (x = 0, y = 0) =>
  createImage({
    position: { x, y },
    size: { w: 10, h: 10 },
    src: 'data:image/png;base64,eA==',
  });

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  container.remove();
  vi.unstubAllGlobals();
});

describe('viewport.insertElements', () => {
  it('gives every element a new id and keeps positions without at', async () => {
    const viewport = setup();
    const a = rect(0, 0);
    const b = rect(200, 50);

    const ids = await viewport.insertElements([a, b]);

    expect(ids).toHaveLength(2);
    expect(ids).not.toContain(a.id);
    expect(ids).not.toContain(b.id);
    expect(ids.map((id) => byId(viewport, id).position)).toEqual([
      { x: 0, y: 0 },
      { x: 200, y: 50 },
    ]);
  });

  it('remaps parent, bound text, arrow bindings, groups and element links inside the set', async () => {
    const viewport = setup();
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 300, h: 300 } });
    const child = { ...rect(20, 40, 50, 50), parentId: frame.id };
    const shape = rect(400, 0);
    const text = createBoundText(shape, { text: 'hi' });
    const target = rect(700, 0);
    const arrow = {
      ...createArrow({ from: { x: 450, y: 50 }, to: { x: 750, y: 50 } }),
      fromBinding: { elementId: shape.id },
      toBinding: { elementId: target.id },
    };
    const g1 = { ...rect(0, 500), groupId: 'g' };
    const g2 = { ...rect(200, 500), groupId: 'g' };
    const note = {
      ...createNote({ position: { x: 900, y: 0 } }),
      link: elementLink(shape.id),
    };

    await viewport.insertElements([frame, child, shape, text, target, arrow, g1, g2, note]);

    const all = viewport.store.getAll();
    const find = (pred: (el: CanvasElement) => boolean) => {
      const el = all.find(pred);
      if (!el) throw new Error('not found');
      return el;
    };
    const newFrame = find((el) => el.type === 'extension');
    const newChild = find((el) => el.type === 'shape' && el.position.y === 40);
    const newShape = find((el) => el.type === 'shape' && el.position.x === 400);
    const newTarget = find((el) => el.type === 'shape' && el.position.x === 700);
    const newText = find((el) => el.type === 'text');
    const newArrow = find((el) => el.type === 'arrow');
    const newNote = find((el) => el.type === 'note');
    const grouped = all.filter((el) => el.position.y === 500);

    expect(newChild.parentId).toBe(newFrame.id);
    expect(newText.type === 'text' && newText.containerId).toBe(newShape.id);
    expect(newText.parentId).toBe(newShape.id);
    expect(newArrow.type === 'arrow' && newArrow.fromBinding).toEqual({ elementId: newShape.id });
    expect(newArrow.type === 'arrow' && newArrow.toBinding).toEqual({ elementId: newTarget.id });
    expect(newNote.link).toBe(elementLink(newShape.id));
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.groupId).toBe(grouped[1]?.groupId);
    expect(grouped[0]?.groupId).not.toBe('g');
    expect(grouped[0]?.groupId).toEqual(expect.any(String));
  });

  it('drops references and element links that leave the set', async () => {
    const viewport = setup();
    const child = { ...rect(0, 0), parentId: 'gone-frame' };
    const text = { ...createText({ position: { x: 200, y: 0 }, text: 'hi' }) };
    text.containerId = 'gone-shape';
    const arrow = {
      ...createArrow({ from: { x: 0, y: 300 }, to: { x: 100, y: 300 } }),
      toBinding: { elementId: 'gone-target' },
    };
    const note = { ...createNote({ position: { x: 400, y: 0 } }), link: elementLink('gone') };

    await viewport.insertElements([child, text, arrow, note]);

    const all = viewport.store.getAll();
    expect(all).toHaveLength(4);
    for (const el of all) {
      expect('parentId' in el).toBe(false);
      expect('containerId' in el).toBe(false);
      expect('toBinding' in el).toBe(false);
      expect('link' in el).toBe(false);
    }
  });

  it('strips editor, ownerId and audience', async () => {
    const viewport = setup();
    const input = raw({ ...rect(0, 0), editor: 'peer', ownerId: 'u1', audience: ['u2'] });

    const [id] = await viewport.insertElements([input]);

    const stored = byId(viewport, id);
    expect('editor' in stored).toBe(false);
    expect('ownerId' in stored).toBe(false);
    expect('audience' in stored).toBe(false);
  });

  it('centres the set on at', async () => {
    const viewport = setup();

    const ids = await viewport.insertElements([rect(0, 0), rect(200, 0)], {
      at: { x: 1000, y: 1000 },
    });

    expect(ids.map((id) => byId(viewport, id).position)).toEqual([
      { x: 850, y: 950 },
      { x: 1050, y: 950 },
    ]);
  });

  it('rejects a non-finite result of at', async () => {
    const viewport = seeded();
    const before = snapshot(viewport);

    await expect(
      viewport.insertElements([rect(1e308, 0, 1e308, 10)], { at: { x: 0, y: 0 } }),
    ).rejects.toThrow();

    expect(snapshot(viewport)).toEqual(before);
  });

  it('selects the roots by default and nothing with select: false', async () => {
    const viewport = setup();
    const shape = rect(0, 0);
    const text = createBoundText(shape, { text: 'x' });

    const ids = await viewport.insertElements([shape, text]);
    expect(ids).toHaveLength(1);
    expect(byId(viewport, ids[0]).type).toBe('shape');
    expect(viewport.getSelectedIds()).toEqual(ids);

    await viewport.insertElements([shape, text], { select: false });
    expect(viewport.getSelectedIds()).toEqual(ids);
  });

  it('lands on the active layer, on top', async () => {
    const viewport = setup();
    const layer = viewport.layerManager.createLayer('Top');
    viewport.layerManager.setActiveLayer(layer.id);
    const existing = { ...rect(0, 0), layerId: layer.id };
    viewport.store.add(existing);

    const [id] = await viewport.insertElements([rect(500, 0)]);

    const stored = byId(viewport, id);
    expect(stored.layerId).toBe(layer.id);
    expect(stored.index > byId(viewport, existing.id).index).toBe(true);
  });

  it('is one undo step', async () => {
    const viewport = setup();
    viewport.store.add(rect(0, 0));
    const before = structuredClone(viewport.store.getAll());

    await viewport.insertElements([rect(200, 0), rect(400, 0), rect(600, 0)]);
    viewport.undo();

    expect(viewport.store.getAll()).toEqual(before);
  });

  it('rejects invalid input and leaves the board unchanged', async () => {
    const viewport = seeded();
    const ok = rect(200, 0);
    const bad = { ...rect(400, 0), size: { w: NaN, h: 1 } };
    const before = snapshot(viewport);

    await expect(viewport.insertElements([ok, bad])).rejects.toThrow();

    expect(snapshot(viewport)).toEqual(before);
  });

  it('rejects an extension its adapter refuses', async () => {
    const registry = createTestBoxRegistry();
    const adapter = registry.getAdapter('test:box');
    if (!adapter) throw new Error('missing adapter');
    adapter.validateEnvelope = () => false;
    const viewport = seeded({ elementRegistry: registry });
    const box: ExtensionElementEnvelope = {
      id: 'box',
      type: 'extension',
      extensionType: 'test:box',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    };
    const before = snapshot(viewport);

    await expect(viewport.insertElements([box])).rejects.toThrow();

    expect(snapshot(viewport)).toEqual(before);
  });

  it('resolves [] during a gesture', async () => {
    const viewport = seeded();
    startPencilGesture(viewport);
    const before = snapshot(viewport);

    expect(await viewport.insertElements([rect(0, 0)])).toEqual([]);
    expect(snapshot(viewport)).toEqual(before);
  });

  it('resolves [] inside a transaction', async () => {
    const viewport = seeded();
    const before = snapshot(viewport);
    let pending: Promise<string[]> = Promise.resolve(['not called']);

    viewport.transaction(() => {
      pending = viewport.insertElements([rect(0, 0)]);
    });

    expect(await pending).toEqual([]);
    expect(snapshot(viewport)).toEqual(before);
  });

  it('resolves [] when a gesture starts during the upload', async () => {
    stubFetch();
    const upload = deferred<{ src: string }>();
    const viewport = seeded({ assets: { upload: () => upload.promise } });

    const pending = viewport.insertElements([dataImage()]);
    startPencilGesture(viewport);
    const before = snapshot(viewport);
    upload.resolve({ src: 'https://cdn.test/a.png' });

    expect(await pending).toEqual([]);
    expect(snapshot(viewport)).toEqual(before);
  });

  it('resolves [] when the viewport is destroyed during the upload', async () => {
    stubFetch();
    const upload = deferred<{ src: string }>();
    const viewport = setup({ assets: { upload: () => upload.promise } });
    let changes = 0;
    viewport.store.onChange(() => changes++);

    const pending = viewport.insertElements([dataImage()]);
    viewport.destroy();
    upload.resolve({ src: 'https://cdn.test/a.png' });

    expect(await pending).toEqual([]);
    expect(changes).toBe(0);
  });

  it('works without a select tool', async () => {
    const viewport = setup({}, { select: false });

    const ids = await viewport.insertElements([rect(0, 0)]);

    expect(ids).toHaveLength(1);
    expect(byId(viewport, ids[0]).type).toBe('shape');
    expect(viewport.getSelectedIds()).toEqual([]);
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
  });

  it('re-hosts blob and data images through assets.upload', async () => {
    stubFetch();
    const contexts: unknown[] = [];
    const viewport = setup({
      assets: {
        upload: (_file, context) => {
          contexts.push(context);
          return Promise.resolve({ src: 'https://cdn.test/a.png' });
        },
      },
    });
    const blobImage = { ...dataImage(100, 0), src: 'blob:https://host/1' };

    const ids = await viewport.insertElements([dataImage(), blobImage]);

    expect(ids.map((id) => byId(viewport, id))).toMatchObject([
      { src: 'https://cdn.test/a.png' },
      { src: 'https://cdn.test/a.png' },
    ]);
    expect(contexts).toEqual([{ kind: 'import' }, { kind: 'import' }]);
  });

  it('a failed upload leaves no dangling reference', async () => {
    stubFetch();
    const errors: ImageErrorInfo[] = [];
    const viewport = setup({
      assets: { upload: () => Promise.reject(new Error('denied')) },
      onImageError: (info) => errors.push(info),
    });
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 300, h: 300 } });
    const image = { ...dataImage(20, 40), parentId: frame.id };
    const arrow = {
      ...createArrow({ from: { x: 400, y: 0 }, to: { x: 25, y: 45 } }),
      toBinding: { elementId: image.id },
    };
    const note = { ...createNote({ position: { x: 600, y: 0 } }), link: elementLink(image.id) };

    await viewport.insertElements([frame, image, arrow, note]);

    expect(errors).toHaveLength(1);
    expect(errors[0]?.reason).toBe('upload');
    const types = viewport.store.getAll().map((el) => el.type);
    expect(types.sort()).toEqual(['arrow', 'extension', 'note']);
    const stored = viewport.store.getAll().find((el) => el.type === 'arrow');
    expect(stored && 'toBinding' in stored).toBe(false);
    const storedNote = viewport.store.getAll().find((el) => el.type === 'note');
    expect(storedNote && 'link' in storedNote).toBe(false);
  });

  it('drops a link to an extension the registry does not know', async () => {
    const viewport = setup();
    const unknown = raw({
      id: 'gone-box',
      type: 'extension',
      extensionType: 'test:unregistered',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    });
    const note = { ...createNote({ position: { x: 300, y: 0 } }), link: elementLink('gone-box') };

    await viewport.insertElements([unknown, note]);

    const all = viewport.store.getAll();
    expect(all.map((el) => el.type)).toEqual(['note']);
    expect(all[0] && 'link' in all[0]).toBe(false);
  });

  it('duplicate keeps an element link to the board', () => {
    const viewport = setup();
    const shape = rect(0, 0);
    const note = { ...createNote({ position: { x: 300, y: 0 } }), link: elementLink(shape.id) };
    viewport.store.add(shape);
    viewport.store.add(note);
    viewport.setSelection([note.id]);

    expect(viewport.actions.run('edit.duplicate')).toBe(true);

    const copy = viewport.store.getAll().find((el) => el.type === 'note' && el.id !== note.id);
    expect(copy?.link).toBe(elementLink(shape.id));
  });

  it('inserts synchronously when nothing needs re-hosting', async () => {
    const viewport = setup();

    const pending = viewport.insertElements([rect(0, 0)]);

    expect(viewport.store.count).toBe(1);
    await pending;
  });
});

const flowchart: ElementSkeleton[] = [
  { type: 'shape', id: 'a', x: 0, y: 0 },
  { type: 'shape', id: 'b', shape: 'diamond', x: 200, y: 0, label: 'Ok?' },
  { type: 'shape', id: 'c', shape: 'ellipse', x: 400, y: 0 },
  { type: 'arrow', from: { id: 'a' }, to: { id: 'b' } },
  { type: 'arrow', from: { id: 'b' }, to: { id: 'c' } },
];

describe('viewport.createElements', () => {
  it('createElements builds a flowchart in one undo step', async () => {
    const viewport = setup();

    const ids = await viewport.createElements(flowchart);

    expect(ids).toHaveLength(5);
    expect(viewport.store.count).toBe(6);
    expect(viewport.store.getAll().filter((el) => el.type === 'text')).toHaveLength(1);
    expect(viewport.undo()).toBe(true);
    expect(viewport.store.count).toBe(0);
  });

  it('createElements centres on at and selects the roots', async () => {
    const viewport = setup();

    const ids = await viewport.createElements(flowchart, { at: { x: 0, y: 0 } });

    const box = getElementsBoundingBox(viewport.store.getAll(), viewport.elementRegistry);
    expect(box).not.toBeNull();
    expect(Math.abs((box?.x ?? NaN) + (box?.w ?? NaN) / 2)).toBeLessThanOrEqual(0.5);
    expect(Math.abs((box?.y ?? NaN) + (box?.h ?? NaN) / 2)).toBeLessThanOrEqual(0.5);
    expect(viewport.getSelectedIds().sort()).toEqual([...ids].sort());
  });

  it('moving a built node moves its arrows', async () => {
    vi.useFakeTimers();
    try {
      const viewport = setup();
      const [a, , , arrowId] = await viewport.createElements(flowchart);
      const arrow = byId(viewport, arrowId);
      const fromX = arrow.type === 'arrow' ? arrow.from.x : NaN;

      viewport.setSelection([a ?? '']);
      viewport.actions.run('arrange.nudge-right');
      vi.advanceTimersByTime(400);

      const moved = byId(viewport, arrowId);
      expect(moved.type === 'arrow' ? moved.from.x : NaN).toBe(fromX + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('createElements rejects a bad skeleton and changes nothing', async () => {
    const viewport = seeded();
    const before = snapshot(viewport);

    await expect(viewport.createElements([raw({ type: 'circle', x: 0, y: 0 })])).rejects.toThrow(
      'Skeleton 0: unknown type "circle"',
    );

    expect(snapshot(viewport)).toEqual(before);
  });

  it("new frames take the table's name", async () => {
    const viewport = setup({ strings: { names: { frame: 'Cadre' } } });

    const [id] = await viewport.createElements([{ type: 'frame', x: 0, y: 0 }]);

    const frame = byId(viewport, id);
    expect(isFrameElement(frame) ? frame.data.title : undefined).toBe('Cadre');
  });
});
