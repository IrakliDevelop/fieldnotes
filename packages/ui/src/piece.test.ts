import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPieceBase } from './piece';
import { createViewport, destroyViewports } from './test-utils/create-viewport';
import { trackSubscriptions } from './test-utils/track-subscriptions';

afterEach(() => {
  destroyViewports();
  vi.restoreAllMocks();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

const keydown = (target: Element, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

describe('createPieceBase', () => {
  it('adds the classes and follows the viewport theme', () => {
    const viewport = createViewport();
    const { element } = createPieceBase(viewport, 'a b');
    expect([...element.classList]).toEqual(['fieldnotes-ui', 'a', 'b']);
    expect(element.dataset.fieldnotesTheme).toBe('light');
    viewport.setTheme('dark');
    expect(element.dataset.fieldnotesTheme).toBe('dark');
    expect(element.style.colorScheme).toBe('dark');
  });

  it('injects one style element for two bases and none when injectStyles is false', () => {
    const viewport = createViewport();
    createPieceBase(viewport, 'a', { injectStyles: false });
    expect(document.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(0);
    createPieceBase(viewport, 'a');
    createPieceBase(viewport, 'b');
    expect(document.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
  });

  it('keeps Tab and arrow keys inside the piece without preventing their default', () => {
    const viewport = createViewport();
    const { element } = createPieceBase(viewport, 'a');
    const child = document.createElement('button');
    element.append(child);
    document.body.append(element);
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent) => reached.push(event.key);
    window.addEventListener('keydown', onKey);
    const events = ['Tab', 'ArrowLeft', 'a'].map((key) => keydown(child, key));
    window.removeEventListener('keydown', onKey);
    expect(reached).toEqual(['a']);
    expect(events.map((event) => event.defaultPrevented)).toEqual([false, false, false]);
  });

  it('runs tool shortcuts from a focused child but never nudges the selection', () => {
    const viewport = createViewport();
    const id = viewport.addShape({ position: { x: 10, y: 20 } });
    const { element } = createPieceBase(viewport, 'a');
    const child = document.createElement('button');
    element.append(child);
    document.body.append(element);
    child.focus();
    keydown(child, 'ArrowLeft');
    expect(viewport.store.getById(id)?.position.x).toBe(10);
    keydown(child, 'p');
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
  });

  it('runs each cleanup once and leaves nothing open after destroying twice', () => {
    const viewport = createViewport();
    const tracker = trackSubscriptions(viewport);
    const base = createPieceBase(viewport, 'a');
    document.body.append(base.element);
    const cleanup = vi.fn();
    base.onCleanup(cleanup);
    expect(tracker.open()).toBeGreaterThan(0);
    base.destroy();
    base.destroy();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(base.element.isConnected).toBe(false);
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
  });

  it('is destroyed with the viewport, and a later destroy is harmless', () => {
    const viewport = createViewport();
    const tracker = trackSubscriptions(viewport);
    const base = createPieceBase(viewport, 'a');
    document.body.append(base.element);
    const cleanup = vi.fn();
    base.onCleanup(cleanup);
    viewport.destroy();
    expect(base.element.isConnected).toBe(false);
    base.destroy();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
  });

  it('runs a cleanup added after destroy at once', () => {
    const base = createPieceBase(createViewport(), 'a');
    base.destroy();
    const cleanup = vi.fn();
    base.onCleanup(cleanup);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('ignores extra whitespace in the class names', () => {
    const { element } = createPieceBase(createViewport(), ' a  b ');
    expect([...element.classList]).toEqual(['fieldnotes-ui', 'a', 'b']);
  });

  it('merges string overrides over the defaults', () => {
    const base = createPieceBase(createViewport(), 'a', { strings: { toolbar: 'Werkzeuge' } });
    expect(base.strings.toolbar).toBe('Werkzeuge');
    base.setStrings({ zoomBar: 'Zoom' });
    expect(base.strings).toMatchObject({ toolbar: 'Tools', zoomBar: 'Zoom' });
  });
});
