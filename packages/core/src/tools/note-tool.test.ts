import { describe, it, expect, vi } from 'vitest';
import { NoteTool } from './note-tool';
import { ToolManager } from './tool-manager';
import { ElementStore } from '../elements/element-store';
import { Camera } from '../canvas/camera';
import { ConstraintServiceProxy } from '../core/constraint-service';
import { snapPoint } from '../core/snap';
import type { ToolContext, PointerState } from './types';
import type { NoteElement } from '../elements/types';

function makeSnapProxy(gridSize: number): ConstraintServiceProxy {
  const proxy = new ConstraintServiceProxy();
  proxy.setImplementation({
    constrainPoint: (p) => snapPoint(p, gridSize),
    getConstraintInfo: () => ({
      type: 'square',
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

describe('NoteTool', () => {
  it('has name "note"', () => {
    expect(new NoteTool().name).toBe('note');
  });

  it('creates a note at click position', () => {
    const tool = new NoteTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(100, 200), ctx);
    tool.onPointerUp(pt(100, 200), ctx);

    expect(ctx.store.count).toBe(1);
    const note = ctx.store.getAll()[0] as NoteElement;
    expect(note.type).toBe('note');
    expect(note.position).toEqual({ x: 100, y: 200 });
  });

  it('uses configured defaults', () => {
    const tool = new NoteTool({
      backgroundColor: '#ff9800',
      size: { w: 300, h: 200 },
    });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    const note = ctx.store.getAll()[0] as NoteElement;
    expect(note.backgroundColor).toBe('#ff9800');
    expect(note.size).toEqual({ w: 300, h: 200 });
  });

  it('uses configured textColor', () => {
    const tool = new NoteTool({ textColor: '#ffffff' });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    const note = ctx.store.getAll()[0] as NoteElement;
    expect(note.textColor).toBe('#ffffff');
  });

  it('updates options via setOptions', () => {
    const tool = new NoteTool();
    const ctx = makeCtx();

    tool.setOptions({ backgroundColor: '#ff5722', textColor: '#ffffff' });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    const note = ctx.store.getAll()[0] as NoteElement;
    expect(note.backgroundColor).toBe('#ff5722');
    expect(note.textColor).toBe('#ffffff');
  });

  it('converts screen to world coords', () => {
    const camera = new Camera();
    camera.pan(-100, -100);
    const ctx = makeCtx({ camera });
    const tool = new NoteTool();

    tool.onPointerDown(pt(50, 50), ctx);
    tool.onPointerUp(pt(50, 50), ctx);

    const note = ctx.store.getAll()[0] as NoteElement;
    expect(note.position.x).toBe(150);
    expect(note.position.y).toBe(150);
  });

  it('requests render after placing note', () => {
    const tool = new NoteTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    expect(ctx.requestRender).toHaveBeenCalled();
  });

  it('calls switchTool to select after placing', () => {
    const tool = new NoteTool();
    const switchTool = vi.fn();
    const ctx = makeCtx({ switchTool });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    expect(switchTool).toHaveBeenCalledWith('select');
  });

  it('snaps placement position to grid', () => {
    const tool = new NoteTool();
    const ctx = makeCtx();
    ctx.constraintService = makeSnapProxy(24);

    tool.onPointerDown(pt(37, 55), ctx);
    tool.onPointerUp(pt(37, 55), ctx);

    const note = ctx.store.getAll()[0] as NoteElement;
    // snapPoint(37,24)=48, snapPoint(55,24)=48
    expect(note.position).toEqual({ x: 48, y: 48 });
  });

  it('calls editElement with the new note id', () => {
    const tool = new NoteTool();
    const editElement = vi.fn();
    const ctx = makeCtx({ editElement });

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    expect(editElement).toHaveBeenCalledTimes(1);
    const noteId = ctx.store.getAll()[0]?.id;
    expect(editElement).toHaveBeenCalledWith(noteId);
  });

  it('uses configured fontSize', () => {
    const tool = new NoteTool({ fontSize: 18 });
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    const note = ctx.store.getAll()[0] as NoteElement;
    expect(note.fontSize).toBe(18);
  });

  it('defaults fontSize to 18', () => {
    const tool = new NoteTool();
    const ctx = makeCtx();

    tool.onPointerDown(pt(0, 0), ctx);
    tool.onPointerUp(pt(0, 0), ctx);

    const note = ctx.store.getAll()[0] as NoteElement;
    expect(note.fontSize).toBe(18);
  });

  describe('getOptions', () => {
    it('returns current options', () => {
      const tool = new NoteTool({ backgroundColor: '#ff0000', textColor: '#00ff00' });
      expect(tool.getOptions()).toEqual({
        backgroundColor: '#ff0000',
        textColor: '#00ff00',
        size: { w: 200, h: 100 },
        fontSize: 18,
      });
    });
  });

  describe('onOptionsChange', () => {
    it('fires listener when setOptions is called', () => {
      const tool = new NoteTool();
      const listener = vi.fn();
      tool.onOptionsChange(listener);
      tool.setOptions({ backgroundColor: '#0000ff' });
      expect(listener).toHaveBeenCalledOnce();
    });

    it('returns unsubscribe function', () => {
      const tool = new NoteTool();
      const listener = vi.fn();
      const unsub = tool.onOptionsChange(listener);
      unsub();
      tool.setOptions({ backgroundColor: '#0000ff' });
      expect(listener).not.toHaveBeenCalled();
    });
  });

  it('does not create a note when the manager cancels the gesture', () => {
    const tool = new NoteTool();
    const manager = new ToolManager();
    manager.register(tool);
    const switchTool = vi.fn();
    const editElement = vi.fn();
    const ctx = makeCtx({ switchTool, editElement });
    manager.setTool('note', ctx);

    manager.handlePointerDown(pt(10, 10), ctx);
    manager.handlePointerCancel(pt(10, 10), ctx);

    expect(ctx.store.count).toBe(0);
    expect(switchTool).not.toHaveBeenCalled();
    expect(editElement).not.toHaveBeenCalled();
  });
});

describe('NoteTool style', () => {
  it('maps style keys onto its own options', () => {
    const tool = new NoteTool();
    const changed = vi.fn();
    tool.onOptionsChange(changed);
    tool.setStyle({ color: '#ff0000', fillColor: '#00ff00', fontSize: 22, opacity: 0.5 });
    expect(tool.getOptions()).toMatchObject({
      textColor: '#ff0000',
      backgroundColor: '#00ff00',
      fontSize: 22,
    });
    expect(tool.getStyle()).toEqual({ color: '#ff0000', fillColor: '#00ff00', fontSize: 22 });
    expect(changed).toHaveBeenCalledTimes(1);
    tool.setStyle({ opacity: 0.5 });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
