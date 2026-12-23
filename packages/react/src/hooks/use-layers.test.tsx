import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { FieldNotesCanvas } from '../field-notes-canvas';
import { useLayers } from './use-layers';
import { createFrame, createNote } from '@fieldnotes/core';
import type { Viewport, Layer } from '@fieldnotes/core';
import type { UseLayersResult } from './use-layers';

describe('useLayers', () => {
  afterEach(cleanup);

  it('returns initial layers', () => {
    let layers: Layer[] = [];
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );
    expect(layers).toHaveLength(1);
    expect(layers[0]?.name).toBe('Layer 1');
  });

  it('returns activeLayerId', () => {
    let activeId = '';
    let layers: Layer[] = [];
    function Consumer() {
      const result = useLayers();
      activeId = result.activeLayerId;
      layers = result.layers;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );
    expect(activeId).toBe(layers[0]?.id);
  });

  it('createLayer adds a new layer', () => {
    let layers: Layer[] = [];
    let create: ((name?: string) => Layer) | null = null;
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      create = result.createLayer;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );
    expect(layers).toHaveLength(1);

    act(() => {
      create?.('Test Layer');
    });
    expect(layers).toHaveLength(2);
    expect(layers[1]?.name).toBe('Test Layer');
  });

  it('removeLayer removes a layer', () => {
    let layers: Layer[] = [];
    let create: ((name?: string) => Layer) | null = null;
    let remove: ((id: string) => void) | null = null;
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      create = result.createLayer;
      remove = result.removeLayer;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );

    let newLayer: Layer | null = null;
    act(() => {
      newLayer = create?.('Temp') ?? null;
    });
    expect(layers).toHaveLength(2);

    act(() => {
      if (newLayer) remove?.(newLayer.id);
    });
    expect(layers).toHaveLength(1);
  });

  it('renameLayer renames a layer', () => {
    let layers: Layer[] = [];
    let rename: ((id: string, name: string) => void) | null = null;
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      rename = result.renameLayer;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );

    const layerId = layers[0]?.id ?? '';
    act(() => {
      rename?.(layerId, 'Renamed');
    });
    expect(layers.find((l) => l.id === layerId)?.name).toBe('Renamed');
  });

  it('reorderLayer changes layer order', () => {
    let layers: Layer[] = [];
    let create: ((name?: string) => Layer) | null = null;
    let reorder: ((id: string, newOrder: number) => void) | null = null;
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      create = result.createLayer;
      reorder = result.reorderLayer;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );

    act(() => {
      create?.('Layer 2');
    });

    const firstLayerId = layers[0]?.id ?? '';
    act(() => {
      reorder?.(firstLayerId, 10);
    });
    expect(layers[layers.length - 1]?.id).toBe(firstLayerId);
  });

  it('setVisible toggles layer visibility', () => {
    let layers: Layer[] = [];
    let setVisible: ((id: string, v: boolean) => void) | null = null;
    let create: ((name?: string) => Layer) | null = null;
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      setVisible = result.setVisible;
      create = result.createLayer;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );

    act(() => {
      create?.('Layer 2');
    });

    const layerId = layers[0]?.id ?? '';
    act(() => {
      setVisible?.(layerId, false);
    });
    expect(layers.find((l) => l.id === layerId)?.visible).toBe(false);
  });

  it('setLocked toggles layer lock', () => {
    let layers: Layer[] = [];
    let setLocked: ((id: string, v: boolean) => void) | null = null;
    let create: ((name?: string) => Layer) | null = null;
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      setLocked = result.setLocked;
      create = result.createLayer;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );

    act(() => {
      create?.('Layer 2');
    });

    const layerId = layers[0]?.id ?? '';
    act(() => {
      setLocked?.(layerId, true);
    });
    expect(layers.find((l) => l.id === layerId)?.locked).toBe(true);
  });

  it('setOpacity changes layer opacity', () => {
    let layers: Layer[] = [];
    let setOpacity: ((id: string, v: number) => void) | null = null;
    function Consumer() {
      const result = useLayers();
      layers = result.layers;
      setOpacity = result.setOpacity;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );

    const layerId = layers[0]?.id ?? '';
    act(() => {
      setOpacity?.(layerId, 0.5);
    });
    expect(layers.find((l) => l.id === layerId)?.opacity).toBe(0.5);
  });

  it('setActiveLayer switches active layer', () => {
    let activeId = '';
    let create: ((name?: string) => Layer) | null = null;
    let setActive: ((id: string) => void) | null = null;
    function Consumer() {
      const result = useLayers();
      activeId = result.activeLayerId;
      create = result.createLayer;
      setActive = result.setActiveLayer;
      return null;
    }

    render(
      <FieldNotesCanvas>
        <Consumer />
      </FieldNotesCanvas>,
    );

    const created: { layer: Layer | null } = { layer: null };
    act(() => {
      created.layer = create?.('Layer 2') ?? null;
    });

    act(() => {
      const layer = created.layer;
      if (layer) setActive?.(layer.id);
    });
    expect(activeId).toBe(created.layer?.id);
  });

  it('moveElement moves element to another layer', () => {
    const captured: { vp: Viewport | null } = { vp: null };
    let create: ((name?: string) => Layer) | null = null;
    let moveEl: ((elId: string, layerId: string) => void) | null = null;
    function Consumer() {
      const result = useLayers();
      create = result.createLayer;
      moveEl = result.moveElement;
      return null;
    }

    render(
      <FieldNotesCanvas
        onReady={(v) => {
          captured.vp = v;
        }}
      >
        <Consumer />
      </FieldNotesCanvas>,
    );

    const created: { layer: Layer | null } = { layer: null };
    act(() => {
      created.layer = create?.('Layer 2') ?? null;
    });

    let elId = '';
    act(() => {
      const el = {
        type: 'note' as const,
        id: 'test-el',
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        index: '',
        version: 1,
        locked: false,
        layerId: captured.vp?.layerManager.activeLayerId ?? '',
        text: '',
        backgroundColor: '#ffeb3b',
        textColor: '#000000',
      };
      captured.vp?.store.add(el);
      elId = el.id;
    });

    act(() => {
      const layer = created.layer;
      if (layer) moveEl?.(elId, layer.id);
    });
    expect(captured.vp?.store.getById(elId)?.layerId).toBe(created.layer?.id);
  });

  function mountLayers(): { result: () => UseLayersResult; viewport: Viewport } {
    const captured: { vp: Viewport | null; result: UseLayersResult | null } = {
      vp: null,
      result: null,
    };
    function Consumer() {
      captured.result = useLayers();
      return null;
    }
    render(
      <FieldNotesCanvas
        onReady={(v) => {
          captured.vp = v;
        }}
      >
        <Consumer />
      </FieldNotesCanvas>,
    );
    const viewport = captured.vp;
    if (!viewport) throw new Error('viewport not ready');
    return {
      viewport,
      result: () => {
        if (!captured.result) throw new Error('hook not rendered');
        return captured.result;
      },
    };
  }

  it('removeLayer is one undo step that restores the layer and its elements', () => {
    const { result, viewport } = mountLayers();
    let layerId = '';
    act(() => {
      layerId = result().createLayer('Doomed').id;
    });
    const notes = [0, 1, 2].map((x) => createNote({ position: { x, y: 0 }, layerId }));
    act(() => {
      for (const note of notes) viewport.store.add(note);
    });
    const before = viewport.history.undoCount;
    act(() => {
      result().removeLayer(layerId);
    });
    expect(viewport.history.undoCount).toBe(before + 1);
    act(() => {
      viewport.undo();
    });
    expect(result().layers.map((l) => l.id)).toContain(layerId);
    expect(notes.map((n) => viewport.store.getById(n.id)?.layerId)).toEqual([
      layerId,
      layerId,
      layerId,
    ]);
  });

  it('moveElement moves a frame and its children in one undo step', () => {
    const { result, viewport } = mountLayers();
    let layerId = '';
    act(() => {
      layerId = result().createLayer('Layer 2').id;
    });
    const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 400, h: 300 } });
    const children = [0, 1].map((x) => createNote({ position: { x, y: 0 }, parentId: frame.id }));
    act(() => {
      viewport.store.add(frame);
      for (const child of children) viewport.store.add(child);
    });
    const ids = [frame.id, ...children.map((c) => c.id)];
    const before = viewport.history.undoCount;
    act(() => {
      result().moveElement(frame.id, layerId);
    });
    expect(ids.map((id) => viewport.store.getById(id)?.layerId)).toEqual([
      layerId,
      layerId,
      layerId,
    ]);
    expect(viewport.history.undoCount).toBe(before + 1);
    act(() => {
      viewport.undo();
    });
    expect(ids.map((id) => viewport.store.getById(id)?.layerId)).toEqual([
      frame.layerId,
      frame.layerId,
      frame.layerId,
    ]);
  });
});
