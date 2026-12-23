import { describe, it, expect } from 'vitest';
import { ElementStore } from '../elements/element-store';
import { LayerManager } from '../layers/layer-manager';
import { CreateLayerCommand, RemoveLayerCommand, UpdateLayerCommand } from './layer-commands';
import type { Layer } from '../layers/types';
import { createNote } from '../elements/element-factory';

function setup() {
  const store = new ElementStore();
  const manager = new LayerManager(store);
  return { store, manager };
}

describe('CreateLayerCommand', () => {
  it('undo removes the created layer', () => {
    const { store, manager } = setup();
    const layer: Layer = {
      id: 'test-layer',
      name: 'Test',
      visible: true,
      locked: false,
      order: 1,
      opacity: 1.0,
    };
    const cmd = new CreateLayerCommand(manager, layer);
    cmd.execute(store);
    expect(manager.getLayers()).toHaveLength(2);
    cmd.undo(store);
    expect(manager.getLayers()).toHaveLength(1);
  });

  it('undo moves a remote element off the created layer onto the active layer', () => {
    const { store, manager } = setup();
    const first = manager.activeLayerId;
    const layer = manager.createLayer('Created');
    manager.setActiveLayer(layer.id);
    const note = createNote({ position: { x: 0, y: 0 }, layerId: layer.id });
    store.add(note, { origin: 'remote' });

    new CreateLayerCommand(manager, layer).undo(store);

    expect(manager.getLayer(layer.id)).toBeUndefined();
    expect(manager.activeLayerId).toBe(first);
    expect(store.getById(note.id)?.layerId).toBe(first);
  });

  it('undo keeps the created layer when it is the only one left', () => {
    const { store, manager } = setup();
    const first = manager.activeLayerId;
    const layer = manager.createLayer('Created');
    manager.removeLayer(first);

    new CreateLayerCommand(manager, layer).undo(store);

    expect(manager.getLayers().map((l) => l.id)).toEqual([layer.id]);
    expect(manager.activeLayerId).toBe(layer.id);
  });

  it("redo keeps a peer's rename of a layer that stayed as the last one", () => {
    const { store, manager } = setup();
    const layer = manager.createLayer('Created');
    manager.removeLayer(manager.getLayers()[0]?.id ?? '');
    const cmd = new CreateLayerCommand(manager, layer);
    cmd.undo(store);
    manager.updateLayerDirect(layer.id, { name: 'Peer' }, { origin: 'remote' });
    const created: string[] = [];
    manager.on('create', (l) => created.push(l.id));

    cmd.execute(store);

    expect(manager.getLayer(layer.id)?.name).toBe('Peer');
    expect(created).toEqual([]);
  });
});

describe('RemoveLayerCommand', () => {
  it('undo restores the removed layer', () => {
    const { store, manager } = setup();
    const layer: Layer = {
      id: 'test-layer',
      name: 'Test',
      visible: true,
      locked: false,
      order: 1,
      opacity: 1.0,
    };
    manager.addLayerDirect(layer);
    const cmd = new RemoveLayerCommand(manager, layer);
    cmd.execute(store);
    expect(manager.getLayers()).toHaveLength(1);
    cmd.undo(store);
    expect(manager.getLayers()).toHaveLength(2);
  });

  it('redo moves a remote element added on the restored layer onto the active layer', () => {
    const { store, manager } = setup();
    const first = manager.activeLayerId;
    const layer = manager.createLayer('Removed');
    const cmd = new RemoveLayerCommand(manager, layer);
    cmd.execute(store);
    cmd.undo(store);
    const note = createNote({ position: { x: 0, y: 0 }, layerId: layer.id });
    store.add(note, { origin: 'remote' });

    cmd.execute(store);

    expect(manager.getLayer(layer.id)).toBeUndefined();
    expect(store.getById(note.id)?.layerId).toBe(first);
  });

  it("undo keeps a peer's rename of a layer that stayed as the last one", () => {
    const { store, manager } = setup();
    const layer = manager.activeLayer;
    const cmd = new RemoveLayerCommand(manager, layer);
    cmd.execute(store);
    manager.updateLayerDirect(layer.id, { name: 'Peer' }, { origin: 'remote' });
    const created: string[] = [];
    manager.on('create', (l) => created.push(l.id));

    cmd.undo(store);

    expect(manager.getLayers().map((l) => l.name)).toEqual(['Peer']);
    expect(created).toEqual([]);
  });
});

describe('UpdateLayerCommand', () => {
  it('undo restores previous layer state', () => {
    const { store, manager } = setup();
    const id = manager.activeLayerId;
    const before = { ...manager.activeLayer };
    const after = { ...before, name: 'Renamed' };
    const cmd = new UpdateLayerCommand(manager, id, before, after);
    cmd.execute(store);
    expect(manager.getLayer(id)?.name).toBe('Renamed');
    cmd.undo(store);
    expect(manager.getLayer(id)?.name).toBe('Layer 1');
  });
});
