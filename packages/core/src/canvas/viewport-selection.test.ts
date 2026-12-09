/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Viewport } from './viewport';
import { SelectTool } from '../tools/select-tool';
import { createShape } from '../elements/element-factory';
import { createBoundText } from '../elements/bound-text';
import { createDefaultTools } from '../tools/default-tools';

function seedRect(viewport: Viewport, x = 0, y = 0): string {
  const el = createShape({ position: { x, y }, size: { w: 40, h: 30 } });
  viewport.store.add(el);
  return el.id;
}

describe('viewport selection emitter', () => {
  let container: HTMLDivElement;
  let viewport: Viewport;
  let select: SelectTool;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    viewport = new Viewport(container);
    select = new SelectTool();
  });

  afterEach(() => {
    viewport.destroy();
    container.remove();
  });

  it('subscribing BEFORE the select tool is registered still delivers events', () => {
    let fired = 0;
    viewport.onSelectionChange(() => fired++);
    viewport.toolManager.register(select); // after subscribe — fails on 0.59.0 (noop)
    const id = seedRect(viewport);
    select.setSelection([id]);
    expect(fired).toBe(1);
    expect(viewport.getSelectedIds()).toEqual([id]);
  });

  it('re-registering an INACTIVE select tool detaches the old instance', () => {
    let fired = 0;
    viewport.onSelectionChange(() => fired++);
    viewport.toolManager.register(select);
    const replacement = new SelectTool();
    viewport.toolManager.register(replacement);
    const id = seedRect(viewport);
    select.setSelection([id]); // old instance: no longer forwarded
    expect(fired).toBe(0);
    replacement.setSelection([id]);
    expect(fired).toBe(1);
  });

  it('ignores non-select tools and select-named tools without the selection API', () => {
    let fired = 0;
    viewport.onSelectionChange(() => fired++);
    viewport.toolManager.register({
      name: 'select',
      onPointerDown() {
        // Intentionally not a real select tool: no selection API.
      },
      onPointerMove() {
        // Intentionally not a real select tool: no selection API.
      },
      onPointerUp() {
        // Intentionally not a real select tool: no selection API.
      },
    });
    // no crash, no attach; still zero events
    expect(fired).toBe(0);
  });

  it('unsubscribe is idempotent and a throwing listener does not break others', () => {
    viewport.toolManager.register(select);
    const calls: string[] = [];
    viewport.onSelectionChange(() => {
      calls.push('a');
      throw new Error('boom');
    });
    const off = viewport.onSelectionChange(() => calls.push('b'));
    const id = seedRect(viewport);
    expect(() => select.setSelection([id])).not.toThrow();
    expect(calls).toEqual(['a', 'b']);
    off();
    off();
    select.setSelection([]);
    expect(calls).toEqual(['a', 'b', 'a']);
  });

  it('destroy detaches forwarder AND registration listener', () => {
    let fired = 0;
    viewport.onSelectionChange(() => fired++);
    viewport.toolManager.register(select);
    const id = seedRect(viewport);
    viewport.destroy();

    // forwarder detached
    select.setSelection([id]);
    expect(fired).toBe(0);

    // registration listener detached: a replacement select tool never attaches
    const replacement = new SelectTool();
    viewport.toolManager.register(replacement);
    replacement.setSelection([id]);
    expect(fired).toBe(0);

    // re-create so afterEach destroy() stays safe
    viewport = new Viewport(container);
  });

  describe('deletion pruning', () => {
    it('deleting a selected element fires once and prunes ids', () => {
      viewport.toolManager.register(select);
      const id = seedRect(viewport);
      select.setSelection([id]);
      let fired = 0;
      viewport.onSelectionChange(() => fired++);
      viewport.store.remove(id); // direct store removal, no transaction
      expect(fired).toBe(1);
      expect(viewport.getSelectedIds()).toEqual([]);
    });

    it('removeElements of multiple selected ids fires exactly ONE event with the final selection', () => {
      viewport.toolManager.register(select);
      const a = seedRect(viewport, 0, 0);
      const b = seedRect(viewport, 100, 0);
      const c = seedRect(viewport, 200, 0);
      select.setSelection([a, b, c]);
      const snapshots: string[][] = [];
      viewport.onSelectionChange(() => snapshots.push([...viewport.getSelectedIds()]));
      viewport.removeElements([a, b]);
      expect(snapshots).toEqual([[c]]); // one event, final state — fails with per-removal pruning
    });

    it('removes a selected subtree and prunes inherited selected ids in one final event', () => {
      viewport.toolManager.register(select);
      const parent = seedRect(viewport, 0, 0);
      const child = createShape({
        position: { x: 5, y: 5 },
        size: { w: 20, h: 20 },
        parentId: parent,
      });
      viewport.store.add(child);
      select.setSelection([parent, child.id]);
      const snapshots: string[][] = [];
      viewport.onSelectionChange(() => snapshots.push([...viewport.getSelectedIds()]));

      expect(viewport.removeElements([parent])).toBe(2);

      expect(snapshots).toEqual([[]]);
      expect(viewport.getSelectedIds()).toEqual([]);
      expect(viewport.undo()).toBe(true);
      expect(viewport.store.getById(parent)).toBeDefined();
      expect(viewport.store.getById(child.id)?.parentId).toBe(parent);
      expect(viewport.getSelectedIds()).toEqual([]);
    });

    it('staleness contract: mid-transaction store listener sees pre-prune ids; after removeElements returns, ids are pruned', () => {
      viewport.toolManager.register(select);
      const a = seedRect(viewport, 0, 0);
      const b = seedRect(viewport, 100, 0);
      select.setSelection([a, b]);
      const midTransaction: string[][] = [];
      viewport.store.on('remove', () => midTransaction.push([...viewport.getSelectedIds()]));
      viewport.removeElements([a]);
      expect(midTransaction[0]).toEqual([a, b]); // stale window is contractual
      expect(viewport.getSelectedIds()).toEqual([b]); // pruned synchronously post-commit
    });

    it('keyboard deleteSelected of a multi-selection fires one final event', () => {
      viewport.toolManager.register(select);
      viewport.setTool('select');
      const a = seedRect(viewport, 0, 0);
      const b = seedRect(viewport, 100, 0);
      select.setSelection([a, b]);
      let fired = 0;
      viewport.onSelectionChange(() => fired++);
      viewport.runAction('edit.delete');
      expect(fired).toBe(1);
      expect(viewport.getSelectedIds()).toEqual([]);
    });

    it('deleting an UNSELECTED element fires nothing and preserves the ids array reference', () => {
      viewport.toolManager.register(select);
      const a = seedRect(viewport, 0, 0);
      const other = seedRect(viewport, 100, 0);
      select.setSelection([a]);
      const before = viewport.getSelectedIds();
      let fired = 0;
      viewport.onSelectionChange(() => fired++);
      viewport.store.remove(other);
      expect(fired).toBe(0);
      expect(viewport.getSelectedIds()).toBe(before);
    });

    it('store.clear() empties selection with one event', () => {
      viewport.toolManager.register(select);
      const a = seedRect(viewport);
      select.setSelection([a]);
      let fired = 0;
      viewport.onSelectionChange(() => fired++);
      viewport.store.clear();
      expect(fired).toBe(1);
      expect(viewport.getSelectedIds()).toEqual([]);
    });

    it('destroy detaches pruning and recorder-completion listeners', () => {
      viewport.toolManager.register(select);
      const a = seedRect(viewport, 0, 0);
      const b = seedRect(viewport, 100, 0);
      select.setSelection([a, b]);
      let fired = 0;
      viewport.onSelectionChange(() => fired++);
      viewport.destroy();

      // store pruning listener detached: direct removal of a selected element fires nothing
      viewport.store.remove(a);
      expect(fired).toBe(0);
      expect(select.selectedIds).toEqual([a, b]); // no prune ran

      // recorder-completion listener detached: a transaction-deferred removal flushes nothing
      viewport.transaction(() => {
        viewport.store.remove(b);
      });
      expect(fired).toBe(0);
      expect(select.selectedIds).toEqual([a, b]);

      viewport = new Viewport(container); // afterEach safety
    });

    it('prune adds no history entry: undo restores elements but NOT selection; redo stable', () => {
      viewport.toolManager.register(select);
      const a = seedRect(viewport, 0, 0);
      select.setSelection([a]);
      viewport.removeElements([a]);
      expect(viewport.getSelectedIds()).toEqual([]);
      expect(viewport.undo()).toBe(true);
      expect(viewport.store.getById(a)).toBeDefined();
      expect(viewport.getSelectedIds()).toEqual([]); // selection not restored
      expect(viewport.redo()).toBe(true);
      expect(viewport.store.getById(a)).toBeUndefined();
    });
  });
});

