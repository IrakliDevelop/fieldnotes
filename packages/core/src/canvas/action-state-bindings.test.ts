// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Viewport } from './viewport';
import { createDefaultTools } from '../tools/default-tools';
import { createNote } from '../elements/element-factory';
import type { SelectTool } from '../tools/select-tool';
import { bindActionState } from './action-state-bindings';
import { ActionRegistry } from '../actions/action-registry';
import { ElementStore } from '../elements/element-store';
import { HistoryStack } from '../history/history-stack';
import { ToolManager } from '../tools/tool-manager';
import { LayerManager } from '../layers/layer-manager';

let container: HTMLDivElement;
let viewport: Viewport;

function pointer(type: string, x: number, y: number): void {
  const wrapper = container.firstElementChild;
  if (!wrapper) throw new Error('viewport wrapper not found');
  wrapper.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
    }),
  );
}

function note() {
  return createNote({ position: { x: 0, y: 0 }, layerId: viewport.layerManager.activeLayerId });
}

function selectTool(): SelectTool {
  const select = viewport.toolManager.getTool<SelectTool>('select');
  if (!select) throw new Error('expected select tool');
  return select;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  viewport = new Viewport(container, { tools: createDefaultTools() });
});

afterEach(() => {
  viewport.destroy();
  container.remove();
  vi.useRealTimers();
});

describe('bindActionState', () => {
  it.each<[string, () => void, () => void]>([
    [
      'selection',
      () => viewport.store.add(note()),
      () => {
        const [first] = viewport.store.getAll();
        if (!first) throw new Error('expected an element');
        selectTool().setSelection([first.id]);
      },
    ],
    ['history', () => viewport.addShape(), () => viewport.history.clear()],
    ['active tool', () => undefined, () => viewport.setTool('pencil')],
    ['tool gesture start', () => undefined, () => pointer('pointerdown', 300, 300)],
    [
      'tool gesture end',
      () => pointer('pointerdown', 300, 300),
      () => pointer('pointerup', 300, 300),
    ],
    ['store', () => undefined, () => viewport.store.add(note(), { origin: 'remote' })],
    ['layers', () => undefined, () => viewport.layerManager.createLayer()],
    ['theme', () => undefined, () => viewport.setTheme('dark')],
  ])('a %s change notifies once on the next frame', (_name, prepare, cause) => {
    const listener = vi.fn();
    viewport.actions.onStateChange(listener);
    prepare();
    vi.advanceTimersToNextFrame();
    listener.mockClear();

    cause();
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('three frames without a cause give no calls', () => {
    const listener = vi.fn();
    viewport.actions.onStateChange(listener);
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
    expect(listener).not.toHaveBeenCalled();
  });

  it('a notification queued before destroy never fires', () => {
    const listener = vi.fn();
    viewport.actions.onStateChange(listener);
    viewport.setTool('pencil');
    viewport.destroy();
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('bindActionState disposer', () => {
  it('unsubscribes every cause and cancels a pending frame', () => {
    const store = new ElementStore();
    const history = new HistoryStack();
    const layerManager = new LayerManager(store);
    const actions = new ActionRegistry(() => ({
      viewport: {} as unknown as Viewport,
      store,
      selectedIds: [],
    }));
    const selection = new Set<() => void>();
    const listener = vi.fn();
    actions.onStateChange(listener);
    const dispose = bindActionState({
      actions,
      store,
      history,
      toolManager: new ToolManager(),
      layerManager,
      onSelectionChange: (l) => {
        selection.add(l);
        return () => selection.delete(l);
      },
      onThemeChange: () => () => undefined,
    });
    history.clear();
    dispose();
    vi.advanceTimersToNextFrame();
    expect(listener).not.toHaveBeenCalled();

    actions.onStateChange(listener);
    history.clear();
    layerManager.createLayer();
    expect(selection.size).toBe(0);
    vi.advanceTimersToNextFrame();
    expect(listener).not.toHaveBeenCalled();
  });
});
