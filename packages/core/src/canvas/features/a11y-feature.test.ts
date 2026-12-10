/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Viewport } from '../viewport';
import type { ViewportOptions } from '../viewport';
import { createDefaultTools } from '../../tools/default-tools';
import { PencilTool } from '../../tools/pencil-tool';
import { createNote, createShape } from '../../elements/element-factory';
import { defaultFeatures } from './default-feature';

let container: HTMLDivElement;
const viewports: Viewport[] = [];

function createViewport(options?: ViewportOptions): Viewport {
  const viewport = new Viewport(container, { tools: createDefaultTools(), ...options });
  viewports.push(viewport);
  return viewport;
}

function wrapperOf(): HTMLElement {
  const wrapper = container.firstElementChild;
  if (!(wrapper instanceof HTMLElement)) throw new Error('viewport wrapper not found');
  return wrapper;
}

function statusOf(): HTMLElement {
  const status = wrapperOf().querySelector<HTMLElement>('[role="status"]');
  if (!status) throw new Error('status region not found');
  return status;
}

function addNote(viewport: Viewport, text: string): string {
  const note = createNote({ position: { x: 0, y: 0 }, text });
  viewport.store.add(note);
  return note.id;
}

function addShape(viewport: Viewport, x: number): string {
  const shape = createShape({ position: { x, y: 100 }, size: { w: 40, h: 30 } });
  viewport.store.add(shape);
  return shape.id;
}

function pointer(type: string, clientX: number, clientY: number): void {
  wrapperOf().dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX,
      clientY,
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  Object.defineProperties(container, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
    getBoundingClientRect: {
      value: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }),
    },
  });
  document.body.appendChild(container);
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  container.remove();
  vi.useRealTimers();
});

describe('board semantics', () => {
  it('labels the wrapper as an application described by the key hint', () => {
    createViewport();
    const wrapper = wrapperOf();
    expect(wrapper.getAttribute('role')).toBe('application');
    expect(wrapper.getAttribute('aria-label')).toBe('Board');
    const hint = wrapper.querySelector('.fieldnotes-board-hint');
    expect(hint?.id).toBeTruthy();
    expect(wrapper.getAttribute('aria-describedby')).toBe(hint?.id);
    expect(hint?.textContent).toBe(
      'Press Enter to select the first element, Tab to move to the next one and Escape to clear the selection.',
    );
  });

  it('uses the host label', () => {
    createViewport({ a11y: { label: 'Map' } });
    expect(wrapperOf().getAttribute('aria-label')).toBe('Map');
  });

  it('leaves out the application role and hint with application: false', () => {
    createViewport({ a11y: { application: false } });
    const wrapper = wrapperOf();
    expect(wrapper.hasAttribute('role')).toBe(false);
    expect(wrapper.hasAttribute('aria-describedby')).toBe(false);
    expect(wrapper.querySelector('.fieldnotes-board-hint')).toBeNull();
    expect(wrapper.getAttribute('aria-label')).toBe('Board');
    expect(wrapper.querySelectorAll('.fieldnotes-board-status')).toHaveLength(1);
    expect(wrapper.children.length).toBe(4);
  });

  it('mentions the shortcuts list when the palette help action exists', () => {
    createViewport({ plugins: defaultFeatures() });
    expect(wrapperOf().querySelector('.fieldnotes-board-hint')?.textContent).toMatch(
      / Press \? to list the keyboard shortcuts\.$/,
    );
  });
});

describe('selection announcements', () => {
  it('speaks one selected note', () => {
    const viewport = createViewport();
    const id = addNote(viewport, 'Buy milk');
    viewport.setSelection([id]);
    vi.advanceTimersByTime(149);
    expect(statusOf().textContent).toBe('');
    vi.advanceTimersByTime(1);
    expect(statusOf().textContent).toBe('Note: Buy milk');
  });

  it('speaks the count once for select all, then the clearing', () => {
    const viewport = createViewport();
    addNote(viewport, 'One');
    addShape(viewport, 100);
    addShape(viewport, 200);
    const observer = new MutationObserver(() => undefined);
    observer.observe(statusOf(), { childList: true, characterData: true, subtree: true });
    viewport.runAction('select.all');
    vi.advanceTimersByTime(150);
    expect(statusOf().textContent).toBe('3 elements selected');
    expect(observer.takeRecords()).toHaveLength(1);
    viewport.clearSelection();
    vi.advanceTimersByTime(150);
    expect(statusOf().textContent).toBe('Selection cleared');
    observer.disconnect();
  });

  it('stays silent for remote edits and removals of the selected element', () => {
    const viewport = createViewport();
    const id = addNote(viewport, 'Buy milk');
    viewport.setSelection([id]);
    vi.advanceTimersByTime(150);
    expect(statusOf().textContent).toBe('Note: Buy milk');
    viewport.store.update(id, { text: 'changed' });
    viewport.store.remove(id);
    expect(viewport.getSelectedIds()).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(statusOf().textContent).toBe('Note: Buy milk');
  });

  it('speaks a marquee once, after the pointer is released', () => {
    const viewport = createViewport();
    addShape(viewport, 100);
    addShape(viewport, 200);
    const observer = new MutationObserver(() => undefined);
    observer.observe(statusOf(), { childList: true, characterData: true, subtree: true });
    pointer('pointerdown', 50, 50);
    pointer('pointermove', 150, 120);
    vi.advanceTimersByTime(200);
    pointer('pointermove', 300, 200);
    vi.advanceTimersByTime(200);
    pointer('pointerup', 300, 200);
    vi.advanceTimersByTime(1000);
    expect(viewport.getSelectedIds()).toHaveLength(2);
    expect(observer.takeRecords()).toHaveLength(1);
    expect(statusOf().textContent).toBe('2 elements selected');
    observer.disconnect();
  });
});

