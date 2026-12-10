import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewport } from '@fieldnotes/core';
import { createLayersPanel } from './layers-panel';
import type { LayersPanelOptions } from './layers-panel';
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

const mount = (options?: LayersPanelOptions) => {
  const panel = createLayersPanel(viewport, options);
  document.body.append(panel.element);
  return panel;
};
const names = () => viewport.layerManager.getLayers().map((layer) => layer.name);
const rows = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLLIElement>('li.fieldnotes-ui-layer-row'),
];
const rowNames = (root: HTMLElement) =>
  rows(root).map((row) => row.querySelector('.fieldnotes-ui-layer-name')?.textContent);
const button = (root: HTMLElement, label: string) => {
  const el = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!el) throw new Error(`no ${label} button`);
  return el;
};
const nameButton = (root: HTMLElement, name: string) => {
  const el = [...root.querySelectorAll<HTMLButtonElement>('.fieldnotes-ui-layer-name')].find(
    (candidate) => candidate.textContent === name,
  );
  if (!el) throw new Error(`no ${name} name`);
  return el;
};
const nameInput = (root: HTMLElement) => {
  const el = root.querySelector<HTMLInputElement>('input.fieldnotes-ui-layer-name-input');
  if (!el) throw new Error('no name input');
  return el;
};
const keydown = (target: Element, key: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
const click = (target: Element, detail = 1) =>
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
const undoSteps = () => {
  let n = 0;
  while (viewport.history.canUndo) {
    viewport.undo();
    n++;
  }
  return n;
};
const threeLayers = () => {
  viewport.layerManager.createLayer('B');
  viewport.layerManager.createLayer('C');
  viewport.history.clear();
};
// Rows sit 40 px apart, top row first, so clientY picks a row and its half.
const layout = (root: HTMLElement) => {
  rows(root).forEach((row, index) => {
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ y: index * 40, width: 200, height: 40 }),
    );
  });
};
const grip = (root: HTMLElement, name: string) => {
  const el = button(root, `Reorder ${name}`);
  el.setPointerCapture = vi.fn();
  return el;
};
const pointer = (target: Element, type: string, init: PointerEventInit = {}) =>
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, button: 0, ...init }),
  );

