import { describe, it, expect, vi, afterEach } from 'vitest';
import { SelectTool } from './select-tool';
import {
  hitTestResizeHandle,
  hitTestRotateHandle,
  hitTestLineHandles,
  isInsideBounds,
} from './select-hit';
import { ElementStore } from '../elements/element-store';
import { Camera } from '../canvas/camera';
import {
  createNote,
  createArrow,
  createStroke,
  createImage,
  createShape,
} from '../elements/element-factory';
import { lineEndpoints } from '../elements/shape-geometry';
import { rotatePoint } from '../core/geometry';
import { ConstraintServiceProxy } from '../core/constraint-service';
import { snapPoint } from '../core/snap';
import type { ToolContext, PointerState } from './types';
import type {
  NoteElement,
  ImageElement,
  ShapeElement,
  ExtensionElementEnvelope,
} from '../elements/types';
import { ElementRegistry } from '../elements/element-registry';
import { HistoryStack } from '../history/history-stack';
import { HistoryRecorder } from '../history/history-recorder';
import type { Point } from '../core/types';
import { createTestBoxRegistry } from '../test-helpers/test-box-type';
import { recordingCanvas } from '../test-helpers/recording-canvas';
import { createFrame } from '../elements/frame-element';
import { getOverlayLayout } from './select-overlay';
import { createBoundText } from '../elements/bound-text';
import { setTextMeasurer } from '../elements/text-measure';
import { ToolManager as RealToolManager } from './tool-manager';
import { InputHandler } from '../canvas/input-handler';
import { ActionRegistry } from '../actions/action-registry';
import type { Viewport } from '../canvas/viewport';
import { resolveTheme } from '../canvas/theme';

function makeSnapProxy(
  gridSize: number,
  type = 'square',
  hexOrientation?: string,
): ConstraintServiceProxy {
  const proxy = new ConstraintServiceProxy();
  proxy.setImplementation({
    constrainPoint: (p, opts) => {
      if (type === 'hex') {
        const orientation = hexOrientation || 'pointy';
        if (orientation === 'pointy') {
          const hexW = Math.sqrt(3) * gridSize;
          const rowH = 1.5 * gridSize;
          const row = Math.round(p.y / rowH);
          const offsetX = row % 2 !== 0 ? hexW / 2 : 0;
          const col = Math.round((p.x - offsetX) / hexW);
          return { x: col * hexW + offsetX || 0, y: row * rowH || 0 };
        }
        const hexH = Math.sqrt(3) * gridSize;
        const colW = 1.5 * gridSize;
        const col = Math.round(p.x / colW);
        const offsetY = col % 2 !== 0 ? hexH / 2 : 0;
        const row = Math.round((p.y - offsetY) / hexH);
        return { x: col * colW || 0, y: row * hexH + offsetY || 0 };
      }
      // Derive footprint from elementSize (production GridConstraintService does this).
      let fp = opts?.footprint;
      if (!fp && opts?.elementSize && gridSize > 0) {
        fp = {
          width: Math.max(1, Math.round(opts.elementSize.w / gridSize)),
          height: Math.max(1, Math.round(opts.elementSize.h / gridSize)),
        };
      }
      // Square grid with footprint: snap centre so the cell-count footprint
      // fills whole cells (odd axis → cell centre; even axis → intersection).
      if (fp) {
        const fw = Math.max(1, Math.round(fp.width));
        const fh = Math.max(1, Math.round(fp.height));
        const snapAxis = (v: number, cells: number) =>
          cells % 2 === 0
            ? Math.round(v / gridSize) * gridSize || 0
            : (Math.round((v - gridSize / 2) / gridSize) + 0.5) * gridSize || 0;
        return { x: snapAxis(p.x, fw), y: snapAxis(p.y, fh) };
      }
      return snapPoint(p, gridSize);
    },
    getConstraintInfo: () => ({
      type,
      cellSize: gridSize,
      snapStep: gridSize,
      nudgeStep: gridSize,
    }),
    hasCapability: () => true,
  });
  proxy.setActive(true);
  return proxy;
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    camera: new Camera(),
    store: new ElementStore(),
    requestRender: vi.fn(),
    requestOverlayRender: vi.fn(),
    ...overrides,
  };
}

function pt(x: number, y: number): PointerState {
  return { x, y, pressure: 0.5, pointerType: 'mouse', shiftKey: false };
}

function shiftPt(x: number, y: number): PointerState {
  return { x, y, pressure: 0.5, pointerType: 'mouse', shiftKey: true };
}

