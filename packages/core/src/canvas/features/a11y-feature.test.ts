/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Viewport } from '../viewport';
import type { ViewportOptions } from '../viewport';
import { createDefaultTools } from '../../tools/default-tools';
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