describe('createLayersPanel', () => {
  it('lists the layers top first and marks the active one', () => {
    threeLayers();
    const panel = mount();
    expect(panel.element.getAttribute('role')).toBe('region');
    expect(panel.element.getAttribute('aria-label')).toBe('Layers');
    expect(rowNames(panel.element)).toEqual(['C', 'B', 'Layer 1']);
    const current = rows(panel.element).filter(
      (row) => row.getAttribute('aria-current') === 'true',
    );
    expect(current.map((row) => row.dataset.layerId)).toEqual([
      viewport.layerManager.activeLayerId,
    ]);
    expect(rowNames(panel.element)[2]).toBe('Layer 1');
    expect(current[0]).toBe(rows(panel.element)[2]);
  });

  it('adds the lowest free layer number and makes it active', () => {
    const panel = mount();
    click(button(panel.element, 'Add layer'));
    click(button(panel.element, 'Add layer'));
    expect(names()).toEqual(['Layer 1', 'Layer 2', 'Layer 3']);
    expect(viewport.layerManager.activeLayer.name).toBe('Layer 3');
    click(button(panel.element, 'Delete Layer 2'));
    click(button(panel.element, 'Add layer'));
    expect(names()).toEqual(['Layer 1', 'Layer 3', 'Layer 2']);
    expect(rowNames(panel.element)).toEqual(['Layer 2', 'Layer 3', 'Layer 1']);
  });

  it('names a new layer from the board table unless the piece overrides it', () => {
    viewport = createViewport({ strings: { names: { layer: 'Capa {n}' } } });
    const panel = mount();
    click(button(panel.element, 'Add layer'));
    expect(names()).toEqual(['Capa 1', 'Capa 2']);
    panel.update({ strings: { layerNew: 'Map {n}' } });
    click(button(panel.element, 'Add layer'));
    expect(names()).toEqual(['Capa 1', 'Capa 2', 'Map 1']);
  });

  it('labels row buttons with a function entry', () => {
    viewport = createViewport({ strings: { names: { layer: 'Capa {n}' } } });
    const panel = mount({ strings: { layerHide: ({ name }) => `hide:${name}` } });
    expect(button(panel.element, 'hide:Capa 1')).toBeTruthy();
  });

  it('undoes an add in one step', () => {
    const panel = mount();
    click(button(panel.element, 'Add layer'));
    viewport.undo();
    expect(names()).toEqual(['Layer 1']);
    expect(rowNames(panel.element)).toEqual(['Layer 1']);
  });

  it('activates on a click and opens the name input on the second click of a double click', () => {
    viewport.layerManager.createLayer('B');
    const panel = mount();
    click(nameButton(panel.element, 'B'), 1);
    expect(viewport.layerManager.activeLayer.name).toBe('B');
    click(nameButton(panel.element, 'B'), 2);
    const input = nameInput(panel.element);
    expect(input.getAttribute('aria-label')).toBe('Layer name');
    expect(input.value).toBe('B');
    expect(document.activeElement).toBe(input);
  });

  it('renames with F2, typing and Enter', () => {
    const panel = mount();
    keydown(nameButton(panel.element, 'Layer 1'), 'F2');
    const input = nameInput(panel.element);
    input.value = '  Ink ';
    keydown(input, 'Enter');
    expect(names()).toEqual(['Ink']);
    expect(rowNames(panel.element)).toEqual(['Ink']);
    expect(document.activeElement).toBe(nameButton(panel.element, 'Ink'));
  });

  it('commits a rename on blur and keeps an empty name', () => {
    const panel = mount();
    keydown(nameButton(panel.element, 'Layer 1'), 'Enter');
    nameInput(panel.element).value = 'Ink';
    nameInput(panel.element).blur();
    expect(names()).toEqual(['Ink']);
    keydown(nameButton(panel.element, 'Ink'), 'Enter');
    nameInput(panel.element).value = '   ';
    keydown(nameInput(panel.element), 'Enter');
    expect(names()).toEqual(['Ink']);
    expect(rowNames(panel.element)).toEqual(['Ink']);
  });

  it('cancels a rename with Escape', () => {
    const panel = mount();
    keydown(nameButton(panel.element, 'Layer 1'), 'F2');
    const input = nameInput(panel.element);
    input.value = 'Ink';
    keydown(input, 'Escape');
    expect(names()).toEqual(['Layer 1']);
    expect(rowNames(panel.element)).toEqual(['Layer 1']);
    expect(viewport.history.canUndo).toBe(false);
  });

  it('keeps typed keys inside the name input', () => {
    const panel = mount();
    const tool = viewport.toolManager.activeTool?.name;
    keydown(nameButton(panel.element, 'Layer 1'), 'F2');
    const input = nameInput(panel.element);
    const heard = vi.fn((event: KeyboardEvent) => event.key);
    window.addEventListener('keydown', heard);
    keydown(input, 'p');
    expect(viewport.toolManager.activeTool?.name).toBe(tool);
    keydown(input, 'Enter');
    window.removeEventListener('keydown', heard);
    expect(heard.mock.results.map((result) => result.value)).toEqual(['p']);
  });

  it('defers a render until the rename ends', () => {
    const panel = mount();
    keydown(nameButton(panel.element, 'Layer 1'), 'F2');
    viewport.layerManager.createLayer('X');
    expect(nameInput(panel.element).isConnected).toBe(true);
    keydown(nameInput(panel.element), 'Escape');
    expect(rowNames(panel.element)).toEqual(['X', 'Layer 1']);
  });

  it('hides and locks a layer', () => {
    const { id } = viewport.layerManager.createLayer('Ink');
    const panel = mount();
    click(button(panel.element, 'Hide Ink'));
    expect(viewport.layerManager.getLayer(id)?.visible).toBe(false);
    expect(button(panel.element, 'Show Ink').querySelector('svg')).not.toBeNull();
    click(button(panel.element, 'Show Ink'));
    expect(viewport.layerManager.getLayer(id)?.visible).toBe(true);
    click(button(panel.element, 'Lock Ink'));
    expect(viewport.layerManager.getLayer(id)?.locked).toBe(true);
    click(button(panel.element, 'Unlock Ink'));
    expect(viewport.layerManager.getLayer(id)?.locked).toBe(false);
  });

  it('commits a dragged opacity as one undo step', () => {
    const panel = mount();
    const slider = panel.element.querySelector<HTMLInputElement>(
      'input[aria-label="Layer 1 opacity"]',
    );
    if (!slider) throw new Error('no slider');
    expect(slider.value).toBe('100');
    for (const value of ['80', '60', '40']) {
      slider.value = value;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(viewport.layerManager.activeLayer.opacity).toBe(1);
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    expect(viewport.layerManager.activeLayer.opacity).toBe(0.4);
    expect(undoSteps()).toBe(1);
  });

  it('disables delete on the last layer and the moves at the ends', () => {
    const panel = mount();
    expect(button(panel.element, 'Delete Layer 1').disabled).toBe(true);
    viewport.layerManager.createLayer('B');
    expect(button(panel.element, 'Delete Layer 1').disabled).toBe(false);
    expect(button(panel.element, 'Move B up').disabled).toBe(true);
    expect(button(panel.element, 'Move Layer 1 down').disabled).toBe(true);
    click(button(panel.element, 'Move B down'));
    expect(names()).toEqual(['B', 'Layer 1']);
    click(button(panel.element, 'Move B up'));
    expect(names()).toEqual(['Layer 1', 'B']);
  });

  it('reorders once by dragging the top row below the last', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { clientY: 20 });
    pointer(handle, 'pointermove', { clientY: 110 });
    expect(rows(panel.element).map((row) => row.dataset.drop)).toEqual([
      undefined,
      undefined,
      'after',
    ]);
    pointer(handle, 'pointermove', { clientY: 130 });
    pointer(handle, 'pointerup', { clientY: 130 });
    expect(names()).toEqual(['C', 'Layer 1', 'B']);
    expect(rows(panel.element).some((row) => row.dataset.drop)).toBe(false);
    expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
    expect(undoSteps()).toBe(1);
    expect(names()).toEqual(['Layer 1', 'B', 'C']);
  });

  it('drops above a row from its upper half', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'Layer 1');
    pointer(handle, 'pointerdown', { clientY: 100 });
    pointer(handle, 'pointermove', { clientY: 45 });
    expect(rows(panel.element)[1]?.dataset.drop).toBe('before');
    pointer(handle, 'pointerup', { clientY: 45 });
    expect(names()).toEqual(['B', 'Layer 1', 'C']);
  });

  it('changes nothing when a drag ends where it started', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'B');
    pointer(handle, 'pointerdown', { clientY: 60 });
    pointer(handle, 'pointermove', { clientY: 75 });
    pointer(handle, 'pointerup', { clientY: 75 });
    expect(names()).toEqual(['Layer 1', 'B', 'C']);
    expect(viewport.history.canUndo).toBe(false);
  });

  it.each([
    ['pointercancel', (handle: Element) => pointer(handle, 'pointercancel')],
    ['lostpointercapture', (handle: Element) => pointer(handle, 'lostpointercapture')],
    ['Escape', () => keydown(document.body, 'Escape')],
  ])('a drag ended by %s changes nothing', (_name, end) => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { clientY: 20 });
    pointer(handle, 'pointermove', { clientY: 130 });
    end(handle);
    expect(rows(panel.element).some((row) => row.dataset.drop)).toBe(false);
    pointer(handle, 'pointerup', { clientY: 130 });
    expect(names()).toEqual(['Layer 1', 'B', 'C']);
    expect(viewport.history.canUndo).toBe(false);
  });

  it('ignores a second pointer during a drag', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { clientY: 20 });
    pointer(handle, 'pointerdown', { pointerId: 2, isPrimary: false, clientY: 20 });
    pointer(handle, 'pointermove', { pointerId: 2, clientY: 130 });
    pointer(handle, 'pointerup', { pointerId: 2, clientY: 130 });
    expect(names()).toEqual(['Layer 1', 'B', 'C']);
    expect(handle.setPointerCapture).toHaveBeenCalledTimes(1);
    expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
    pointer(handle, 'pointermove', { clientY: 130 });
    pointer(handle, 'pointerup', { clientY: 130 });
    expect(names()).toEqual(['C', 'Layer 1', 'B']);
  });

  it('ignores a secondary button press on the grip', () => {
    threeLayers();
    const panel = mount();
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { button: 2 });
    expect(handle.setPointerCapture).not.toHaveBeenCalled();
  });

  it('defers a render until the drag ends', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { clientY: 20 });
    viewport.layerManager.createLayer('X');
    expect(rowNames(panel.element)).toEqual(['C', 'B', 'Layer 1']);
    pointer(handle, 'pointercancel');
    expect(rowNames(panel.element)).toEqual(['X', 'C', 'B', 'Layer 1']);
  });

  it('moves a layer with Alt+ArrowDown and keeps focus on its name', () => {
    threeLayers();
    const panel = mount();
    nameButton(panel.element, 'C').focus();
    keydown(nameButton(panel.element, 'C'), 'ArrowDown', { altKey: true });
    expect(names()).toEqual(['Layer 1', 'C', 'B']);
    expect(document.activeElement).toBe(nameButton(panel.element, 'C'));
    keydown(nameButton(panel.element, 'C'), 'ArrowUp', { altKey: true });
    expect(names()).toEqual(['Layer 1', 'B', 'C']);
    keydown(nameButton(panel.element, 'C'), 'ArrowUp', { altKey: true });
    keydown(nameButton(panel.element, 'C'), 'ArrowDown');
    expect(names()).toEqual(['Layer 1', 'B', 'C']);
  });

  it('hands focus to the board after a pointer click re-renders the list', () => {
    viewport.layerManager.createLayer('Ink');
    const panel = mount();
    const hide = button(panel.element, 'Hide Ink');
    hide.focus();
    click(hide, 1);
    expect(document.activeElement).toBe(viewport.domLayer.parentElement);
    const show = button(panel.element, 'Show Ink');
    show.focus();
    click(show, 0);
    expect(document.activeElement).toBe(button(panel.element, 'Hide Ink'));
  });

  it('keeps the Escape that cancels a drag from reaching the board', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { clientY: 20 });
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.body.dispatchEvent(escape);
    window.removeEventListener('keydown', heard);
    expect(heard).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(true);
  });

  it('hands focus to the board after a drag', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'C');
    handle.focus();
    pointer(handle, 'pointerdown', { clientY: 20 });
    pointer(handle, 'pointermove', { clientY: 130 });
    pointer(handle, 'pointerup', { clientY: 130 });
    expect(document.activeElement).toBe(viewport.domLayer.parentElement);
  });

  it('skips the move when a layer was added during the drag', () => {
    threeLayers();
    const panel = mount();
    layout(panel.element);
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { clientY: 20 });
    pointer(handle, 'pointermove', { clientY: 130 });
    viewport.layerManager.createLayer('X');
    viewport.history.clear();
    pointer(handle, 'pointerup', { clientY: 130 });
    expect(names()).toEqual(['Layer 1', 'B', 'C', 'X']);
    expect(viewport.history.canUndo).toBe(false);
    expect(rowNames(panel.element)).toEqual(['X', 'C', 'B', 'Layer 1']);
  });

  it('moves focus to the name when a keyboard move disables the focused button', () => {
    threeLayers();
    const panel = mount();
    const down = button(panel.element, 'Move B down');
    down.focus();
    click(down, 0);
    expect(names()).toEqual(['B', 'Layer 1', 'C']);
    expect(document.activeElement).toBe(nameButton(panel.element, 'B'));
  });

  it('moves focus to the nearest name when a keyboard delete removes the row', () => {
    threeLayers();
    const panel = mount();
    const remove = button(panel.element, 'Delete C');
    remove.focus();
    click(remove, 0);
    expect(names()).toEqual(['Layer 1', 'B']);
    expect(document.activeElement).toBe(nameButton(panel.element, 'B'));
  });

  it('drops the name input when its layer is removed elsewhere', () => {
    const { id } = viewport.layerManager.createLayer('B');
    const panel = mount();
    keydown(nameButton(panel.element, 'B'), 'F2');
    viewport.removeLayer(id);
    expect(panel.element.querySelector('input.fieldnotes-ui-layer-name-input')).toBeNull();
    expect(rowNames(panel.element)).toEqual(['Layer 1']);
    expect(document.activeElement).toBe(nameButton(panel.element, 'Layer 1'));
  });

  it('adds a row for a layer created elsewhere', () => {
    const panel = mount();
    viewport.layerManager.createLayer('X');
    expect(rowNames(panel.element)).toEqual(['X', 'Layer 1']);
  });

  it('takes string overrides and resets them on update', () => {
    const panel = mount({ strings: { layerAdd: 'Ajouter' } });
    expect(button(panel.element, 'Ajouter')).toBeTruthy();
    panel.update();
    expect(button(panel.element, 'Add layer')).toBeTruthy();
  });

  it('labels the layer list and relabels it from its strings', () => {
    const list = (root: HTMLElement) => root.querySelector('ul.fieldnotes-ui-layers-list');
    const panel = mount();
    expect(list(panel.element)?.getAttribute('aria-label')).toBe('Layer list');
    panel.update({ strings: { layerList: 'Calques' } });
    expect(list(panel.element)?.getAttribute('aria-label')).toBe('Calques');
  });

  it('removes every subscription and listener on destroy', () => {
    const tracker = trackSubscriptions(viewport);
    threeLayers();
    const panel = mount();
    const handle = grip(panel.element, 'C');
    pointer(handle, 'pointerdown', { clientY: 20 });
    expect(tracker.open()).toBeGreaterThan(0);
    panel.destroy();
    panel.destroy();
    expect(panel.element.isConnected).toBe(false);
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
    panel.update({ strings: { layerAdd: 'Ajouter' } });
  });

  it('cleans up when the viewport is destroyed first', () => {
    const tracker = trackSubscriptions(viewport);
    const panel = mount();
    viewport.destroy();
    expect(panel.element.isConnected).toBe(false);
    expect(tracker.open()).toBe(0);
    panel.destroy();
  });
});