describe('SelectTool', () => {
  it('has name "select"', () => {
    expect(new SelectTool().name).toBe('select');
  });

  describe('click to select', () => {
    it('selects a note element when clicking inside its bounds', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      expect(tool.selectedIds).toEqual([note.id]);
    });

    it('deselects when clicking empty area', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      expect(tool.selectedIds).toHaveLength(1);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerUp(pt(0, 0), ctx);
      expect(tool.selectedIds).toHaveLength(0);
    });

    it('selects elements with higher index first', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const back = createNote({
        position: { x: 100, y: 100 },
        size: { w: 200, h: 100 },
        index: 'a0',
        version: 1,
      });
      const front = createNote({
        position: { x: 100, y: 100 },
        size: { w: 200, h: 100 },
        index: 'a1',
        version: 1,
      });
      ctx.store.add(back);
      ctx.store.add(front);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      expect(tool.selectedIds).toEqual([front.id]);
    });

    it('clears selection on deactivate', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      expect(tool.selectedIds).toHaveLength(1);

      tool.onDeactivate(ctx);
      expect(tool.selectedIds).toHaveLength(0);
    });

    it('selects a sparse stroke when clicking between its sample points', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const sparse = createStroke({
        position: { x: 100, y: 100 },
        points: [
          { x: 0, y: 0, pressure: 0.5 },
          { x: 100, y: 0, pressure: 0.5 },
        ],
      });
      ctx.store.add(sparse);

      tool.onPointerDown(pt(150, 105), ctx);
      tool.onPointerUp(pt(150, 105), ctx);

      expect(tool.selectedIds).toEqual([sparse.id]);
    });
  });

  describe('drag to move', () => {
    it('moves a selected element by dragging', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerMove(pt(170, 150), ctx);
      tool.onPointerUp(pt(170, 150), ctx);

      const updated = ctx.store.getById(note.id);
      expect(updated?.position.x).toBe(120);
      expect(updated?.position.y).toBe(120);
    });

    it('dragging elements still requests a full render', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.store.add(createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } }));

      tool.onPointerDown(pt(150, 130), ctx);
      vi.mocked(ctx.requestRender).mockClear();
      tool.onPointerMove(pt(170, 150), ctx);

      expect(ctx.requestRender).toHaveBeenCalledTimes(1);
      expect(ctx.requestOverlayRender).not.toHaveBeenCalled();
    });

    it('does not move locked elements', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      note.locked = true;
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerMove(pt(200, 200), ctx);
      tool.onPointerUp(pt(200, 200), ctx);

      const updated = ctx.store.getById(note.id);
      expect(updated?.position).toEqual({ x: 100, y: 100 });
    });

    it('requests render on drag', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerMove(pt(160, 140), ctx);

      expect(ctx.requestRender).toHaveBeenCalled();
    });

    it('moves an arrow by updating from and to (single gesture)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const arrow = createArrow({ from: { x: 50, y: 50 }, to: { x: 150, y: 100 } });
      ctx.store.add(arrow);

      tool.onPointerDown(pt(100, 75), ctx);
      tool.onPointerMove(pt(120, 95), ctx);
      tool.onPointerUp(pt(120, 95), ctx);

      const updated = ctx.store.getById(arrow.id);
      expect(updated).toBeDefined();
      if (updated?.type === 'arrow') {
        expect(updated.from).toEqual({ x: 70, y: 70 });
        expect(updated.to).toEqual({ x: 170, y: 120 });
      }
    });

    it('moves an arrow after selecting it first (two gestures)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const arrow = createArrow({ from: { x: 50, y: 50 }, to: { x: 250, y: 150 } });
      ctx.store.add(arrow);

      // Gesture 1: click to select (away from handles)
      tool.onPointerDown(pt(120, 85), ctx);
      tool.onPointerUp(pt(120, 85), ctx);
      expect(tool.selectedIds).toEqual([arrow.id]);

      // Gesture 2: click on the arrow body and drag to move
      tool.onPointerDown(pt(120, 85), ctx);
      tool.onPointerMove(pt(140, 105), ctx);
      tool.onPointerUp(pt(140, 105), ctx);

      const updated = ctx.store.getById(arrow.id);
      expect(updated).toBeDefined();
      if (updated?.type === 'arrow') {
        expect(updated.from).toEqual({ x: 70, y: 70 });
        expect(updated.to).toEqual({ x: 270, y: 170 });
      }
    });

    it('moves multiple selected elements together', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const n1 = createNote({ position: { x: 50, y: 50 }, size: { w: 80, h: 40 } });
      const n2 = createNote({ position: { x: 200, y: 200 }, size: { w: 80, h: 40 } });
      ctx.store.add(n1);
      ctx.store.add(n2);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(300, 300), ctx);
      tool.onPointerUp(pt(300, 300), ctx);
      expect(tool.selectedIds).toHaveLength(2);

      tool.onPointerDown(pt(60, 60), ctx);
      tool.onPointerMove(pt(70, 70), ctx);
      tool.onPointerUp(pt(70, 70), ctx);

      expect(ctx.store.getById(n1.id)?.position).toEqual({ x: 60, y: 60 });
      expect(ctx.store.getById(n2.id)?.position).toEqual({ x: 210, y: 210 });
    });
  });

  describe('marquee selection', () => {
    it('selects elements within drag rectangle', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 50, y: 50 }, size: { w: 100, h: 60 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(200, 200), ctx);
      tool.onPointerUp(pt(200, 200), ctx);

      expect(tool.selectedIds).toEqual([note.id]);
    });

    it('marquee selects a rotated element by its visible footprint', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 20 } });
      note.rotation = Math.PI / 2;
      ctx.store.add(note);
      // Visible footprint of the 90°-rotated note: x∈[40,60], y∈[-40,60].
      // Start the marquee below the footprint (45,-100) so it begins on empty
      // space (not a click-select), then drag to (55,-10): the marquee rect
      // x∈[45,55], y∈[-100,-10] overlaps the rotated footprint but is fully
      // above the unrotated AABB (y∈[0,20]).
      tool.onPointerDown(pt(45, -100), ctx);
      tool.onPointerMove(pt(55, -10), ctx);
      tool.onPointerUp(pt(55, -10), ctx);

      expect(tool.selectedIds).toEqual([note.id]);
    });

    it('selects multiple elements within marquee', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const n1 = createNote({ position: { x: 50, y: 50 }, size: { w: 80, h: 40 } });
      const n2 = createNote({ position: { x: 200, y: 200 }, size: { w: 80, h: 40 } });
      ctx.store.add(n1);
      ctx.store.add(n2);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(300, 300), ctx);
      tool.onPointerUp(pt(300, 300), ctx);

      expect(tool.selectedIds).toHaveLength(2);
      expect(tool.selectedIds).toContain(n1.id);
      expect(tool.selectedIds).toContain(n2.id);
    });

    it('does not select elements outside marquee', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const inside = createNote({ position: { x: 50, y: 50 }, size: { w: 40, h: 40 } });
      const outside = createNote({ position: { x: 500, y: 500 }, size: { w: 40, h: 40 } });
      ctx.store.add(inside);
      ctx.store.add(outside);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);
      tool.onPointerUp(pt(100, 100), ctx);

      expect(tool.selectedIds).toEqual([inside.id]);
    });

    it('selects arrows by marquee', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const arrow = createArrow({ from: { x: 20, y: 20 }, to: { x: 80, y: 80 } });
      ctx.store.add(arrow);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);
      tool.onPointerUp(pt(100, 100), ctx);

      expect(tool.selectedIds).toEqual([arrow.id]);
    });

    it('selects strokes by marquee', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const stroke = createStroke({
        points: [
          { x: 10, y: 10, pressure: 0.5 },
          { x: 50, y: 50, pressure: 0.5 },
        ],
      });
      ctx.store.add(stroke);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(60, 60), ctx);
      tool.onPointerUp(pt(60, 60), ctx);

      expect(tool.selectedIds).toEqual([stroke.id]);
    });

    it('works with reverse drag direction (bottom-right to top-left)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 50, y: 50 }, size: { w: 40, h: 40 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(200, 200), ctx);
      tool.onPointerMove(pt(0, 0), ctx);
      tool.onPointerUp(pt(0, 0), ctx);

      expect(tool.selectedIds).toEqual([note.id]);
    });

    it('marquee on empty canvas results in empty selection', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(500, 500), ctx);
      tool.onPointerUp(pt(500, 500), ctx);

      expect(tool.selectedIds).toEqual([]);
    });

    it('requests render during marquee drag', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);

      expect(ctx.requestRender).toHaveBeenCalled();
    });

    it('marquee drag requests overlay-only renders', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();

      tool.onPointerDown(pt(0, 0), ctx);
      vi.mocked(ctx.requestRender).mockClear();
      tool.onPointerMove(pt(50, 50), ctx);
      tool.onPointerMove(pt(100, 100), ctx);

      expect(ctx.requestOverlayRender).toHaveBeenCalledTimes(2);
      expect(ctx.requestRender).not.toHaveBeenCalled();
    });

    it('clears marquee state after pointer up', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);
      tool.onPointerUp(pt(100, 100), ctx);

      expect(tool.isMarqueeActive).toBe(false);
    });
  });

  describe('resize', () => {
    it('resizes a note from the SE handle', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      // Select the note
      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      expect(tool.selectedIds).toEqual([note.id]);

      // Drag the SE corner (300, 200) by (+20, +30)
      tool.onPointerDown(pt(300, 200), ctx);
      tool.onPointerMove(pt(320, 230), ctx);
      tool.onPointerUp(pt(320, 230), ctx);

      const updated = ctx.store.getById(note.id) as NoteElement;
      expect(updated.size.w).toBe(220);
      expect(updated.size.h).toBe(130);
      expect(updated.position).toEqual({ x: 100, y: 100 });
    });

    it('resizes a note from the NW handle', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      // Drag the NW corner (100, 100) by (-10, -20)
      tool.onPointerDown(pt(100, 100), ctx);
      tool.onPointerMove(pt(90, 80), ctx);
      tool.onPointerUp(pt(90, 80), ctx);

      const updated = ctx.store.getById(note.id) as NoteElement;
      expect(updated.size.w).toBe(210);
      expect(updated.size.h).toBe(120);
      expect(updated.position).toEqual({ x: 90, y: 80 });
    });

    it('clamps a bound rectangle resize at its rewrapped height and recenters its text', () => {
      setTextMeasurer(() => 20);
      try {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const rectangle = {
          ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 60 } }),
          id: 'rectangle',
        };
        const text = {
          ...createBoundText(rectangle, { text: 'a b c d e f' }),
          id: 'text',
          position: { x: 8, y: 16 },
          size: { w: 84, h: 28 },
        };
        ctx.store.add(rectangle);
        ctx.store.add(text, { origin: 'remote' });

        tool.setSelection([rectangle.id]);
        tool.onPointerDown(pt(0, 0), ctx);
        tool.onPointerMove(pt(40, 40), ctx);
        tool.onPointerUp(pt(40, 40), ctx);

        const resized = ctx.store.getById(rectangle.id);
        const laidOut = ctx.store.getById(text.id);
        expect(resized).toMatchObject({ position: { x: 40, y: -94.4 }, size: { w: 60, h: 154.4 } });
        expect(laidOut).toMatchObject({ position: { x: 48, y: -86.4 }, size: { w: 44, h: 138.4 } });
      } finally {
        setTextMeasurer(null);
      }
    });

    it('enforces minimum size', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 50, h: 50 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(120, 120), ctx);
      tool.onPointerUp(pt(120, 120), ctx);

      // Try to shrink SE corner by a huge amount
      tool.onPointerDown(pt(150, 150), ctx);
      tool.onPointerMove(pt(50, 50), ctx);
      tool.onPointerUp(pt(50, 50), ctx);

      const updated = ctx.store.getById(note.id) as NoteElement;
      expect(updated.size.w).toBeGreaterThanOrEqual(20);
      expect(updated.size.h).toBeGreaterThanOrEqual(20);
    });

    it('resizes a note from the NE handle', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      // Drag the NE corner (300, 100) by (+15, -10)
      tool.onPointerDown(pt(300, 100), ctx);
      tool.onPointerMove(pt(315, 90), ctx);
      tool.onPointerUp(pt(315, 90), ctx);

      const updated = ctx.store.getById(note.id) as NoteElement;
      expect(updated.size.w).toBe(215);
      expect(updated.size.h).toBe(110);
      expect(updated.position.x).toBe(100);
      expect(updated.position.y).toBe(90);
    });

    it('resizes a note from the SW handle', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      // Drag the SW corner (100, 200) by (-10, +20)
      tool.onPointerDown(pt(100, 200), ctx);
      tool.onPointerMove(pt(90, 220), ctx);
      tool.onPointerUp(pt(90, 220), ctx);

      const updated = ctx.store.getById(note.id) as NoteElement;
      expect(updated.size.w).toBe(210);
      expect(updated.size.h).toBe(120);
      expect(updated.position.x).toBe(90);
      expect(updated.position.y).toBe(100);
    });

    it('resizes an image element preserving aspect ratio by default', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const img = createImage({
        position: { x: 50, y: 50 },
        size: { w: 100, h: 80 },
        src: 'data:image/png;base64,abc',
      });
      ctx.store.add(img);

      tool.onPointerDown(pt(80, 70), ctx);
      tool.onPointerUp(pt(80, 70), ctx);

      // Drag SE corner (150, 130) by (+30, +20)
      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerMove(pt(180, 150), ctx);
      tool.onPointerUp(pt(180, 150), ctx);

      const updated = ctx.store.getById(img.id) as ImageElement;
      // Original aspect ratio 1.25 (100/80). Width dominant (|30| >= |20|): w=130, h=130/1.25=104
      expect(updated.size.w).toBe(130);
      expect(updated.size.h).toBe(104);
    });

    it('does not resize locked elements', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({
        position: { x: 100, y: 100 },
        size: { w: 200, h: 100 },
        locked: true,
      });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      tool.onPointerDown(pt(300, 200), ctx);
      tool.onPointerMove(pt(320, 230), ctx);
      tool.onPointerUp(pt(320, 230), ctx);

      const updated = ctx.store.getById(note.id) as NoteElement;
      expect(updated.size.w).toBe(200);
      expect(updated.size.h).toBe(100);
    });

    it('does not show resize handles for strokes', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const stroke = createStroke({
        points: [
          { x: 10, y: 10, pressure: 0.5 },
          { x: 50, y: 50, pressure: 0.5 },
        ],
      });
      ctx.store.add(stroke);

      // Marquee select the stroke
      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(60, 60), ctx);
      tool.onPointerUp(pt(60, 60), ctx);
      expect(tool.selectedIds).toEqual([stroke.id]);

      // Clicking near a corner should not trigger resize (no handles on strokes)
      tool.onPointerDown(pt(10, 10), ctx);
      // Should be hitTest → re-select, not resize
      tool.onPointerUp(pt(10, 10), ctx);
      expect(tool.selectedIds).toEqual([stroke.id]);
    });

    describe('shift-constrain resize', () => {
      it('maintains aspect ratio when shift is held during SE resize', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
        ctx.store.add(note);

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerUp(pt(150, 130), ctx);

        // Drag SE corner with shift — width dominant
        tool.onPointerDown(pt(300, 200), ctx);
        tool.onPointerMove(shiftPt(350, 210), ctx);
        tool.onPointerUp(shiftPt(350, 210), ctx);

        const updated = ctx.store.getById(note.id) as NoteElement;
        // Original aspect ratio is 2:1 (200/100)
        // Width grew by 50, so w=250, h should be 250/2 = 125
        expect(updated.size.w).toBe(250);
        expect(updated.size.h).toBe(125);
        expect(updated.position).toEqual({ x: 100, y: 100 });
      });

      it('maintains aspect ratio when height is the dominant axis', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const note = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 200 } });
        ctx.store.add(note);

        tool.onPointerDown(pt(120, 180), ctx);
        tool.onPointerUp(pt(120, 180), ctx);

        // Drag SE corner with shift — height dominant
        tool.onPointerDown(pt(200, 300), ctx);
        tool.onPointerMove(shiftPt(210, 400), ctx);
        tool.onPointerUp(shiftPt(400, 400), ctx);

        const updated = ctx.store.getById(note.id) as NoteElement;
        // Original ratio 0.5 (100/200). Height grew by 100, h=300, w = 300 * 0.5 = 150
        expect(updated.size.h).toBe(300);
        expect(updated.size.w).toBe(150);
      });

      it('maintains aspect ratio from NW handle', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
        ctx.store.add(note);

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerUp(pt(150, 130), ctx);

        // Drag NW corner with shift
        tool.onPointerDown(pt(100, 100), ctx);
        tool.onPointerMove(shiftPt(60, 90), ctx);
        tool.onPointerUp(shiftPt(60, 90), ctx);

        const updated = ctx.store.getById(note.id) as NoteElement;
        // Width grew by 40 (dx=-40, nw: w -= dx → w=240), h should be 240/2 = 120
        expect(updated.size.w).toBe(240);
        expect(updated.size.h).toBe(120);
      });

      it('does not constrain when shift is not held', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
        ctx.store.add(note);

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerUp(pt(150, 130), ctx);

        tool.onPointerDown(pt(300, 200), ctx);
        tool.onPointerMove(pt(350, 210), ctx);
        tool.onPointerUp(pt(350, 210), ctx);

        const updated = ctx.store.getById(note.id) as NoteElement;
        expect(updated.size.w).toBe(250);
        expect(updated.size.h).toBe(110);
      });

      it('still enforces minimum size after constraint', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
        ctx.store.add(note);

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerUp(pt(150, 130), ctx);

        // Drag SE corner hugely negative with shift
        tool.onPointerDown(pt(300, 200), ctx);
        tool.onPointerMove(shiftPt(50, 50), ctx);
        tool.onPointerUp(shiftPt(50, 50), ctx);

        const updated = ctx.store.getById(note.id) as NoteElement;
        expect(updated.size.w).toBeGreaterThanOrEqual(20);
        expect(updated.size.h).toBeGreaterThanOrEqual(20);
      });
    });

    describe('image aspect-ratio default lock', () => {
      it('locks ratio from NW handle with the SE corner anchored', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const img = createImage({
          position: { x: 100, y: 100 },
          size: { w: 200, h: 100 },
          src: 'data:image/png;base64,abc',
        });
        ctx.store.add(img);

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerUp(pt(150, 130), ctx);

        // NW corner at (100,100); drag +50/+10 — width dominant: w 200→150, h = 150/2 = 75
        tool.onPointerDown(pt(100, 100), ctx);
        tool.onPointerMove(pt(150, 110), ctx);
        tool.onPointerUp(pt(150, 110), ctx);

        const updated = ctx.store.getById(img.id) as ImageElement;
        expect(updated.size.w).toBe(150);
        expect(updated.size.h).toBe(75);
        // SE corner (300, 200) anchored: position = (300-150, 200-75)
        expect(updated.position).toEqual({ x: 150, y: 125 });
      });

      it('shift inverts to free resize for images', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const img = createImage({
          position: { x: 50, y: 50 },
          size: { w: 100, h: 80 },
          src: 'data:image/png;base64,abc',
        });
        ctx.store.add(img);

        tool.onPointerDown(pt(80, 70), ctx);
        tool.onPointerUp(pt(80, 70), ctx);

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerMove(shiftPt(180, 150), ctx);
        tool.onPointerUp(shiftPt(180, 150), ctx);

        const updated = ctx.store.getById(img.id) as ImageElement;
        expect(updated.size.w).toBe(130);
        expect(updated.size.h).toBe(100);
      });

      it('locks ratio for a rotated image without shift', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const img = createImage({
          position: { x: 100, y: 100 },
          size: { w: 200, h: 100 },
          src: 'data:image/png;base64,abc',
        });
        ctx.store.add(img);
        ctx.store.update(img.id, { rotation: Math.PI / 4 });

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerUp(pt(150, 130), ctx);

        // grab SE handle at its rotated world position: center (200,150), local (100,50) → world ≈ (235.36, 256.07)
        const se = {
          x: 200 + (100 * Math.SQRT1_2 - 50 * Math.SQRT1_2),
          y: 150 + (100 * Math.SQRT1_2 + 50 * Math.SQRT1_2),
        };
        tool.onPointerDown(pt(se.x, se.y), ctx);
        // move along local +x by 40 world units: world delta = R(π/4)·(40,0)
        tool.onPointerMove(pt(se.x + 40 * Math.SQRT1_2, se.y + 40 * Math.SQRT1_2), ctx);
        tool.onPointerUp(pt(se.x + 40 * Math.SQRT1_2, se.y + 40 * Math.SQRT1_2), ctx);

        const updated = ctx.store.getById(img.id) as ImageElement;
        // local dw=40 dominant → w=240, h = 240/2 = 120
        expect(updated.size.w).toBeCloseTo(240);
        expect(updated.size.h).toBeCloseTo(120);
      });

      it('keeps free default resize for non-image elements', () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const shape = createShape({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
        ctx.store.add(shape);

        tool.onPointerDown(pt(150, 130), ctx);
        tool.onPointerUp(pt(150, 130), ctx);

        tool.onPointerDown(pt(300, 200), ctx);
        tool.onPointerMove(pt(350, 210), ctx);
        tool.onPointerUp(pt(350, 210), ctx);

        const updated = ctx.store.getById(shape.id) as ShapeElement;
        expect(updated.size.w).toBe(250);
        expect(updated.size.h).toBe(110);
      });
    });
  });

  describe('snap-to-grid dragging', () => {
    it('drags with footprint-aware snap (8×4 cell note on a 24-unit grid)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.constraintService = makeSnapProxy(24);

      const note = createNote({ position: { x: 10, y: 10 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      // Select the note by clicking on it, then drag
      tool.onPointerDown(pt(10, 10), ctx);
      tool.onPointerMove(pt(60, 60), ctx);
      tool.onPointerUp(pt(60, 60), ctx);

      const moved = ctx.store.getById(note.id);
      // lastWorld snapPoint(10,10,24)=(0,0); world snapPoint(60,60,24)=(72,72); delta=(72,72).
      // Centre before re-snap: (110+72, 60+72)=(182,132). Footprint cells: round(200/24)=8, round(100/24)=4.
      // Both even → intersection snap: round(182/24)=8 → 192; round(132/24)=6 → 144.
      // Snapped centre=(192,144), position=(192-100, 144-50)=(92, 94).
      expect(moved?.position).toEqual({ x: 92, y: 94 });
    });

    it('snaps element center to grid when gridType is set', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.constraintService = makeSnapProxy(50, 'square');

      const note = createNote({ position: { x: 10, y: 10 }, size: { w: 100, h: 80 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(50, 40), ctx);
      tool.onPointerMove(pt(80, 70), ctx);
      tool.onPointerUp(pt(80, 70), ctx);

      const moved = ctx.store.getById(note.id);
      expect(moved).toBeDefined();
    });

    it('does not snap when snap is disabled', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();

      const note = createNote({ position: { x: 10, y: 10 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(10, 10), ctx);
      tool.onPointerMove(pt(55, 55), ctx);
      tool.onPointerUp(pt(55, 55), ctx);

      const moved = ctx.store.getById(note.id);
      expect(moved?.position).toEqual({ x: 55, y: 55 });
    });

    describe('grid drag keeps the cell footprint centred', () => {
      const grid: Partial<ToolContext> = { constraintService: makeSnapProxy(40, 'square') };
      function dragImage(
        size: { w: number; h: number },
        from: Point,
        to: Point,
        ctxOverrides: Partial<ToolContext> = grid,
        position: Point = { x: 0, y: 0 },
      ) {
        const tool = new SelectTool();
        const ctx = makeCtx(ctxOverrides);
        const img = createImage({ position, size, src: 'x' });
        ctx.store.add(img);
        tool.onPointerDown(pt(from.x, from.y), ctx);
        tool.onPointerMove(pt(from.x + 5, from.y), ctx);
        tool.onPointerMove(pt(to.x, to.y), ctx);
        tool.onPointerUp(pt(to.x, to.y), ctx);
        const moved = ctx.store.getById(img.id);
        if (!moved) throw new Error('image lost');
        return moved.position;
      }

      it('1×1 stays cell-centred (old code parked it on an intersection)', () => {
        expect(dragImage({ w: 40, h: 40 }, { x: 20, y: 20 }, { x: 100, y: 60 })).toEqual({
          x: 80,
          y: 40,
        });
      });
      it('2×2 sits on an intersection', () => {
        expect(dragImage({ w: 80, h: 80 }, { x: 40, y: 40 }, { x: 120, y: 80 })).toEqual({
          x: 80,
          y: 40,
        });
      });
      it('1×2 centres on X and sits on an intersection on Y', () => {
        expect(dragImage({ w: 40, h: 80 }, { x: 20, y: 40 }, { x: 100, y: 80 })).toEqual({
          x: 80,
          y: 40,
        });
      });
      it('2×1 sits on an intersection on X and centres on Y', () => {
        expect(dragImage({ w: 80, h: 40 }, { x: 40, y: 20 }, { x: 120, y: 60 })).toEqual({
          x: 80,
          y: 40,
        });
      });
      it('hex grids are unchanged (hex centre snapping)', () => {
        const pos = dragImage(
          { w: 40, h: 40 },
          { x: 0, y: 0 },
          { x: 140, y: 0 },
          {
            constraintService: makeSnapProxy(40, 'hex', 'pointy'),
          },
        );
        // Pointy hex, cellSize 40: hexW = √3·40 ≈ 69.28. The first move re-snaps the centre (20,20) to hex
        // centre (0,0); the pointer delta from (0,0) to (140,0) is snapToHexCenter(140,0) − (0,0) = (138.56, 0);
        // the moved centre (138.56, 0) re-snaps to itself → position (118.56, −20).
        expect(pos.x).toBeCloseTo(118.56, 1);
        expect(pos.y).toBeCloseTo(-20, 1);
      });
      it('without a gridType the constraint service still re-centres 1×1 elements', () => {
        // Element centre starts at (25,25) — NOT a cell centre. Pointer-delta snap gives (80,40),
        // landing the centre at (105,65). The footprint branch then re-snaps the centre to the
        // cell centre (100,60) → position (80,40).
        expect(
          dragImage(
            { w: 40, h: 40 },
            { x: 25, y: 25 },
            { x: 100, y: 60 },
            { constraintService: makeSnapProxy(40) },
            { x: 5, y: 5 },
          ),
        ).toEqual({ x: 80, y: 40 });
      });
    });
  });

  describe('arrow binding', () => {
    it('updates bound arrow when dragging a note', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      const arrow = createArrow({
        from: { x: 50, y: 50 },
        to: { x: 300, y: 300 },
        fromBinding: { elementId: note.id },
      });
      ctx.store.add(arrow);
      ctx.store.add(note);

      // Select the note
      tool.onPointerDown(pt(50, 50), ctx);
      // Drag it 100px right
      tool.onPointerMove(pt(150, 50), ctx);
      tool.onPointerUp(pt(150, 50), ctx);

      const updatedArrow = ctx.store.getById(arrow.id);
      // Note moved from (0,0) to (100,0), center was (50,50) now (150,50)
      expect(updatedArrow?.type === 'arrow' && updatedArrow.from.x).toBe(150);
      expect(updatedArrow?.type === 'arrow' && updatedArrow.from.y).toBe(50);
    });

    it('does not move a bound arrow when dragged independently', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      const arrow = createArrow({
        from: { x: 50, y: 50 },
        to: { x: 300, y: 300 },
        fromBinding: { elementId: note.id },
      });
      ctx.store.add(arrow);
      ctx.store.add(note);

      // Select the arrow by clicking on its line
      tool.onPointerDown(pt(175, 175), ctx);
      // Try to drag it
      tool.onPointerMove(pt(200, 200), ctx);
      tool.onPointerUp(pt(200, 200), ctx);

      const updatedArrow = ctx.store.getById(arrow.id);
      // Arrow should stay in place and keep its binding
      expect(updatedArrow?.type === 'arrow' && updatedArrow.fromBinding?.elementId).toBe(note.id);
      expect(updatedArrow?.type === 'arrow' && updatedArrow.from.x).toBe(50);
    });

    it('updates bound arrows when resizing an element', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      const arrow = createArrow({
        from: { x: 200, y: 150 },
        to: { x: 400, y: 400 },
        fromBinding: { elementId: note.id },
      });
      ctx.store.add(arrow);
      ctx.store.add(note);

      // Select the note
      tool.onPointerDown(pt(200, 150), ctx);
      tool.onPointerUp(pt(200, 150), ctx);

      // Resize from SE corner (300, 200) by (+50, 0) — width goes to 250
      tool.onPointerDown(pt(300, 200), ctx);
      tool.onPointerMove(pt(350, 200), ctx);
      tool.onPointerUp(pt(350, 200), ctx);

      // Center was (200, 150), after resize to width 250 -> center is (225, 150)
      const updatedArrow = ctx.store.getById(arrow.id);
      expect(updatedArrow?.type === 'arrow' && updatedArrow.from.x).toBe(225);
      expect(updatedArrow?.type === 'arrow' && updatedArrow.from.y).toBe(150);
    });
  });

  describe('layer-aware hit testing', () => {
    it('skips elements on hidden layers', () => {
      const tool = new SelectTool();
      const store = new ElementStore();
      const note = createNote({ position: { x: 50, y: 50 }, layerId: 'hidden-layer' });
      store.add(note);

      const ctx: ToolContext = {
        camera: new Camera(),
        store,
        requestRender: vi.fn(),
        requestOverlayRender: vi.fn(),
        isLayerVisible: (id: string) => id !== 'hidden-layer',
        isLayerLocked: () => false,
        activeLayerId: 'visible-layer',
      };

      tool.onPointerDown(pt(55, 55), ctx);
      tool.onPointerUp(pt(55, 55), ctx);
      expect(tool.selectedIds).toEqual([]);
    });

    it('skips elements on locked layers', () => {
      const tool = new SelectTool();
      const store = new ElementStore();
      const note = createNote({ position: { x: 50, y: 50 }, layerId: 'locked-layer' });
      store.add(note);

      const ctx: ToolContext = {
        camera: new Camera(),
        store,
        requestRender: vi.fn(),
        requestOverlayRender: vi.fn(),
        isLayerVisible: () => true,
        isLayerLocked: (id: string) => id === 'locked-layer',
        activeLayerId: 'other-layer',
      };

      tool.onPointerDown(pt(55, 55), ctx);
      tool.onPointerUp(pt(55, 55), ctx);
      expect(tool.selectedIds).toEqual([]);
    });
  });

  describe('layer-aware marquee selection', () => {
    it('skips elements on hidden layers during marquee', () => {
      const tool = new SelectTool();
      const store = new ElementStore();
      const note = createNote({ position: { x: 50, y: 50 }, layerId: 'hidden-layer' });
      store.add(note);

      const ctx = makeCtx({
        store,
        isLayerVisible: (id: string) => id !== 'hidden-layer',
        isLayerLocked: () => false,
        activeLayerId: 'visible-layer',
      });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(500, 500), ctx);
      tool.onPointerUp(pt(500, 500), ctx);
      expect(tool.selectedIds).toEqual([]);
    });

    it('skips elements on locked layers during marquee', () => {
      const tool = new SelectTool();
      const store = new ElementStore();
      const note = createNote({ position: { x: 50, y: 50 }, layerId: 'locked-layer' });
      store.add(note);

      const ctx = makeCtx({
        store,
        isLayerVisible: () => true,
        isLayerLocked: (id: string) => id === 'locked-layer',
        activeLayerId: 'other-layer',
      });

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(500, 500), ctx);
      tool.onPointerUp(pt(500, 500), ctx);
      expect(tool.selectedIds).toEqual([]);
    });
  });

  describe('cursors', () => {
    it('shows resize cursor when hovering over a handle', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onActivate(ctx);
      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      setCursor.mockClear();

      // Hover over SE handle (300, 200)
      tool.onHover?.(pt(300, 200), ctx);

      expect(setCursor).toHaveBeenCalledWith('nwse-resize');
    });

    it('shows move cursor when hovering over an element', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onActivate(ctx);
      tool.onHover?.(pt(150, 130), ctx);

      expect(setCursor).toHaveBeenCalledWith('move');
    });

    it('shows default cursor when hovering over empty space', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });

      tool.onActivate(ctx);
      tool.onHover?.(pt(500, 500), ctx);

      expect(setCursor).toHaveBeenCalledWith('default');
    });

    it('shows resize cursor during active resize', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      setCursor.mockClear();

      // Start dragging SE handle
      tool.onPointerDown(pt(300, 200), ctx);
      tool.onPointerMove(pt(320, 220), ctx);

      expect(setCursor).toHaveBeenCalledWith('nwse-resize');
    });

    it('resets cursor on pointer up', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      setCursor.mockClear();

      tool.onPointerDown(pt(300, 200), ctx);
      tool.onPointerMove(pt(320, 220), ctx);
      tool.onPointerUp(pt(320, 220), ctx);

      expect(setCursor).toHaveBeenLastCalledWith('default');
    });

    it('resets cursor on deactivate', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });

      tool.onActivate(ctx);
      tool.onDeactivate(ctx);

      expect(setCursor).toHaveBeenCalledWith('default');
    });

    it('shows arrow handle cursor when hovering over arrow handle', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });
      const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 200, y: 0 } });
      ctx.store.add(arrow);

      tool.onActivate(ctx);
      tool.onPointerDown(pt(100, 0), ctx);
      tool.onPointerUp(pt(100, 0), ctx);
      expect(tool.selectedIds).toEqual([arrow.id]);
      setCursor.mockClear();

      tool.onHover?.(pt(0, 0), ctx);

      expect(setCursor).toHaveBeenCalledWith('crosshair');
    });
  });

  describe('renderOverlay', () => {
    function mockCanvas(): CanvasRenderingContext2D {
      return {
        save: vi.fn(),
        restore: vi.fn(),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
        setLineDash: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    }

    it('draws selection box around selected element', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      const canvas = mockCanvas();
      tool.renderOverlay?.(canvas);

      expect(canvas.setLineDash).toHaveBeenCalled();
      expect(canvas.strokeRect).toHaveBeenCalled();
    });

    it('draws resize handles for sized elements', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);

      const canvas = mockCanvas();
      tool.renderOverlay?.(canvas);

      // 1 selection box stroke + 4 handle fills + 4 handle strokes = many calls
      expect(canvas.fillRect).toHaveBeenCalled();
      const fillCalls = (canvas.fillRect as ReturnType<typeof vi.fn>).mock.calls.length;
      expect(fillCalls).toBeGreaterThanOrEqual(4);
    });

    it('does not render overlay with no selection', () => {
      const tool = new SelectTool();
      const canvas = mockCanvas();

      tool.renderOverlay?.(canvas);

      expect(canvas.strokeRect).not.toHaveBeenCalled();
    });

    it('a selected line draws 2 endpoint circles (arc x2) and no fillRect corner handles', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const line = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'line',
      });
      ctx.store.add(line);
      tool.onActivate(ctx);
      tool.setSelection([line.id]);

      const canvas = {
        save: vi.fn(),
        restore: vi.fn(),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
        setLineDash: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
      tool.renderOverlay?.(canvas);

      expect((canvas.arc as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
      expect(canvas.fillRect).not.toHaveBeenCalled();
    });

    it('a selected rectangle draws 4 corner handles (fillRect x4) and no arc', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const rect = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'rectangle',
      });
      ctx.store.add(rect);
      tool.onActivate(ctx);
      tool.setSelection([rect.id]);

      const canvas = {
        save: vi.fn(),
        restore: vi.fn(),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
        setLineDash: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
      tool.renderOverlay?.(canvas);

      // 4 square corner handles (fillRect); the lone rotate handle is a circle (arc, not fillRect)
      const fillCalls = (canvas.fillRect as ReturnType<typeof vi.fn>).mock.calls.length;
      expect(fillCalls).toBe(4);
      expect((canvas.arc as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    });

    it('does not leak solid line-dash onto a co-selected element (line before rect)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const line = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'line',
      });
      const rect = createShape({
        position: { x: 200, y: 0 },
        size: { w: 50, h: 50 },
        shape: 'rectangle',
      });
      ctx.store.add(line);
      ctx.store.add(rect);
      tool.onActivate(ctx);
      tool.setSelection([line.id, rect.id]);

      // Track the active line-dash at the moment strokeRect (the dashed selection box) is called.
      let currentDash: number[] = [];
      const dashAtStrokeRect: number[][] = [];
      const canvas = {
        save: vi.fn(),
        restore: vi.fn(),
        strokeRect: vi.fn(() => dashAtStrokeRect.push([...currentDash])),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
        setLineDash: vi.fn((d: number[]) => {
          currentDash = d;
        }),
      } as unknown as CanvasRenderingContext2D;
      tool.renderOverlay?.(canvas);

      // The rect's selection box (first strokeRect, drawn before its solid corner handles)
      // must be dashed, not solid — i.e. the line branch's setLineDash([]) didn't leak.
      expect(dashAtStrokeRect[0]?.length).toBeGreaterThan(0);
    });

    it('draws marquee rectangle while dragging on empty space', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const canvas = mockCanvas();

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);
      tool.renderOverlay?.(canvas);

      expect(canvas.strokeRect).toHaveBeenCalled();
      expect(canvas.fillRect).toHaveBeenCalled();
    });

    it('draws arrow drag target highlight when dragging arrow handle near element', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 200, y: 200 }, size: { w: 100, h: 100 } });
      const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 400, y: 400 } });
      ctx.store.add(note);
      ctx.store.add(arrow);

      tool.onActivate(ctx);

      tool.onPointerDown(pt(200, 200), ctx);
      tool.onPointerUp(pt(200, 200), ctx);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerUp(pt(0, 0), ctx);
      expect(tool.selectedIds).toEqual([arrow.id]);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(210, 210), ctx);

      const canvas = {
        save: vi.fn(),
        restore: vi.fn(),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
        setLineDash: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
      tool.renderOverlay?.(canvas);

      const strokeRectCalls = (canvas.strokeRect as ReturnType<typeof vi.fn>).mock.calls.length;
      expect(strokeRectCalls).toBeGreaterThanOrEqual(1);
    });

    it('renders binding highlights for selected bound arrow', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      const arrow = createArrow({
        from: { x: 50, y: 50 },
        to: { x: 300, y: 300 },
        fromBinding: { elementId: note.id },
      });
      ctx.store.add(note);
      ctx.store.add(arrow);

      tool.onActivate(ctx);

      tool.onPointerDown(pt(175, 175), ctx);
      tool.onPointerUp(pt(175, 175), ctx);
      expect(tool.selectedIds).toEqual([arrow.id]);

      const canvas = {
        save: vi.fn(),
        restore: vi.fn(),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
        setLineDash: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
      tool.renderOverlay?.(canvas);

      const strokeRectCalls = (canvas.strokeRect as ReturnType<typeof vi.fn>).mock.calls.length;
      expect(strokeRectCalls).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Shift+drag adds', () => {
    function setup() {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createShape({
        shape: 'rectangle',
        position: { x: 0, y: 0 },
        size: { w: 20, h: 20 },
      });
      const b = createShape({
        shape: 'rectangle',
        position: { x: 100, y: 100 },
        size: { w: 20, h: 20 },
      });
      ctx.store.add(a);
      ctx.store.add(b);
      tool.onPointerDown(pt(10, 10), ctx);
      tool.onPointerUp(pt(10, 10), ctx);
      return { tool, ctx, a, b };
    }

    it('adds what a Shift marquee hits to the selection', () => {
      const { tool, ctx, a, b } = setup();
      tool.onPointerDown(shiftPt(90, 90), ctx);
      tool.onPointerMove(shiftPt(130, 130), ctx);
      tool.onPointerUp(shiftPt(130, 130), ctx);
      expect(tool.selectedIds).toEqual([a.id, b.id]);
    });

    it('replaces the selection with a plain marquee', () => {
      const { tool, ctx, b } = setup();
      tool.onPointerDown(pt(90, 90), ctx);
      tool.onPointerMove(pt(130, 130), ctx);
      tool.onPointerUp(pt(130, 130), ctx);
      expect(tool.selectedIds).toEqual([b.id]);
    });

    it('keeps the selection when a Shift marquee hits nothing', () => {
      const { tool, ctx, a } = setup();
      tool.onPointerDown(shiftPt(300, 300), ctx);
      tool.onPointerMove(shiftPt(400, 400), ctx);
      tool.onPointerUp(shiftPt(400, 400), ctx);
      expect(tool.selectedIds).toEqual([a.id]);
    });

    it('does not repeat an id the Shift marquee hits again', () => {
      const { tool, ctx, a, b } = setup();
      tool.onPointerDown(shiftPt(-30, -30), ctx);
      tool.onPointerMove(shiftPt(130, 130), ctx);
      tool.onPointerUp(shiftPt(130, 130), ctx);
      expect(tool.selectedIds).toEqual([a.id, b.id]);
    });
  });

  describe('lasso', () => {
    function altPt(x: number, y: number): PointerState {
      return { ...pt(x, y), altKey: true };
    }

    function drag(
      tool: SelectTool,
      ctx: ToolContext,
      make: (x: number, y: number) => PointerState,
      path: [number, number][],
    ): void {
      const [first, ...rest] = path;
      if (!first) return;
      tool.onPointerDown(make(...first), ctx);
      for (const p of rest) tool.onPointerMove(make(...p), ctx);
      const last = rest[rest.length - 1] ?? first;
      tool.onPointerUp(make(...last), ctx);
    }

    const triangle: [number, number][] = [
      [120, 0],
      [120, 120],
      [0, 120],
    ];

    function cornerSetup() {
      const ctx = makeCtx();
      const el = createShape({
        shape: 'rectangle',
        position: { x: 0, y: 0 },
        size: { w: 20, h: 20 },
      });
      ctx.store.add(el);
      return { ctx, el };
    }

    it('Alt+drag selects an element whose centre the lasso encloses', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const el = createShape({
        shape: 'rectangle',
        position: { x: 60, y: 0 },
        size: { w: 20, h: 20 },
      });
      ctx.store.add(el);
      drag(tool, ctx, altPt, [
        [0, 0],
        [200, 0],
        [0, 200],
      ]);
      expect(tool.selectedIds).toEqual([el.id]);
    });

    it('a plain drag is a rectangle and Alt+drag a lasso by default', () => {
      const rectTool = new SelectTool();
      const r = cornerSetup();
      drag(rectTool, r.ctx, pt, triangle);
      expect(rectTool.selectedIds).toEqual([r.el.id]);

      const lassoTool = new SelectTool();
      const l = cornerSetup();
      drag(lassoTool, l.ctx, altPt, triangle);
      expect(lassoTool.selectedIds).toEqual([]);
    });

    it("with marquee 'lasso' a plain drag is a lasso and Alt+drag a rectangle", () => {
      const lassoTool = new SelectTool({ marquee: 'lasso' });
      const l = cornerSetup();
      drag(lassoTool, l.ctx, pt, triangle);
      expect(lassoTool.selectedIds).toEqual([]);

      const rectTool = new SelectTool({ marquee: 'lasso' });
      const r = cornerSetup();
      drag(rectTool, r.ctx, altPt, triangle);
      expect(rectTool.selectedIds).toEqual([r.el.id]);
    });

    it('setMarquee notifies once per real change until unsubscribed', () => {
      const tool = new SelectTool();
      const listener = vi.fn();
      const off = tool.onOptionsChange(listener);
      tool.setMarquee('lasso');
      expect(tool.getOptions().marquee).toBe('lasso');
      expect(listener).toHaveBeenCalledTimes(1);
      tool.setMarquee('lasso');
      expect(listener).toHaveBeenCalledTimes(1);
      off();
      tool.setMarquee('rect');
      expect(tool.getOptions().marquee).toBe('rect');
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('renderOverlay draws the lasso dashed with one stroke and an 8 % fill', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      tool.onPointerDown(altPt(0, 0), ctx);
      tool.onPointerMove(altPt(200, 0), ctx);
      tool.onPointerMove(altPt(0, 200), ctx);
      const fillAlphas: number[] = [];
      const canvas = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(() => fillAlphas.push(canvas.globalAlpha)),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        setLineDash: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
      };
      tool.renderOverlay(canvas as unknown as CanvasRenderingContext2D);
      expect(canvas.setLineDash).toHaveBeenCalledWith([4, 4]);
      expect(canvas.stroke).toHaveBeenCalledTimes(1);
      expect(fillAlphas).toEqual([0.08]);
      expect(canvas.strokeRect).not.toHaveBeenCalled();
    });
  });

  describe('Shift+click multi-select', () => {
    it('adds element to selection with Shift+click', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note1 = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      const note2 = createNote({ position: { x: 400, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note1);
      ctx.store.add(note2);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      expect(tool.selectedIds).toEqual([note1.id]);

      tool.onPointerDown(shiftPt(450, 130), ctx);
      tool.onPointerUp(shiftPt(450, 130), ctx);
      expect(tool.selectedIds).toContain(note1.id);
      expect(tool.selectedIds).toContain(note2.id);
      expect(tool.selectedIds).toHaveLength(2);
    });

    it('removes element from selection with Shift+click', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note1 = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      const note2 = createNote({ position: { x: 400, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note1);
      ctx.store.add(note2);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      tool.onPointerDown(shiftPt(450, 130), ctx);
      tool.onPointerUp(shiftPt(450, 130), ctx);
      expect(tool.selectedIds).toHaveLength(2);

      tool.onPointerDown(shiftPt(150, 130), ctx);
      tool.onPointerUp(shiftPt(150, 130), ctx);
      expect(tool.selectedIds).toEqual([note2.id]);
    });

    it('removes the only selected element with Shift+click', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      expect(tool.selectedIds).toEqual([note.id]);

      tool.onPointerDown(shiftPt(150, 130), ctx);
      tool.onPointerUp(shiftPt(150, 130), ctx);
      expect(tool.selectedIds).toHaveLength(0);
    });

    it('clears selection when Shift+clicking empty area', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      expect(tool.selectedIds).toHaveLength(1);

      tool.onPointerDown(shiftPt(0, 0), ctx);
      tool.onPointerUp(shiftPt(0, 0), ctx);
      expect(tool.selectedIds).toHaveLength(0);
    });

    it('non-shift click replaces multi-selection', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note1 = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      const note2 = createNote({ position: { x: 400, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note1);
      ctx.store.add(note2);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      tool.onPointerDown(shiftPt(450, 130), ctx);
      tool.onPointerUp(shiftPt(450, 130), ctx);
      expect(tool.selectedIds).toHaveLength(2);

      tool.onPointerDown(pt(150, 130), ctx);
      tool.onPointerUp(pt(150, 130), ctx);
      expect(tool.selectedIds).toEqual([note1.id]);
    });
  });

  it('moves a locked three-level subtree equally for mouse, touch, and pen', () => {
    for (const pointerType of ['mouse', 'touch', 'pen'] as const) {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const parent = createNote({ position: { x: 100, y: 100 }, size: { w: 80, h: 60 } });
      const child = createNote({
        position: { x: 120, y: 120 },
        size: { w: 40, h: 20 },
        parentId: parent.id,
      });
      const grandchild = createNote({
        position: { x: 140, y: 140 },
        size: { w: 20, h: 10 },
        parentId: child.id,
        locked: true,
      });
      ctx.store.add(parent);
      ctx.store.add(child);
      ctx.store.add(grandchild);
      tool.onActivate(ctx);
      tool.setSelection([parent.id]);
      const start = { x: 110, y: 110, pressure: 0.5, pointerType, shiftKey: false };
      tool.onPointerDown(start, ctx);
      tool.onPointerMove({ ...start, x: 130, y: 125 }, ctx);
      tool.onPointerUp({ ...start, x: 130, y: 125 }, ctx);

      expect(ctx.store.getById(parent.id)?.position).toEqual({ x: 120, y: 115 });
      expect(ctx.store.getById(child.id)?.position).toEqual({ x: 140, y: 135 });
      expect(ctx.store.getById(grandchild.id)?.position).toEqual({ x: 160, y: 155 });
    }
  });

  it('does not drag a directly selected locked child', () => {
    const tool = new SelectTool();
    const ctx = makeCtx();
    const parent = createNote({ position: { x: 100, y: 100 }, size: { w: 80, h: 60 } });
    const child = createNote({
      position: { x: 120, y: 120 },
      size: { w: 40, h: 20 },
      parentId: parent.id,
      locked: true,
    });
    ctx.store.add(parent);
    ctx.store.add(child);
    tool.onActivate(ctx);
    tool.setSelection([child.id]);

    tool.onPointerDown(pt(130, 130), ctx);
    tool.onPointerMove(pt(150, 145), ctx);

    expect(ctx.store.getById(child.id)?.position).toEqual({ x: 120, y: 120 });
  });

  describe('nudgeSelection', () => {
    it('moves a parent, locked descendants, and an inherited bound arrow exactly once', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const parent = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      const child = createNote({
        position: { x: 20, y: 20 },
        size: { w: 40, h: 20 },
        parentId: parent.id,
      });
      const locked = createNote({
        position: { x: 30, y: 30 },
        size: { w: 20, h: 10 },
        parentId: child.id,
        locked: true,
      });
      const inherited = createArrow({
        position: { x: 10, y: 10 },
        from: { x: 10, y: 10 },
        to: { x: 20, y: 20 },
        parentId: parent.id,
      });
      inherited.fromBinding = { elementId: parent.id };
      const external = createArrow({ from: { x: 300, y: 300 }, to: { x: 50, y: 25 } });
      external.toBinding = { elementId: parent.id };
      ctx.store.add(parent);
      ctx.store.add(child);
      ctx.store.add(locked);
      ctx.store.add(inherited);
      ctx.store.add(external);
      tool.onActivate(ctx);
      tool.setSelection([child.id, parent.id]);

      expect(tool.nudgeSelection(10, 5, ctx)).toBe(true);
      expect(ctx.store.getById(parent.id)?.position).toEqual({ x: 10, y: 5 });
      expect(ctx.store.getById(child.id)?.position).toEqual({ x: 30, y: 25 });
      expect(ctx.store.getById(locked.id)?.position).toEqual({ x: 40, y: 35 });
      expect(ctx.store.getById(inherited.id)).toMatchObject({
        position: { x: 20, y: 15 },
        from: { x: 20, y: 15 },
        to: { x: 30, y: 25 },
      });
      expect(ctx.store.getVersion(inherited.id)).toBe(1);
      expect(ctx.store.getById(external.id)).toMatchObject({ to: { x: 60, y: 30 } });
      expect(ctx.store.getVersion(external.id)).toBe(1);
    });

    it('moves selected elements by the given delta', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 50 } });
      ctx.store.add(note);
      tool.onActivate(ctx);
      tool.setSelection([note.id]);

      const moved = tool.nudgeSelection(1, 0, ctx);

      expect(moved).toBe(true);
      expect(ctx.store.getById(note.id)?.position).toEqual({ x: 101, y: 100 });
    });

    it('skips locked elements and returns false when nothing moved', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 50 } });
      note.locked = true;
      ctx.store.add(note);
      tool.onActivate(ctx);
      tool.setSelection([note.id]);

      const moved = tool.nudgeSelection(0, -1, ctx);

      expect(moved).toBe(false);
      expect(ctx.store.getById(note.id)?.position).toEqual({ x: 100, y: 100 });
    });

    it('moves unbound arrows including their endpoints', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 100 } });
      ctx.store.add(arrow);
      tool.onActivate(ctx);
      tool.setSelection([arrow.id]);

      tool.nudgeSelection(5, 5, ctx);

      const moved = ctx.store.getById(arrow.id);
      if (moved?.type === 'arrow') {
        expect(moved.from).toEqual({ x: 5, y: 5 });
        expect(moved.to).toEqual({ x: 105, y: 105 });
      } else {
        expect.fail('arrow missing');
      }
    });

    it('updates arrows bound to a nudged element', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      const arrow = createArrow({ from: { x: 300, y: 300 }, to: { x: 50, y: 25 } });
      arrow.toBinding = { elementId: note.id };
      ctx.store.add(note);
      ctx.store.add(arrow);
      tool.onActivate(ctx);
      tool.setSelection([note.id]);

      tool.nudgeSelection(10, 0, ctx);

      // note moved to x=10, center = { x: 10 + 100/2, y: 0 + 50/2 } = { x: 60, y: 25 }
      const after = ctx.store.getById(arrow.id);
      if (after?.type === 'arrow') {
        expect(after.to).toEqual({ x: 60, y: 25 });
      } else {
        expect.fail('arrow missing');
      }
    });

    it('selection containing both a bound arrow and its target nudges arrow endpoint exactly once', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      const arrow = createArrow({ from: { x: 300, y: 300 }, to: { x: 50, y: 25 } });
      arrow.toBinding = { elementId: note.id };
      ctx.store.add(note);
      ctx.store.add(arrow);
      tool.onActivate(ctx);
      // Select both the note and the bound arrow
      tool.setSelection([note.id, arrow.id]);

      tool.nudgeSelection(10, 0, ctx);

      // note moved to x=10, center = { x: 60, y: 25 }
      // arrow is bound so it is skipped in the move loop, but updateArrowsBoundTo runs for the note
      const after = ctx.store.getById(arrow.id);
      if (after?.type === 'arrow') {
        expect(after.to).toEqual({ x: 60, y: 25 });
        // from should be unchanged (arrow itself was not moved independently)
        expect(after.from).toEqual({ x: 300, y: 300 });
      } else {
        expect.fail('arrow missing');
      }
    });

    it('returns false and moves nothing when the layer is locked after selecting', () => {
      const tool = new SelectTool();
      const lockedLayers = new Set<string>();
      const ctx = makeCtx({ isLayerLocked: (id) => lockedLayers.has(id) });
      const note = createNote({ position: { x: 100, y: 100 }, layerId: 'layer-a' });
      ctx.store.add(note);
      tool.onActivate(ctx);
      tool.setSelection([note.id]);
      lockedLayers.add('layer-a');

      expect(tool.nudgeSelection(10, 0, ctx)).toBe(false);
      expect(ctx.store.getById(note.id)?.position).toEqual({ x: 100, y: 100 });
    });
  });

  describe('SelectTool.moveElements', () => {
    it('moves a frame with its children and reanchors an outside bound arrow', () => {
      const ctx = makeCtx();
      const frame = createFrame({ position: { x: 0, y: 0 }, size: { w: 120, h: 90 } });
      const child = createNote({
        position: { x: 20, y: 20 },
        size: { w: 40, h: 20 },
        parentId: frame.id,
      });
      const arrow = createArrow({ from: { x: 300, y: 300 }, to: { x: 40, y: 30 } });
      arrow.toBinding = { elementId: child.id };
      ctx.store.add(frame);
      ctx.store.add(child);
      ctx.store.add(arrow);

      expect(SelectTool.moveElements([frame.id], 10, 5, ctx)).toBe(true);
      expect(ctx.store.getById(frame.id)?.position).toEqual({ x: 10, y: 5 });
      expect(ctx.store.getById(child.id)?.position).toEqual({ x: 30, y: 25 });
      expect(ctx.store.getById(arrow.id)).toMatchObject({
        from: { x: 300, y: 300 },
        to: { x: 50, y: 35 },
      });
    });

    it('returns false and moves nothing for a locked element', () => {
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, locked: true });
      ctx.store.add(note);

      expect(SelectTool.moveElements([note.id], 10, 0, ctx)).toBe(false);
      expect(ctx.store.getById(note.id)?.position).toEqual({ x: 100, y: 100 });
    });

    it('returns false and moves nothing for an element on a locked layer', () => {
      const ctx = makeCtx({ isLayerLocked: (id) => id === 'locked-layer' });
      const note = createNote({ position: { x: 100, y: 100 }, layerId: 'locked-layer' });
      ctx.store.add(note);

      expect(SelectTool.moveElements([note.id], 10, 0, ctx)).toBe(false);
      expect(ctx.store.getById(note.id)?.position).toEqual({ x: 100, y: 100 });
    });
  });

  describe('fitNoteHeight on resize commit', () => {
    const PS = { x: 0, y: 0, pressure: 0, pointerType: 'mouse' as const, shiftKey: false };

    it('calls fitNoteHeight when a note resize finishes', () => {
      const fitNoteHeight = vi.fn();
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.fitNoteHeight = fitNoteHeight;
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      ctx.store.add(note);
      tool.setSelection([note.id]);
      (tool as unknown as { mode: { type: string; elementId: string; handle: string } }).mode = {
        type: 'resizing',
        elementId: note.id,
        handle: 'se',
      };
      tool.onPointerUp(PS, ctx);
      expect(fitNoteHeight).toHaveBeenCalledWith(note.id);
    });

    it('does not call fitNoteHeight after a drag (only after resize)', () => {
      const fitNoteHeight = vi.fn();
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.fitNoteHeight = fitNoteHeight;
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      ctx.store.add(note);
      tool.setSelection([note.id]);
      (tool as unknown as { mode: { type: string } }).mode = { type: 'dragging' };
      tool.onPointerUp(PS, ctx);
      expect(fitNoteHeight).not.toHaveBeenCalled();
    });
  });

  describe('selection-change event', () => {
    it('fires onSelectionChange when setSelection changes the set', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 0, y: 0 } });
      ctx.store.add(a);
      tool.onActivate(ctx);
      const fn = vi.fn();
      tool.onSelectionChange(fn);
      tool.setSelection([a.id]);
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('does NOT fire when the selection set is unchanged', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 0, y: 0 } });
      ctx.store.add(a);
      tool.onActivate(ctx);
      tool.setSelection([a.id]);
      const fn = vi.fn();
      tool.onSelectionChange(fn);
      tool.setSelection([a.id]);
      expect(fn).not.toHaveBeenCalled();
    });

    it('selectedIds returns a stable reference across no-op sets', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 0, y: 0 } });
      ctx.store.add(a);
      tool.onActivate(ctx);
      tool.setSelection([a.id]);
      const first = tool.selectedIds;
      tool.setSelection([a.id]);
      expect(tool.selectedIds).toBe(first);
    });

    it('unsubscribe stops notifications', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 0, y: 0 } });
      ctx.store.add(a);
      tool.onActivate(ctx);
      const fn = vi.fn();
      const off = tool.onSelectionChange(fn);
      off();
      tool.setSelection([a.id]);
      expect(fn).not.toHaveBeenCalled();
    });
  });

  describe('smart guides', () => {
    it('excludes moving descendants from guide targets', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.smartGuides = true;
      const parent = createNote({ position: { x: 100, y: 100 }, size: { w: 50, h: 50 } });
      const child = createNote({
        position: { x: 200, y: 100 },
        size: { w: 50, h: 50 },
        parentId: parent.id,
      });
      ctx.store.add(parent);
      ctx.store.add(child);
      tool.onActivate(ctx);
      tool.setSelection([parent.id]);

      tool.onPointerDown(pt(125, 125), ctx);
      tool.onPointerMove(pt(222, 125), ctx);

      expect(ctx.store.getById(parent.id)?.position).toEqual({ x: 197, y: 100 });
      expect(ctx.store.getById(child.id)?.position).toEqual({ x: 297, y: 100 });
    });

    it('does not use a moving descendant as a guide target', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.smartGuides = true;
      const parent = createNote({ position: { x: 100, y: 100 }, size: { w: 50, h: 50 } });
      const child = createNote({
        position: { x: 200, y: 100 },
        size: { w: 50, h: 50 },
        parentId: parent.id,
      });
      const stationary = createNote({ position: { x: 300, y: 100 }, size: { w: 50, h: 50 } });
      ctx.store.add(parent);
      ctx.store.add(child);
      ctx.store.add(stationary);
      tool.onActivate(ctx);
      tool.setSelection([parent.id]);

      tool.onPointerDown(pt(125, 125), ctx);
      tool.onPointerMove(pt(172, 125), ctx);

      expect(ctx.store.getById(parent.id)?.position).toEqual({ x: 150, y: 100 });
      expect(ctx.store.getById(child.id)?.position).toEqual({ x: 250, y: 100 });
    });

    it('snaps the dragged selection to a nearby element edge when enabled', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.smartGuides = true;
      const stationary = createNote({ position: { x: 200, y: 100 }, size: { w: 50, h: 50 } });
      const drag = createNote({ position: { x: 100, y: 0 }, size: { w: 50, h: 50 } });
      ctx.store.add(stationary);
      ctx.store.add(drag);
      tool.onActivate?.(ctx);
      tool.onPointerDown(
        { x: 125, y: 25, pressure: 1, pointerType: 'mouse', shiftKey: false },
        ctx,
      );
      tool.onPointerMove(
        { x: 222, y: 25, pressure: 1, pointerType: 'mouse', shiftKey: false },
        ctx,
      );
      // drag left would be 197 (100 + dx 97); within 6 of stationary left 200 → snaps to 200
      expect((ctx.store.getById(drag.id) as { position: { x: number } }).position.x).toBe(200);
      const guides = (tool as unknown as { activeGuides: { axis: string; position: number }[] })
        .activeGuides;
      expect(guides).toEqual([{ axis: 'x', position: 200 }]);
    });

    it('does not snap when smart guides are disabled', () => {
      const tool = new SelectTool();
      const ctx = makeCtx(); // smartGuides falsy
      const stationary = createNote({ position: { x: 200, y: 100 }, size: { w: 50, h: 50 } });
      const drag = createNote({ position: { x: 100, y: 0 }, size: { w: 50, h: 50 } });
      ctx.store.add(stationary);
      ctx.store.add(drag);
      tool.onActivate?.(ctx);
      tool.onPointerDown(
        { x: 125, y: 25, pressure: 1, pointerType: 'mouse', shiftKey: false },
        ctx,
      );
      tool.onPointerMove(
        { x: 222, y: 25, pressure: 1, pointerType: 'mouse', shiftKey: false },
        ctx,
      );
      expect((ctx.store.getById(drag.id) as { position: { x: number } }).position.x).toBe(197);
    });

    it('clears active guides on pointer up', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      ctx.smartGuides = true;
      const stationary = createNote({ position: { x: 200, y: 100 }, size: { w: 50, h: 50 } });
      const drag = createNote({ position: { x: 100, y: 0 }, size: { w: 50, h: 50 } });
      ctx.store.add(stationary);
      ctx.store.add(drag);
      tool.onActivate?.(ctx);
      tool.onPointerDown(
        { x: 125, y: 25, pressure: 1, pointerType: 'mouse', shiftKey: false },
        ctx,
      );
      tool.onPointerMove(
        { x: 222, y: 25, pressure: 1, pointerType: 'mouse', shiftKey: false },
        ctx,
      );
      tool.onPointerUp({ x: 222, y: 25, pressure: 1, pointerType: 'mouse', shiftKey: false }, ctx);
      expect((tool as unknown as { activeGuides: unknown[] }).activeGuides).toEqual([]);
    });
  });

  it('keeps each constrained root footprint delta uniform across its subtree', () => {
    const tool = new SelectTool();
    const ctx = makeCtx({ constraintService: makeSnapProxy(40) });
    const small = createNote({ position: { x: 100, y: 100 }, size: { w: 40, h: 40 } });
    const smallChild = createNote({
      position: { x: 120, y: 120 },
      size: { w: 20, h: 20 },
      parentId: small.id,
    });
    const wide = createNote({ position: { x: 200, y: 200 }, size: { w: 80, h: 40 } });
    const wideChild = createNote({
      position: { x: 220, y: 220 },
      size: { w: 20, h: 20 },
      parentId: wide.id,
    });
    ctx.store.add(small);
    ctx.store.add(smallChild);
    ctx.store.add(wide);
    ctx.store.add(wideChild);
    tool.onActivate(ctx);
    tool.setSelection([small.id, wide.id]);

    tool.onPointerDown(pt(110, 110), ctx);
    tool.onPointerMove(pt(123, 110), ctx);

    expect(ctx.store.getById(small.id)?.position).toEqual({ x: 120, y: 120 });
    expect(ctx.store.getById(smallChild.id)?.position).toEqual({ x: 140, y: 140 });
    expect(ctx.store.getById(wide.id)?.position).toEqual({ x: 200, y: 200 });
    expect(ctx.store.getById(wideChild.id)?.position).toEqual({ x: 220, y: 220 });
  });

  describe('line shape hit testing', () => {
    it('selects a line by proximity to its segment, not its bbox', () => {
      const line = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'line',
        strokeWidth: 2,
      });
      expect(isInsideBounds({ x: 50, y: 50 }, line)).toBe(true);
      expect(isInsideBounds({ x: 90, y: 10 }, line)).toBe(false);
    });

    it('still hit-tests a rectangle by its bbox', () => {
      const rect = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'rectangle',
      });
      expect(isInsideBounds({ x: 90, y: 10 }, rect)).toBe(true);
    });
  });

  describe('hover outline', () => {
    function mockCanvas(): CanvasRenderingContext2D {
      return {
        save: vi.fn(),
        restore: vi.fn(),
        strokeRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 0,
        globalAlpha: 1,
        setLineDash: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    }

    function hoverSetup() {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx.store.add(note);
      tool.onActivate(ctx);
      return { tool, ctx, note };
    }

    it('requests an overlay render when hover enters an element and strokes its bounds', () => {
      const { tool, ctx, note } = hoverSetup();
      tool.onHover?.(pt(150, 130), ctx);
      expect(ctx.requestOverlayRender).toHaveBeenCalledTimes(1);

      const canvas = mockCanvas();
      tool.renderOverlay?.(canvas);
      expect(canvas.strokeRect).toHaveBeenCalledWith(note.position.x, note.position.y, 200, 100);
    });

    it('does not re-request render while hovering the same element', () => {
      const { tool, ctx } = hoverSetup();
      tool.onHover?.(pt(150, 130), ctx);
      tool.onHover?.(pt(160, 140), ctx);
      expect(ctx.requestOverlayRender).toHaveBeenCalledTimes(1);
    });

    it('requests an overlay render when hover leaves the element', () => {
      const { tool, ctx } = hoverSetup();
      tool.onHover?.(pt(150, 130), ctx);
      tool.onHover?.(pt(500, 500), ctx);
      expect(ctx.requestOverlayRender).toHaveBeenCalledTimes(2);
      const canvas = mockCanvas();
      tool.renderOverlay?.(canvas);
      expect(canvas.strokeRect).not.toHaveBeenCalled();
    });

    it('clears the outline on pointer down', () => {
      const { tool, ctx } = hoverSetup();
      tool.onHover?.(pt(150, 130), ctx);
      tool.onPointerDown(pt(500, 500), ctx);
      tool.onPointerUp(pt(500, 500), ctx);
      const canvas = mockCanvas();
      tool.renderOverlay?.(canvas);
      expect(canvas.strokeRect).not.toHaveBeenCalled();
    });

    it('does not stroke hover bounds for a selected element', () => {
      const { tool, ctx, note } = hoverSetup();
      tool.setSelection([note.id]);
      tool.onHover?.(pt(150, 130), ctx);
      const canvas = mockCanvas();
      tool.renderOverlay?.(canvas);
      const callsWithHover = (canvas.strokeRect as ReturnType<typeof vi.fn>).mock.calls.length;

      const tool2 = new SelectTool();
      const ctx2 = makeCtx();
      const note2 = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      ctx2.store.add(note2);
      tool2.onActivate(ctx2);
      tool2.setSelection([note2.id]);
      const canvas2 = mockCanvas();
      tool2.renderOverlay?.(canvas2);
      const callsSelectionOnly = (canvas2.strokeRect as ReturnType<typeof vi.fn>).mock.calls.length;

      expect(callsWithHover).toBe(callsSelectionOnly);
    });

    it('draws the bend dot (arc, not bounds rect) when hovering an unselected arrow', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 200, y: 0 } });
      ctx.store.add(arrow);
      tool.onActivate(ctx);

      tool.onHover?.(pt(100, 0), ctx);
      expect(tool.selectedIds).toEqual([]);

      const canvas = mockCanvas();
      const arcCalls: number[][] = [];
      (canvas.arc as ReturnType<typeof vi.fn>).mockImplementation(
        (...args: number[]) => void arcCalls.push(args),
      );
      tool.renderOverlay?.(canvas);

      expect(arcCalls.length).toBe(1);
      const [cx, cy] = arcCalls[0] ?? [];
      expect(cx).toBeCloseTo(100);
      expect(cy).toBeCloseTo(0);
      expect(canvas.strokeRect).not.toHaveBeenCalled();
    });

    it('applies the faded hover alpha when drawing the arrow bend dot', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 200, y: 0 } });
      ctx.store.add(arrow);
      tool.onActivate(ctx);
      tool.onHover?.(pt(100, 0), ctx);

      const canvas = mockCanvas();
      const alphaAtFill: number[] = [];
      (canvas.fill as ReturnType<typeof vi.fn>).mockImplementation(() =>
        alphaAtFill.push(canvas.globalAlpha),
      );
      tool.renderOverlay?.(canvas);

      expect(alphaAtFill).toContain(0.35);
    });

    it('does not draw the bend dot for a selected arrow (handled by the full handles path)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 200, y: 0 } });
      ctx.store.add(arrow);
      tool.onActivate(ctx);
      tool.setSelection([arrow.id]);
      tool.onHover?.(pt(100, 0), ctx);

      const canvas = mockCanvas();
      const alphaAtFill: number[] = [];
      (canvas.fill as ReturnType<typeof vi.fn>).mockImplementation(() =>
        alphaAtFill.push(canvas.globalAlpha),
      );
      tool.renderOverlay?.(canvas);

      expect(alphaAtFill).not.toContain(0.35);
    });

    it('still strokes bounds for a non-arrow hover (no regression)', () => {
      const { tool, ctx, note } = hoverSetup();
      tool.onHover?.(pt(150, 130), ctx);
      const canvas = mockCanvas();
      tool.renderOverlay?.(canvas);
      expect(canvas.strokeRect).toHaveBeenCalledWith(note.position.x, note.position.y, 200, 100);
      expect(canvas.arc).not.toHaveBeenCalled();
    });
  });

  describe('setSelection', () => {
    it('sets selected IDs and requests render', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note1 = createNote({ position: { x: 100, y: 100 } });
      const note2 = createNote({ position: { x: 200, y: 200 } });
      ctx.store.add(note1);
      ctx.store.add(note2);

      tool.onActivate(ctx);
      tool.setSelection([note1.id, note2.id]);

      expect(tool.selectedIds).toEqual([note1.id, note2.id]);
      expect(ctx.requestRender).toHaveBeenCalled();
    });

    it('setSelection stays literal and does not expand to groups', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 100 } });
      const b = createNote({ position: { x: 400, y: 100 }, size: { w: 100, h: 100 } });
      a.groupId = 'g1';
      b.groupId = 'g1';
      ctx.store.add(a);
      ctx.store.add(b);

      tool.onActivate(ctx);
      tool.setSelection([a.id]);

      expect(tool.selectedIds).toEqual([a.id]);
    });
  });

  describe('group-aware selection', () => {
    it('clicking one member of a group selects all co-members', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 100 } });
      const b = createNote({ position: { x: 400, y: 100 }, size: { w: 100, h: 100 } });
      const c = createNote({ position: { x: 700, y: 100 }, size: { w: 100, h: 100 } });
      a.groupId = 'g1';
      b.groupId = 'g1';
      ctx.store.add(a);
      ctx.store.add(b);
      ctx.store.add(c);

      tool.onPointerDown(pt(150, 150), ctx);
      tool.onPointerUp(pt(150, 150), ctx);

      expect(tool.selectedIds).toHaveLength(2);
      expect(tool.selectedIds).toContain(a.id);
      expect(tool.selectedIds).toContain(b.id);
    });

    it('shift-clicking an already-selected grouped member toggles the whole group off', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 100 } });
      const b = createNote({ position: { x: 400, y: 100 }, size: { w: 100, h: 100 } });
      a.groupId = 'g1';
      b.groupId = 'g1';
      ctx.store.add(a);
      ctx.store.add(b);

      tool.onPointerDown(pt(150, 150), ctx);
      tool.onPointerUp(pt(150, 150), ctx);
      expect(tool.selectedIds).toHaveLength(2);

      tool.onPointerDown(shiftPt(150, 150), ctx);
      tool.onPointerUp(shiftPt(150, 150), ctx);

      expect(tool.selectedIds).toEqual([]);
    });

    it('shift-clicking a grouped member adds the whole group to the selection', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const solo = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 100 } });
      const a = createNote({ position: { x: 400, y: 100 }, size: { w: 100, h: 100 } });
      const b = createNote({ position: { x: 700, y: 100 }, size: { w: 100, h: 100 } });
      a.groupId = 'g1';
      b.groupId = 'g1';
      ctx.store.add(solo);
      ctx.store.add(a);
      ctx.store.add(b);

      tool.onPointerDown(pt(150, 150), ctx);
      tool.onPointerUp(pt(150, 150), ctx);
      expect(tool.selectedIds).toEqual([solo.id]);

      tool.onPointerDown(shiftPt(450, 150), ctx);
      tool.onPointerUp(shiftPt(450, 150), ctx);

      expect(tool.selectedIds).toHaveLength(3);
      expect(tool.selectedIds).toContain(solo.id);
      expect(tool.selectedIds).toContain(a.id);
      expect(tool.selectedIds).toContain(b.id);
    });

    it('marquee overlapping only one member selects the whole group', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 50, y: 50 }, size: { w: 40, h: 40 } });
      const b = createNote({ position: { x: 500, y: 500 }, size: { w: 40, h: 40 } });
      a.groupId = 'g1';
      b.groupId = 'g1';
      ctx.store.add(a);
      ctx.store.add(b);

      tool.onPointerDown(pt(0, 0), ctx);
      tool.onPointerMove(pt(100, 100), ctx);
      tool.onPointerUp(pt(100, 100), ctx);

      expect(tool.selectedIds).toHaveLength(2);
      expect(tool.selectedIds).toContain(a.id);
      expect(tool.selectedIds).toContain(b.id);
    });

    it('ungrouped click is unaffected (selection stays literal)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 100 } });
      const b = createNote({ position: { x: 400, y: 100 }, size: { w: 100, h: 100 } });
      a.groupId = 'g1';
      b.groupId = 'g1';
      const c = createNote({ position: { x: 700, y: 100 }, size: { w: 100, h: 100 } });
      ctx.store.add(a);
      ctx.store.add(b);
      ctx.store.add(c);

      tool.onPointerDown(pt(750, 150), ctx);
      tool.onPointerUp(pt(750, 150), ctx);

      expect(tool.selectedIds).toEqual([c.id]);
    });
  });

  describe('line endpoint drag-handles', () => {
    const PS = (x: number, y: number, shiftKey = false): PointerState => ({
      x,
      y,
      pressure: 1,
      pointerType: 'mouse',
      shiftKey,
    });

    function makeSelectTool() {
      const store = new ElementStore();
      const ctx = makeCtx({ store });
      const tool = new SelectTool();
      tool.onActivate(ctx);
      return { tool, ctx, store };
    }

    it('hitTestLineHandles returns the opposite endpoint as fixed', () => {
      const { tool, ctx, store } = makeSelectTool();
      const line = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'line',
      });
      store.add(line);
      tool.setSelection([line.id]);
      expect(hitTestLineHandles({ x: 0, y: 0 }, ctx, tool.selectedIds)).toEqual({
        elementId: line.id,
        fixed: { x: 100, y: 100 },
      });
      expect(hitTestLineHandles({ x: 100, y: 100 }, ctx, tool.selectedIds)).toEqual({
        elementId: line.id,
        fixed: { x: 0, y: 0 },
      });
      expect(hitTestLineHandles({ x: 50, y: 0 }, ctx, tool.selectedIds)).toBeNull();
    });

    it.each([
      ['element lock', { locked: true }, undefined],
      ['layer lock', { layerId: 'locked-layer' }, (id: string) => id === 'locked-layer'],
    ])(
      'does not expose or mutate line endpoints protected by %s',
      (_name, input, isLayerLocked) => {
        const { tool, ctx, store } = makeSelectTool();
        ctx.isLayerLocked = isLayerLocked;
        const line = createShape({
          position: { x: 0, y: 0 },
          size: { w: 100, h: 100 },
          shape: 'line',
          index: 'a0',
          ...input,
        });
        store.add(line);
        tool.setSelection([line.id]);
        vi.mocked(ctx.requestRender).mockClear();

        expect(hitTestLineHandles({ x: 0, y: 0 }, ctx, tool.selectedIds)).toBeNull();
        (tool as unknown as { mode: unknown }).mode = {
          type: 'line-handle',
          elementId: line.id,
          fixed: { x: 100, y: 100 },
        };
        tool.onPointerMove(PS(20, 80), ctx);

        expect(store.getById(line.id)).toEqual(line);
        expect(ctx.requestRender).not.toHaveBeenCalled();
      },
    );

    it('dragging an endpoint moves it and keeps the fixed end anchored', () => {
      const { tool, ctx, store } = makeSelectTool();
      const line = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'line',
      });
      store.add(line);
      tool.setSelection([line.id]);
      (tool as unknown as { mode: unknown }).mode = {
        type: 'line-handle',
        elementId: line.id,
        fixed: { x: 100, y: 100 },
      };
      tool.onPointerMove(PS(20, 80), ctx);
      const u = store.getById(line.id) as {
        position: { x: number; y: number };
        size: { w: number; h: number };
      };
      expect(u.position).toEqual({ x: 20, y: 80 });
      expect(u.size).toEqual({ w: 80, h: 20 });
      const ends = lineEndpoints(store.getById(line.id) as never);
      expect(ends.some((p) => p.x === 100 && p.y === 100)).toBe(true);
    });

    it('a flip-crossing drag keeps the fixed end put', () => {
      const { tool, ctx, store } = makeSelectTool();
      const line = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'line',
      });
      store.add(line);
      tool.setSelection([line.id]);
      (tool as unknown as { mode: unknown }).mode = {
        type: 'line-handle',
        elementId: line.id,
        fixed: { x: 100, y: 100 },
      };
      tool.onPointerMove(PS(200, 100), ctx);
      const ends = lineEndpoints(store.getById(line.id) as never);
      expect(ends.some((p) => p.x === 100 && p.y === 100)).toBe(true);
      expect(ends.some((p) => p.x === 200 && p.y === 100)).toBe(true);
    });

    it('does not offer bbox resize handles for a line', () => {
      const { tool, ctx, store } = makeSelectTool();
      const line = createShape({
        position: { x: 0, y: 0 },
        size: { w: 100, h: 100 },
        shape: 'line',
      });
      store.add(line);
      tool.setSelection([line.id]);
      expect(hitTestResizeHandle({ x: 100, y: 100 }, ctx, tool.selectedIds)).toBeNull();
    });
  });

  describe('rotation-aware hit-testing', () => {
    it('hits a point inside a 90°-rotated note footprint (outside its unrotated AABB)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 20 } }); // wide & short
      note.rotation = Math.PI / 2; // becomes tall & narrow: center (50,10); world box x∈[40,60], y∈[-40,60]
      ctx.store.add(note);
      tool.onPointerDown(pt(50, 50), ctx); // inside rotated footprint, but y=50 is OUTSIDE the unrotated AABB (h=20)
      tool.onPointerUp(pt(50, 50), ctx);
      expect(tool.selectedIds).toEqual([note.id]);
    });

    it('misses a point inside the unrotated AABB but outside the rotated footprint', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 20 } });
      note.rotation = Math.PI / 2;
      ctx.store.add(note);
      tool.onPointerDown(pt(95, 10), ctx); // x=95 inside unrotated AABB (w=100) but outside rotated box (x∈[40,60])
      tool.onPointerUp(pt(95, 10), ctx);
      expect(tool.selectedIds).toEqual([]);
    });
  });

  describe('oriented selection overlay', () => {
    it('getOverlayLayout centers and rotates the corners', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      note.rotation = Math.PI / 2;
      ctx.store.add(note);
      const layout = (
        tool as unknown as {
          getOverlayLayout: (
            el: unknown,
            zoom: number,
          ) => {
            center: Point;
            corners: [string, Point][];
            rotateHandle: Point;
          } | null;
        }
      ).getOverlayLayout(note, 1);
      expect(layout?.center.x).toBeCloseTo(50);
      expect(layout?.center.y).toBeCloseTo(50);
      const nw = layout?.corners.find(([h]) => h === 'nw')?.[1];
      // unrotated nw is top-left (x = -4 from the padded box); after 90° it swings off that axis
      expect(nw && Math.abs(nw.x - -4) > 1).toBe(true);
    });
  });

  describe('rotate handle drag', () => {
    it('drags the rotate handle to set rotation (90°)', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } }); // center (50,50)
      ctx.store.add(note);
      (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([note.id]);
      const layout = (
        tool as unknown as {
          getOverlayLayout: (el: unknown, z: number) => { rotateHandle: Point };
        }
      ).getOverlayLayout(note, 1);
      tool.onPointerDown(pt(layout.rotateHandle.x, layout.rotateHandle.y), ctx); // handle starts straight up (angle -90°)
      tool.onPointerMove(pt(100, 50), ctx); // pointer due right of center → +90° from start
      const r = ctx.store.getById(note.id)?.rotation ?? 0;
      expect(r).toBeCloseTo(Math.PI / 2);
    });

    it('snaps rotation to 15° with shift', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      ctx.store.add(note);
      (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([note.id]);
      const layout = (
        tool as unknown as {
          getOverlayLayout: (el: unknown, z: number) => { rotateHandle: Point };
        }
      ).getOverlayLayout(note, 1);
      tool.onPointerDown(pt(layout.rotateHandle.x, layout.rotateHandle.y), ctx);
      tool.onPointerMove(shiftPt(105, 47), ctx); // shift held → snap to nearest 15°
      const r = ctx.store.getById(note.id)?.rotation ?? 0;
      const deg = (r * 180) / Math.PI;
      expect(Math.abs(deg - Math.round(deg / 15) * 15)).toBeLessThan(1e-6);
    });

    it('does not grab a rotate handle on a locked element', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      note.locked = true;
      ctx.store.add(note);
      (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([note.id]);
      const hit = hitTestRotateHandle({ x: 50, y: -100 }, ctx, tool.selectedIds);
      expect(hit).toBeNull();
    });

    it('shows a grab cursor when hovering the rotate handle', () => {
      const tool = new SelectTool();
      const setCursor = vi.fn();
      const ctx = makeCtx({ setCursor });
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      ctx.store.add(note);
      (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([note.id]);
      const layout = (
        tool as unknown as {
          getOverlayLayout: (el: unknown, z: number) => { rotateHandle: Point };
        }
      ).getOverlayLayout(note, 1);

      tool.onHover?.(pt(layout.rotateHandle.x, layout.rotateHandle.y), ctx);

      expect(setCursor).toHaveBeenCalledWith('grab');
    });

    for (const handle of ['nw', 'ne', 'sw', 'se'] as const) {
      it(`resizing a rotated element keeps the opposite corner fixed in world space (${handle})`, () => {
        const tool = new SelectTool();
        const ctx = makeCtx();
        const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
        note.rotation = Math.PI / 6; // 30°
        ctx.store.add(note);
        (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([note.id]);

        const before = ctx.store.getById(note.id) as {
          position: Point;
          size: { w: number; h: number };
          rotation: number;
        };
        const center0 = {
          x: before.position.x + before.size.w / 2,
          y: before.position.y + before.size.h / 2,
        };
        // the fixed anchor is the element corner OPPOSITE the dragged handle, rotated about center
        const { x, y } = before.position;
        const { w, h } = before.size;
        const fixedCornerLocal: Record<typeof handle, Point> = {
          se: { x, y },
          sw: { x: x + w, y },
          nw: { x: x + w, y: y + h },
          ne: { x, y: y + h },
        };
        const anchorWorld = rotatePoint(fixedCornerLocal[handle], center0, before.rotation);

        const layout = (
          tool as unknown as {
            getOverlayLayout: (el: unknown, z: number) => { corners: [string, Point][] };
          }
        ).getOverlayLayout(before, 1);
        const grab = layout.corners.find(([hh]) => hh === handle)?.[1] as Point;
        // drag the corner radially outward from center — always increases size for that handle
        const outward = {
          x: grab.x + (grab.x - center0.x) * 0.3,
          y: grab.y + (grab.y - center0.y) * 0.3,
        };
        tool.onPointerDown(pt(grab.x, grab.y), ctx); // grab handle
        tool.onPointerMove(pt(outward.x, outward.y), ctx); // drag outward

        const after = ctx.store.getById(note.id) as {
          position: Point;
          size: { w: number; h: number };
          rotation: number;
        };
        const center1 = {
          x: after.position.x + after.size.w / 2,
          y: after.position.y + after.size.h / 2,
        };
        const fixedCornerLocalAfter: Record<typeof handle, Point> = {
          se: { x: after.position.x, y: after.position.y },
          sw: { x: after.position.x + after.size.w, y: after.position.y },
          nw: { x: after.position.x + after.size.w, y: after.position.y + after.size.h },
          ne: { x: after.position.x, y: after.position.y + after.size.h },
        };
        const anchorAfter = rotatePoint(fixedCornerLocalAfter[handle], center1, after.rotation);
        expect(anchorAfter.x).toBeCloseTo(anchorWorld.x, 4);
        expect(anchorAfter.y).toBeCloseTo(anchorWorld.y, 4);
        expect(after.size.w).toBeGreaterThan(before.size.w);
        expect(after.size.h).toBeGreaterThan(before.size.h);
      });
    }
  });

  describe('selectAtPoint', () => {
    it('selectAtPoint selects the element under the point, clears on miss', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      ctx.store.add(a);
      tool.selectAtPoint({ x: 50, y: 50 }, ctx);
      expect(tool.selectedIds).toEqual([a.id]);
      tool.selectAtPoint({ x: 500, y: 500 }, ctx);
      expect(tool.selectedIds).toEqual([]);
    });

    it('selectAtPoint keeps a multi-selection when the point is inside it', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const a = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      const b = createNote({ position: { x: 200, y: 0 }, size: { w: 100, h: 100 } });
      ctx.store.add(a);
      ctx.store.add(b);
      (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([a.id, b.id]);
      tool.selectAtPoint({ x: 50, y: 50 }, ctx);
      expect(tool.selectedIds.slice().sort()).toEqual([a.id, b.id].sort());
    });
  });

  describe('locked element handles', () => {
    it('a locked element exposes no resize or rotate handles', () => {
      const tool = new SelectTool();
      const ctx = makeCtx();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
      note.locked = true;
      ctx.store.add(note);
      (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([note.id]);
      const layout = (
        tool as unknown as {
          getOverlayLayout: (
            el: unknown,
            z: number,
          ) => { corners: [string, Point][]; rotateHandle: Point };
        }
      ).getOverlayLayout(note, 1);
      const se = layout.corners.find(([h]) => h === 'se')?.[1] as Point;
      expect(hitTestResizeHandle(se, ctx, tool.selectedIds)).toBeNull();
      expect(hitTestRotateHandle(layout.rotateHandle, ctx, tool.selectedIds)).toBeNull();
    });
  });
});