describe('host announcements', () => {
  it('speaks viewport.announce through the region', () => {
    const viewport = createViewport();
    viewport.announce('Saved');
    vi.advanceTimersByTime(150);
    expect(statusOf().textContent).toBe('Saved');
  });

  it('has no region with announce: false and announce does nothing', () => {
    const viewport = createViewport({ a11y: { announce: false } });
    expect(wrapperOf().querySelector('[role="status"]')).toBeNull();
    const timers = vi.getTimerCount();
    expect(() => viewport.announce('Saved')).not.toThrow();
    expect(vi.getTimerCount()).toBe(timers);
  });

  it('removes both nodes and leaves no timer after destroy', () => {
    const viewport = createViewport();
    viewport.announce('Saved');
    viewport.destroy();
    expect(document.querySelector('.fieldnotes-board-hint')).toBeNull();
    expect(document.querySelector('.fieldnotes-board-status')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('result announcements', () => {
  function spoken(): string {
    vi.advanceTimersByTime(150);
    return statusOf().textContent ?? '';
  }

  function selectTwo(viewport: Viewport): [string, string] {
    const ids: [string, string] = [addShape(viewport, 100), addShape(viewport, 200)];
    viewport.setSelection(ids);
    vi.advanceTimersByTime(150);
    return ids;
  }

  it('says how many elements a delete removed', () => {
    const viewport = createViewport();
    selectTwo(viewport);
    viewport.actions.run('edit.delete');
    expect(spoken()).toBe('Deleted 2 elements');
    viewport.setSelection([addShape(viewport, 300)]);
    vi.advanceTimersByTime(150);
    viewport.actions.run('edit.delete');
    expect(spoken()).toBe('Deleted 1 element');
  });

  it('keeps the last selection message when a remote edit removes the selection before a delete', () => {
    const viewport = createViewport();
    const id = addShape(viewport, 100);
    viewport.setSelection([id]);
    vi.advanceTimersByTime(150);
    viewport.store.remove(id);
    viewport.actions.run('edit.delete');
    expect(spoken()).toBe('Rectangle');
  });

  it('says what a duplicate made instead of the new selection', () => {
    const viewport = createViewport();
    selectTwo(viewport);
    viewport.actions.run('edit.duplicate');
    expect(spoken()).toBe('Duplicated 2 elements');
  });

  it('says a group of two and nothing for a group of one', () => {
    const viewport = createViewport();
    selectTwo(viewport);
    viewport.actions.run('arrange.group');
    expect(spoken()).toBe('Grouped 2 elements');
    viewport.actions.run('arrange.ungroup');
    expect(spoken()).toBe('Ungrouped');
    viewport.setSelection([addShape(viewport, 300)]);
    vi.advanceTimersByTime(150);
    viewport.actions.run('arrange.group');
    expect(spoken()).toBe('Rectangle');
  });

  it('counts and decides a lock only from selected elements that still exist', () => {
    const viewport = createViewport();
    const [a] = selectTwo(viewport);
    viewport.transaction(() => {
      viewport.store.remove(a);
      viewport.actions.run('arrange.toggle-lock');
    });
    expect(spoken()).toBe('Locked 1 element');
  });

  it('says both flips', () => {
    const viewport = createViewport();
    selectTwo(viewport);
    viewport.actions.run('arrange.flip-horizontal');
    expect(spoken()).toBe('Flipped horizontally');
    viewport.actions.run('arrange.flip-vertical');
    expect(spoken()).toBe('Flipped vertically');
  });

  it('says locked, then unlocked', () => {
    const viewport = createViewport();
    selectTwo(viewport);
    viewport.actions.run('arrange.toggle-lock');
    expect(spoken()).toBe('Locked 2 elements');
    viewport.actions.run('arrange.toggle-lock');
    expect(spoken()).toBe('Unlocked 2 elements');
  });

  it('says undone only when there was something to undo', () => {
    const viewport = createViewport();
    viewport.actions.run('edit.undo');
    expect(spoken()).toBe('');
    selectTwo(viewport);
    viewport.actions.run('edit.delete');
    expect(spoken()).toBe('Deleted 2 elements');
    viewport.actions.run('edit.undo');
    expect(spoken()).toBe('Undone');
    viewport.actions.run('edit.redo');
    expect(spoken()).toBe('Redone');
  });

  it('names a tool an action switched to, once', () => {
    const viewport = createViewport();
    vi.advanceTimersByTime(1000);
    expect(statusOf().textContent).toBe('');
    viewport.actions.run('tool.pencil');
    expect(spoken()).toBe('Pencil tool');
    const observer = new MutationObserver(() => undefined);
    observer.observe(statusOf(), { childList: true, characterData: true, subtree: true });
    viewport.actions.run('tool.pencil');
    viewport.setTool('hand');
    vi.advanceTimersByTime(1000);
    expect(observer.takeRecords()).toHaveLength(0);
    observer.disconnect();
  });

  it('speaks the translated tool', () => {
    const viewport = createViewport({ strings: { tools: { hand: 'Hand-Werkzeug' } } });
    vi.advanceTimersByTime(1000);
    viewport.actions.run('tool.hand', { source: 'keyboard' });
    expect(spoken()).toBe('Hand-Werkzeug');
  });

  it("speaks today's name without a table", () => {
    const viewport = createViewport({
      tools: [
        ...createDefaultTools(),
        new PencilTool({ name: 'highlighter', label: 'Highlighter' }),
      ],
    });
    vi.advanceTimersByTime(1000);
    viewport.actions.run('tool.highlighter', { source: 'keyboard' });
    expect(spoken()).toBe('Highlighter tool');
  });

  it('says how many elements a native paste added instead of the selection', () => {
    const viewport = createViewport();
    selectTwo(viewport);
    viewport.actions.run('edit.copy');
    const wrapper = wrapperOf();
    wrapper.focus();
    wrapper.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    expect(viewport.getSelectedIds()).toHaveLength(2);
    expect(spoken()).toBe('Pasted 2 elements');
  });

  it('speaks a selection after a paste that inserted nothing as a selection', () => {
    const viewport = createViewport();
    const id = addShape(viewport, 100);
    wrapperOf().focus();
    wrapperOf().dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    expect(spoken()).toBe('');
    viewport.setSelection([id]);
    expect(spoken()).toBe('Rectangle');
  });

  it('keeps the paste mark through a selection of existing elements until the pasted ones arrive', () => {
    const viewport = createViewport();
    const existing = addShape(viewport, 100);
    wrapperOf().focus();
    wrapperOf().dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    viewport.setSelection([existing]);
    expect(spoken()).toBe('Rectangle');
    const uploaded = [addShape(viewport, 200), addShape(viewport, 300)];
    viewport.setSelection(uploaded);
    expect(spoken()).toBe('Pasted 2 elements');
  });

  it('clears a pending paste timer on destroy', () => {
    const viewport = createViewport();
    wrapperOf().focus();
    vi.advanceTimersByTime(1000);
    const before = vi.getTimerCount();
    wrapperOf().dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    expect(vi.getTimerCount()).toBe(before + 1);
    viewport.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forgets a paste after ten seconds', () => {
    const viewport = createViewport();
    wrapperOf().focus();
    wrapperOf().dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(10_000);
    const id = addShape(viewport, 100);
    expect(spoken()).toBe('');
    viewport.setSelection([id]);
    expect(spoken()).toBe('Rectangle');
  });
});

describe('strings table', () => {
  function spoken(): string {
    vi.advanceTimersByTime(150);
    return statusOf().textContent ?? '';
  }

  it('plural functions', () => {
    const viewport = createViewport({
      strings: {
        a11y: {
          selected: ({ count }) => `n=${String(count)}`,
          deleted: ({ count, elements }) => `${elements}/${String(count)} weg`,
        },
      },
    });
    viewport.setSelection([addShape(viewport, 100), addShape(viewport, 200)]);
    expect(spoken()).toBe('n=2');
    viewport.actions.run('edit.delete', { source: 'keyboard' });
    expect(spoken()).toBe('2 elements/2 weg');
    viewport.setSelection([addShape(viewport, 300)]);
    vi.advanceTimersByTime(150);
    viewport.actions.run('edit.delete', { source: 'keyboard' });
    expect(spoken()).toBe('1 element/1 weg');
  });

  it('description pattern', () => {
    const viewport = createViewport({ strings: { a11y: { description: '{text} ({kind})' } } });
    viewport.setSelection([addNote(viewport, 'Hello')]);
    expect(spoken()).toBe('Hello (Note)');
  });

  it('label and hint follow a switch, silently', () => {
    const viewport = createViewport();
    const id = addNote(viewport, 'Hello');
    viewport.setSelection([id]);
    expect(spoken()).toBe('Note: Hello');
    expect(wrapperOf().getAttribute('aria-label')).toBe('Board');
    viewport.setStrings({ a11y: { board: 'Tableau', hint: 'Indice' } });
    expect(wrapperOf().getAttribute('aria-label')).toBe('Tableau');
    expect(wrapperOf().querySelector('.fieldnotes-board-hint')?.textContent).toMatch(/^Indice/);
    expect(spoken()).toBe('Note: Hello');
  });

  it('a host label survives a switch', () => {
    const viewport = createViewport({ a11y: { label: 'Plan' } });
    viewport.setStrings({ a11y: { board: 'Tableau' } });
    expect(wrapperOf().getAttribute('aria-label')).toBe('Plan');
  });
});
