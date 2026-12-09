// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { FieldNotesCanvas } from '../field-notes-canvas';
import { useSelectionOps } from './use-selection-ops';
import type { UseSelectionOpsResult } from './use-selection-ops';
import { SelectTool, createNote, createShape } from '@fieldnotes/core';
import type { Viewport } from '@fieldnotes/core';

function setup(): { getResult: () => UseSelectionOpsResult; getVp: () => Viewport | null } {
  let result: UseSelectionOpsResult | null = null;
  let vp: Viewport | null = null;

  function Consumer() {
    result = useSelectionOps();
    return null;
  }

  render(
    <FieldNotesCanvas
      tools={[new SelectTool()]}
      defaultTool="select"
      onReady={(v) => {
        vp = v;
      }}
    >
      <Consumer />
    </FieldNotesCanvas>,
  );

  return {
    getResult: () => {
      if (!result) throw new Error('hook result not captured');
      return result;
    },
    getVp: () => vp,
  };
}

function select(vp: Viewport | null, ids: string[]): void {
  act(() => {
    const sel = vp?.toolManager.getTool<SelectTool>('select');
    sel?.setSelection(ids);
  });
}

describe('useSelectionOps', () => {
  afterEach(cleanup);

  it('reports empty defaults with no selection', () => {
    const { getResult } = setup();
    const r = getResult();
    expect(r.selectedCount).toBe(0);
    expect(r.selectedIds).toEqual([]);
    expect(r.canGroup).toBe(false);
    expect(r.canUngroup).toBe(false);
    expect(r.canAlign).toBe(false);
    expect(r.canDistribute).toBe(false);
    expect(r.isLocked).toBeNull();
  });

  it('derives can-predicates from selection size', () => {
    const { getResult, getVp } = setup();
    const vp = getVp();

    const ids: string[] = [];
    act(() => {
      for (let i = 0; i < 3; i++) {
        const note = createNote({ position: { x: i * 100, y: 0 } });
        vp?.store.add(note);
        ids.push(note.id);
      }
    });

    select(vp, ids.slice(0, 2));
    let r = getResult();
    expect(r.selectedCount).toBe(2);
    expect(r.canGroup).toBe(true);
    expect(r.canAlign).toBe(true);
    expect(r.canDistribute).toBe(false);

    select(vp, ids);
    r = getResult();
    expect(r.selectedCount).toBe(3);
    expect(r.canDistribute).toBe(true);
  });

  it('group makes the selection ungroupable', () => {
    const { getResult, getVp } = setup();
    const vp = getVp();

    const ids: string[] = [];
    act(() => {
      for (let i = 0; i < 2; i++) {
        const note = createNote({ position: { x: i * 100, y: 0 } });
        vp?.store.add(note);
        ids.push(note.id);
      }
    });

    select(vp, ids);
    expect(getResult().canUngroup).toBe(false);

    act(() => {
      getResult().group();
    });

    expect(getResult().canUngroup).toBe(true);
  });

  it('toggleLock flips isLocked for the selection', () => {
    const { getResult, getVp } = setup();
    const vp = getVp();

    let noteId = '';
    act(() => {
      const note = createNote({ position: { x: 0, y: 0 } });
      vp?.store.add(note);
      noteId = note.id;
    });

    select(vp, [noteId]);
    expect(getResult().isLocked).toBe(false);

    act(() => {
      getResult().toggleLock();
    });
    expect(getResult().isLocked).toBe(true);

    act(() => {
      getResult().toggleLock();
    });
    expect(getResult().isLocked).toBe(false);
  });

  it('does not re-render when an unrelated store change leaves the selection unchanged', () => {
    let renders = 0;
    const seen: { result: UseSelectionOpsResult | null } = { result: null };
    let vp: Viewport | null = null;

    function Consumer() {
      renders++;
      seen.result = useSelectionOps();
      return null;
    }

    render(
      <FieldNotesCanvas
        tools={[new SelectTool()]}
        defaultTool="select"
        onReady={(v) => {
          vp = v;
        }}
      >
        <Consumer />
      </FieldNotesCanvas>,
    );

    const ids: string[] = [];
    act(() => {
      for (let i = 0; i < 2; i++) {
        const note = createNote({ position: { x: i * 100, y: 0 } });
        vp?.store.add(note);
        ids.push(note.id);
      }
    });
    select(vp, ids);
    expect(seen.result?.selectedCount).toBe(2);

    const before = renders;
    act(() => {
      vp?.store.add(createNote({ position: { x: 999, y: 999 } }));
    });

    expect(renders - before).toBe(0);
    expect(seen.result?.selectedCount).toBe(2);
    expect(seen.result?.selectedIds).toEqual(ids);
  });

  it('align(left) snaps selected elements to the min x', () => {
    const { getResult, getVp } = setup();
    const vp = getVp();

    const ids: string[] = [];
    act(() => {
      const a = createNote({ position: { x: 50, y: 0 } });
      const b = createNote({ position: { x: 300, y: 0 } });
      vp?.store.add(a);
      vp?.store.add(b);
      ids.push(a.id, b.id);
    });

    select(vp, ids);
    act(() => {
      getResult().align('left');
    });

    const xs = ids.map((id) => vp?.store.getById(id)?.position.x);
    expect(xs[0]).toBe(50);
    expect(xs[1]).toBe(50);
  });

  it('rotateCW / rotateCCW delegate to viewport.rotateSelection', () => {
    const { getResult, getVp } = setup();
    const vp = getVp();
    if (!vp) throw new Error('viewport not captured');
    const spy = vi.spyOn(vp, 'rotateSelection');

    act(() => {
      getResult().rotateCW();
    });
    expect(spy).toHaveBeenCalledWith('cw');

    act(() => {
      getResult().rotateCCW();
    });
    expect(spy).toHaveBeenCalledWith('ccw');
  });

  describe('set, clear and flip', () => {
    function addShapes(vp: Viewport | null, positions: [number, number][]): string[] {
      const ids: string[] = [];
      act(() => {
        for (const [x, y] of positions) {
          const shape = createShape({ position: { x, y }, size: { w: 100, h: 50 } });
          vp?.store.add(shape);
          ids.push(shape.id);
        }
      });
      return ids;
    }

    it('setSelection selects a shape and enables canFlip', () => {
      const { getResult, getVp } = setup();
      const [id = ''] = addShapes(getVp(), [[0, 0]]);
      expect(getResult().canFlip).toBe(false);
      act(() => getResult().setSelection([id]));
      expect(getResult().selectedIds).toEqual([id]);
      expect(getResult().canFlip).toBe(true);
    });

    it('flipHorizontal swaps the x positions of two shapes', () => {
      const { getResult, getVp } = setup();
      const vp = getVp();
      const ids = addShapes(vp, [
        [0, 0],
        [200, 0],
      ]);
      act(() => getResult().setSelection(ids));
      act(() => getResult().flipHorizontal());
      expect(ids.map((id) => vp?.store.getById(id)?.position)).toEqual([
        { x: 200, y: 0 },
        { x: 0, y: 0 },
      ]);
    });

    it('flipVertical mirrors y and keeps x', () => {
      const { getResult, getVp } = setup();
      const vp = getVp();
      const ids = addShapes(vp, [
        [0, 0],
        [200, 100],
      ]);
      act(() => getResult().setSelection(ids));
      act(() => getResult().flipVertical());
      expect(ids.map((id) => vp?.store.getById(id)?.position)).toEqual([
        { x: 0, y: 100 },
        { x: 200, y: 0 },
      ]);
    });

    it('clearSelection empties the selection', () => {
      const { getResult, getVp } = setup();
      const ids = addShapes(getVp(), [[0, 0]]);
      act(() => getResult().setSelection(ids));
      act(() => getResult().clearSelection());
      expect(getResult().selectedIds).toEqual([]);
      expect(getResult().canFlip).toBe(false);
    });
  });
});