describe('SelectTool extension handles', () => {
  it('does not rotate a frame from the computed rotate handle location', () => {
    const tool = new SelectTool();
    const ctx = makeCtx();
    const frame = createFrame({ position: { x: 10, y: 20 }, size: { w: 120, h: 90 } });
    ctx.store.add(frame);
    (tool as unknown as { setSelection: (ids: string[]) => void }).setSelection([frame.id]);
    const rotateHandle = getOverlayLayout(frame, 1, ctx.elementRegistry)?.rotateHandle;
    if (!rotateHandle) throw new Error('Missing frame overlay');

    tool.onPointerDown(pt(rotateHandle.x, rotateHandle.y), ctx);
    tool.onPointerMove(pt(rotateHandle.x + 20, rotateHandle.y + 20), ctx);
    tool.onPointerUp(pt(rotateHandle.x + 20, rotateHandle.y + 20), ctx);

    expect(ctx.store.getById(frame.id)).not.toHaveProperty('rotation');
  });

  it.each(['onPointerDown', 'onPointerMove', 'onHover'] as const)(
    '%s passes the held shift key to the extension handle hit test',
    (method) => {
      const registry = new ElementRegistry();
      const hitTestHandle = vi.fn(() => null);
      registry.register<ExtensionElementEnvelope>({
        type: 'test:handles',
        legacyTypes: [],
        decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
        validateData: () => true,
        unwrap: (element) => element,
        wrap: (element) => element,
        bounds: () => ({ x: 0, y: 0, w: 100, h: 100 }),
        interaction: { hitTestHandle },
        renderMode: 'canvas',
      });
      const element: ExtensionElementEnvelope = {
        id: 'ext',
        type: 'extension',
        extensionType: 'test:handles',
        position: { x: 0, y: 0 },
        index: 'a0',
        version: 1,
        locked: false,
        layerId: '',
        data: {},
      };
      const ctx = makeCtx({ elementRegistry: registry });
      ctx.store.setElementRegistry(registry);
      ctx.store.add(element);
      const tool = new SelectTool();
      tool.setSelection([element.id]);

      tool[method](shiftPt(10, 10), ctx);

      expect(hitTestHandle).toHaveBeenCalledWith(
        element,
        { x: 10, y: 10 },
        expect.objectContaining({ shiftKey: true }),
      );
    },
  );
});

