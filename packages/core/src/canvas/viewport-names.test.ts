/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Viewport } from './viewport';
import type { ViewportOptions } from './viewport';
import { createDefaultTools } from '../tools/default-tools';
import { FrameTool } from '../tools/frame-tool';
import type { PointerState } from '../tools/types';
import { createShape } from '../elements/element-factory';
import { installRecordingContexts } from '../test-helpers/recording-contexts';

let container: HTMLDivElement;
const viewports: Viewport[] = [];

function createViewport(options?: ViewportOptions): Viewport {
  const viewport = new Viewport(container, { tools: createDefaultTools(), ...options });
  viewports.push(viewport);
  return viewport;
}

function addShape(viewport: Viewport): string {
  const shape = createShape({
    position: { x: 100, y: 100 },
    size: { w: 40, h: 30 },
    layerId: viewport.layerManager.activeLayerId,
  });
  viewport.store.add(shape);
  return shape.id;
}

function frameTitles(viewport: Viewport): unknown[] {
  return viewport.store
    .getElementsByType('extension')
    .filter((el) => el.extensionType === 'core:frame')
    .map((el) => (el.data as { title?: unknown }).title);
}

function point(x: number, y: number): PointerState {
  return { x, y, pressure: 0.5, pointerType: 'mouse', shiftKey: false };
}

beforeEach(() => {
  installRecordingContexts();
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  container.remove();
});

describe('Viewport default names', () => {
  it('first layer', () => {
    const viewport = createViewport({ strings: { names: { layer: 'Capa {n}' } } });
    expect(viewport.layerManager.getLayers()[0]?.name).toBe('Capa 1');
    expect(viewport.layerManager.createLayer().name).toBe('Capa 2');

    const fn = createViewport({ strings: { names: { layer: ({ n }) => `L${String(n)}` } } });
    expect(fn.layerManager.getLayers()[0]?.name).toBe('L1');
  });

  it('a switch never renames', () => {
    const viewport = createViewport({ strings: { names: { layer: 'Capa {n}' } } });
    viewport.layerManager.createLayer();
    viewport.setStrings({ names: { layer: 'Ebene {n}' } });
    expect(viewport.layerManager.getLayers().map((l) => l.name)).toEqual(['Capa 1', 'Capa 2']);
    expect(viewport.layerManager.createLayer().name).toBe('Ebene 3');
  });

  it('frames', () => {
    const viewport = createViewport({ strings: { names: { frame: 'Rahmen' } } });
    viewport.frameSelection([addShape(viewport)]);
    viewport.frameSelection([addShape(viewport)], { title: 'Mine' });

    const tool = new FrameTool();
    tool.onPointerDown(point(10, 20), viewport.toolContext);
    tool.onPointerMove(point(110, 120), viewport.toolContext);
    tool.onPointerUp(point(110, 120), viewport.toolContext);

    viewport.toolContext.setSelection?.([addShape(viewport)]);
    viewport.actions.run('selection.frame');

    expect(frameTitles(viewport)).toEqual(['Rahmen', 'Mine', 'Rahmen', 'Rahmen']);
  });

  it('loading keeps stored names', () => {
    const viewport = createViewport({ strings: { names: { layer: 'Capa {n}' } } });
    const saved = createViewport();
    viewport.loadJSON(saved.exportJSON());
    expect(viewport.layerManager.getLayers().map((l) => l.name)).toEqual(['Layer 1']);

    viewport.loadJSON(
      JSON.stringify({ version: 1, camera: { position: { x: 0, y: 0 }, zoom: 1 }, elements: [] }),
    );
    expect(viewport.layerManager.getLayers()).toEqual([
      expect.objectContaining({ id: 'default-layer', name: 'Layer 1' }),
    ]);
  });

  it('peers keep random first-layer ids', () => {
    const a = createViewport({ strings: { names: { layer: 'Capa {n}' } } });
    const b = createViewport({ strings: { names: { layer: 'Ebene {n}' } } });
    const idA = a.layerManager.getLayers()[0]?.id;
    const idB = b.layerManager.getLayers()[0]?.id;
    expect(idA).not.toBe(idB);
    expect([idA, idB]).not.toContain('default-layer');
  });
});
