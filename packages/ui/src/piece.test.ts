import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPieceBase } from './piece';
import { createFormatPanel } from './format-panel';
import { createToolbar } from './toolbar';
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

  it('sets the focus ring variable from the board theme token', () => {
    const viewport = createViewport({ theme: 'light' });
    const { element } = createPieceBase(viewport, 'a');
    const ring = () => element.style.getPropertyValue('--fieldnotes-ui-board-focus-ring');
    expect(ring()).toBe('#3730a3');
    viewport.setTheme('dark');
    expect(ring()).toBe('#a5b4fc');
    viewport.setTheme({ base: 'dark', tokens: { focusRing: '#ff0000' } });
    expect(ring()).toBe('#ff0000');
  });

  it('hands a custom focus ring to the colour picker nested in the format panel', () => {
    const viewport = createViewport({ theme: { base: 'light', tokens: { focusRing: '#ff0000' } } });
    viewport.addShape();
    viewport.actions.run('select.all', { source: 'api' });
    const panel = createFormatPanel(viewport);
    document.body.append(panel.element);
    const hex = panel.element.querySelector('.fieldnotes-ui-color-picker .fieldnotes-ui-hex');
    if (!hex) throw new Error('no hex field');
    expect(getComputedStyle(hex).getPropertyValue('--fieldnotes-ui-board-focus-ring')).toBe(
      '#ff0000',
    );
  });

  it('mirrors the board motion on its root until destroyed', () => {
    const viewport = createViewport({ motion: 'full' });
    const base = createPieceBase(viewport, 'a');
    const { element } = base;
    expect(element.dataset.fieldnotesMotion).toBe('full');
    viewport.setMotion('reduced');
    expect(element.dataset.fieldnotesMotion).toBe('reduced');
    base.destroy();
    viewport.setMotion('full');
    expect(element.dataset.fieldnotesMotion).toBe('reduced');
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

  it('builds in the given document and leaves the top document alone', () => {
    document.head.querySelector('style[data-fieldnotes-ui]')?.remove();
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const other = frame.contentDocument;
    if (!other) throw new Error('no frame document');
    const bar = createToolbar(createViewport(), { document: other });
    expect(bar.element.ownerDocument).toBe(other);
    expect(bar.element.querySelector('button')?.ownerDocument).toBe(other);
    expect(other.head.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
    expect(document.head.querySelector('style[data-fieldnotes-ui]')).toBeNull();
  });

  it('hands focus to the board after a pointer click and keeps it after a keyboard click', () => {
    const viewport = createViewport();
    const bar = createToolbar(viewport);
    document.body.append(bar.element);
    const hand = bar.element.querySelector<HTMLButtonElement>('[aria-label="Hand tool"]');
    hand?.focus();
    hand?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(document.activeElement).toBe(viewport.domLayer.parentElement);
    hand?.focus();
    hand?.click(); // detail 0, what Enter and Space produce
    expect(document.activeElement).toBe(hand);
  });

  it('hands focus to the board after a pointer change of a slider, not after a keyboard change', () => {
    const viewport = createViewport();
    const base = createPieceBase(viewport, 'fieldnotes-ui-test');
    document.body.append(base.element);
    const slider = document.createElement('input');
    slider.type = 'range';
    const text = document.createElement('input');
    base.element.append(slider, text);
    slider.focus();
    slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(document.activeElement).toBe(viewport.domLayer.parentElement);
    slider.focus();
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(document.activeElement).toBe(slider);
    text.focus();
    text.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    text.dispatchEvent(new Event('change', { bubbles: true }));
    expect(document.activeElement).toBe(text);
  });

  it('hands focus to the board after a pointer change that started on the label text', () => {
    const viewport = createViewport();
    const base = createPieceBase(viewport, 'fieldnotes-ui-test');
    document.body.append(base.element);
    const label = document.createElement('label');
    const caption = document.createElement('span');
    caption.textContent = 'Snap';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    label.append(checkbox, caption);
    base.element.append(label);
    checkbox.focus();
    caption.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    expect(document.activeElement).toBe(viewport.domLayer.parentElement);
  });

  it('keeps focus on a slider whose change follows a pointerdown on another control', () => {
    const viewport = createViewport();
    const base = createPieceBase(viewport, 'fieldnotes-ui-test');
    document.body.append(base.element);
    const other = document.createElement('button');
    const slider = document.createElement('input');
    slider.type = 'range';
    base.element.append(other, slider);
    slider.focus();
    other.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(document.activeElement).toBe(slider);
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