describe('SelectTool sized extension resize', () => {
  function setup(extra: Partial<ExtensionElementEnvelope> = {}) {
    const registry = new ElementRegistry();
    const renderSelection = vi.fn();
    registry.register<ExtensionElementEnvelope>({
      type: 'test:box',
      legacyTypes: [],
      decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
      validateData: () => true,
      unwrap: (element) => element,
      wrap: (element) => element,
      bounds: (el) => ({
        x: el.position.x,
        y: el.position.y,
        w: el.size?.w ?? 100,
        h: el.size?.h ?? 50,
      }),
      interaction: { renderSelection, hitTestHandle: () => null },
      renderMode: 'canvas',
    });
    const element: ExtensionElementEnvelope = {
      id: 'box',
      type: 'extension',
      extensionType: 'test:box',
      position: { x: 100, y: 100 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
      ...extra,
    };
    const store = new ElementStore();
    store.setElementRegistry(registry);
    store.add(element);
    const stack = new HistoryStack();
    const recorder = new HistoryRecorder(store, stack);
    const ctx = makeCtx({ store, elementRegistry: registry });
    const tool = new SelectTool();
    tool.onActivate(ctx);
    tool.setSelection([element.id]);
    const drag = (from: Point, to: Point) => {
      recorder.begin();
      tool.onPointerDown(pt(from.x, from.y), ctx);
      tool.onPointerMove(pt(to.x, to.y), ctx);
      tool.onPointerUp(pt(to.x, to.y), ctx);
      recorder.commit();
    };
    const box = () => store.getById(element.id) as ExtensionElementEnvelope;
    return { ctx, tool, stack, store, renderSelection, drag, box };
  }

  function overlayCanvas(): CanvasRenderingContext2D {
    return {
      save: vi.fn(),
      restore: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
  }

  it('draws the core corner handles and the adapter handles for a sized extension', () => {
    const { tool, renderSelection } = setup({ size: { w: 100, h: 50 } });
    const canvas = overlayCanvas();

    tool.renderOverlay?.(canvas);

    expect(canvas.fillRect).toHaveBeenCalledTimes(4);
    expect(renderSelection).toHaveBeenCalledTimes(1);
  });

  it('passes the active dark theme to extension selection rendering', () => {
    const { ctx, tool, renderSelection } = setup({ size: { w: 100, h: 50 } });
    ctx.theme = resolveTheme('dark');
    tool.renderOverlay?.(overlayCanvas());
    expect(renderSelection).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ theme: ctx.theme }),
    );
  });

  it('draws neither core nor adapter handles for a locked sized extension', () => {
    const { tool, renderSelection } = setup({ size: { w: 100, h: 50 }, locked: true });
    const canvas = overlayCanvas();

    tool.renderOverlay?.(canvas);

    expect(canvas.fillRect).not.toHaveBeenCalledWith(expect.any(Number), expect.any(Number), 8, 8);
    expect(renderSelection).not.toHaveBeenCalled();
  });

  it('bottom-right handle drag grows size and keeps position in one undo step', () => {
    const { drag, box, stack, store } = setup({ size: { w: 100, h: 50 } });

    drag({ x: 200, y: 150 }, { x: 220, y: 160 });

    expect(box().size).toEqual({ w: 120, h: 60 });
    expect(box().position).toEqual({ x: 100, y: 100 });
    expect(stack.undoCount).toBe(1);
    stack.undo(store);
    expect(box().size).toEqual({ w: 100, h: 50 });
  });

  it('top-left handle drag moves position and shrinks size; one undo restores both', () => {
    const { drag, box, stack, store } = setup({ size: { w: 100, h: 50 } });

    drag({ x: 100, y: 100 }, { x: 110, y: 105 });

    expect(box().position).toEqual({ x: 110, y: 105 });
    expect(box().size).toEqual({ w: 90, h: 45 });
    expect(stack.undoCount).toBe(1);
    stack.undo(store);
    expect(box().position).toEqual({ x: 100, y: 100 });
    expect(box().size).toEqual({ w: 100, h: 50 });
  });

  it('a locked sized extension exposes no resize handles', () => {
    const { ctx, tool } = setup({ size: { w: 100, h: 50 }, locked: true });

    expect(hitTestResizeHandle({ x: 200, y: 150 }, ctx, tool.selectedIds)).toBeNull();
  });

  it.each([
    ['without a size key', {}],
    ['with size undefined', { size: undefined }],
  ])(
    'an extension %s gets no core handles and keeps its adapter selection rendering',
    (_, extra) => {
      const { ctx, tool, renderSelection } = setup(extra);
      const canvas = overlayCanvas();

      tool.renderOverlay?.(canvas);

      expect(hitTestResizeHandle({ x: 200, y: 150 }, ctx, tool.selectedIds)).toBeNull();
      expect(canvas.fillRect).not.toHaveBeenCalled();
      expect(renderSelection).toHaveBeenCalledTimes(1);
    },
  );

  it('uses frame custom corner handles to clamp resize in one undo step', () => {
    const frame = createFrame({ position: { x: 100, y: 100 }, size: { w: 120, h: 90 } });
    const registry = new ElementRegistry();
    const store = new ElementStore(registry);
    store.add(frame);
    const stack = new HistoryStack();
    const recorder = new HistoryRecorder(store, stack);
    const ctx = makeCtx({ store, elementRegistry: registry });
    const tool = new SelectTool();
    tool.onActivate(ctx);
    tool.setSelection([frame.id]);

    recorder.begin();
    tool.onPointerDown(pt(96, 96), ctx);
    tool.onPointerMove(pt(200, 200), ctx);
    tool.onPointerUp(pt(200, 200), ctx);
    recorder.commit();

    const updated = store.getById(frame.id);
    expect(updated?.position).toEqual({ x: 140, y: 142 });
    if (!updated || !('size' in updated)) throw new Error('Resized frame is missing');
    expect(updated.size).toEqual({ w: 80, h: 48 });
    expect(stack.undoCount).toBe(1);
    stack.undo(store);
    expect(store.getById(frame.id)?.position).toEqual({ x: 100, y: 100 });
  });

  it('uses frame corner minimums when resizing a multi-selection', () => {
    const frame = createFrame({ position: { x: 100, y: 100 }, size: { w: 120, h: 90 } });
    const shape = createShape({ position: { x: 300, y: 100 }, size: { w: 40, h: 40 } });
    const registry = new ElementRegistry();
    const store = new ElementStore(registry);
    store.add(frame);
    store.add(shape);
    const stack = new HistoryStack();
    const recorder = new HistoryRecorder(store, stack);
    const ctx = makeCtx({ store, elementRegistry: registry });
    const tool = new SelectTool();
    tool.onActivate(ctx);
    tool.setSelection([frame.id, shape.id]);

    recorder.begin();
    tool.onPointerDown(pt(96, 96), ctx);
    tool.onPointerMove(pt(200, 200), ctx);
    tool.onPointerUp(pt(200, 200), ctx);
    recorder.commit();

    const updated = store.getById(frame.id);
    if (!updated || !('size' in updated)) throw new Error('Resized frame is missing');
    expect(updated.size).toEqual({ w: 80, h: 48 });
    expect(store.getById(shape.id)).toMatchObject({
      position: { x: 300, y: 100 },
      size: { w: 40, h: 40 },
    });
    expect(stack.undoCount).toBe(1);
  });
});

