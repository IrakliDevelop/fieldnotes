/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Camera } from './camera';
import { InputHandler } from './input-handler';
import type { InputHandlerOptions } from './input-handler';
import type { ToolManager } from '../tools/tool-manager';
import type { Tool, ToolContext } from '../tools/types';
import type { HistoryRecorder } from '../history/history-recorder';
import type { HistoryStack } from '../history/history-stack';
import { HistoryRecorder as RealHistoryRecorder } from '../history/history-recorder';
import { HistoryStack as RealHistoryStack } from '../history/history-stack';
import { ElementStore } from '../elements/element-store';
import { ToolManager as RealToolManager } from '../tools/tool-manager';
import { createNote, createArrow } from '../elements/element-factory';
import type { ArrowElement } from '../elements/types';
import { ActionRegistry } from '../actions/action-registry';
import type { ActionContext } from '../actions/types';
import type { Viewport } from './viewport';
import { createToolAction, DEFAULT_TOOL_SHORTCUTS } from '../actions/builtin-actions';
import { FrameTool } from '../tools/frame-tool';
import { ArrowTool } from '../tools/arrow-tool';
import { SelectTool } from '../tools/select-tool';
import { getDefaultElementRegistry } from '../elements/default-registry';

function wheel(el: HTMLElement, opts: WheelEventInit = {}): WheelEvent {
  const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...opts });
  el.dispatchEvent(e);
  return e;
}

function pointerDown(el: HTMLElement, opts: PointerEventInit = {}) {
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, ...opts }));
}

function pointerMove(el: HTMLElement, opts: PointerEventInit = {}) {
  el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, ...opts }));
}

function pointerUp(el: HTMLElement, opts: PointerEventInit = {}) {
  el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, ...opts }));
}

function pointerCancel(el: HTMLElement, opts: PointerEventInit = {}) {
  el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, ...opts }));
}

