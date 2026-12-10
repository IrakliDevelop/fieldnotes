import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SelectTool } from '@fieldnotes/core';
import type { ArrowTool, EraserTool, NoteTool, TextTool, Tool, Viewport } from '@fieldnotes/core';
import { createFormatPanel } from './format-panel';
import type { FormatPanelOptions } from './format-panel';
import { createViewport, destroyViewports } from './test-utils/create-viewport';

let viewport: Viewport;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  viewport = createViewport();
});

afterEach(() => {
  destroyViewports();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

const mount = (options?: FormatPanelOptions) => {
  const panel = createFormatPanel(viewport, options);
  document.body.append(panel.element);
  return panel;
};
const section = (root: HTMLElement, id: string) => {
  const el = root.querySelector<HTMLElement>(`[data-section="${id}"]`);
  if (!el) throw new Error(`no ${id} section`);
  return el;
};
const button = (root: HTMLElement, label: string) => {
  const el = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!el) throw new Error(`no ${label} button`);
  return el;
};
const shown = (root: HTMLElement) =>
  [...section(root, 'arrange').querySelectorAll<HTMLButtonElement>('button')]
    .filter((el) => !el.hidden)
    .map((el) => el.getAttribute('aria-label'));
const pressed = (root: HTMLElement) =>
  [...root.querySelectorAll('[aria-pressed="true"]')].map((el) => el.getAttribute('aria-label'));
const xOf = (id: string) => viewport.store.getById(id)?.position.x;
const ORDER = ['Bring to Front', 'Bring Forward', 'Send Backward', 'Send to Back'];
const ALIGN = ['Align left', 'Align center', 'Align right', 'Align top', 'Align middle'];
const FLIP = ['Flip horizontally', 'Flip vertically'];

describe('arrange section', () => {
  it('is hidden with nothing selected', () => {
    const panel = mount();
    expect(section(panel.element, 'arrange').hidden).toBe(true);
  });

  it('one shape shows ordering and lock but no align buttons', () => {
    viewport.addShape();
    const panel = mount();
    const arrange = section(panel.element, 'arrange');
    expect(arrange.hidden).toBe(false);
    expect(arrange.getAttribute('aria-label')).toBe('Arrange');
    expect(shown(panel.element)).toEqual([...ORDER, ...FLIP, 'Group', 'Ungroup', 'Lock']);
  });

  it('labels a button from the board table', () => {
    viewport.setStrings({ actions: { 'arrange.bring-forward': 'Nach vorn' } });
    viewport.addShape();
    const panel = mount();
    expect(button(panel.element, 'Nach vorn').getAttribute('aria-label')).toBe('Nach vorn');
  });

  it('the lock button reads Unlock one frame after a click', () => {
    viewport.addShape();
    const panel = mount();
    const lock = button(panel.element, 'Lock');
    lock.click();
    vi.advanceTimersToNextFrame();
    expect(lock.getAttribute('aria-label')).toBe('Unlock');
    expect(lock.title.startsWith('Unlock')).toBe(true);
    expect(lock.querySelector('.fieldnotes-ui-button-label')?.textContent).toBe('Unlock');
  });

  it('two shapes show the six align buttons and three show distribute', () => {
    viewport.addShape();
    const panel = mount();
    viewport.addShape();
    viewport.actions.run('select.all', { source: 'api' });
    vi.advanceTimersToNextFrame();
    expect(shown(panel.element)).toEqual([
      ...ORDER,
      ...ALIGN,
      'Align bottom',
      ...FLIP,
      'Group',
      'Ungroup',
      'Lock',
    ]);
    viewport.addShape();
    viewport.actions.run('select.all', { source: 'api' });
    vi.advanceTimersToNextFrame();
    expect(shown(panel.element)).toEqual([
      ...ORDER,
      ...ALIGN,
      'Align bottom',
      'Distribute horizontally',
      'Distribute vertically',
      ...FLIP,
      'Group',
      'Ungroup',
      'Lock',
    ]);
  });

  it('align left lines both shapes up in one undo step', () => {
    const a = viewport.addShape({ position: { x: 0, y: 0 } });
    const b = viewport.addShape({ position: { x: 300, y: 0 } });
    viewport.actions.run('select.all', { source: 'api' });
    const panel = mount();
    button(panel.element, 'Align left').click();
    expect(xOf(a)).toBe(0);
    expect(xOf(b)).toBe(0);
    viewport.undo();
    expect(xOf(b)).toBe(300);
  });

  it('one unlocked shape shows both flip buttons with their shortcuts', () => {
    viewport.addShape();
    const panel = mount();
    const horizontal = button(panel.element, 'Flip horizontally');
    const vertical = button(panel.element, 'Flip vertically');
    expect([horizontal.hidden, vertical.hidden]).toEqual([false, false]);
    expect(horizontal.title).toContain('Shift+H');
    expect(vertical.title).toContain('Shift+V');
  });

  it('a locked-only selection hides the flip buttons', () => {
    viewport.addShape();
    const panel = mount();
    button(panel.element, 'Lock').click();
    vi.advanceTimersToNextFrame();
    expect(button(panel.element, 'Flip horizontally').hidden).toBe(true);
    expect(button(panel.element, 'Flip vertically').hidden).toBe(true);
  });

  it('flip horizontally mirrors a selected image in one undo step', () => {
    const id = viewport.addImage('data:image/png;base64,', { x: 0, y: 0 });
    viewport.toolManager.getTool<SelectTool>('select')?.setSelection([id]);
    const panel = mount();
    const steps = viewport.history.undoCount;
    button(panel.element, 'Flip horizontally').click();
    expect(viewport.store.getById(id)).toMatchObject({ flipX: true });
    expect(viewport.history.undoCount).toBe(steps + 1);
  });

  it('arrange: false leaves it out', () => {
    viewport.addShape();
    const panel = mount({ arrange: false });
    expect(panel.element.querySelector('[data-section="arrange"]')).toBeNull();
  });
});

describe('tool option sections', () => {
  it('the eraser size slider and mode choices write the eraser options', () => {
    viewport.setTool('eraser');
    const panel = mount();
    const eraser = viewport.toolManager.getTool<EraserTool>('eraser');
    const size = section(panel.element, 'eraser').querySelector('input');
    if (!size || !eraser) throw new Error('no eraser size');
    expect(size.getAttribute('aria-label')).toBe('Size');
    expect([size.min, size.max, size.step]).toEqual(['5', '60', '5']);
    size.value = '30';
    size.dispatchEvent(new Event('change', { bubbles: true }));
    expect(eraser.getOptions().radius).toBe(30);
    button(panel.element, 'Whole stroke').click();
    expect(eraser.getOptions().mode).toBe('stroke');
    expect(pressed(panel.element)).toEqual(['Whole stroke']);
    eraser.setOptions({ mode: 'partial' });
    expect(pressed(panel.element)).toEqual(['Partial']);
  });

  it('arrow routing round-trips', () => {
    viewport.setTool('arrow');
    const panel = mount();
    const arrow = viewport.toolManager.getTool<ArrowTool>('arrow');
    expect(pressed(section(panel.element, 'arrow'))).toEqual(['Curved']);
    button(panel.element, 'Elbow').click();
    expect(arrow?.getOptions().routing).toBe('elbow');
    arrow?.setOptions({ routing: 'bezier' });
    expect(pressed(section(panel.element, 'arrow'))).toEqual(['Curved']);
  });

  it('text alignment round-trips', () => {
    viewport.setTool('text');
    const panel = mount();
    const text = viewport.toolManager.getTool<TextTool>('text');
    button(panel.element, 'Right').click();
    expect(text?.getOptions().textAlign).toBe('right');
    expect(pressed(section(panel.element, 'text'))).toEqual(['Right']);
    text?.setOptions({ textAlign: 'center' });
    expect(pressed(section(panel.element, 'text'))).toEqual(['Centre']);
  });

  it('note size round-trips, compared by width and height', () => {
    viewport.setTool('note');
    const panel = mount();
    const note = viewport.toolManager.getTool<NoteTool>('note');
    expect(pressed(section(panel.element, 'note'))).toEqual(['Medium']);
    button(panel.element, 'Large').click();
    expect(note?.getOptions().size).toEqual({ w: 300, h: 150 });
    note?.setOptions({ size: { w: 150, h: 75 } });
    expect(pressed(section(panel.element, 'note'))).toEqual(['Small']);
  });

  it('leaves the section when another tool becomes active', () => {
    viewport.setTool('eraser');
    const panel = mount();
    viewport.setTool('pencil');
    expect(panel.element.querySelector('[data-section="eraser"]')).toBeNull();
  });

  it('a host tool named text without options gets no text section', () => {
    const text: Tool = {
      name: 'text',
      onPointerDown: () => undefined,
      onPointerMove: () => undefined,
      onPointerUp: () => undefined,
    };
    viewport = createViewport({ tools: [new SelectTool(), text] });
    viewport.setTool('text');
    const panel = mount();
    expect(panel.element.querySelector('[data-section="text"]')).toBeNull();
  });
});

describe('image alt section', () => {
  const select = (...ids: string[]) =>
    viewport.toolManager.getTool<SelectTool>('select')?.setSelection(ids);
  const addImage = () => viewport.addImage('data:image/png;base64,', { x: 0, y: 0 });
  const altField = (root: HTMLElement) =>
    root.querySelector<HTMLTextAreaElement>('[role="group"][aria-label="Alt text"] textarea');
  const commit = (field: HTMLTextAreaElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const altOf = (id: string) => {
    const element = viewport.store.getById(id);
    return element?.type === 'image' ? element.alt : 'not an image';
  };

  it('shows the alt of one selected image, capped at 2000 characters', () => {
    const id = addImage();
    viewport.store.update(id, { alt: 'A barn' });
    select(id);
    const field = altField(mount().element);
    expect(field?.value).toBe('A barn');
    expect(field?.maxLength).toBe(2000);
  });

  it('commits the trimmed value in one undo step and clears with an empty string', () => {
    const id = addImage();
    select(id);
    const field = altField(mount().element);
    if (!field) throw new Error('no alt field');
    const steps = viewport.history.undoCount;
    commit(field, '  A red barn ');
    expect(altOf(id)).toBe('A red barn');
    expect(viewport.history.undoCount).toBe(steps + 1);
    viewport.undo();
    expect(altOf(id)).toBeUndefined();
    viewport.redo();
    commit(field, '');
    expect(altOf(id)).toBe('');
  });

  it('adds no history step when the value is unchanged', () => {
    const id = addImage();
    viewport.store.update(id, { alt: 'A barn' });
    select(id);
    const field = altField(mount().element);
    if (!field) throw new Error('no alt field');
    const steps = viewport.history.undoCount;
    commit(field, ' A barn ');
    expect(viewport.history.undoCount).toBe(steps);
  });

  it('shows no field for a locked image, two images or a rectangle', () => {
    const locked = addImage();
    viewport.store.update(locked, { locked: true });
    select(locked);
    const panel = mount();
    expect(altField(panel.element)).toBeNull();
    select(addImage(), addImage());
    expect(altField(panel.element)).toBeNull();
    select(viewport.addShape());
    expect(altField(panel.element)).toBeNull();
  });

  // A press outside the field; the board's own gesture is stood in for by a transaction below.
  const pressOutside = () =>
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

  it('commits typed text as its own undo step on a press outside, before the gesture it starts', () => {
    const id = addImage();
    select(id);
    const field = altField(mount().element);
    if (!field) throw new Error('no alt field');
    const steps = viewport.history.undoCount;
    field.focus();
    field.value = ' A red barn ';
    pressOutside();
    viewport.transaction(() => {
      select();
      viewport.store.update(id, { position: { x: 40, y: 0 } });
    });
    expect(altOf(id)).toBe('A red barn');
    expect(viewport.history.undoCount).toBe(steps + 2);
    viewport.undo();
    expect(viewport.store.getById(id)?.position.x).toBe(0);
    expect(altOf(id)).toBe('A red barn');
  });

  it('writes nothing when the viewport is destroyed with typed text', () => {
    const id = addImage();
    select(id);
    const field = altField(mount().element);
    if (!field) throw new Error('no alt field');
    field.focus();
    field.value = 'A red barn';
    const updates = vi.fn();
    viewport.store.on('update', updates);
    viewport.destroy();
    expect(updates).not.toHaveBeenCalled();
    expect(altOf(id)).toBeUndefined();
  });

  it('stores nothing when the image was locked before the change or a press outside', () => {
    const id = addImage();
    select(id);
    const field = altField(mount().element);
    if (!field) throw new Error('no alt field');
    field.focus();
    field.value = 'A red barn';
    viewport.store.update(id, { locked: true });
    field.dispatchEvent(new Event('change', { bubbles: true }));
    pressOutside();
    expect(altOf(id)).toBeUndefined();
  });

  it('follows undo and outside updates, and stops after the section goes', () => {
    const id = addImage();
    select(id);
    const field = altField(mount().element);
    if (!field) throw new Error('no alt field');
    commit(field, 'First');
    commit(field, 'Second');
    viewport.undo();
    expect(field.value).toBe('First');
    viewport.store.update(id, { alt: 'Remote' });
    expect(field.value).toBe('Remote');
    select();
    viewport.store.update(id, { alt: 'Later' });
    expect(field.value).toBe('Remote');
  });
});