describe('SelectTool extension bounds from the context registry', () => {
  function boxSetup() {
    const elementRegistry = createTestBoxRegistry({ w: 50, h: 50 });
    const box: ExtensionElementEnvelope = {
      id: 'box',
      type: 'extension',
      extensionType: 'test:box',
      position: { x: 200, y: 100 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    };
    const ctx = makeCtx({ elementRegistry, store: new ElementStore(elementRegistry) });
    ctx.store.add(box);
    const tool = new SelectTool();
    tool.onActivate(ctx);
    return { tool, ctx };
  }

  it('outlines a hovered extension with its registry bounds', () => {
    const { tool, ctx } = boxSetup();
    tool.onHover?.(pt(220, 120), ctx);
    const canvas = {
      save: vi.fn(),
      restore: vi.fn(),
      strokeRect: vi.fn(),
      setLineDash: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    tool.renderOverlay?.(canvas);

    expect(canvas.strokeRect).toHaveBeenCalledWith(200, 100, 50, 50);
  });

  it('snaps a dragged selection to an extension edge', () => {
    const { tool, ctx } = boxSetup();
    ctx.smartGuides = true;
    const drag = createNote({ position: { x: 100, y: 0 }, size: { w: 50, h: 50 } });
    ctx.store.add(drag);

    tool.onPointerDown(pt(125, 25), ctx);
    tool.onPointerMove(pt(222, 25), ctx);

    expect(ctx.store.getById(drag.id)?.position.x).toBe(200);
  });
});

describe('SelectTool selectionColor', () => {
  it.each([
    ['dark default', resolveTheme('dark'), undefined, '#64b5f6'],
    ['explicit colour', resolveTheme('dark'), '#ff0000', '#ff0000'],
    ['no theme', undefined, undefined, '#2196F3'],
  ] as const)('uses %s for selected elements', (_name, theme, selectionColor, expected) => {
    const tool = new SelectTool();
    const ctx = makeCtx({ theme, selectionColor });
    const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
    ctx.store.add(note);
    tool.onActivate(ctx);
    tool.setSelection([note.id]);
    const canvas = recordingCanvas();
    tool.renderOverlay?.(canvas.ctx);
    expect(canvas.styles).toContain(expected);
  });

  it.each([
    ['note', createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } })],
    ['arrow', createArrow({ from: { x: 100, y: 130 }, to: { x: 300, y: 130 } })],
  ])('draws the %s hover outline in the context colour', (_name, element) => {
    const tool = new SelectTool();
    const ctx = makeCtx({ selectionColor: '#B8322A' });
    ctx.store.add(element);
    tool.onActivate(ctx);
    tool.onHover?.(pt(200, 130), ctx);

    const { ctx: canvas, styles } = recordingCanvas();
    tool.renderOverlay?.(canvas);

    expect(styles).toContain('#B8322A');
    expect(styles).not.toContain('#2196F3');
  });

  it('draws the arrow-handle drag target in the context colour', () => {
    const tool = new SelectTool();
    const ctx = makeCtx({ selectionColor: '#B8322A' });
    const note = createNote({ position: { x: 200, y: 200 }, size: { w: 100, h: 100 } });
    const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 400, y: 400 } });
    ctx.store.add(note);
    ctx.store.add(arrow);
    tool.onActivate(ctx);
    tool.setSelection([arrow.id]);
    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerMove(pt(210, 210), ctx);

    const { ctx: canvas, styles } = recordingCanvas();
    tool.renderOverlay?.(canvas);

    expect(styles).toContain('#B8322A');
    expect(styles).not.toContain('#2196F3');
  });
});