function pointer(target: Element, type: string, x: number, y: number): void {
  target.dispatchEvent(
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

describe('setSelection', () => {
  let container: HTMLDivElement;
  let viewport: Viewport;
  let a: string;
  let b: string;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    viewport = new Viewport(container, { tools: createDefaultTools() });
    a = seedRect(viewport, 0, 0);
    b = seedRect(viewport, 100, 0);
  });

  afterEach(() => {
    viewport.destroy();
    container.remove();
  });

  function seedOnLayer(change: (layerId: string) => void): string {
    const layer = viewport.layerManager.createLayer();
    const el = createShape({
      position: { x: 200, y: 0 },
      size: { w: 40, h: 30 },
      layerId: layer.id,
    });
    viewport.store.add(el);
    change(layer.id);
    return el.id;
  }

  it('drops unknown ids', () => {
    viewport.setSelection(['missing', a]);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('selects a repeated id once', () => {
    viewport.setSelection([a, a]);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('drops shapes on hidden or locked layers', () => {
    const hidden = seedOnLayer((id) => viewport.layerManager.setLayerVisible(id, false));
    const locked = seedOnLayer((id) => viewport.layerManager.setLayerLocked(id, true));
    viewport.setSelection([hidden, locked, a]);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('never selects bound text, only its container', () => {
    const rect = createShape({ position: { x: 300, y: 0 }, size: { w: 160, h: 100 } });
    const text = createBoundText(rect, { text: 'Bound' });
    viewport.store.add(rect);
    viewport.store.add(text);
    viewport.setSelection([text.id]);
    expect(viewport.getSelectedIds()).toEqual([]);
    viewport.setSelection([rect.id]);
    expect(viewport.getSelectedIds()).toEqual([rect.id]);
  });

  it('expands to group members, then drops members on a locked layer', () => {
    viewport.store.update(a, { groupId: 'g' });
    viewport.store.update(b, { groupId: 'g' });
    viewport.setSelection([a]);
    expect(viewport.getSelectedIds()).toEqual([a, b]);

    viewport.setSelection([]);
    const layer = viewport.layerManager.createLayer();
    viewport.layerManager.moveElementToLayer(b, layer.id);
    viewport.layerManager.setLayerLocked(layer.id, true);
    viewport.setSelection([a]);
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('is ignored during a pointer gesture and works after it ends', () => {
    viewport.setTool('select');
    const wrapper = container.firstElementChild;
    if (!wrapper) throw new Error('wrapper not found');
    pointer(wrapper, 'pointerdown', 10, 10);
    pointer(wrapper, 'pointermove', 20, 20);
    const during = [...viewport.getSelectedIds()];
    expect(during).toEqual([a]);

    viewport.setSelection([b]);
    expect(viewport.getSelectedIds()).toEqual(during);
    viewport.clearSelection();
    expect(viewport.getSelectedIds()).toEqual(during);

    pointer(wrapper, 'pointerup', 20, 20);
    viewport.setSelection([b]);
    expect(viewport.getSelectedIds()).toEqual([b]);
    viewport.clearSelection();
    expect(viewport.getSelectedIds()).toEqual([]);
  });

  it('activates the select tool from another tool', () => {
    viewport.setTool('pencil');
    viewport.setSelection([a]);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    expect(viewport.getSelectedIds()).toEqual([a]);
  });

  it('keeps another tool active when nothing is selectable', () => {
    viewport.setTool('pencil');
    let fired = 0;
    viewport.onSelectionChange(() => fired++);
    viewport.setSelection(['missing']);
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
    expect(fired).toBe(0);
  });

  it.each(['select', 'pencil'])('notifies once per change with %s active', (tool) => {
    viewport.setTool(tool);
    let fired = 0;
    viewport.onSelectionChange(() => fired++);
    viewport.setSelection([a]);
    expect(fired).toBe(1);
    viewport.setSelection([a]);
    expect(fired).toBe(1);
  });

  it('clearSelection keeps the active tool', () => {
    viewport.setTool('pencil');
    viewport.clearSelection();
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
  });

  it('does nothing without a select tool', () => {
    const bare = new Viewport(document.createElement('div'));
    bare.setSelection([a]);
    bare.clearSelection();
    expect(bare.toolManager.activeTool).toBeNull();
    expect(bare.getSelectedIds()).toEqual([]);
    bare.destroy();
  });
});

describe('flip shortcuts', () => {
  let container: HTMLDivElement;
  let viewport: Viewport;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    viewport = new Viewport(container, { tools: createDefaultTools() });
    viewport.setTool('select');
  });

  afterEach(() => {
    viewport.destroy();
    container.remove();
  });

  it.each([
    ['H', { x: 100, y: 0 }],
    ['V', { x: 0, y: 0 }],
  ])('Shift+%s flips the selection and keeps the select tool', (key, expected) => {
    const a = seedRect(viewport, 0, 0);
    const b = seedRect(viewport, 100, 0);
    const c = seedRect(viewport, 0, 100);
    viewport.setSelection([a, b, c]);
    const wrapper = container.firstElementChild;
    if (!(wrapper instanceof HTMLElement)) throw new Error('wrapper missing');
    wrapper.focus();

    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }));

    const flipped = key === 'H' ? a : c;
    expect(viewport.store.getById(flipped)?.position).toEqual(expected);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
  });
});

describe('viewport select pointer cancel', () => {
  it('restores a dragged rectangle with bound text and records no history', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const viewport = new Viewport(container, { tools: createDefaultTools() });
    const rect = createShape({ position: { x: 0, y: 0 }, size: { w: 160, h: 100 } });
    viewport.store.add(rect);
    viewport.store.add(createBoundText(rect, { text: 'Bound' }));
    viewport.setTool('select');
    const wrapper = container.firstElementChild;
    if (!wrapper) throw new Error('wrapper not found');
    const undo = viewport.history.undoCount;

    pointer(wrapper, 'pointerdown', 20, 20);
    pointer(wrapper, 'pointermove', 80, 60);
    expect(viewport.store.getById(rect.id)?.position).not.toEqual({ x: 0, y: 0 });
    pointer(wrapper, 'pointercancel', 80, 60);

    expect(viewport.store.getById(rect.id)?.position).toEqual({ x: 0, y: 0 });
    expect(viewport.history.undoCount).toBe(undo);
    viewport.destroy();
    container.remove();
  });
});
