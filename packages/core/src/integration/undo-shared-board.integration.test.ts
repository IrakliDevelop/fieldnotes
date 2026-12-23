// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ViewportHarness } from '../test-helpers/viewport-harness';
import { createViewportHarness } from '../test-helpers/viewport-harness';
import { createNote, createShape } from '../elements/element-factory';
import { createFrame } from '../elements/frame-element';
import { createBoundText } from '../elements/bound-text';
import type { Viewport } from '../canvas/viewport';
import type { ElementTypeDefinition, ExtensionElementEnvelope } from '../elements/types';

const remote = { origin: 'remote' };

function gridType(fullCanvas: boolean): ElementTypeDefinition<ExtensionElementEnvelope> {
  return {
    type: 'x:grid',
    legacyTypes: [],
    decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
    validateData: () => true,
    unwrap: (element) => element,
    wrap: (element) => element,
    bounds: (element) => ({ ...element.position, w: 100, h: 100 }),
    renderMode: 'canvas',
    fullCanvas,
  };
}

function recordEvents(vp: Viewport): string[] {
  const events: string[] = [];
  for (const name of ['add', 'remove', 'update', 'clear', 'batch'] as const) {
    vp.store.on(name, () => events.push(`store:${name}`));
  }
  for (const name of ['create', 'remove', 'update'] as const) {
    vp.layerManager.on(name, () => events.push(`layer:${name}`));
  }
  return events;
}

