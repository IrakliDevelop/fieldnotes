import { afterEach, describe, expect, it } from 'vitest';
import { createFrame, createNote } from '@fieldnotes/core';
import { createTestViewport, destroyTestViewports } from '../test-utils/create-test-viewport';
import { mountHelper } from '../test-utils/mount-helper';
import { injectLayers } from './inject-layers';

afterEach(destroyTestViewports);

describe('injectLayers', () => {
  it('holds [] and an empty active id, and throws from actions before a viewport exists', async () => {
    const { result } = await mountHelper(() => injectLayers(), null);
    expect([result.layers(), result.activeLayerId()]).toEqual([[], '']);
    expect(() => result.createLayer('x')).toThrow(
      '[fieldnotes] createLayer called before <fn-canvas> mounted',
    );
  });

  it('returns the initial layer as active', async () => {
    const { result } = await mountHelper(() => injectLayers());
    expect(result.layers().map((l) => l.name)).toEqual(['Layer 1']);
    expect(result.activeLayerId()).toBe(result.layers()[0]?.id);
  });

  it('createLayer and removeLayer update the list', async () => {
    const { result } = await mountHelper(() => injectLayers());
    const layer = result.createLayer('Test Layer');
    expect(result.layers().map((l) => l.name)).toEqual(['Layer 1', 'Test Layer']);
    result.removeLayer(layer.id);
    expect(result.layers().map((l) => l.name)).toEqual(['Layer 1']);
  });

  it('renameLayer, setVisible, setLocked and setOpacity edit a layer', async () => {
    const { result } = await mountHelper(() => injectLayers());
    result.createLayer('Layer 2');
    const id = result.layers()[0]?.id ?? '';
    result.renameLayer(id, 'Renamed');
    result.setVisible(id, false);
    result.setLocked(id, true);
    result.setOpacity(id, 0.5);
    const layer = result.layers().find((l) => l.id === id);
    expect(layer).toMatchObject({ name: 'Renamed', visible: false, locked: true, opacity: 0.5 });
  });

  it('reorderLayer moves a layer to the end', async () => {
    const { result } = await mountHelper(() => injectLayers());
    result.createLayer('Layer 2');
    const firstId = result.layers()[0]?.id ?? '';
    result.reorderLayer(firstId, 10);
    expect(result.layers()[1]?.id).toBe(firstId);
  });

  it('setActiveLayer switches the active layer', async () => {
    const { result } = await mountHelper(() => injectLayers());
    const layer = result.createLayer('Layer 2');
    result.setActiveLayer(layer.id);
    expect(result.activeLayerId()).toBe(layer.id);
  });

  it('moveElement moves an element to another layer', async () => {
    const viewport = createTestViewport();
    const { result } = await mountHelper(() => injectLayers(), viewport);
    const layer = result.createLayer('Layer 2');
    const note = createNote({ position: { x: 0, y: 0 } });
    viewport.store.add(note);
    result.moveElement(note.id, layer.id);
    expect(viewport.store.getById(note.id)?.layerId).toBe(layer.id);
  });

  it('removeLayer is one undo step that restores the layer and its elements', async () => {
    const viewport = createTestViewport();
    const { result } = await mountHelper(() => injectLayers(), viewport);
    const layer = result.createLayer('Doomed');
    const notes = [0, 1, 2].map((x) => createNote({ position: { x, y: 0 }, layerId: layer.id }));
    for (const note of notes) viewport.store.add(note);
    const before = viewport.history.undoCount;
    result.removeLayer(layer.id);
    expect(viewport.history.undoCount).toBe(before + 1);
    viewport.undo();
    expect(result.layers().map((l) => l.id)).toContain(layer.id);
    expect(notes.map((n) => viewport.store.getById(n.id)?.layerId)).toEqual([
      layer.id,
      layer.id,
      layer.id,
    ]);
  });

  it('moveElement moves a frame and its children in one undo step', async () => {
    const viewport = createTestViewport();
    const { result } = await mountHelper(() => injectLayers(), viewport);
    const layer = result.createLayer('Layer 2');
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 400, h: 300 } });
    viewport.store.add(frame);
    const children = [0, 1].map((x) => createNote({ position: { x, y: 0 }, parentId: frame.id }));
    for (const child of children) viewport.store.add(child);
    const ids = [frame.id, ...children.map((c) => c.id)];
    const before = viewport.history.undoCount;
    result.moveElement(frame.id, layer.id);
    expect(ids.map((id) => viewport.store.getById(id)?.layerId)).toEqual([
      layer.id,
      layer.id,
      layer.id,
    ]);
    expect(viewport.history.undoCount).toBe(before + 1);
    viewport.undo();
    expect(ids.map((id) => viewport.store.getById(id)?.layerId)).toEqual([
      frame.layerId,
      frame.layerId,
      frame.layerId,
    ]);
  });
});