function keyDown(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

function keyUp(key: string) {
  window.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
}

function clipboardWith(items: DataTransferItem[], target?: EventTarget): ClipboardEvent {
  const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(e, 'clipboardData', {
    value: { items, getData: () => '', files: [] },
    configurable: true,
  });
  if (target) Object.defineProperty(e, 'target', { value: target, configurable: true });
  return e;
}

function imageItem(file: File): DataTransferItem {
  return {
    kind: 'file',
    type: file.type,
    getAsFile: () => file,
  } as unknown as DataTransferItem;
}

function pasteEvent(target?: EventTarget) {
  window.dispatchEvent(clipboardWith([], target));
}

function fakeRecorder() {
  const hr = {
    begin: vi.fn(),
    commit: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    run: (fn: () => void): void => {
      hr.begin();
      fn();
      hr.commit();
    },
  };
  return hr;
}

function stubToolManager() {
  return {
    handlePointerDown: vi.fn(),
    handlePointerMove: vi.fn(),
    handlePointerUp: vi.fn(),
    handlePointerCancel: vi.fn(),
  } as unknown as ToolManager;
}

function stubToolContext(): ToolContext {
  return {
    camera: new Camera(),
    store: {} as ToolContext['store'],
    requestRender: vi.fn(),
    requestOverlayRender: vi.fn(),
  };
}

function stubActionRegistry(getSelectedIds: () => readonly string[] = () => []): ActionRegistry {
  return new ActionRegistry((): ActionContext => ({
    viewport: null as unknown as Viewport,
    store: null as unknown as ActionContext['store'],
    selectedIds: getSelectedIds(),
  }));
}

describe('InputHandler', () => {
  let element: HTMLDivElement;
  let camera: Camera;
  let handler: InputHandler;

  beforeEach(() => {
    element = document.createElement('div');
    document.body.appendChild(element);
    camera = new Camera();
    handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
    element.focus();
  });

  afterEach(() => {
    handler.destroy();
    document.body.removeChild(element);
  });

  describe('zoom with wheel', () => {
    it('zooms in on wheel scroll up', () => {
      wheel(element, { deltaY: -100, clientX: 0, clientY: 0, ctrlKey: true });
      expect(camera.zoom).toBeGreaterThan(1);
    });

    it('zooms out on wheel scroll down', () => {
      wheel(element, { deltaY: 100, clientX: 0, clientY: 0, ctrlKey: true });
      expect(camera.zoom).toBeLessThan(1);
    });

    it('zooms at the cursor position', () => {
      wheel(element, { deltaY: -100, clientX: 200, clientY: 200, ctrlKey: true });
      const pos = camera.position;
      expect(pos.x).not.toBe(0);
      expect(pos.y).not.toBe(0);
    });
  });

  describe('wheel modes', () => {
    function rebuild(options: Partial<InputHandlerOptions>): void {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry(), ...options });
    }

    beforeEach(() => {
      Object.defineProperty(element, 'clientHeight', { value: 600, configurable: true });
    });

    it('plain wheel pans by both deltas by default', () => {
      const e = wheel(element, { deltaX: 30, deltaY: 40 });
      expect(camera.position).toEqual({ x: -30, y: -40 });
      expect(camera.zoom).toBe(1);
      expect(e.defaultPrevented).toBe(true);
    });

    it('Shift+wheel with only a vertical delta pans horizontally', () => {
      wheel(element, { shiftKey: true, deltaY: 40, deltaX: 0 });
      expect(camera.position).toEqual({ x: -40, y: 0 });
    });

    it.each(['ctrlKey', 'metaKey'] as const)('%s+wheel zooms', (key) => {
      wheel(element, { deltaY: -100, [key]: true });
      expect(camera.zoom).toBeGreaterThan(1);
    });

    it('line-mode deltas pan 16 px per line', () => {
      wheel(element, { deltaMode: 1, deltaY: 2 });
      expect(camera.position).toEqual({ x: 0, y: -32 });
    });

    it('page-mode deltas pan by the element height', () => {
      wheel(element, { deltaMode: 2, deltaY: 1 });
      expect(camera.position).toEqual({ x: 0, y: -600 });
    });

    it('page-mode Ctrl+wheel zoom is clamped to half', () => {
      wheel(element, { deltaMode: 2, deltaY: 1, ctrlKey: true });
      expect(camera.zoom).toBe(0.5);
    });

    it("wheel: 'zoom' zooms on a plain wheel at the cursor", () => {
      rebuild({ wheel: 'zoom' });
      wheel(element, { deltaY: -100, clientX: 0, clientY: 0 });
      expect(camera.zoom).toBeCloseTo(1.1);
      expect(camera.position.x).toBe(0);
    });

    it.each(['pan', 'zoom'] as const)(
      "embedded plain wheel passes through with wheel: '%s'; Ctrl+wheel zooms",
      (mode) => {
        const onWheelPassThrough = vi.fn();
        rebuild({ wheel: mode, embeddedWheel: true, onWheelPassThrough });

        const e = wheel(element, { deltaX: 10, deltaY: 40 });
        expect(camera.position).toEqual({ x: 0, y: 0 });
        expect(camera.zoom).toBe(1);
        expect(e.defaultPrevented).toBe(false);
        expect(onWheelPassThrough).toHaveBeenCalledTimes(1);

        wheel(element, { deltaY: -100, ctrlKey: true });
        expect(camera.zoom).toBeGreaterThan(1);
      },
    );
  });

  describe('pan with middle mouse', () => {
    it('pans on middle mouse drag', () => {
      pointerDown(element, { button: 1, clientX: 100, clientY: 100 });
      pointerMove(element, { button: 1, clientX: 150, clientY: 120 });
      pointerUp(element, { button: 1 });

      expect(camera.position.x).toBe(50);
      expect(camera.position.y).toBe(20);
    });

    it('does not pan after pointer up', () => {
      pointerDown(element, { button: 1, clientX: 100, clientY: 100 });
      pointerUp(element, { button: 1 });
      pointerMove(element, { button: 1, clientX: 200, clientY: 200 });

      expect(camera.position).toEqual({ x: 0, y: 0 });
    });
  });

  describe('pan with space + left mouse', () => {
    it('pans when space is held and left mouse drags', () => {
      keyDown(' ');
      pointerDown(element, { button: 0, clientX: 100, clientY: 100 });
      pointerMove(element, { button: 0, clientX: 160, clientY: 140 });
      pointerUp(element, { button: 0 });
      keyUp(' ');

      expect(camera.position.x).toBe(60);
      expect(camera.position.y).toBe(40);
    });

    it('does not pan with left mouse when space is not held', () => {
      pointerDown(element, { button: 0, clientX: 100, clientY: 100 });
      pointerMove(element, { button: 0, clientX: 200, clientY: 200 });
      pointerUp(element, { button: 0 });

      expect(camera.position).toEqual({ x: 0, y: 0 });
    });
  });

  describe('tool dispatching', () => {
    it('dispatches left-click to tool manager', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, { button: 0, clientX: 50, clientY: 50 });
      pointerMove(element, { clientX: 60, clientY: 60 });
      pointerUp(element, { clientX: 60, clientY: 60 });

      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      expect(tm.handlePointerMove).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
    });

    it('does not dispatch to tool during space+drag pan', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      keyDown(' ');
      pointerDown(element, { button: 0, clientX: 50, clientY: 50 });
      pointerMove(element, { clientX: 60, clientY: 60 });
      pointerUp(element, { clientX: 60, clientY: 60 });
      keyUp(' ');

      expect(tm.handlePointerDown).not.toHaveBeenCalled();
    });

    it('does not dispatch to tool during middle-click pan', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, { button: 1, clientX: 50, clientY: 50 });
      pointerMove(element, { clientX: 60, clientY: 60 });
      pointerUp(element, { button: 1 });

      expect(tm.handlePointerDown).not.toHaveBeenCalled();
    });
  });

  describe('touch support', () => {
    it('sets touch-action none on element', () => {
      expect(element.style.touchAction).toBe('none');
    });

    it('two-finger touch triggers pinch pan', () => {
      pointerDown(element, { pointerId: 1, clientX: 100, clientY: 100 });
      pointerDown(element, { pointerId: 2, clientX: 200, clientY: 200 });
      pointerMove(element, { pointerId: 1, clientX: 110, clientY: 110 });
      pointerMove(element, { pointerId: 2, clientX: 210, clientY: 210 });
      pointerUp(element, { pointerId: 1 });
      pointerUp(element, { pointerId: 2 });

      expect(camera.position.x).not.toBe(0);
    });

    it('zooms around the canvas-local pinch center when the canvas is offset', () => {
      vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
        x: 100,
        y: 50,
        left: 100,
        top: 50,
        right: 500,
        bottom: 350,
        width: 400,
        height: 300,
        toJSON: () => ({}),
      });
      const zoomAt = vi.spyOn(camera, 'zoomAt');

      pointerDown(element, { pointerId: 1, clientX: 200, clientY: 150 });
      pointerDown(element, { pointerId: 2, clientX: 300, clientY: 150 });
      pointerMove(element, { pointerId: 1, clientX: 150, clientY: 150 });

      expect(zoomAt).toHaveBeenCalledWith(1.5, { x: 125, y: 100 });

      pointerUp(element, { pointerId: 1 });
      pointerUp(element, { pointerId: 2 });
    });

    it('ignores extra pointers while the first two continue pinch navigation', () => {
      const pan = vi.spyOn(camera, 'pan');
      pointerDown(element, { pointerId: 1, clientX: 50, clientY: 50 });
      pointerDown(element, { pointerId: 2, clientX: 150, clientY: 150 });
      pointerDown(element, { pointerId: 3, clientX: 250, clientY: 250 });

      pointerMove(element, { pointerId: 3, clientX: 1_000, clientY: 1_000 });

      expect(camera.position).toEqual({ x: 0, y: 0 });
      expect(camera.zoom).toBe(1);

      pan.mockClear();
      pointerMove(element, { pointerId: 1, clientX: 60, clientY: 60 });

      expect(pan).toHaveBeenCalledWith(5, 5);

      pointerUp(element, { pointerId: 3 });
      pointerUp(element, { pointerId: 2 });
      pointerUp(element, { pointerId: 1 });
    });

    it('rebaselines pinch navigation when one of its pointers is replaced', () => {
      const pan = vi.spyOn(camera, 'pan');
      pointerDown(element, { pointerId: 1, clientX: 50, clientY: 50 });
      pointerDown(element, { pointerId: 2, clientX: 150, clientY: 50 });
      pointerDown(element, { pointerId: 3, clientX: 250, clientY: 50 });

      pointerUp(element, { pointerId: 1 });
      pan.mockClear();
      pointerMove(element, { pointerId: 2, clientX: 160, clientY: 50 });

      expect(pan).toHaveBeenCalledWith(5, 0);
      expect(camera.zoom).toBeCloseTo(0.9);

      pointerUp(element, { pointerId: 3 });
      pointerUp(element, { pointerId: 2 });
    });

    it('cancels tool when second finger is added', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();

      pointerDown(element, { pointerId: 2, button: 0, clientX: 150, clientY: 150 });
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();
    });

    it('dispatches tool for touch events even when button is not 0', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 1,
        button: -1,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      pointerUp(element, { pointerId: 1, pointerType: 'touch' });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
    });

    it('dispatches tool for pen events even when button is not 0', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 1,
        button: -1,
        pointerType: 'pen',
        clientX: 50,
        clientY: 50,
      });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      pointerUp(element, { pointerId: 1 });
    });
  });

  describe('tool cancellation', () => {
    it('a second pointer cancels the active tool through handlePointerCancel, not handlePointerUp', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'mouse',
        clientX: 10,
        clientY: 10,
      });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      pointerDown(element, {
        pointerId: 2,
        button: 0,
        pointerType: 'mouse',
        clientX: 60,
        clientY: 60,
      });
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).not.toHaveBeenCalled();
      pointerUp(element, { pointerId: 1 });
      pointerUp(element, { pointerId: 2 });
      expect(tm.handlePointerUp).not.toHaveBeenCalled();
    });

    it('a second touch during a select drag reverts the move', () => {
      const store = new ElementStore();
      const stack = new RealHistoryStack();
      const recorder = new RealHistoryRecorder(store, stack);
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 50, h: 50 } });
      store.add(note);
      const undo = stack.undoCount;
      const manager = new RealToolManager();
      const ctx: ToolContext = { ...stubToolContext(), camera, store };
      manager.register(new SelectTool());
      manager.setTool('select', ctx);
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: manager,
        toolContext: ctx,
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });

      pointerDown(element, { pointerId: 1, pointerType: 'touch', clientX: 120, clientY: 120 });
      pointerMove(element, { pointerId: 1, pointerType: 'touch', clientX: 180, clientY: 150 });
      expect(store.getById(note.id)?.position).not.toEqual({ x: 100, y: 100 });
      pointerDown(element, { pointerId: 2, pointerType: 'touch', clientX: 300, clientY: 300 });

      expect(store.getById(note.id)?.position).toEqual({ x: 100, y: 100 });
      expect(stack.undoCount).toBe(undo);
      pointerUp(element, { pointerId: 1, pointerType: 'touch' });
      pointerUp(element, { pointerId: 2, pointerType: 'touch' });
    });

    it('pointercancel routes the active tool through handlePointerCancel', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'mouse',
        clientX: 10,
        clientY: 10,
      });
      pointerCancel(element, { pointerId: 1 });
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).not.toHaveBeenCalled();
    });

    it('pointerup still routes through handlePointerUp', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'mouse',
        clientX: 10,
        clientY: 10,
      });
      pointerUp(element, { pointerId: 1 });
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
      expect(tm.handlePointerCancel).not.toHaveBeenCalled();
    });

    it('routes a cancelled deferred tap through handlePointerCancel, not handlePointerUp', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      // A touch press is deferred until it moves past the tap threshold, so the
      // tool has seen nothing yet when the platform cancels the pointer.
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      expect(tm.handlePointerDown).not.toHaveBeenCalled();

      pointerCancel(element, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 51,
        clientY: 51,
      });

      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).not.toHaveBeenCalled();
    });

    it('still routes a released deferred tap through handlePointerUp', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      pointerUp(element, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 51,
        clientY: 51,
      });

      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
      expect(tm.handlePointerCancel).not.toHaveBeenCalled();
    });

    it('a cancel still commits the gesture transaction', () => {
      const recorder = { begin: vi.fn(), commit: vi.fn() } as unknown as HistoryRecorder;
      const tm = stubToolManager();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: stubToolContext(),
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'mouse',
        clientX: 10,
        clientY: 10,
      });
      pointerCancel(element, { pointerId: 1 });
      expect(recorder.begin).toHaveBeenCalledOnce();
      expect(recorder.commit).toHaveBeenCalledOnce();
    });

    it('a cancelled deferred touch tap still commits the gesture transaction exactly once', () => {
      const recorder = { begin: vi.fn(), commit: vi.fn() } as unknown as HistoryRecorder;
      const tm = stubToolManager();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: stubToolContext(),
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });
      // A touch press is deferred until it moves past the tap threshold, so no
      // begin() has happened yet when the platform cancels the pointer.
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      expect(recorder.begin).not.toHaveBeenCalled();

      pointerCancel(element, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 51,
        clientY: 51,
      });

      expect(recorder.begin).toHaveBeenCalledOnce();
      expect(recorder.commit).toHaveBeenCalledOnce();
    });
  });

  describe('keyboard shortcuts', () => {
    it('ignores keydown when target is contentEditable', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      const editableDiv = document.createElement('div');
      editableDiv.contentEditable = 'true';
      element.appendChild(editableDiv);

      const keyEvent = new KeyboardEvent('keydown', {
        key: 'Delete',
        bubbles: true,
      });
      Object.defineProperty(keyEvent, 'target', { value: editableDiv });
      window.dispatchEvent(keyEvent);

      expect(tc.requestRender).not.toHaveBeenCalled();
      element.removeChild(editableDiv);
    });

    it('handles Delete key when select tool has selections', () => {
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: ['el-1'],
        },
      } as unknown as ToolManager;
      const store = new ElementStore();
      const remove = vi.spyOn(store, 'remove');
      store.add({
        ...createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
        id: 'el-1',
      });
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;
      const hr = fakeRecorder();

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(() => ['el-1']),
      });

      keyDown('Delete');

      expect(remove).toHaveBeenCalledWith('el-1');
      expect(hr.begin).toHaveBeenCalled();
      expect(hr.commit).toHaveBeenCalled();
    });

    it('handles Backspace key for delete', () => {
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: ['el-2'],
        },
      } as unknown as ToolManager;
      const store = new ElementStore();
      const remove = vi.spyOn(store, 'remove');
      store.add({
        ...createNote({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } }),
        id: 'el-2',
      });
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;
      const hr = fakeRecorder();

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(() => ['el-2']),
      });

      keyDown('Backspace');
      expect(remove).toHaveBeenCalledWith('el-2');
    });

    it('does not delete when no items selected', () => {
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [],
        },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      keyDown('Delete');
      expect(tc.requestRender).not.toHaveBeenCalled();
    });

    it('does not delete when tool is not select', () => {
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'pencil',
        },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      keyDown('Delete');
      expect(tc.requestRender).not.toHaveBeenCalled();
    });

    it('handles Ctrl+Z for undo', () => {
      const hs = { undo: vi.fn(), redo: vi.fn() };
      const hr = { pause: vi.fn(), resume: vi.fn() };
      const tc = stubToolContext();

      handler = new InputHandler(element, camera, {
        toolContext: tc,
        historyStack: hs as unknown as HistoryStack,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(),
      });

      const event = new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        bubbles: true,
      });
      window.dispatchEvent(event);

      expect(hs.undo).toHaveBeenCalled();
      expect(hr.pause).toHaveBeenCalled();
      expect(hr.resume).toHaveBeenCalled();
    });

    it('handles Ctrl+Shift+Z for redo', () => {
      const hs = { undo: vi.fn(), redo: vi.fn() };
      const hr = { pause: vi.fn(), resume: vi.fn() };
      const tc = stubToolContext();

      handler = new InputHandler(element, camera, {
        toolContext: tc,
        historyStack: hs as unknown as HistoryStack,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(),
      });

      const event = new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      });
      window.dispatchEvent(event);

      expect(hs.redo).toHaveBeenCalled();
    });

    it('handles Ctrl+Y for redo', () => {
      const hs = { undo: vi.fn(), redo: vi.fn() };
      const hr = { pause: vi.fn(), resume: vi.fn() };
      const tc = stubToolContext();

      handler = new InputHandler(element, camera, {
        toolContext: tc,
        historyStack: hs as unknown as HistoryStack,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(),
      });

      const event = new KeyboardEvent('keydown', {
        key: 'y',
        ctrlKey: true,
        bubbles: true,
      });
      window.dispatchEvent(event);

      expect(hs.redo).toHaveBeenCalled();
    });

    it('handles Escape key to deselect', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      store.add(note);

      const setSelection = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [note.id],
          setSelection,
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(() => [note.id]),
      });

      keyDown('Escape');

      expect(setSelection).toHaveBeenCalledWith([]);
      expect(store.getById(note.id)).toBeDefined();
    });

    it('ignores keydown when target is an input element', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      store.add(note);

      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [note.id],
          setSelection: vi.fn(),
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(() => [note.id]),
      });

      const inputEl = document.createElement('input');
      element.appendChild(inputEl);

      const keyEvent = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true });
      Object.defineProperty(keyEvent, 'target', { value: inputEl });
      window.dispatchEvent(keyEvent);

      expect(store.getById(note.id)).toBeDefined();
      element.removeChild(inputEl);
    });

    it('Ctrl+D duplicates the selected element', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 50 } });
      store.add(note);

      const setSelection = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [note.id],
          setSelection,
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(() => [note.id]),
      });

      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }),
      );

      expect(store.count).toBe(2);
      expect(setSelection).toHaveBeenCalledOnce();
      const ids = setSelection.mock.calls[0]?.[0] as string[];
      expect(ids).toHaveLength(1);
      expect(ids[0]).not.toBe(note.id);
    });

    it('Ctrl+A calls selectAll and selects all element ids', () => {
      const store = new ElementStore();
      const noteA = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      const noteB = createNote({ position: { x: 200, y: 0 }, size: { w: 100, h: 50 } });
      store.add(noteA);
      store.add(noteB);

      const setSelection = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [],
          setSelection,
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(),
      });

      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }),
      );

      expect(setSelection).toHaveBeenCalledOnce();
      const ids = setSelection.mock.calls[0]?.[0] as string[];
      expect(ids.sort()).toEqual([noteA.id, noteB.id].sort());
    });

    it('undo/redo no-op without historyStack', () => {
      const tc = stubToolContext();
      handler.setToolManager(stubToolManager(), tc);

      const undoEvent = new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        bubbles: true,
      });
      expect(() => window.dispatchEvent(undoEvent)).not.toThrow();
    });

    it('ArrowRight moves a selected element and calls preventDefault', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 50 } });
      store.add(note);

      const setSelection = vi.fn();
      const selectTool = {
        name: 'select',
        selectedIds: [note.id],
        setSelection,
        nudgeSelection: (dx: number, dy: number) => {
          const el = store.getById(note.id);
          if (el) {
            store.update(note.id, { position: { x: el.position.x + dx, y: el.position.y + dy } });
          }
          return true;
        },
      };
      const tm = {
        ...stubToolManager(),
        activeTool: selectTool,
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(() => [note.id]),
      });

      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);

      expect(store.getById(note.id)?.position.x).toBe(101);
      expect(event.defaultPrevented).toBe(true);
    });

    it('ArrowRight with no selection does not preventDefault', () => {
      const store = new ElementStore();

      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [],
          nudgeSelection: () => false,
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(),
      });

      const event = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true });
      window.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    });

    it('keydown Delete runs edit.delete and preventDefaults', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } });
      store.add(note);
      const tm = {
        ...stubToolManager(),
        activeTool: { name: 'select', selectedIds: [note.id] },
      } as unknown as ToolManager;
      const tc = { ...stubToolContext(), store } as unknown as ToolContext;
      const hr = fakeRecorder();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(() => [note.id]),
      });
      const event = new KeyboardEvent('keydown', {
        key: 'Delete',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      expect(store.getById(note.id)).toBeUndefined();
      expect(event.defaultPrevented).toBe(true);
    });

    it('keydown Escape runs select.none without preventDefault', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } });
      store.add(note);
      const setSelection = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: { name: 'select', selectedIds: [note.id], setSelection },
      } as unknown as ToolManager;
      const tc = { ...stubToolContext(), store } as unknown as ToolContext;
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(() => [note.id]),
      });
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      expect(setSelection).toHaveBeenCalledWith([]);
      expect(event.defaultPrevented).toBe(false);
    });

    it('shift+ArrowLeft passes shiftKey true to arrange.nudge-left', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 50, h: 50 } });
      store.add(note);
      const nudgeSpy = vi.fn(() => true);
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [note.id],
          setSelection: vi.fn(),
          nudgeSelection: nudgeSpy,
        },
      } as unknown as ToolManager;
      const tc = { ...stubToolContext(), store } as unknown as ToolContext;
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        actions: stubActionRegistry(() => [note.id]),
      });
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowLeft',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      // nudge was called with shift-scaled dx (10 = default constraint step)
      expect(nudgeSpy).toHaveBeenCalled();
      const [dx] = nudgeSpy.mock.calls[0] as unknown as [number, number];
      // Shift held = nudge by cell step (10), so dx = -10
      expect(dx).toBe(-10);
    });

    it('disabled action still preventDefaults for mod+d on empty selection', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const e = new KeyboardEvent('keydown', {
        key: 'd',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    });

    it('disabled action still preventDefaults for mod+[ on empty selection', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const e = new KeyboardEvent('keydown', {
        key: '[',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    });

    it('disabled action still preventDefaults for Backspace on empty selection', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const e = new KeyboardEvent('keydown', {
        key: 'Backspace',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    });

    it('Escape still does not preventDefault even on empty selection', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const e = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    });

    it('nudge on empty selection (nudge returns false) does not preventDefault', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const e = new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    });
  });

  describe('tool hover', () => {
    it('dispatches hover when no pointers active', () => {
      const onHover = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: { onHover },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerMove(element, { clientX: 100, clientY: 100 });
      expect(onHover).toHaveBeenCalled();
    });

    it('does not dispatch hover when tool has no onHover', () => {
      const tm = {
        ...stubToolManager(),
        activeTool: {},
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      expect(() => pointerMove(element, { clientX: 100, clientY: 100 })).not.toThrow();
    });

    it('does not dispatch hover when no active tool', () => {
      const tm = {
        ...stubToolManager(),
        activeTool: null,
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      expect(() => pointerMove(element, { clientX: 100, clientY: 100 })).not.toThrow();
    });

    it('dispatches pen hover even when touch pointer is active', () => {
      const onHover = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: { onHover },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 200,
        clientY: 200,
      });

      pointerMove(element, {
        pointerId: 2,
        pointerType: 'pen',
        clientX: 100,
        clientY: 100,
      });
      expect(onHover).toHaveBeenCalledOnce();

      pointerUp(element, { pointerId: 1, pointerType: 'touch' });
    });

    it('does not dispatch finger hover when touch pointer is active', () => {
      const onHover = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: { onHover },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 200,
        clientY: 200,
      });

      pointerMove(element, {
        pointerId: 3,
        pointerType: 'touch',
        clientX: 100,
        clientY: 100,
      });
      expect(onHover).not.toHaveBeenCalled();

      pointerUp(element, { pointerId: 1, pointerType: 'touch' });
    });
  });

  describe('tool dispatch without toolManager', () => {
    it('handles pointer events gracefully without tool manager', () => {
      pointerDown(element, { button: 0, clientX: 50, clientY: 50 });
      pointerMove(element, { clientX: 60, clientY: 60 });
      pointerUp(element, { clientX: 60, clientY: 60 });
      expect(camera.position).toEqual({ x: 0, y: 0 });
    });
  });

  describe('gesture ownership and recovery', () => {
    const mouseDown = (pointerId: number) =>
      pointerDown(element, {
        pointerId,
        button: 0,
        pointerType: 'mouse',
        clientX: 10,
        clientY: 10,
      });

    it('a foreign pointer leaving the element does not end the active tool gesture', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      mouseDown(1);
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();

      // A hovering pen (never pressed) drifts off the canvas mid-drag.
      element.dispatchEvent(
        new PointerEvent('pointerleave', { bubbles: true, pointerId: 2, pointerType: 'pen' }),
      );
      expect(tm.handlePointerUp).not.toHaveBeenCalled();
      expect(tm.handlePointerCancel).not.toHaveBeenCalled();

      pointerUp(element, { pointerId: 1, button: 0, pointerType: 'mouse' });
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
    });

    it('a pointerup from a pointer that never went down does not end the active tool gesture', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      mouseDown(1);

      pointerUp(element, { pointerId: 9, button: 0, pointerType: 'mouse' });
      expect(tm.handlePointerUp).not.toHaveBeenCalled();

      pointerUp(element, { pointerId: 1, button: 0, pointerType: 'mouse' });
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
    });

    it('a foreign pointer leaving does not discard a deferred touch tap', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 10,
        clientY: 10,
      });
      expect(tm.handlePointerDown).not.toHaveBeenCalled();

      element.dispatchEvent(
        new PointerEvent('pointerleave', { bubbles: true, pointerId: 2, pointerType: 'pen' }),
      );
      pointerUp(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 10,
        clientY: 10,
      });

      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
      expect(tm.handlePointerCancel).not.toHaveBeenCalled();
    });

    it('losing pointer capture while the pointer is still held cancels the tool and frees the gesture', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      mouseDown(1);

      element.dispatchEvent(
        new PointerEvent('lostpointercapture', {
          bubbles: true,
          pointerId: 1,
          pointerType: 'mouse',
        }),
      );
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).not.toHaveBeenCalled();

      // The next single pointer must be a fresh tool gesture, not a pinch.
      mouseDown(2);
      expect(tm.handlePointerDown).toHaveBeenCalledTimes(2);
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();
    });

    it('window blur mid-gesture cancels the tool and clears the held pointers', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());
      mouseDown(1);

      window.dispatchEvent(new Event('blur'));
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();

      mouseDown(2);
      expect(tm.handlePointerDown).toHaveBeenCalledTimes(2);
      expect(tm.handlePointerCancel).toHaveBeenCalledOnce();
      pointerUp(element, { pointerId: 2, button: 0, pointerType: 'mouse' });
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
    });

    it('a pan whose pointerup was lost does not keep panning after the tab returns', () => {
      pointerDown(element, {
        pointerId: 1,
        button: 1,
        pointerType: 'mouse',
        clientX: 0,
        clientY: 0,
      });
      pointerMove(element, { pointerId: 1, clientX: 10, clientY: 0 });
      expect(camera.position.x).not.toBe(0);
      const afterPan = camera.position.x;

      document.dispatchEvent(new Event('visibilitychange'));

      pointerMove(element, { pointerId: 1, clientX: 50, clientY: 0 });
      expect(camera.position.x).toBe(afterPan);
    });
  });

  describe('pointer capture', () => {
    it('calls setPointerCapture on pointer down', () => {
      const spy = vi.fn();
      element.setPointerCapture = spy;

      pointerDown(element, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
      expect(spy).toHaveBeenCalledWith(1);
      pointerUp(element, { pointerId: 1 });
    });

    it('calls releasePointerCapture on pointer up', () => {
      const releaseSpy = vi.fn();
      element.releasePointerCapture = releaseSpy;

      pointerDown(element, { pointerId: 5, button: 0, clientX: 50, clientY: 50 });
      pointerUp(element, { pointerId: 5 });
      expect(releaseSpy).toHaveBeenCalledWith(5);
    });

    it('does not throw if releasePointerCapture fails', () => {
      element.releasePointerCapture = () => {
        throw new DOMException('InvalidStateError');
      };

      pointerDown(element, { pointerId: 7, button: 0, clientX: 50, clientY: 50 });
      expect(() => pointerUp(element, { pointerId: 7 })).not.toThrow();
    });
  });

  describe('lifecycle', () => {
    it('stops handling events after destroy', () => {
      const tm = stubToolManager();
      const recorder = fakeRecorder() as unknown as HistoryRecorder;
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: stubToolContext(),
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });
      handler.destroy();
      wheel(element, { deltaY: -100, clientX: 0, clientY: 0, ctrlKey: true });
      pointerDown(element, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
      window.dispatchEvent(new Event('blur'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(camera.zoom).toBe(1);
      expect(camera.position).toEqual({ x: 0, y: 0 });
      expect(tm.handlePointerDown).not.toHaveBeenCalled();
      expect(recorder.begin).not.toHaveBeenCalled();
      expect(recorder.commit).not.toHaveBeenCalled();
    });
  });

  describe('pointerType forwarding', () => {
    it('creates one frame and one undo step from a pen gesture', () => {
      const store = new ElementStore();
      const manager = new RealToolManager();
      const history = new RealHistoryStack();
      const recorder = new RealHistoryRecorder(store, history);
      const select = { ids: [] as string[] };
      const ctx: ToolContext = {
        camera,
        store,
        requestRender: vi.fn(),
        requestOverlayRender: vi.fn(),
        activeLayerId: 'layer',
        isLayerLocked: () => false,
        switchTool: vi.fn(),
        setSelection: (ids) => {
          select.ids = ids;
        },
      };
      const frame = new FrameTool();
      manager.register(frame);
      manager.setTool('frame', ctx);
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: manager,
        toolContext: ctx,
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });

      const down = new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        pointerId: 4,
        clientX: 10,
        clientY: 20,
        pointerType: 'pen',
        shiftKey: true,
      });
      Object.defineProperty(down, 'pressure', { value: 0.7 });
      element.dispatchEvent(down);
      pointerUp(element, {
        button: 0,
        pointerId: 4,
        clientX: 110,
        clientY: 120,
        pointerType: 'pen',
        shiftKey: true,
      });

      expect(store.count).toBe(1);
      expect(history.undoCount).toBe(1);
      expect(select.ids).toHaveLength(1);
    });

    it('creates one elbow arrow and one undo step from a pen gesture', () => {
      const store = new ElementStore();
      const manager = new RealToolManager();
      const history = new RealHistoryStack();
      const recorder = new RealHistoryRecorder(store, history);
      const ctx: ToolContext = {
        camera,
        store,
        requestRender: vi.fn(),
        requestOverlayRender: vi.fn(),
        activeLayerId: 'layer',
        isLayerLocked: () => false,
        switchTool: vi.fn(),
      };
      const arrow = new ArrowTool({ routing: 'elbow' });
      manager.register(arrow);
      manager.setTool('arrow', ctx);
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: manager,
        toolContext: ctx,
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });

      pointerDown(element, {
        bubbles: true,
        button: 0,
        pointerId: 4,
        clientX: 10,
        clientY: 20,
        pointerType: 'pen',
      });
      pointerMove(element, {
        bubbles: true,
        button: 0,
        pointerId: 4,
        clientX: 110,
        clientY: 120,
        pointerType: 'pen',
      });
      pointerUp(element, {
        button: 0,
        pointerId: 4,
        clientX: 110,
        clientY: 120,
        pointerType: 'pen',
      });

      expect(store.getElementsByType('arrow')[0]?.routing).toBe('elbow');
      expect(history.undoCount).toBe(1);
    });

    it('forwards pen pressure, Shift, and local coordinates unchanged', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);
      const event = new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 50,
        clientY: 60,
        pointerType: 'pen',
        shiftKey: true,
      });
      Object.defineProperty(event, 'pressure', { value: 0.7 });
      element.dispatchEvent(event);

      expect(tm.handlePointerDown).toHaveBeenCalledWith(
        expect.objectContaining({
          x: 50,
          y: 60,
          pointerType: 'pen',
          pressure: 0.7,
          shiftKey: true,
        }),
        tc,
      );
      pointerUp(element, { pointerType: 'pen' });
    });

    it('includes pointerType in PointerState passed to tools', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, { button: 0, clientX: 50, clientY: 50, pointerType: 'pen' });
      expect(tm.handlePointerDown).toHaveBeenCalledWith(
        expect.objectContaining({ pointerType: 'pen' }),
        tc,
      );
      pointerUp(element, { pointerType: 'pen' });
    });

    it('defaults pointerType to mouse for standard clicks', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, { button: 0, clientX: 50, clientY: 50 });
      expect(tm.handlePointerDown).toHaveBeenCalledWith(
        expect.objectContaining({ pointerType: 'mouse' }),
        tc,
      );
      pointerUp(element);
    });
  });

  describe('input filtering', () => {
    it('ignores a touch that lands while a pen is down', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);
      const pen = { pointerId: 10, pointerType: 'pen' };
      const palm = { pointerId: 11, pointerType: 'touch' };

      pointerDown(element, { ...pen, button: 0, clientX: 50, clientY: 50 });
      pointerDown(element, { ...palm, button: 0, clientX: 300, clientY: 300 });
      pointerMove(element, { ...palm, clientX: 340, clientY: 360 });
      pointerMove(element, { ...pen, clientX: 80, clientY: 50 });
      pointerUp(element, { ...pen, clientX: 80, clientY: 50 });
      pointerUp(element, { ...palm, clientX: 340, clientY: 360 });

      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      expect(tm.handlePointerMove).toHaveBeenCalledOnce();
      expect(tm.handlePointerMove).toHaveBeenCalledWith(
        expect.objectContaining({ x: 80, y: 50, pointerType: 'pen' }),
        tc,
      );
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
      expect(tm.handlePointerCancel).not.toHaveBeenCalled();
      expect(camera.position).toEqual({ x: 0, y: 0 });
      expect(camera.zoom).toBe(1);
    });

    it('pinches with two fingers after a pen gesture that a palm touched', () => {
      pointerDown(element, {
        pointerId: 10,
        pointerType: 'pen',
        button: 0,
        clientX: 50,
        clientY: 50,
      });
      pointerDown(element, { pointerId: 11, pointerType: 'touch', clientX: 300, clientY: 300 });
      pointerUp(element, { pointerId: 10, pointerType: 'pen' });
      pointerUp(element, { pointerId: 11, pointerType: 'touch' });

      pointerDown(element, { pointerId: 11, pointerType: 'touch', clientX: 100, clientY: 100 });
      pointerDown(element, { pointerId: 13, pointerType: 'touch', clientX: 200, clientY: 200 });
      pointerMove(element, { pointerId: 11, pointerType: 'touch', clientX: 110, clientY: 110 });
      pointerMove(element, { pointerId: 13, pointerType: 'touch', clientX: 210, clientY: 210 });
      pointerUp(element, { pointerId: 11, pointerType: 'touch' });
      pointerUp(element, { pointerId: 13, pointerType: 'touch' });

      expect(camera.position.x).toBeCloseTo(10);
      expect(camera.position.y).toBeCloseTo(10);
    });

    it('dispatches pen pointerdown to tool immediately', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 10,
        button: 0,
        pointerType: 'pen',
        clientX: 50,
        clientY: 50,
      });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      pointerUp(element, { pointerId: 10, pointerType: 'pen' });
    });

    it('dispatches mouse pointerdown to tool immediately', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, { button: 0, clientX: 50, clientY: 50, pointerType: 'mouse' });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      pointerUp(element, { pointerType: 'mouse' });
    });

    it('does NOT dispatch touch pointerdown to tool (deferred)', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 5,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      expect(tm.handlePointerDown).not.toHaveBeenCalled();
      pointerUp(element, { pointerId: 5, pointerType: 'touch' });
    });

    it('dispatches deferred touch as drag when move exceeds threshold', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 5,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      expect(tm.handlePointerDown).not.toHaveBeenCalled();

      pointerMove(element, {
        pointerId: 5,
        pointerType: 'touch',
        clientX: 60,
        clientY: 60,
      });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      expect(tm.handlePointerMove).toHaveBeenCalledOnce();

      pointerUp(element, { pointerId: 5, pointerType: 'touch' });
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
    });

    it('dispatches confirmed tap on touch up while deferred', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 5,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      pointerUp(element, {
        pointerId: 5,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });

      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      expect(tm.handlePointerUp).toHaveBeenCalledOnce();
    });

    it('suppresses touch events while pen is active', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 10,
        button: 0,
        pointerType: 'pen',
        clientX: 50,
        clientY: 50,
      });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();

      pointerDown(element, {
        pointerId: 20,
        button: 0,
        pointerType: 'touch',
        clientX: 100,
        clientY: 100,
      });
      expect(tm.handlePointerDown).toHaveBeenCalledOnce();

      pointerUp(element, { pointerId: 20, pointerType: 'touch' });
      pointerUp(element, { pointerId: 10, pointerType: 'pen' });
    });

    it('clears deferred state on pinch', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      expect(tm.handlePointerDown).not.toHaveBeenCalled();

      pointerDown(element, {
        pointerId: 2,
        button: 0,
        pointerType: 'touch',
        clientX: 150,
        clientY: 150,
      });

      pointerUp(element, { pointerId: 2, pointerType: 'touch' });
      pointerUp(element, { pointerId: 1, pointerType: 'touch' });

      expect(tm.handlePointerDown).not.toHaveBeenCalled();
    });

    it('wraps confirmed tap in history begin/commit', () => {
      const tm = stubToolManager();
      const tc = stubToolContext();
      const hr = fakeRecorder() as unknown as HistoryRecorder;

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr,
        actions: stubActionRegistry(),
      });

      pointerDown(element, {
        pointerId: 5,
        button: 0,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });
      pointerUp(element, {
        pointerId: 5,
        pointerType: 'touch',
        clientX: 50,
        clientY: 50,
      });

      expect(hr.begin).toHaveBeenCalledOnce();
      expect(hr.commit).toHaveBeenCalledOnce();
    });

    it.each([
      ['pointerup', pointerUp],
      ['pointercancel', pointerCancel],
    ] as const)('commits one real gesture mutation on %s', (_name, finish) => {
      const store = new ElementStore();
      const stack = new RealHistoryStack();
      const recorder = new RealHistoryRecorder(store, stack);
      const tm = new RealToolManager();
      const tool: Tool = {
        name: 'history-probe',
        onPointerDown: () => store.add(createNote({ position: { x: 20, y: 20 } })),
        onPointerMove: () => undefined,
        onPointerUp: () => undefined,
        onPointerCancel: () => undefined,
      };
      tm.register(tool);
      tm.setTool(tool.name, stubToolContext());
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: stubToolContext(),
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });

      pointerDown(element, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
      finish(element, { pointerId: 1, clientX: 20, clientY: 20 });

      expect(store.count).toBe(1);
      expect(stack.undoCount).toBe(1);
      expect(recorder.currentTransactionId).toBeNull();
      expect(stack.undo(store)).toBe(true);
      expect(store.count).toBe(0);
    });

    it.each([
      ['pointerup', pointerUp, 'handlePointerUp'],
      ['pointercancel', pointerCancel, 'handlePointerCancel'],
    ] as const)(
      'does not commit a transaction the tool replaces on %s via %s',
      (_name, finish, _method) => {
        const store = new ElementStore();
        const stack = new RealHistoryStack();
        const recorder = new RealHistoryRecorder(store, stack);
        const tm = new RealToolManager();
        const replacement = () => {
          recorder.begin();
          store.add(createNote({ position: { x: 40, y: 40 } }));
        };
        const tool: Tool = {
          name: 'history-replacement-probe',
          onPointerDown: () => store.add(createNote({ position: { x: 20, y: 20 } })),
          onPointerMove: () => undefined,
          onPointerUp: replacement,
          onPointerCancel: replacement,
        };
        tm.register(tool);
        tm.setTool(tool.name, stubToolContext());

        handler = new InputHandler(element, camera, {
          toolManager: tm,
          toolContext: stubToolContext(),
          historyRecorder: recorder,
          actions: stubActionRegistry(),
        });

        pointerDown(element, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
        finish(element, { pointerId: 1, clientX: 20, clientY: 20 });

        expect(store.count).toBe(2);
        expect(stack.undoCount).toBe(1);
        expect(recorder.currentTransactionId).not.toBeNull();
        recorder.commit();
        expect(stack.undoCount).toBe(2);
        recorder.pause();
        expect(stack.undo(store)).toBe(true);
        expect(store.count).toBe(1);
        expect(stack.undo(store)).toBe(true);
        expect(store.count).toBe(0);
        expect(stack.redo(store)).toBe(true);
        expect(store.count).toBe(1);
        expect(stack.redo(store)).toBe(true);
        expect(store.count).toBe(2);
        recorder.resume();
      },
    );

    it('ignores a synthetic pointerleave after the touch pointer already ended', () => {
      const store = new ElementStore();
      const stack = new RealHistoryStack();
      const recorder = new RealHistoryRecorder(store, stack);
      const tm = new RealToolManager();
      const tool: Tool = {
        name: 'deferred-touch-history-probe',
        onPointerDown: () => store.add(createNote({ position: { x: 20, y: 20 } })),
        onPointerMove: () => undefined,
        onPointerUp: () => {
          recorder.begin();
          store.add(createNote({ position: { x: 40, y: 40 } }));
        },
        onPointerCancel: () => undefined,
      };
      tm.register(tool);
      tm.setTool(tool.name, stubToolContext());
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: stubToolContext(),
        historyRecorder: recorder,
        actions: stubActionRegistry(),
      });

      pointerDown(element, {
        pointerId: 1,
        button: 0,
        pointerType: 'touch',
        clientX: 20,
        clientY: 20,
      });
      pointerUp(element, { pointerId: 1, pointerType: 'touch', clientX: 20, clientY: 20 });
      element.dispatchEvent(
        new PointerEvent('pointerleave', { bubbles: true, pointerId: 1, pointerType: 'touch' }),
      );

      expect(store.count).toBe(2);
      expect(stack.undoCount).toBe(1);
      expect(recorder.currentTransactionId).not.toBeNull();
      recorder.commit();
      expect(stack.undoCount).toBe(2);
    });
  });

  describe('copy/paste', () => {
    function setupCopyPaste() {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      store.add(note);

      const setSelection = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [note.id],
          setSelection,
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
        activeLayerId: 'layer-1',
      } as unknown as ToolContext;
      const hr = fakeRecorder();

      const actions = stubActionRegistry(
        () =>
          (tm as unknown as { activeTool?: { selectedIds?: string[] } }).activeTool?.selectedIds ??
          [],
      );
      const h = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions,
      });

      return { store, note, tm, tc, hr, h, setSelection, actions };
    }

    function ctrlKey(key: string) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true }));
    }

    it('Ctrl+V pastes elements with new IDs and offset', () => {
      const { store, note, h } = setupCopyPaste();
      ctrlKey('c');
      pasteEvent();

      expect(store.count).toBe(2);
      const all = store.getAll();
      const pasted = all.find((el) => el.id !== note.id);
      expect(pasted).toBeDefined();
      if (!pasted) return;
      expect(pasted.id).not.toBe(note.id);
      expect(pasted.position.x).toBe(note.position.x + 20);
      expect(pasted.position.y).toBe(note.position.y + 20);

      h.destroy();
    });

    it('successive Ctrl+V cascades offset', () => {
      const { store, note, h } = setupCopyPaste();
      ctrlKey('c');
      pasteEvent();
      pasteEvent();

      expect(store.count).toBe(3);
      const all = store.getAll();
      const pasted = all.filter((el) => el.id !== note.id);
      expect(pasted).toHaveLength(2);
      const offsets = pasted.map((el) => el.position.x - note.position.x);
      expect(offsets).toContain(20);
      expect(offsets).toContain(40);

      h.destroy();
    });

    it('Ctrl+C resets paste offset', () => {
      const { store, note, h } = setupCopyPaste();
      ctrlKey('c');
      pasteEvent();
      ctrlKey('c');
      pasteEvent();

      const all = store.getAll();
      const pasted = all.filter((el) => el.id !== note.id);
      const offsets = pasted.map((el) => el.position.x - note.position.x).sort();
      expect(offsets).toEqual([20, 20]);

      h.destroy();
    });

    it('Ctrl+V with empty clipboard is a no-op', () => {
      const { store, h } = setupCopyPaste();
      pasteEvent();
      expect(store.count).toBe(1);

      h.destroy();
    });

    it('wraps paste in history transaction', () => {
      const { hr, h } = setupCopyPaste();
      ctrlKey('c');
      pasteEvent();

      expect(hr.begin).toHaveBeenCalled();
      expect(hr.commit).toHaveBeenCalled();

      h.destroy();
    });

    it('selects pasted elements', () => {
      const { setSelection, h } = setupCopyPaste();
      ctrlKey('c');
      pasteEvent();

      expect(setSelection).toHaveBeenCalledOnce();
      const ids = setSelection.mock.calls[0]?.[0] as string[];
      expect(ids).toHaveLength(1);

      h.destroy();
    });

    it('remaps arrow bindings when target is also copied', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      store.add(note);
      const arrow = createArrow({
        from: { x: 100, y: 150 },
        to: { x: 300, y: 150 },
        fromBinding: { elementId: note.id },
      });
      store.add(arrow);

      const setSelection = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [note.id, arrow.id],
          setSelection,
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;
      const hr = fakeRecorder();

      const h = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(() => [note.id, arrow.id]),
      });

      ctrlKey('c');
      pasteEvent();

      const all = store.getAll();
      const pastedArrows = all.filter(
        (el): el is ArrowElement => el.type === 'arrow' && el.id !== arrow.id,
      );
      expect(pastedArrows).toHaveLength(1);
      const pastedArrow = pastedArrows[0];
      if (!pastedArrow) return;
      expect(pastedArrow.fromBinding).toBeDefined();
      const fromBinding = pastedArrow.fromBinding;
      if (!fromBinding) return;
      expect(fromBinding.elementId).not.toBe(note.id);

      const pastedNotes = all.filter((el) => el.type === 'note' && el.id !== note.id);
      expect(pastedNotes).toHaveLength(1);
      const pastedNote = pastedNotes[0];
      if (!pastedNote) return;
      expect(fromBinding.elementId).toBe(pastedNote.id);

      h.destroy();
    });

    it('strips arrow binding when target was not copied', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 200, h: 100 } });
      store.add(note);
      const arrow = createArrow({
        from: { x: 100, y: 150 },
        to: { x: 300, y: 150 },
        fromBinding: { elementId: note.id },
      });
      store.add(arrow);

      const setSelection = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [arrow.id],
          setSelection,
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;
      const hr = fakeRecorder();

      const h = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(() => [arrow.id]),
      });

      ctrlKey('c');
      pasteEvent();

      const all = store.getAll();
      const pastedArrows = all.filter(
        (el): el is ArrowElement => el.type === 'arrow' && el.id !== arrow.id,
      );
      expect(pastedArrows).toHaveLength(1);
      const strippedArrow = pastedArrows[0];
      if (!strippedArrow) return;
      expect(strippedArrow.fromBinding).toBeUndefined();

      h.destroy();
    });

    it('pastes into active layer', () => {
      const { store, note, h } = setupCopyPaste();
      ctrlKey('c');
      pasteEvent();

      const pasted = store.getAll().find((el) => el.id !== note.id);
      expect(pasted?.layerId).toBe('layer-1');

      h.destroy();
    });

    it('registry run("edit.paste") still triggers in-memory paste (context-menu path)', () => {
      const { store, note, h, actions } = setupCopyPaste();
      ctrlKey('c');
      actions.run('edit.paste', { source: 'menu' });

      expect(store.count).toBe(2);
      const pasted = store.getAll().find((el) => el.id !== note.id);
      expect(pasted).toBeDefined();

      h.destroy();
    });
  });

  describe('OS-clipboard image paste', () => {
    function setupImagePaste() {
      const clipboardHost = {
        elementRegistry: getDefaultElementRegistry(),
        claimsFile: () => true,
        insertFiles: vi.fn(() => true),
        insertElements: vi.fn(),
        insertText: vi.fn(),
      };
      const paste = vi.fn();
      const h = new InputHandler(element, camera, {
        clipboardHost,
        getCenteredWorld: () => ({ x: 7, y: 9 }),
        actions: stubActionRegistry(),
      });
      // Replace the real actions paste with a spy so the no-image branch is observable.
      (h as unknown as { actions: { paste: () => void } }).actions.paste = paste;
      return { h, insertFiles: clipboardHost.insertFiles, paste };
    }

    it('hands an image file to the host inserter at the centred world point', () => {
      const { h, insertFiles } = setupImagePaste();
      const file = new File([new Uint8Array([1, 2, 3])], 'pic.png', { type: 'image/png' });
      window.dispatchEvent(clipboardWith([imageItem(file)]));

      expect(insertFiles.mock.calls).toEqual([[[file], { x: 7, y: 9 }, 'paste']]);

      h.destroy();
    });

    it('does not hand a file to the host during a tool gesture', () => {
      const { h, insertFiles } = setupImagePaste();
      h.setToolManager(stubToolManager(), stubToolContext());
      pointerDown(element, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
      const file = new File([new Uint8Array([1])], 'pic.png', { type: 'image/png' });
      window.dispatchEvent(clipboardWith([imageItem(file)]));
      pointerUp(element, { button: 0, pointerId: 1 });

      expect(h.isToolGestureActive).toBe(false);
      expect(insertFiles).not.toHaveBeenCalled();

      h.destroy();
    });

    it('falls back to in-memory paste when the clipboard has no image', () => {
      const { h, insertFiles, paste } = setupImagePaste();
      window.dispatchEvent(clipboardWith([]));

      expect(paste).toHaveBeenCalledOnce();
      expect(insertFiles).not.toHaveBeenCalled();

      h.destroy();
    });

    it('ignores paste targeted at an INPUT element', () => {
      const { h, insertFiles, paste } = setupImagePaste();
      const input = document.createElement('input');
      document.body.appendChild(input);
      const file = new File([new Uint8Array([1])], 'pic.png', { type: 'image/png' });
      window.dispatchEvent(clipboardWith([imageItem(file)], input));

      expect(insertFiles).not.toHaveBeenCalled();
      expect(paste).not.toHaveBeenCalled();

      input.remove();
      h.destroy();
    });

    it('ignores paste targeted at a contentEditable element', () => {
      const { h, insertFiles, paste } = setupImagePaste();
      const div = document.createElement('div');
      Object.defineProperty(div, 'isContentEditable', { value: true, configurable: true });
      window.dispatchEvent(clipboardWith([], div));

      expect(insertFiles).not.toHaveBeenCalled();
      expect(paste).not.toHaveBeenCalled();

      h.destroy();
    });
  });

  describe('z-order shortcuts', () => {
    function setupZOrder() {
      const store = new ElementStore();
      const note1 = createNote({
        position: { x: 100, y: 100 },
        size: { w: 200, h: 100 },
        index: 'a0',
        version: 1,
        layerId: 'L1',
      });
      const note2 = createNote({
        position: { x: 200, y: 200 },
        size: { w: 200, h: 100 },
        index: 'a1',
        version: 1,
        layerId: 'L1',
      });
      store.add(note1);
      store.add(note2);

      const tm = {
        ...stubToolManager(),
        activeTool: {
          name: 'select',
          selectedIds: [note1.id],
        },
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;
      const hr = fakeRecorder();

      const h = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(() => [note1.id]),
      });

      return { store, note1, note2, tm, tc, hr, h };
    }

    it('] brings selected element forward', () => {
      const { store, note1, note2, h } = setupZOrder();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
      expect(store.getAll().map((el) => el.id)).toEqual([note2.id, note1.id]);
      h.destroy();
    });

    it('[ sends selected element backward', () => {
      const { store, note1, note2, tm, h } = setupZOrder();
      (tm.activeTool as unknown as { selectedIds: string[] }).selectedIds = [note2.id];
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
      expect(store.getAll().map((el) => el.id)).toEqual([note2.id, note1.id]);
      h.destroy();
    });

    it('Ctrl+] brings selected element to front', () => {
      const { store, note1, note2, h } = setupZOrder();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ']', ctrlKey: true, bubbles: true }),
      );
      expect(store.getAll().map((el) => el.id)).toEqual([note2.id, note1.id]);
      h.destroy();
    });

    it('Ctrl+[ sends selected element to back', () => {
      const { store, note1, note2, tm, h } = setupZOrder();
      (tm.activeTool as unknown as { selectedIds: string[] }).selectedIds = [note2.id];
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '[', ctrlKey: true, bubbles: true }),
      );
      expect(store.getAll().map((el) => el.id)).toEqual([note2.id, note1.id]);
      h.destroy();
    });

    it('wraps z-order operation in history transaction', () => {
      const { hr, h } = setupZOrder();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
      expect(hr.begin).toHaveBeenCalled();
      expect(hr.commit).toHaveBeenCalled();
      h.destroy();
    });

    it('no-ops when tool is not select', () => {
      const { store, note1, h, tm } = setupZOrder();
      const originalIndex = store.getById(note1.id)?.index;
      (tm as unknown as { activeTool: { name: string } }).activeTool.name = 'pencil';
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
      expect(store.getById(note1.id)?.index).toBe(originalIndex);
      h.destroy();
    });

    it('no-ops when selection is empty', () => {
      const { store, note1, tm, h } = setupZOrder();
      const originalIndex = store.getById(note1.id)?.index;
      (tm.activeTool as unknown as { selectedIds: string[] }).selectedIds = [];
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
      expect(store.getById(note1.id)?.index).toBe(originalIndex);
      h.destroy();
    });
  });

  describe('Shift+1 zoom-to-fit shortcut', () => {
    it('calls the injected fitToContent option on Shift+1', () => {
      const fit = vi.fn();
      const h = new InputHandler(element, camera, {
        fitToContent: fit,
        actions: stubActionRegistry(),
      });

      const event = new KeyboardEvent('keydown', {
        code: 'Digit1',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);

      expect(fit).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      h.destroy();
    });

    it('does not call fitToContent when Ctrl+Shift+1 is pressed', () => {
      const fit = vi.fn();
      const h = new InputHandler(element, camera, {
        fitToContent: fit,
        actions: stubActionRegistry(),
      });

      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Digit1',
          shiftKey: true,
          ctrlKey: true,
          bubbles: true,
        }),
      );

      expect(fit).not.toHaveBeenCalled();
      h.destroy();
    });

    it('does not call fitToContent when only 1 is pressed (no Shift)', () => {
      const fit = vi.fn();
      const h = new InputHandler(element, camera, {
        fitToContent: fit,
        actions: stubActionRegistry(),
      });

      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Digit1', shiftKey: false, bubbles: true }),
      );

      expect(fit).not.toHaveBeenCalled();
      h.destroy();
    });
  });

  describe('zoom shortcuts', () => {
    it('zooms in by 1.2x on mod+=', () => {
      const before = camera.zoom;
      element.focus();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true }),
      );
      expect(camera.zoom).toBeCloseTo(before * 1.2, 5);
    });

    it('zooms out by 1/1.2 on mod+-', () => {
      const before = camera.zoom;
      element.focus();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '-', ctrlKey: true, bubbles: true }),
      );
      expect(camera.zoom).toBeCloseTo(before / 1.2, 5);
    });

    it('resets to 100% on mod+0', () => {
      camera.setZoom(3);
      element.focus();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '0', ctrlKey: true, code: 'Digit0', bubbles: true }),
      );
      expect(camera.zoom).toBe(1);
    });

    it('keeps the viewport center fixed when zooming in', () => {
      // jsdom returns a zero rect and the camera starts at the origin, which would
      // make this assertion pass trivially — give the surface a real size and pan the
      // camera so the center is a genuinely non-trivial world point.
      element.getBoundingClientRect = () =>
        ({ width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 }) as DOMRect;
      camera.moveTo(120, -40);
      const center = { x: 400, y: 300 };
      const before = camera.screenToWorld(center);
      element.focus();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true }),
      );
      const after = camera.screenToWorld(center);
      expect(after.x).toBeCloseTo(before.x, 5);
      expect(after.y).toBeCloseTo(before.y, 5);
    });
  });

  describe('nudge + pointer-down race condition', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('flushes pending nudge transaction before pointer-down begins a new one', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 100, y: 100 }, size: { w: 100, h: 50 } });
      store.add(note);

      const selectTool = {
        name: 'select',
        selectedIds: [note.id],
        setSelection: vi.fn(),
        nudgeSelection: (dx: number, dy: number) => {
          const el = store.getById(note.id);
          if (el) {
            store.update(note.id, { position: { x: el.position.x + dx, y: el.position.y + dy } });
          }
          return true;
        },
      };
      const tm = {
        ...stubToolManager(),
        activeTool: selectTool,
      } as unknown as ToolManager;
      const tc = {
        ...stubToolContext(),
        store,
      } as unknown as ToolContext;
      const stack = new RealHistoryStack();
      const hr = new RealHistoryRecorder(store, stack);
      stack.clear();

      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr,
        actions: stubActionRegistry(() => [note.id]),
      });

      // ArrowRight nudge: opens a transaction, moves the note, 400ms timer pending
      keyDown('ArrowRight');
      expect(hr.currentTransactionId).not.toBeNull(); // nudge tx open
      expect(stack.undoCount).toBe(0); // nothing committed yet

      // Pointer-down within 400ms: must flush the nudge (commit its tx) then begin a new one
      pointerDown(element, { button: 0, clientX: 50, clientY: 50 });

      expect(stack.undoCount).toBe(1); // pending nudge committed as its own step
      expect(hr.currentTransactionId).not.toBeNull(); // pointer-down opened a fresh tx
    });
  });

  describe('cursor restore on space release', () => {
    it('dispatches tool hover after space release to restore cursor', () => {
      const onHover = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: { onHover },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.setToolManager(tm, tc);

      pointerMove(element, { clientX: 100, clientY: 100 });
      expect(onHover).toHaveBeenCalledTimes(1);

      keyDown(' ');
      keyUp(' ');

      expect(onHover).toHaveBeenCalledTimes(2);
    });

    it('resets cursor to default on space release when no prior move event', () => {
      const setCursor = vi.fn();
      const tm = stubToolManager();
      const tc = { ...stubToolContext(), setCursor } as unknown as ToolContext;
      handler.setToolManager(tm, tc);

      keyDown(' ');
      keyUp(' ');

      expect(setCursor).toHaveBeenCalledWith('default');
    });
  });

  describe('configurable shortcuts', () => {
    function setupWithTools(shortcuts?: { bindings?: Record<string, string | string[] | null> }): {
      switchTool: ReturnType<typeof vi.fn>;
    } {
      const tm = stubToolManager();
      const switchTool = vi.fn();
      const ctx: ToolContext = { ...stubToolContext(), switchTool };
      const registry = stubActionRegistry();
      // Register tool actions so tool shortcut keys are dispatched.
      // isToolActive reads from handler lazily to mirror the real Viewport wiring.
      for (const name of Object.keys(DEFAULT_TOOL_SHORTCUTS)) {
        registry.register(
          createToolAction(name, {
            switchTool: (n: string) => ctx.switchTool?.(n),
            isToolActive: () => handler.isToolGestureActive,
            hasTool: () => true,
            isCurrent: () => false,
          }),
        );
      }
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: ctx,
        shortcuts,
        actions: registry,
      });
      return { switchTool };
    }

    it('tool key dispatches switchTool', () => {
      const { switchTool } = setupWithTools();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
      expect(switchTool).toHaveBeenCalledWith('pencil');
    });

    it('routes F only from the canvas, not editable or live-control targets', () => {
      const { switchTool } = setupWithTools();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f' }));
      expect(switchTool).toHaveBeenCalledWith('frame');

      const input = document.createElement('input');
      element.append(input);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      input.remove();

      const live = document.createElement('div');
      live.dataset.elementId = 'live';
      live.dataset.fnLive = '';
      const button = document.createElement('button');
      live.append(button);
      element.append(live);
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      live.remove();

      expect(switchTool).toHaveBeenCalledOnce();
    });

    it('tool key is ignored mid-gesture', () => {
      const { switchTool } = setupWithTools();
      pointerDown(element, { button: 0, clientX: 10, clientY: 10, pointerType: 'mouse' });
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
      expect(switchTool).not.toHaveBeenCalled();
      pointerUp(element, { button: 0 });
    });

    it('custom binding from options takes effect and default is replaced', () => {
      const { switchTool } = setupWithTools({ bindings: { 'tool:pencil': 'b' } });
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
      expect(switchTool).not.toHaveBeenCalled();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
      expect(switchTool).toHaveBeenCalledWith('pencil');
    });

    it('runtime rebind takes effect', () => {
      const { switchTool } = setupWithTools();
      handler.shortcuts.rebind('tool:pencil', 'b');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
      expect(switchTool).toHaveBeenCalledWith('pencil');
    });

    it('disabled action is dead', () => {
      const { switchTool } = setupWithTools({ bindings: { 'tool:pencil': null } });
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
      expect(switchTool).not.toHaveBeenCalled();
    });

    it('delete shortcut prevents default (Backspace back-nav)', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 50, h: 50 } });
      store.add(note);
      const tm = {
        ...stubToolManager(),
        activeTool: { name: 'select', selectedIds: [note.id] },
      } as unknown as ToolManager;
      const tc = { ...stubToolContext(), store } as unknown as ToolContext;
      const hr = fakeRecorder();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr as unknown as HistoryRecorder,
        actions: stubActionRegistry(() => [note.id]),
      });
      const e = new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true });
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    });

    it('unknown action id bound to a key is silently ignored', () => {
      setupWithTools();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(vi.fn());
      handler.shortcuts.rebind('my-typo-action', 'k');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k' }));
      // Registry returns false for unknown ids; no console.warn
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    describe('active-tool key routing', () => {
      function toolWith(onKeyDown: (e: KeyboardEvent) => boolean) {
        return {
          name: 'x',
          onPointerDown: vi.fn(),
          onPointerMove: vi.fn(),
          onPointerUp: vi.fn(),
          onKeyDown: vi.fn(onKeyDown),
        };
      }
      function setupWithActiveTool(tool: ReturnType<typeof toolWith>) {
        const tm = { ...stubToolManager(), activeTool: tool } as unknown as ToolManager;
        const switchTool = vi.fn();
        const ctx: ToolContext = { ...stubToolContext(), switchTool };
        const registry = stubActionRegistry();
        for (const name of Object.keys(DEFAULT_TOOL_SHORTCUTS)) {
          registry.register(
            createToolAction(name, {
              switchTool: (n: string) => ctx.switchTool?.(n),
              isToolActive: () => false,
              hasTool: () => true,
              isCurrent: () => false,
            }),
          );
        }
        handler.destroy();
        handler = new InputHandler(element, camera, {
          toolManager: tm,
          toolContext: ctx,
          actions: registry,
        });
        return { switchTool };
      }

      it('a tool that handles the key wins over the shortcut map and the event is defaultPrevented', () => {
        const tool = toolWith(() => true);
        const { switchTool } = setupWithActiveTool(tool);
        const e = new KeyboardEvent('keydown', { key: 'p', cancelable: true });
        window.dispatchEvent(e);
        expect(tool.onKeyDown).toHaveBeenCalledOnce();
        expect(switchTool).not.toHaveBeenCalled();
        expect(e.defaultPrevented).toBe(true);
      });

      it('a tool that declines the key lets the shortcut map run', () => {
        const tool = toolWith(() => false);
        const { switchTool } = setupWithActiveTool(tool);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
        expect(tool.onKeyDown).toHaveBeenCalledOnce();
        expect(switchTool).toHaveBeenCalledWith('pencil');
      });

      it('keys typed into an editable target never reach the tool', () => {
        const tool = toolWith(() => true);
        setupWithActiveTool(tool);
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(tool.onKeyDown).not.toHaveBeenCalled();
        input.remove();
      });

      it('a tool without onKeyDown changes nothing', () => {
        const tm = {
          ...stubToolManager(),
          activeTool: {
            name: 'y',
            onPointerDown: vi.fn(),
            onPointerMove: vi.fn(),
            onPointerUp: vi.fn(),
          },
        } as unknown as ToolManager;
        const switchTool = vi.fn();
        const ctx: ToolContext = { ...stubToolContext(), switchTool };
        const registry = stubActionRegistry();
        for (const name of Object.keys(DEFAULT_TOOL_SHORTCUTS)) {
          registry.register(
            createToolAction(name, {
              switchTool: (n: string) => ctx.switchTool?.(n),
              isToolActive: () => false,
              hasTool: () => true,
              isCurrent: () => false,
            }),
          );
        }
        handler.destroy();
        handler = new InputHandler(element, camera, {
          toolManager: tm,
          toolContext: ctx,
          actions: registry,
        });
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
        expect(switchTool).toHaveBeenCalledWith('pencil');
      });
    });
  });

  describe('focus scoping', () => {
    function toolRegistry(switchTool: (name: string) => void): ActionRegistry {
      const ctx: ToolContext = { ...stubToolContext(), switchTool };
      const registry = stubActionRegistry();
      for (const name of Object.keys(DEFAULT_TOOL_SHORTCUTS)) {
        registry.register(
          createToolAction(name, {
            switchTool: (n: string) => ctx.switchTool?.(n),
            isToolActive: () => false,
            hasTool: () => true,
            isCurrent: () => false,
          }),
        );
      }
      return registry;
    }

    it('shortcuts are ignored when focus is outside the canvas (default scope)', () => {
      const tm = stubToolManager();
      const switchTool = vi.fn();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: { ...stubToolContext(), switchTool },
        actions: toolRegistry(switchTool),
      });
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
      expect(switchTool).not.toHaveBeenCalled();

      element.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
      expect(switchTool).toHaveBeenCalledWith('pencil');
      document.body.removeChild(outside);
    });

    it("scope: 'window' restores page-wide handling", () => {
      const tm = stubToolManager();
      const switchTool = vi.fn();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: { ...stubToolContext(), switchTool },
        shortcuts: { scope: 'window' },
        actions: toolRegistry(switchTool),
      });
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p' }));
      expect(switchTool).toHaveBeenCalledWith('pencil');
      document.body.removeChild(outside);
    });

    it.each(['focus', 'window'] as const)(
      'keeps activation keys native on BUTTON, A[href], and SUMMARY in %s scope while routing mod+z',
      (scope) => {
        const undo = vi.fn();
        const tool = { onKeyDown: vi.fn((event: KeyboardEvent) => event.key !== 'z') };
        handler.destroy();
        handler = new InputHandler(element, camera, {
          toolManager: { ...stubToolManager(), activeTool: tool } as unknown as ToolManager,
          toolContext: stubToolContext(),
          shortcuts: { scope },
          historyStack: { undo, redo: vi.fn() } as unknown as HistoryStack,
          actions: stubActionRegistry(),
        });
        const controls = [
          document.createElement('button'),
          document.createElement('a'),
          document.createElement('summary'),
        ];
        controls[1]?.setAttribute('href', '#native');
        const parent = scope === 'window' ? document.body : element;
        for (const control of controls) parent.appendChild(control);

        for (const control of controls) {
          control.focus();
          control.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
          );
          control.dispatchEvent(
            new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
          );
          control.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }),
          );
        }

        expect(tool.onKeyDown).toHaveBeenCalledTimes(3);
        expect(undo).toHaveBeenCalledTimes(3);
        for (const control of controls) control.remove();
      },
    );

    it('makes the element focusable and focuses it on pointer down', () => {
      expect(element.tabIndex).toBe(0);
      expect(element.style.outline).toBe('');
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();
      expect(document.activeElement).toBe(outside);

      pointerDown(element, { button: 0, clientX: 5, clientY: 5, pointerType: 'mouse' });
      expect(document.activeElement).toBe(element);
      pointerUp(element, { button: 0 });
      document.body.removeChild(outside);
    });

    it('space-pan is scope-gated but space release outside still clears pan mode', () => {
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();
      keyDown(' ');
      pointerDown(element, { button: 0, clientX: 100, clientY: 100 });
      pointerMove(element, { button: 0, clientX: 160, clientY: 140 });
      pointerUp(element, { button: 0 });
      expect(camera.position).toEqual({ x: 0, y: 0 });
      keyUp(' ');
      document.body.removeChild(outside);
    });

    it('pointer down does not steal focus from a focused child inside the element', () => {
      const child = document.createElement('input');
      element.appendChild(child);
      child.focus();
      expect(document.activeElement).toBe(child);

      pointerDown(element, { button: 0, clientX: 5, clientY: 5, pointerType: 'mouse' });
      expect(document.activeElement).toBe(child);
      pointerUp(element, { button: 0 });
      element.removeChild(child);
    });

    it('pointer down focuses the element without a visible focus ring', () => {
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();
      const focus = vi.spyOn(element, 'focus');

      pointerDown(element, { button: 0, clientX: 5, clientY: 5, pointerType: 'mouse' });
      expect(focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: false });
      pointerUp(element, { button: 0 });
      document.body.removeChild(outside);
    });
  });

  describe('contextmenu (desktop right-click)', () => {
    function contextmenu(el: HTMLElement, opts: Partial<MouseEventInit> = {}) {
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...opts });
      el.dispatchEvent(e);
      return e;
    }

    it('contextmenu preventDefaults and calls openContextMenu when select tool active', () => {
      const openContextMenu = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: { name: 'select' },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        openContextMenu,
        actions: stubActionRegistry(),
      });

      const e = contextmenu(element, { clientX: 30, clientY: 40 });

      expect(e.defaultPrevented).toBe(true);
      expect(openContextMenu).toHaveBeenCalled();
    });

    it('always preventDefaults but does not open when tool is not select', () => {
      const openContextMenu = vi.fn();
      const tm = {
        ...stubToolManager(),
        activeTool: { name: 'pencil' },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        openContextMenu,
        actions: stubActionRegistry(),
      });

      const e = contextmenu(element, { clientX: 30, clientY: 40 });

      expect(e.defaultPrevented).toBe(true);
      expect(openContextMenu).not.toHaveBeenCalled();
    });
  });

  describe('destroy DOM cleanup', () => {
    it('removes the tabindex it set', () => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      const h = new InputHandler(el, new Camera(), { actions: stubActionRegistry() });
      expect(el.tabIndex).toBe(0);
      expect(el.style.outline).toBe('');
      h.destroy();
      expect(el.hasAttribute('tabindex')).toBe(false);
      expect(el.style.outline).toBe('');
      document.body.removeChild(el);
    });

    it('makes the element a tab stop in window scope too', () => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      const h = new InputHandler(el, new Camera(), {
        shortcuts: { scope: 'window' },
        actions: stubActionRegistry(),
      });
      expect(el.tabIndex).toBe(0);
      h.destroy();
      expect(el.hasAttribute('tabindex')).toBe(false);
      document.body.removeChild(el);
    });
  });

  describe('long-press (touch context menu)', () => {
    function makeSelectHandler(
      openContextMenu: NonNullable<InputHandlerOptions['openContextMenu']>,
    ) {
      const tm = {
        ...stubToolManager(),
        activeTool: { name: 'select' },
      } as unknown as ToolManager;
      const tc = stubToolContext();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        openContextMenu,
        actions: stubActionRegistry(),
      });
    }

    it('long-press on a still touch opens the menu after 500ms', () => {
      vi.useFakeTimers();
      const openContextMenu = vi.fn();
      makeSelectHandler(openContextMenu);

      pointerDown(element, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 60 });
      vi.advanceTimersByTime(500);

      expect(openContextMenu).toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('cancelled by a move past threshold', () => {
      vi.useFakeTimers();
      const openContextMenu = vi.fn();
      makeSelectHandler(openContextMenu);

      pointerDown(element, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 60 });
      pointerMove(element, { pointerId: 1, pointerType: 'touch', clientX: 70, clientY: 80 });
      vi.advanceTimersByTime(500);

      expect(openContextMenu).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('cancelled by a second pointer', () => {
      vi.useFakeTimers();
      const openContextMenu = vi.fn();
      makeSelectHandler(openContextMenu);

      pointerDown(element, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 60 });
      pointerDown(element, { pointerId: 2, pointerType: 'touch', clientX: 150, clientY: 160 });
      vi.advanceTimersByTime(500);

      expect(openContextMenu).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('cancelled by release before timeout', () => {
      vi.useFakeTimers();
      const openContextMenu = vi.fn();
      makeSelectHandler(openContextMenu);

      pointerDown(element, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 60 });
      pointerUp(element, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 60 });
      vi.advanceTimersByTime(500);

      expect(openContextMenu).not.toHaveBeenCalled();
      vi.useRealTimers();
    });
  });

  describe('pan inertia (coast) wiring', () => {
    // The PanInertia controller drives its loop via requestAnimationFrame and
    // early-returns from `step` until `this.rafId` is assigned, so a synchronous
    // (re-entrant) rAF stub would never coast. Instead we queue frame callbacks
    // and drain them manually after the gesture — a bounded, deterministic clock.
    let rafQueue: { id: number; cb: FrameRequestCallback }[];
    let nextRafId: number;
    let realRaf: typeof globalThis.requestAnimationFrame;
    let realCaf: typeof globalThis.cancelAnimationFrame;

    beforeEach(() => {
      realRaf = globalThis.requestAnimationFrame;
      realCaf = globalThis.cancelAnimationFrame;
      rafQueue = [];
      nextRafId = 0;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
        const id = ++nextRafId;
        rafQueue.push({ id, cb });
        return id;
      }) as typeof globalThis.requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number): void => {
        rafQueue = rafQueue.filter((f) => f.id !== id);
      }) as typeof globalThis.cancelAnimationFrame;
    });

    afterEach(() => {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCaf;
      vi.restoreAllMocks();
    });

    function flushFrames(max = 200): void {
      let n = 0;
      while (rafQueue.length > 0 && n < max) {
        const next = rafQueue.shift();
        n += 1;
        next?.cb(0);
      }
    }

    function flickMousePan(): void {
      pointerDown(element, { button: 1, clientX: 100, clientY: 100 });
      pointerMove(element, { button: 1, clientX: 130, clientY: 100 });
      pointerMove(element, { button: 1, clientX: 160, clientY: 100 });
      pointerUp(element, { button: 1 });
    }

    it('coasts (extra camera.pan calls) after a mouse-pan flick by default', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const panSpy = vi.spyOn(camera, 'pan');

      flickMousePan();
      const liveCalls = panSpy.mock.calls.length;
      flushFrames();

      expect(liveCalls).toBe(2);
      expect(panSpy.mock.calls.length).toBeGreaterThan(liveCalls);
    });

    it('does not coast when panInertia is disabled', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, {
        panInertia: false,
        actions: stubActionRegistry(),
      });
      const panSpy = vi.spyOn(camera, 'pan');

      flickMousePan();
      const liveCalls = panSpy.mock.calls.length;
      flushFrames();

      expect(panSpy.mock.calls.length).toBe(liveCalls);
    });

    it.each([
      { panInertia: undefined, coasts: false },
      { panInertia: true, coasts: true },
    ])(
      'with reduced motion and panInertia $panInertia, a flick coasts: $coasts',
      ({ panInertia, coasts }) => {
        handler.destroy();
        handler = new InputHandler(element, camera, {
          panInertia,
          isMotionReduced: () => true,
          actions: stubActionRegistry(),
        });
        const panSpy = vi.spyOn(camera, 'pan');

        flickMousePan();
        const liveCalls = panSpy.mock.calls.length;
        flushFrames();

        expect(panSpy.mock.calls.length > liveCalls).toBe(coasts);
      },
    );

    it('cancels an in-flight coast on the next pointer down', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const panSpy = vi.spyOn(camera, 'pan');

      flickMousePan();
      flushFrames(1); // one coast frame, leaving a frame queued
      const afterOneFrame = panSpy.mock.calls.length;

      pointerDown(element, { button: 0, clientX: 0, clientY: 0 });
      flushFrames();

      expect(afterOneFrame).toBeGreaterThan(2);
      expect(panSpy.mock.calls.length).toBe(afterOneFrame);
    });

    it('a plain wheel during a coast stops the coast and pans', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });

      flickMousePan();
      flushFrames(1);
      const atWheel = camera.position;
      wheel(element, { deltaY: 40 });
      flushFrames();

      expect(camera.position).toEqual({ x: atWheel.x, y: atWheel.y - 40 });
    });

    it('stopPanInertia cancels a coast', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      const panSpy = vi.spyOn(camera, 'pan');

      flickMousePan();
      expect(handler.isCameraCoasting()).toBe(true);
      const beforeStop = panSpy.mock.calls.length;

      handler.stopPanInertia();
      flushFrames(1);

      expect(panSpy.mock.calls.length).toBe(beforeStop);
      expect(handler.isCameraCoasting()).toBe(false);
    });

    it('reports the camera as coasting until the pointer that stopped it lifts', () => {
      handler.destroy();
      handler = new InputHandler(element, camera, { actions: stubActionRegistry() });
      expect(handler.isCameraCoasting()).toBe(false);

      flickMousePan();
      expect(handler.isCameraCoasting()).toBe(true);

      // The pointerdown cancels the coast, but the gesture that killed it is
      // still down: passive observers must keep seeing a busy camera, since they
      // are notified after this handler and would otherwise read a still camera.
      pointerDown(element, { button: 0, clientX: 0, clientY: 0 });
      expect(handler.isCameraCoasting()).toBe(true);

      pointerUp(element, { button: 0, clientX: 0, clientY: 0 });
      expect(handler.isCameraCoasting()).toBe(false);

      // A tap with no coast in flight never sets the flag.
      pointerDown(element, { button: 0, clientX: 0, clientY: 0 });
      expect(handler.isCameraCoasting()).toBe(false);
      pointerUp(element, { button: 0, clientX: 0, clientY: 0 });

      // A coast left alone stops reporting once it decays.
      flickMousePan();
      expect(handler.isCameraCoasting()).toBe(true);
      flushFrames();
      expect(handler.isCameraCoasting()).toBe(false);

      // pointercancel shares onPointerUp today; assert it clears the flag
      // directly so a future split of that handler cannot silently regress it.
      flickMousePan();
      expect(handler.isCameraCoasting()).toBe(true);
      pointerDown(element, { button: 0, clientX: 0, clientY: 0 });
      expect(handler.isCameraCoasting()).toBe(true);
      pointerCancel(element, { button: 0, clientX: 0, clientY: 0 });
      expect(handler.isCameraCoasting()).toBe(false);

      // Multi-pointer: the flag must survive until the LAST pointer of the
      // gesture lifts, not just the one that stopped the coast.
      flickMousePan();
      expect(handler.isCameraCoasting()).toBe(true);
      pointerDown(element, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
      expect(handler.isCameraCoasting()).toBe(true);
      pointerDown(element, { pointerId: 2, button: 0, clientX: 10, clientY: 10 });
      pointerUp(element, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
      expect(handler.isCameraCoasting()).toBe(true);
      pointerUp(element, { pointerId: 2, button: 0, clientX: 10, clientY: 10 });
      expect(handler.isCameraCoasting()).toBe(false);
    });

    it('clears the coast-stopped flag on blur/visibilitychange when the matching pointerup never arrives', () => {
      for (const interrupt of [
        () => window.dispatchEvent(new Event('blur')),
        () => document.dispatchEvent(new Event('visibilitychange')),
      ]) {
        handler.destroy();
        handler = new InputHandler(element, camera, { actions: stubActionRegistry() });

        flickMousePan();
        expect(handler.isCameraCoasting()).toBe(true);

        pointerDown(element, { button: 0, clientX: 0, clientY: 0 });
        expect(handler.isCameraCoasting()).toBe(true);

        // Pointer capture is lost, or the tab is backgrounded, mid-press: no
        // matching pointerup/pointercancel/pointerleave ever reaches the
        // wrapper, so only the page-level interrupt can recover the flag.
        interrupt();

        expect(handler.isCameraCoasting()).toBe(false);
      }
    });
  });

  describe('live html controls', () => {
    let button: HTMLButtonElement;
    let padding: HTMLSpanElement;

    beforeEach(() => {
      const node = document.createElement('div');
      node.setAttribute('data-element-id', 'e1');
      node.setAttribute('data-fn-live', '');
      padding = document.createElement('span');
      button = document.createElement('button');
      node.append(padding, button);
      element.appendChild(node);
    });

    function recordingSetup() {
      const store = new ElementStore();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      store.add(note);
      const stack = new RealHistoryStack();
      const hr = new RealHistoryRecorder(store, stack);
      const calls = { down: 0, move: 0, up: 0 };
      const tm = new RealToolManager();
      const tc: ToolContext = { ...stubToolContext(), store };
      tm.register({
        name: 'mover',
        onPointerDown: () => calls.down++,
        onPointerMove: (state) => {
          calls.move++;
          store.update(note.id, { position: { x: state.x, y: state.y } });
        },
        onPointerUp: () => calls.up++,
      });
      tm.setTool('mover', tc);
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr,
        historyStack: stack,
        actions: stubActionRegistry(),
      });
      return { calls, stack };
    }

    it('mouse press on a live control reaches no tool, sets no capture, does not focus the wrapper', () => {
      const { calls, stack } = recordingSetup();
      const capture = vi.fn();
      element.setPointerCapture = capture;
      element.blur();
      const focus = vi.spyOn(element, 'focus');

      pointerDown(button, { pointerId: 1, button: 0, pointerType: 'mouse' });
      pointerMove(button, { pointerId: 1, pointerType: 'mouse', clientX: 20 });
      pointerUp(button, { pointerId: 1, button: 0, pointerType: 'mouse' });

      expect(calls).toEqual({ down: 0, move: 0, up: 0 });
      expect(capture).not.toHaveBeenCalled();
      expect(focus).not.toHaveBeenCalled();
      expect(stack.undoCount).toBe(0);
    });

    it('mouse press on a control released outside the wrapper leaves no stale pointer', () => {
      const { calls, stack } = recordingSetup();

      pointerDown(button, { pointerId: 1, button: 0, pointerType: 'mouse' });
      pointerDown(element, { pointerId: 1, button: 0, pointerType: 'mouse', clientX: 10 });
      pointerMove(element, { pointerId: 1, pointerType: 'mouse', clientX: 30 });
      pointerUp(element, { pointerId: 1, button: 0, pointerType: 'mouse', clientX: 30 });

      expect(calls).toEqual({ down: 1, move: 1, up: 1 });
      expect(stack.undoCount).toBe(1);
      expect(camera.zoom).toBe(1);
    });

    it('lone touch on a control never reaches the tool', () => {
      const tm = stubToolManager();
      handler.setToolManager(tm, stubToolContext());

      pointerDown(button, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 });
      pointerMove(button, { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 10 });
      pointerUp(button, { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 10 });

      expect(tm.handlePointerDown).not.toHaveBeenCalled();
      expect(tm.handlePointerUp).not.toHaveBeenCalled();
    });

    it('touch on a control plus a second touch pinches', () => {
      pointerDown(button, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
      pointerDown(element, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 100 });
      pointerMove(button, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 100 });
      pointerMove(element, { pointerId: 2, pointerType: 'touch', clientX: 250, clientY: 100 });

      expect(camera.zoom).toBeGreaterThan(1);
      pointerUp(button, { pointerId: 1, pointerType: 'touch' });
      pointerUp(element, { pointerId: 2, pointerType: 'touch' });
    });

    it('press on a selection handle over a control goes to the tool', () => {
      const tm = stubToolManager();
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: stubToolContext(),
        isOnSelectionHandle: () => true,
        actions: stubActionRegistry(),
      });

      pointerDown(button, { pointerId: 1, button: 0, pointerType: 'mouse' });

      expect(tm.handlePointerDown).toHaveBeenCalledOnce();
      pointerUp(button, { pointerId: 1, button: 0, pointerType: 'mouse' });
    });

    it('control touch joining a one-finger gesture cancels the tool and pinches', () => {
      const store = new ElementStore();
      const note = createNote({ position: { x: 0, y: 0 }, size: { w: 100, h: 50 } });
      store.add(note);
      const stack = new RealHistoryStack();
      const hr = new RealHistoryRecorder(store, stack);
      const calls = { down: 0, up: 0, cancel: 0 };
      const tm = new RealToolManager();
      const tc: ToolContext = { ...stubToolContext(), store };
      tm.register({
        name: 'stroke-like',
        onPointerDown: () => calls.down++,
        onPointerMove: () => undefined,
        onPointerUp: (state) => {
          calls.up++;
          store.update(note.id, { position: { x: state.x, y: state.y } });
        },
        onPointerCancel: () => calls.cancel++,
      });
      tm.setTool('stroke-like', tc);
      handler.destroy();
      handler = new InputHandler(element, camera, {
        toolManager: tm,
        toolContext: tc,
        historyRecorder: hr,
        historyStack: stack,
        actions: stubActionRegistry(),
      });

      pointerDown(padding, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
      pointerMove(element, { pointerId: 1, pointerType: 'touch', clientX: 110, clientY: 100 });
      expect(calls.down).toBe(1);
      pointerDown(button, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 100 });
      pointerMove(element, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 100 });
      pointerMove(button, { pointerId: 2, pointerType: 'touch', clientX: 250, clientY: 100 });
      pointerUp(button, { pointerId: 2, pointerType: 'touch', clientX: 250, clientY: 100 });
      pointerUp(element, { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 100 });

      expect(calls.cancel).toBe(1);
      expect(calls.up).toBe(0);
      expect(stack.undoCount).toBe(0);
      expect(camera.zoom).toBeGreaterThan(1);
    });

    it('window blur after a control press lets hover reach the tool again', () => {
      const onHover = vi.fn();
      const tm = { ...stubToolManager(), activeTool: { onHover } } as unknown as ToolManager;
      handler.setToolManager(tm, stubToolContext());

      pointerDown(button, { pointerId: 1, button: 0, pointerType: 'mouse' });
      window.dispatchEvent(new Event('blur'));
      pointerMove(element, { pointerId: 1, pointerType: 'mouse', clientX: 30, clientY: 30 });

      expect(onHover).toHaveBeenCalledOnce();
    });

    it('contextmenu on a live control is not prevented', () => {
      const fromControl = new MouseEvent('contextmenu', { cancelable: true, bubbles: true });
      button.dispatchEvent(fromControl);
      const fromPadding = new MouseEvent('contextmenu', { cancelable: true, bubbles: true });
      padding.dispatchEvent(fromPadding);

      expect(fromControl.defaultPrevented).toBe(false);
      expect(fromPadding.defaultPrevented).toBe(true);
    });
  });
});
