import { describe, it, expect } from 'vitest';
import { ElementStore } from '../elements/element-store';
import { createShape } from '../elements/element-factory';
import { SelectTool } from '../tools/select-tool';
import { SelectionTracker } from './selection-tracker';

function setup(): { store: ElementStore; select: SelectTool; tracker: SelectionTracker } {
  const store = new ElementStore();
  const select = new SelectTool();
  const tracker = new SelectionTracker({
    store,
    getSelectTool: () => select,
    getSelectedIds: () => select.selectedIds,
    getCurrentTransactionId: () => null,
  });
  tracker.attach(select);
  store.on('remove', (el) => tracker.handleRemoved(el.id));
  return { store, select, tracker };
}

describe('SelectionTracker.onLocalChange', () => {
  it('fires once for a select-tool selection change', () => {
    const { store, select, tracker } = setup();
    const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 40, h: 30 } });
    store.add(shape);
    let local = 0;
    tracker.onLocalChange(() => local++);
    select.setSelection([shape.id]);
    expect(local).toBe(1);
  });

  it('stays silent when prune drops a removed element', () => {
    const { store, select, tracker } = setup();
    const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 40, h: 30 } });
    store.add(shape);
    select.setSelection([shape.id]);
    let local = 0;
    let all = 0;
    tracker.onLocalChange(() => local++);
    tracker.onChange(() => all++);
    store.remove(shape.id);
    expect(select.selectedIds).toEqual([]);
    expect(all).toBe(1);
    expect(local).toBe(0);
  });
});
