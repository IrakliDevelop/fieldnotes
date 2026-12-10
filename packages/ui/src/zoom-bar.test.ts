import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewport } from '@fieldnotes/core';
import { createZoomBar } from './zoom-bar';
import { createViewport, destroyViewports } from './test-utils/create-viewport';
import { trackSubscriptions } from './test-utils/track-subscriptions';

let viewport: Viewport;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  viewport = createViewport();
});

afterEach(() => {
  destroyViewports();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

const mount = (options?: Parameters<typeof createZoomBar>[1]) => {
  const bar = createZoomBar(viewport, options);
  document.body.append(bar.element);
  return bar;
};
const buttons = (root: HTMLElement) => [...root.querySelectorAll('button')];

const spyUnsubscribe = (viewport: Viewport) => {
  const subscribe = viewport.onStringsChange.bind(viewport);
  const unsubscribe = vi.fn();
  vi.spyOn(viewport, 'onStringsChange').mockImplementation((listener) => {
    const off = subscribe(listener);
    return () => {
      unsubscribe();
      off();
    };
  });
  return unsubscribe;
};

describe('createZoomBar', () => {
  it('enables undo from the history, not from the action', () => {
    const bar = createZoomBar(viewport);
    const undo = bar.element.querySelector<HTMLButtonElement>('[aria-label="Undo"]');
    expect(undo?.disabled).toBe(true);
    expect(viewport.actions.isEnabled('edit.undo')).toBe(true);
    viewport.addShape();
    expect(undo?.disabled).toBe(false);
    undo?.click();
    expect(viewport.store.getAll()).toHaveLength(0);
    expect(bar.element.querySelector<HTMLButtonElement>('[aria-label="Redo"]')?.disabled).toBe(
      false,
    );
  });

  it('renders six buttons in order, the first three as zoom steps', () => {
    const bar = mount();
    expect(bar.element.getAttribute('role')).toBe('group');
    expect(bar.element.getAttribute('aria-label')).toBe('Zoom and history');
    expect(bar.element.classList.contains('fieldnotes-ui-island')).toBe(true);
    expect(buttons(bar.element).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Zoom out',
      'Reset zoom (100%)',
      'Zoom in',
      'Zoom to fit',
      'Undo',
      'Redo',
    ]);
    expect(
      buttons(bar.element).map((b) => b.classList.contains('fieldnotes-ui-zoom-step')),
    ).toEqual([true, true, true, false, false, false]);
  });

  it('shows the shortcut hint in the title', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const bar = mount();
    expect(buttons(bar.element).map((b) => b.title)).toEqual([
      'Zoom out (Ctrl+-)',
      'Reset zoom (Ctrl+0)',
      'Zoom in (Ctrl+=)',
      'Zoom to fit (Shift+1)',
      'Undo (Ctrl+Z)',
      'Redo (Ctrl+Y)',
    ]);
  });

  it('names the shortcut in aria-keyshortcuts', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const bar = mount();
    expect(buttons(bar.element).map((b) => b.getAttribute('aria-keyshortcuts'))).toEqual([
      'Control+-',
      'Control+0',
      'Control+=',
      'Shift+1',
      'Control+Z',
      'Control+Y',
    ]);
  });

  it('gives the percent button text and no icon', () => {
    const bar = mount();
    const [, percent, zoomIn] = buttons(bar.element);
    expect(percent?.querySelector('svg')).toBeNull();
    expect(zoomIn?.querySelector('svg')).not.toBeNull();
    expect(percent?.textContent).toBe('100%');
  });

  it('follows the zoom through the zoom in and reset actions', () => {
    const bar = mount();
    const [, percent, zoomIn] = buttons(bar.element);
    zoomIn?.click();
    expect(percent?.textContent).toBe('120%');
    expect(percent?.getAttribute('aria-label')).toBe('Reset zoom (120%)');
    percent?.click();
    expect(viewport.camera.zoom).toBe(1);
    expect(percent?.textContent).toBe('100%');
  });

  it('formats the percentage with a function entry', () => {
    const bar = mount({ strings: { zoomPercent: ({ percent }) => `${String(percent)} %` } });
    const [, percent] = buttons(bar.element);
    expect(percent?.textContent).toBe('100 %');
    expect(percent?.getAttribute('aria-label')).toBe('Reset zoom (100 %)');
  });

  it('zooms out and fits through the actions', () => {
    const bar = mount();
    const [zoomOut, , , fit] = buttons(bar.element);
    zoomOut?.click();
    expect(viewport.camera.zoom).toBeCloseTo(1 / 1.2);
    const run = vi.spyOn(viewport.actions, 'run');
    fit?.click();
    expect(run).toHaveBeenCalledWith('view.zoom-to-fit', { source: 'api' });
  });

  it('keeps ArrowLeft on the undo button from nudging the selection', () => {
    const id = viewport.addShape({ position: { x: 10, y: 20 } });
    const bar = mount();
    const undo = bar.element.querySelector<HTMLButtonElement>('[aria-label="Undo"]');
    undo?.focus();
    expect(document.activeElement).toBe(undo);
    undo?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
    );
    expect(viewport.store.getById(id)?.position.x).toBe(10);
  });

  it('labels the group from strings and update', () => {
    const bar = mount({ strings: { zoomBar: 'Zoom' } });
    expect(bar.element.getAttribute('aria-label')).toBe('Zoom');
    bar.update({ strings: { zoomBar: 'Vue' } });
    expect(bar.element.getAttribute('aria-label')).toBe('Vue');
    bar.update();
    expect(bar.element.getAttribute('aria-label')).toBe('Zoom and history');
  });

  it('leaves nothing open after a double destroy', () => {
    const tracker = trackSubscriptions(viewport);
    const bar = mount();
    bar.destroy();
    bar.destroy();
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
    expect(bar.element.isConnected).toBe(false);
  });

  it('ignores update after destroy', () => {
    const tracker = trackSubscriptions(viewport);
    const bar = mount();
    bar.destroy();
    bar.update({ strings: { zoomBar: 'Vue' } });
    expect(tracker.open()).toBe(0);
    expect(bar.element.getAttribute('aria-label')).toBe('Zoom and history');
  });

  it('survives the viewport being destroyed first', () => {
    const tracker = trackSubscriptions(viewport);
    const bar = mount();
    viewport.destroy();
    expect(() => bar.destroy()).not.toThrow();
    expect(tracker.open()).toBe(0);
    expect(bar.element.isConnected).toBe(false);
  });

  it('re-renders on a switch', () => {
    const bar = mount();
    buttons(bar.element)[2]?.focus();
    viewport.setStrings({
      tools: { hand: 'Hand' },
      actions: { 'view.zoom-in': 'Vergrößern', 'arrange.group': 'Gruppieren' },
    });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Vergrößern');
    expect(document.activeElement?.parentElement).toBe(bar.element);
  });

  it('stops listening when destroyed', () => {
    const unsubscribe = spyUnsubscribe(viewport);
    const bar = mount();
    bar.destroy();
    viewport.setStrings({ actions: { 'view.zoom-in': 'X' } });
    expect(buttons(bar.element)[2]?.getAttribute('aria-label')).toBe('Zoom in');
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