describe('Integration: undo in a shared board', () => {
  let h: ViewportHarness;
  let vp: Viewport;
  let layerId: string;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h = createViewportHarness();
    vp = h.viewport;
    layerId = vp.layerManager.activeLayerId;
  });

  afterEach(() => {
    h.cleanup();
    vi.restoreAllMocks();
  });

  function shape(x = 0) {
    return createShape({ position: { x, y: 0 }, size: { w: 100, h: 60 }, layerId });
  }

  it('drops an undo step whose shape gained a peer label, and history keeps working', () => {
    const earlier = createNote({ position: { x: 500, y: 0 }, layerId });
    vp.store.add(earlier);
    const box = shape();
    vp.store.add(box);
    const label = createBoundText(box, { text: 'peer' });
    vp.store.add(label, remote);
    const events = recordEvents(vp);

    expect(vp.undo()).toBe(false);

    expect(vp.store.getById(box.id)).toBeDefined();
    expect(vp.store.getById(label.id)).toBeDefined();
    expect(events).toEqual([]);
    expect(vp.history.undoCount).toBe(1);
    expect(vp.history.redoCount).toBe(0);
    const next = createNote({ position: { x: 800, y: 0 }, layerId });
    vp.store.add(next);
    expect(vp.history.undoCount).toBe(2);
    expect(vp.undo()).toBe(true);
    expect(vp.store.getById(next.id)).toBeUndefined();
    expect(vp.undo()).toBe(true);
    expect(vp.store.getById(earlier.id)).toBeUndefined();
  });

  it('restores a deleted note without its parent when a peer deleted the frame', () => {
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 400, h: 400 }, layerId });
    vp.store.add(frame);
    vp.store.add(
      createNote({ position: { x: 10, y: 10 }, layerId, parentId: frame.id, text: 'kept' }),
    );
    const note = vp.store.getElementsByType('note')[0];
    if (!note) throw new Error('note missing');
    vp.store.remove(note.id);
    vp.store.remove(frame.id, remote);

    expect(vp.undo()).toBe(true);

    const restored = vp.store.getById(note.id);
    expect(restored?.type === 'note' ? restored.text : undefined).toBe(note.text);
    expect(restored && 'parentId' in restored).toBe(false);
  });

  it('restores a deleted label without parent or container when a peer deleted the shape', () => {
    const box = shape();
    vp.store.add(box);
    const label = createBoundText(box, { text: 'mine' });
    vp.store.add(label);
    vp.store.remove(label.id);
    vp.store.remove(box.id, remote);

    expect(vp.undo()).toBe(true);

    const restored = vp.store.getById(label.id);
    expect(restored?.type).toBe('text');
    expect(restored && 'parentId' in restored).toBe(false);
    expect(restored && 'containerId' in restored).toBe(false);
  });

  it('undoes a delete then a move of a note whose frame a peer deleted', () => {
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 400, h: 400 }, layerId });
    vp.store.add(frame);
    const note = createNote({ position: { x: 10, y: 10 }, layerId, parentId: frame.id });
    vp.store.add(note);
    vp.store.update(note.id, { position: { x: 50, y: 60 } });
    vp.store.remove(note.id);
    vp.store.remove(frame.id, remote);

    expect(vp.undo()).toBe(true);
    expect(vp.store.getById(note.id)?.position).toEqual({ x: 50, y: 60 });
    expect(vp.undo()).toBe(true);

    const restored = vp.store.getById(note.id);
    expect(restored?.position).toEqual({ x: 10, y: 10 });
    expect(restored && 'parentId' in restored).toBe(false);
  });

  it('refuses a whole batch undo when its first add gained a peer label', () => {
    const a = shape(0);
    const b = shape(200);
    vp.transaction(() => {
      vp.store.add(a);
      vp.store.add(b);
    });
    vp.store.add(createBoundText(a, { text: 'peer' }), remote);
    const events = recordEvents(vp);

    expect(vp.undo()).toBe(false);

    expect(vp.store.getById(a.id)).toBeDefined();
    expect(vp.store.getById(b.id)).toBeDefined();
    expect(events).toEqual([]);
  });

  it('refuses a whole batch redo when its second delete gained a peer label', () => {
    const a = shape(0);
    const b = shape(200);
    vp.store.add(a);
    vp.store.add(b);
    vp.transaction(() => {
      vp.store.remove(a.id);
      vp.store.remove(b.id);
    });
    expect(vp.undo()).toBe(true);
    vp.store.add(createBoundText(b, { text: 'peer' }), remote);
    const events = recordEvents(vp);

    expect(vp.redo()).toBe(false);

    expect(vp.store.getById(a.id)).toBeDefined();
    expect(vp.store.getById(b.id)).toBeDefined();
    expect(events).toEqual([]);
    expect(vp.history.redoCount).toBe(0);
  });

  it('refuses undo of a layer removal when a peer parented a child under my moved note', () => {
    const extra = vp.layerManager.createLayer('Extra');
    const note = createNote({ position: { x: 0, y: 0 }, layerId: extra.id });
    vp.store.add(note);
    vp.transaction(() => vp.layerManager.removeLayer(extra.id));
    const moved = vp.store.getById(note.id);
    vp.store.add(
      createShape({
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        layerId: moved?.layerId ?? '',
        parentId: note.id,
      }),
      remote,
    );
    const layersBefore = vp.layerManager.getLayers();
    const events = recordEvents(vp);

    expect(vp.undo()).toBe(false);

    expect(vp.layerManager.getLayers()).toEqual(layersBefore);
    expect(vp.store.getById(note.id)).toEqual(moved);
    expect(events).toEqual([]);
  });

  it('refuses redo of a layer removal when a peer parented a child under my restored note', () => {
    const extra = vp.layerManager.createLayer('Extra');
    const note = createNote({ position: { x: 0, y: 0 }, layerId: extra.id });
    vp.store.add(note);
    vp.transaction(() => vp.layerManager.removeLayer(extra.id));
    expect(vp.undo()).toBe(true);
    vp.store.add(
      createShape({
        position: { x: 0, y: 0 },
        size: { w: 10, h: 10 },
        layerId: extra.id,
        parentId: note.id,
      }),
      remote,
    );
    const layersBefore = vp.layerManager.getLayers();
    const noteBefore = vp.store.getById(note.id);
    const events = recordEvents(vp);

    expect(vp.redo()).toBe(false);

    expect(vp.layerManager.getLayers()).toEqual(layersBefore);
    expect(vp.store.getById(note.id)).toEqual(noteBefore);
    expect(events).toEqual([]);
  });

  it('refuses a redo that a re-registered full-canvas type made invalid, adding no layer', () => {
    vp.elementRegistry.register(gridType(false));
    vp.store.add({
      id: 'grid',
      type: 'extension',
      extensionType: 'x:grid',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId,
      data: {},
    });
    vp.store.add(createNote({ position: { x: 10, y: 10 }, layerId, parentId: 'grid' }));
    vp.transaction(() => {
      const extra = vp.layerManager.createLayer('Extra');
      vp.store.add(createNote({ position: { x: 0, y: 0 }, layerId: extra.id }));
    });
    expect(vp.undo()).toBe(true);
    vp.elementRegistry.unregister('x:grid');
    vp.elementRegistry.register(gridType(true));
    const layersBefore = vp.layerManager.getLayers();
    const events = recordEvents(vp);

    expect(vp.redo()).toBe(false);

    expect(vp.layerManager.getLayers()).toEqual(layersBefore);
    expect(events).toEqual([]);
  });

  it("undoing my move keeps a peer's recolour", () => {
    const box = shape();
    vp.store.add(box);
    vp.store.update(box.id, { position: { x: 40, y: 30 } });
    vp.store.update(box.id, { strokeColor: '#ff0000' }, remote);

    expect(vp.undo()).toBe(true);

    const restored = vp.store.getById(box.id);
    expect(restored?.position).toEqual({ x: 0, y: 0 });
    expect(restored?.type === 'shape' ? restored.strokeColor : undefined).toBe('#ff0000');
  });

  it('drops a custom command that throws, warns once, and keeps recording', () => {
    const error = new Error('custom failed');
    vp.history.push({
      execute: () => undefined,
      undo: () => {
        throw error;
      },
    });

    expect(vp.undo()).toBe(false);

    expect(console.warn).toHaveBeenCalledOnce();
    expect(vi.mocked(console.warn).mock.calls[0]).toContain(error);
    const note = createNote({ position: { x: 0, y: 0 }, layerId });
    vp.store.add(note);
    expect(vp.history.undoCount).toBe(1);
    expect(vp.undo()).toBe(true);
    expect(vp.store.getById(note.id)).toBeUndefined();
  });
});
