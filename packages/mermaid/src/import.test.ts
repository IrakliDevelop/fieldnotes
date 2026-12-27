// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  SelectTool,
  Viewport,
  createShape,
  getElementsBoundingBox,
  setTextMeasurer,
} from '@fieldnotes/core';
import { MermaidError } from './errors';
import { importMermaid } from './import';

beforeAll(() => setTextMeasurer((text) => text.length * 8));
afterAll(() => setTextMeasurer(null));

const made: { viewport: Viewport; container: HTMLDivElement }[] = [];
afterEach(() => {
  for (const { viewport, container } of made.splice(0)) {
    viewport.destroy();
    container.remove();
  }
});

/** A board with one rectangle, a 800 x 600 canvas and the camera at -1000, -500. */
function board(): Viewport {
  const container = document.createElement('div');
  document.body.append(container);
  const viewport = new Viewport(container);
  made.push({ viewport, container });
  viewport.toolManager.register(new SelectTool());
  viewport.setTool('select');
  const canvas = container.querySelector('canvas');
  if (canvas) {
    Object.defineProperty(canvas, 'clientWidth', { value: 800 });
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
  }
  viewport.camera.moveTo(-1000, -500);
  viewport.store.add(createShape({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } }));
  return viewport;
}

const snapshot = (viewport: Viewport) => ({
  state: viewport.exportState(),
  undo: viewport.history.undoCount,
  camera: { ...viewport.camera.position, zoom: viewport.camera.zoom },
});

const TEXT = 'flowchart TD\nA[Start] --> B{Ok?}\nB -->|yes| C\nB -.-> A\nstyle A fill:#f00';

describe('importMermaid', () => {
  it('inserts the diagram as one undo step that undo removes exactly', async () => {
    const viewport = board();
    const before = snapshot(viewport);

    const result = await importMermaid(viewport, TEXT);

    expect(result.ids).toHaveLength(6);
    expect(viewport.store.count).toBe(1 + 6 + 4);
    expect(result.ignored).toEqual([{ line: 5, what: 'style' }]);
    expect(viewport.history.undoCount).toBe(before.undo + 1);
    expect(viewport.undo()).toBe(true);
    expect(snapshot(viewport)).toEqual(before);
  });

  it('centres on the current view and leaves the camera where it is', async () => {
    const viewport = board();
    const before = snapshot(viewport).camera;

    const { ids } = await importMermaid(viewport, TEXT, { select: false });

    const inserted = viewport.store.getAll().filter((el) => ids.includes(el.id));
    const box = getElementsBoundingBox(inserted, viewport.elementRegistry);
    expect((box?.x ?? 0) + (box?.w ?? 0) / 2).toBeCloseTo(1400, 0);
    expect((box?.y ?? 0) + (box?.h ?? 0) / 2).toBeCloseTo(800, 0);
    expect(snapshot(viewport).camera).toEqual(before);
    expect(viewport.getSelectedIds()).toEqual([]);
  });

  it('centres on `at` when given', async () => {
    const viewport = board();
    const { ids } = await importMermaid(viewport, TEXT, { at: { x: 0, y: 0 } });
    const inserted = viewport.store.getAll().filter((el) => ids.includes(el.id));
    const box = getElementsBoundingBox(inserted, viewport.elementRegistry);
    expect((box?.x ?? NaN) + (box?.w ?? NaN) / 2).toBeCloseTo(0, 0);
  });

  it('leaves the board and the undo stack untouched when the text fails', async () => {
    const viewport = board();
    await importMermaid(viewport, 'flowchart TD\nA --> B');
    const before = snapshot(viewport);

    await expect(importMermaid(viewport, 'flowchart TD\nA --> B\nC -> D')).rejects.toBeInstanceOf(
      MermaidError,
    );

    expect(snapshot(viewport)).toEqual(before);
  });

  it('inserts nothing and returns no ids while a transaction is open', async () => {
    const viewport = board();
    const before = snapshot(viewport);
    let pending: Promise<{ ids: string[] }> | undefined;

    viewport.transaction(() => {
      pending = importMermaid(viewport, TEXT);
    });

    expect((await pending)?.ids).toEqual([]);
    expect(snapshot(viewport)).toEqual(before);
  });
});