describe('SelectTool link badge', () => {
  function setup(linked = true, selected = true) {
    const tool = new SelectTool();
    const openLink = vi.fn();
    const setCursor = vi.fn();
    const ctx = makeCtx({ openLink, setCursor });
    const shape = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 }, shape: 'rectangle' }),
      link: linked ? 'https://x.y' : undefined,
    };
    ctx.store.add(shape);
    tool.onActivate(ctx);
    if (selected) tool.setSelection([shape.id]);
    const before = ctx.store.getAll();
    return { tool, ctx, openLink, setCursor, shape, before };
  }

  function click(tool: SelectTool, ctx: ToolContext, x: number, y: number): void {
    tool.onPointerDown(pt(x, y), ctx);
    tool.onPointerUp(pt(x, y), ctx);
  }

  it('a badge press never starts a drag, resize or marquee', () => {
    const { tool, ctx, openLink, shape, before } = setup();
    tool.onPointerDown(pt(122, -22), ctx);
    expect(tool.isMarqueeActive).toBe(false);
    tool.onPointerMove(pt(124, -22), ctx);
    tool.onPointerUp(pt(124, -22), ctx);
    expect(ctx.store.getAll()).toEqual(before);
    expect(tool.selectedIds).toEqual([shape.id]);
    expect(openLink).toHaveBeenCalledTimes(1);
  });

  it.each(['mouse', 'touch', 'pen'] as const)(
    'badge down then up opens the link for %s without changing the selection',
    (pointerType) => {
      const { tool, ctx, openLink, shape, before } = setup();
      tool.onPointerDown({ ...pt(122, -22), pointerType }, ctx);
      tool.onPointerUp({ ...pt(122, -22), pointerType }, ctx);
      expect(openLink).toHaveBeenCalledTimes(1);
      expect(openLink).toHaveBeenCalledWith(shape.id);
      expect(tool.selectedIds).toEqual([shape.id]);
      expect(ctx.store.getAll()).toEqual(before);
    },
  );

  it('the hover survives the path from the element corner to its badge', () => {
    const { tool, ctx, openLink, setCursor } = setup(true, false);
    tool.onHover?.(pt(50, 25), ctx);
    tool.onHover?.(pt(113, -13), ctx);
    tool.onHover?.(pt(122, -22), ctx);
    expect(setCursor).toHaveBeenLastCalledWith('pointer');
    click(tool, ctx, 122, -22);
    expect(openLink).toHaveBeenCalledTimes(1);

    tool.onHover?.(pt(200, 200), ctx);
    click(tool, ctx, 122, -22);
    expect(openLink).toHaveBeenCalledTimes(1);
  });

  it('leaving the element away from the badge clears the hover', () => {
    const { tool, ctx, openLink } = setup(true, false);
    tool.onHover?.(pt(50, 25), ctx);
    tool.onHover?.(pt(-40, 25), ctx);
    click(tool, ctx, 122, -22);
    expect(openLink).not.toHaveBeenCalled();
  });

  it('moving more than 6 px before up opens nothing', () => {
    const { tool, ctx, openLink } = setup();
    tool.onPointerDown(pt(122, -22), ctx);
    tool.onPointerMove(pt(130, -22), ctx);
    tool.onPointerUp(pt(130, -22), ctx);
    expect(openLink).not.toHaveBeenCalled();
  });

  it('cancel opens nothing', () => {
    const { tool, ctx, openLink } = setup();
    tool.onPointerDown(pt(122, -22), ctx);
    tool.onPointerCancel(pt(122, -22), ctx);
    tool.onPointerUp(pt(122, -22), ctx);
    expect(openLink).not.toHaveBeenCalled();
  });

  it('the badge of a hovered unselected element opens', () => {
    const { tool, ctx, openLink, shape } = setup(true, false);
    tool.onHover?.(pt(50, 25), ctx);
    click(tool, ctx, 122, -22);
    expect(openLink).toHaveBeenCalledWith(shape.id);
    expect(tool.selectedIds).toEqual([]);
  });

  it('no badge hit on an element without a link', () => {
    const { tool, ctx, openLink } = setup(false);
    tool.onPointerDown(pt(122, -22), ctx);
    expect(tool.isMarqueeActive).toBe(true);
    tool.onPointerUp(pt(122, -22), ctx);
    expect(openLink).not.toHaveBeenCalled();
    expect(tool.selectedIds).toEqual([]);
  });

  it('the badge of an element rotated 180° sits outside its rotated ne corner', () => {
    const { tool, ctx, openLink, shape } = setup();
    ctx.store.update(shape.id, { rotation: Math.PI });
    const rotated = ctx.store.getById(shape.id);
    if (!rotated) throw new Error('expected shape');
    expect(isInsideBounds({ x: -22, y: 72 }, rotated, ctx)).toBe(false);

    click(tool, ctx, 14, 36);
    expect(openLink).not.toHaveBeenCalled();
    click(tool, ctx, -22, 72);
    expect(openLink).toHaveBeenCalledWith(shape.id);
  });

  it('the hover survives the path to the badge of an element rotated 90°', () => {
    const { tool, ctx, openLink, setCursor, shape } = setup(true, false);
    ctx.store.update(shape.id, { rotation: Math.PI / 2 });
    tool.onHover?.(pt(50, 25), ctx);
    tool.onHover?.(pt(88, 84), ctx);
    tool.onHover?.(pt(97, 97), ctx);
    expect(setCursor).toHaveBeenLastCalledWith('pointer');
    click(tool, ctx, 97, 97);
    expect(openLink).toHaveBeenCalledWith(shape.id);
  });

  it('hovering the badge sets the pointer cursor', () => {
    const { tool, ctx, setCursor } = setup();
    tool.onHover?.(pt(122, -22), ctx);
    expect(setCursor).toHaveBeenCalledWith('pointer');
  });
});

describe('SelectTool pointer cancel', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  function setup(registry?: ElementRegistry) {
    const store = new ElementStore(registry);
    const stack = new HistoryStack();
    const recorder = new HistoryRecorder(store, stack);
    const ctx = makeCtx({ store, elementRegistry: registry });
    const tool = new SelectTool();
    const manager = new RealToolManager();
    manager.register(tool);
    manager.setTool('select', ctx);
    const element = document.createElement('div');
    document.body.appendChild(element);
    const handler = new InputHandler(element, ctx.camera, {
      toolManager: manager,
      toolContext: ctx,
      historyRecorder: recorder,
      actions: new ActionRegistry(() => ({
        viewport: null as unknown as Viewport,
        store,
        selectedIds: [],
      })),
    });
    cleanups.push(() => {
      handler.destroy();
      element.remove();
    });
    const fire = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
      element.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 1,
          button: 0,
          pointerType: 'mouse',
          clientX: x,
          clientY: y,
          ...init,
        }),
      );
    // Down at the first point, move through the rest, then cancel at the last.
    const cancelledDrag = (path: Point[], init: PointerEventInit = {}) => {
      const [first, ...rest] = path;
      if (!first) return;
      fire('pointerdown', first.x, first.y, init);
      for (const p of rest) fire('pointermove', p.x, p.y, init);
      const last = rest[rest.length - 1] ?? first;
      fire('pointercancel', last.x, last.y, init);
    };
    return { store, stack, ctx, tool, cancelledDrag };
  }

  function updatedIds(store: ElementStore): string[] {
    const ids: string[] = [];
    store.on('update', ({ current }) => ids.push(current.id));
    return ids;
  }

  function rect(x: number, y: number, w: number, h: number) {
    return createShape({ shape: 'rectangle', position: { x, y }, size: { w, h } });
  }

  function snapshot(store: ElementStore, id: string) {
    return structuredClone(store.getById(id));
  }

  function expectRestored(store: ElementStore, id: string, before: unknown) {
    const after = store.getById(id);
    expect(after).toEqual({ ...(before as object), version: expect.any(Number) });
    expect(after?.rotation).toBeUndefined();
    expect(after?.type === 'shape' ? after.flip : undefined).toBeUndefined();
  }

  it('a cancelled move returns the element, records nothing and tells observers', () => {
    const { store, stack, tool, cancelledDrag } = setup();
    const shape = rect(100, 100, 50, 50);
    store.add(shape);
    const observer = { onDragEnd: vi.fn(), onDragCancel: vi.fn() };
    tool.addDragObserver(observer);

    const undo = stack.undoCount;

    cancelledDrag([
      { x: 120, y: 120 },
      { x: 180, y: 150 },
    ]);

    expect(store.getById(shape.id)?.position).toEqual({ x: 100, y: 100 });
    expect(stack.undoCount).toBe(undo);
    expect(observer.onDragCancel).toHaveBeenCalledTimes(1);
    expect(observer.onDragEnd).not.toHaveBeenCalled();
  });

  it('a store update listener sees the restore of a cancelled move', () => {
    const { store, cancelledDrag } = setup();
    const shape = rect(100, 100, 50, 50);
    store.add(shape);
    const positions: Point[] = [];
    store.on('update', ({ current }) => positions.push(current.position));

    cancelledDrag([
      { x: 120, y: 120 },
      { x: 180, y: 150 },
    ]);

    expect(positions.at(-1)).toEqual({ x: 100, y: 100 });
  });

  it('a cancel right after pointer down changes nothing', () => {
    const { store, stack, tool, cancelledDrag } = setup();
    const shape = rect(100, 100, 50, 50);
    store.add(shape);
    const before = snapshot(store, shape.id);
    const onDragCancel = vi.fn();
    tool.addDragObserver({ onDragCancel });
    const updates = updatedIds(store);

    const undo = stack.undoCount;

    expect(() => cancelledDrag([{ x: 120, y: 120 }])).not.toThrow();

    expect(store.getById(shape.id)).toEqual(before);
    expect(updates).toEqual([]);
    expect(onDragCancel).not.toHaveBeenCalled();
    expect(stack.undoCount).toBe(undo);
  });

  it('a cancelled resize restores the element and its bound arrow', () => {
    const { store, stack, tool, cancelledDrag } = setup();
    const shape = rect(100, 100, 100, 80);
    const arrow = createArrow({
      from: { x: 150, y: 140 },
      to: { x: 400, y: 400 },
      fromBinding: { elementId: shape.id },
    });
    store.add(shape);
    store.add(arrow);
    tool.setSelection([shape.id]);
    const before = snapshot(store, shape.id);
    const arrowBefore = snapshot(store, arrow.id);

    const undo = stack.undoCount;

    cancelledDrag([
      { x: 200, y: 180 },
      { x: 260, y: 240 },
    ]);

    expectRestored(store, shape.id, before);
    const restoredArrow = store.getById(arrow.id);
    expect(restoredArrow?.type === 'arrow' && restoredArrow.from).toEqual({ x: 150, y: 140 });
    expect(restoredArrow?.type === 'arrow' && restoredArrow.to).toEqual(
      arrowBefore?.type === 'arrow' && arrowBefore.to,
    );
    expect(stack.undoCount).toBe(undo);
  });

  it('a cancelled rotate removes the rotation it added', () => {
    const { store, stack, tool, cancelledDrag } = setup();
    const shape = rect(100, 100, 100, 80);
    store.add(shape);
    tool.setSelection([shape.id]);
    const before = snapshot(store, shape.id);
    const handle = getOverlayLayout(shape, 1)?.rotateHandle;
    if (!handle) throw new Error('Missing rotate handle');

    const undo = stack.undoCount;

    cancelledDrag([handle, { x: handle.x + 80, y: handle.y + 60 }]);

    expectRestored(store, shape.id, before);
    expect(stack.undoCount).toBe(undo);
  });

  it('a cancel on a resize handle before the first move writes nothing', () => {
    const { store, tool, cancelledDrag } = setup();
    const shape = rect(100, 100, 100, 80);
    store.add(shape);
    store.add(
      createArrow({
        from: { x: 150, y: 140 },
        to: { x: 400, y: 400 },
        fromBinding: { elementId: shape.id },
      }),
    );
    tool.setSelection([shape.id]);
    const updates = updatedIds(store);

    cancelledDrag([{ x: 200, y: 180 }]);

    expect(updates).toEqual([]);
  });

  it('a cancelled line handle drag leaves an untouched bound arrow alone', () => {
    const { store, tool, cancelledDrag } = setup();
    const line = createShape({ shape: 'line', position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
    const arrow = createArrow({
      from: { x: 50, y: 50 },
      to: { x: 400, y: 400 },
      fromBinding: { elementId: line.id },
    });
    store.add(line);
    store.add(arrow);
    tool.setSelection([line.id]);
    const updates = updatedIds(store);

    cancelledDrag([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
    ]);

    expect(updates).toContain(line.id);
    expect(updates).not.toContain(arrow.id);
  });

  it('a cancelled note resize does not fit the note height', () => {
    const { store, ctx, tool, cancelledDrag } = setup();
    const fitNoteHeight = vi.fn();
    ctx.fitNoteHeight = fitNoteHeight;
    const note = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 100 } });
    store.add(note);
    tool.setSelection([note.id]);

    cancelledDrag([
      { x: 200, y: 200 },
      { x: 240, y: 240 },
    ]);

    expect(store.getById(note.id)).toMatchObject({
      size: { w: 100, h: 100 },
    });
    expect(fitNoteHeight).not.toHaveBeenCalled();
  });

  it('a cancelled line handle drag removes the flip it added', () => {
    const { store, stack, tool, cancelledDrag } = setup();
    const line = createShape({ shape: 'line', position: { x: 0, y: 0 }, size: { w: 100, h: 100 } });
    store.add(line);
    tool.setSelection([line.id]);
    const before = snapshot(store, line.id);

    const undo = stack.undoCount;

    cancelledDrag([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
    ]);

    expectRestored(store, line.id, before);
    expect(stack.undoCount).toBe(undo);
  });

  it('a cancelled extension handle drag restores the element', () => {
    const registry = new ElementRegistry();
    registry.register<ExtensionElementEnvelope>({
      type: 'test:grip',
      legacyTypes: [],
      decodeLegacy: (raw) => raw as unknown as ExtensionElementEnvelope,
      validateData: () => true,
      unwrap: (element) => element,
      wrap: (element) => element,
      bounds: (el) => ({ x: el.position.x, y: el.position.y, w: 100, h: 100 }),
      interaction: {
        hitTestHandle: (_el, point) =>
          point.x === 10 && point.y === 10 ? { id: 'grip', cursor: 'move' } : null,
        updateHandle: (el, _id, point) => ({ ...el, position: point, rotation: 1 }),
      },
      renderMode: 'canvas',
    });
    const { store, stack, tool, cancelledDrag } = setup(registry);
    const element: ExtensionElementEnvelope = {
      id: 'ext',
      type: 'extension',
      extensionType: 'test:grip',
      position: { x: 0, y: 0 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: '',
      data: {},
    };
    store.add(element);
    tool.setSelection([element.id]);
    const before = snapshot(store, element.id);

    const undo = stack.undoCount;

    cancelledDrag([
      { x: 10, y: 10 },
      { x: 60, y: 40 },
    ]);

    expectRestored(store, element.id, before);
    expect(stack.undoCount).toBe(undo);
  });

  it('a cancelled arrow handle drag restores the arrow and records nothing', () => {
    const { store, stack, tool, cancelledDrag } = setup();
    const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 200, y: 0 } });
    store.add(arrow);
    tool.setSelection([arrow.id]);
    const before = snapshot(store, arrow.id);

    const undo = stack.undoCount;

    cancelledDrag([
      { x: 200, y: 0 },
      { x: 200, y: 100 },
    ]);

    const after = store.getById(arrow.id);
    expect(after?.type === 'arrow' && after.to).toEqual({ x: 200, y: 0 });
    expect(after).toEqual({
      ...before,
      version: expect.any(Number),
      cachedControlPoint: expect.anything(),
    });
    expect(stack.undoCount).toBe(undo);
  });

  describe('marquee', () => {
    function marqueeSetup() {
      const s = setup();
      const a = rect(0, 0, 40, 40);
      const b = rect(200, 200, 40, 40);
      s.store.add(a);
      s.store.add(b);
      s.tool.setSelection([a.id]);
      const seen: string[][] = [];
      s.tool.onSelectionChange(() => seen.push(s.tool.selectedIds));
      return { ...s, a, b, seen };
    }

    it('a cancelled plain marquee restores the selection and notifies listeners', () => {
      const { tool, cancelledDrag, a, seen } = marqueeSetup();

      cancelledDrag([
        { x: 150, y: 150 },
        { x: 260, y: 260 },
      ]);

      expect(tool.selectedIds).toEqual([a.id]);
      expect(seen.at(-1)).toEqual([a.id]);
    });

    it('a cancelled Shift lasso keeps the selection', () => {
      const { tool, cancelledDrag, a } = marqueeSetup();

      cancelledDrag(
        [
          { x: 180, y: 180 },
          { x: 260, y: 180 },
          { x: 260, y: 260 },
          { x: 180, y: 260 },
        ],
        { shiftKey: true, altKey: true },
      );

      expect(tool.selectedIds).toEqual([a.id]);
    });
  });
});

describe('SelectTool lasso pointer up', () => {
  function lassoPt(x: number, y: number, shiftKey = false): PointerState {
    return { ...pt(x, y), shiftKey, altKey: true };
  }

  it('closes a one-move lasso with the pointer-up point', () => {
    const tool = new SelectTool();
    const ctx = makeCtx();
    const b = createShape({
      shape: 'rectangle',
      position: { x: 235, y: 195 },
      size: { w: 10, h: 10 },
    });
    ctx.store.add(b);

    tool.onPointerDown(lassoPt(180, 180), ctx);
    tool.onPointerMove(lassoPt(260, 180), ctx);
    tool.onPointerUp(lassoPt(260, 260), ctx);

    expect(tool.selectedIds).toEqual([b.id]);
  });

  it('a Shift lasso too short to close keeps the selection', () => {
    const tool = new SelectTool();
    const ctx = makeCtx();
    const a = createShape({ shape: 'rectangle', position: { x: 0, y: 0 }, size: { w: 20, h: 20 } });
    ctx.store.add(a);
    tool.setSelection([a.id]);

    tool.onPointerDown(lassoPt(180, 180, true), ctx);
    tool.onPointerMove(lassoPt(200, 180, true), ctx);
    tool.onPointerUp(lassoPt(200, 180, true), ctx);

    expect(tool.selectedIds).toEqual([a.id]);
  });

  it('a Shift click with the lasso still clears the selection', () => {
    const tool = new SelectTool({ marquee: 'lasso' });
    const ctx = makeCtx();
    const a = createShape({ shape: 'rectangle', position: { x: 0, y: 0 }, size: { w: 20, h: 20 } });
    ctx.store.add(a);
    tool.setSelection([a.id]);

    tool.onPointerDown(shiftPt(180, 180), ctx);
    tool.onPointerUp(shiftPt(180, 180), ctx);

    expect(tool.selectedIds).toEqual([]);
  });
});
