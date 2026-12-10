import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SelectTool, createArrow, createNote, createStroke, createText } from '@fieldnotes/core';
import type { CanvasElement, ElementStyle, PencilTool, Tool, Viewport } from '@fieldnotes/core';
import { createFormatPanel } from './format-panel';
import type { FormatPanelOptions } from './format-panel';
import type { FormatSection } from './format-sections';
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

const mount = (options?: FormatPanelOptions) => {
  const panel = createFormatPanel(viewport, options);
  document.body.append(panel.element);
  return panel;
};
const keysOf = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('[data-style-key]')].map((el) => el.dataset.styleKey);
const field = (root: HTMLElement, key: string) => {
  const el = root.querySelector<HTMLElement>(`[data-style-key="${key}"]`);
  if (!el) throw new Error(`no ${key} field`);
  return el;
};
const input = (root: HTMLElement, key: string) => {
  const el = field(root, key).querySelector('input');
  if (!el) throw new Error(`no ${key} input`);
  return el;
};
const button = (root: HTMLElement, label: string) => {
  const el = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!el) throw new Error(`no ${label} button`);
  return el;
};
const pressed = (root: HTMLElement) =>
  [...root.querySelectorAll('[aria-pressed="true"]')].map((el) => el.getAttribute('aria-label'));
const addSelected = (...elements: CanvasElement[]) => {
  const layerId = viewport.layerManager.activeLayerId;
  for (const element of elements) viewport.store.add({ ...element, layerId });
  viewport.actions.run('select.all', { source: 'api' });
};
const undoSteps = () => {
  let n = 0;
  while (viewport.history.canUndo) {
    viewport.undo();
    n++;
  }
  return n;
};
const commit = (el: HTMLInputElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
};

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

describe('createFormatPanel', () => {
  it('a slider drag on a selection is one undo step', () => {
    const id = viewport.addShape();
    viewport.actions.run('select.all', { source: 'api' });
    const panel = createFormatPanel(viewport);
    const width = panel.element.querySelector<HTMLInputElement>(
      '[data-style-key="strokeWidth"] input',
    );
    if (!width) throw new Error('no width slider');
    for (const value of ['3', '7', '12']) {
      width.value = value;
      width.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const shape = () => viewport.store.getById(id);
    expect(shape()).not.toMatchObject({ strokeWidth: 12 });
    width.dispatchEvent(new Event('change', { bubbles: true }));
    expect(shape()).toMatchObject({ strokeWidth: 12 });
    viewport.undo();
    expect(shape()).not.toMatchObject({ strokeWidth: 12 });
    viewport.redo();
    expect(undoSteps()).toBe(2);
  });

  it('is a labelled region whose root is both a panel and an island', () => {
    const panel = mount();
    expect(panel.element.getAttribute('role')).toBe('region');
    expect(panel.element.getAttribute('aria-label')).toBe('Format');
    expect(panel.element.classList.contains('fieldnotes-ui-format-panel')).toBe(true);
    expect(panel.element.classList.contains('fieldnotes-ui-panel')).toBe(true);
    expect(panel.element.classList.contains('fieldnotes-ui-island')).toBe(true);
  });

  it('shows Solid for a default arrow without a strokeStyle', () => {
    addSelected(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }));
    const panel = mount();
    expect(keysOf(panel.element)).toEqual(['color', 'strokeWidth', 'strokeStyle']);
    expect(pressed(field(panel.element, 'strokeStyle'))).toEqual(['Solid']);
  });

  it('marks different stroke colours mixed and applies a swatch to both', () => {
    const a = viewport.addShape({ strokeColor: '#1971c2' });
    const b = viewport.addShape({ strokeColor: '#2f9e44' });
    viewport.actions.run('select.all', { source: 'api' });
    const panel = mount();
    const stroke = field(panel.element, 'color');
    expect(stroke.hasAttribute('data-mixed')).toBe(true);
    expect(pressed(stroke)).toEqual([]);
    button(stroke, '#e03131').click();
    expect(viewport.store.getById(a)).toMatchObject({ strokeColor: '#e03131' });
    expect(viewport.store.getById(b)).toMatchObject({ strokeColor: '#e03131' });
    expect(stroke.hasAttribute('data-mixed')).toBe(false);
    expect(pressed(stroke)).toEqual(['#e03131']);
  });

  it('a click on the pressed swatch adds no undo step', () => {
    viewport.addShape({ strokeColor: '#e03131' });
    const panel = mount();
    button(field(panel.element, 'color'), '#e03131').click();
    expect(undoSteps()).toBe(1);
  });

  it('shows every key a stroke and a note support together', () => {
    addSelected(
      createStroke({ points: [{ x: 0, y: 0, pressure: 0.5 }] }),
      createNote({ position: { x: 0, y: 0 } }),
    );
    const panel = mount();
    expect(keysOf(panel.element)).toEqual([
      'color',
      'fillColor',
      'strokeWidth',
      'opacity',
      'fontSize',
    ]);
  });

  it('shows the pencil style with no selection and applies it without history', () => {
    viewport.setTool('pencil');
    const panel = mount();
    expect(keysOf(panel.element)).toEqual(['color', 'strokeWidth', 'opacity']);
    const canUndo = viewport.history.canUndo;
    const width = input(panel.element, 'strokeWidth');
    width.value = '9';
    width.dispatchEvent(new Event('input', { bubbles: true }));
    expect(viewport.toolManager.getTool<PencilTool>('pencil')?.getOptions().width).not.toBe(9);
    width.dispatchEvent(new Event('change', { bubbles: true }));
    expect(viewport.toolManager.getTool<PencilTool>('pencil')?.getOptions().width).toBe(9);
    expect(viewport.history.canUndo).toBe(canUndo);
  });

  it('commits opacity as a fraction and shows it as a percentage', () => {
    viewport.setTool('pencil');
    const panel = mount();
    const opacity = input(panel.element, 'opacity');
    expect(opacity.value).toBe('100');
    commit(opacity, '40');
    expect(viewport.toolManager.getTool<PencilTool>('pencil')?.getOptions().opacity).toBe(0.4);
  });

  it('follows tool options set from outside without replacing the field', () => {
    viewport.setTool('pencil');
    const panel = mount();
    const stroke = field(panel.element, 'color');
    viewport.toolManager.getTool<PencilTool>('pencil')?.setOptions({ color: '#2f9e44' });
    expect(field(panel.element, 'color')).toBe(stroke);
    expect(pressed(stroke)).toEqual(['#2f9e44']);
  });

  it('gives an unknown tool with a style a Stroke field', () => {
    const setStyle = vi.fn<(patch: Partial<ElementStyle>) => void>();
    const tool: Tool = {
      name: 'stamp',
      onPointerDown: () => undefined,
      onPointerMove: () => undefined,
      onPointerUp: () => undefined,
      getStyle: () => ({ color: '#000000' }),
      setStyle,
    };
    viewport.toolManager.register(tool);
    viewport.setTool('stamp');
    const panel = mount();
    expect(keysOf(panel.element)).toEqual(['color']);
    button(field(panel.element, 'color'), '#e03131').click();
    expect(setStyle).toHaveBeenCalledWith({ color: '#e03131' });
  });

  it('has one Stroke group, the picker itself, and no nested groups', () => {
    viewport.addShape();
    const panel = mount();
    const strokes = [...panel.element.querySelectorAll('[role="group"]')].filter(
      (el) => el.getAttribute('aria-label') === 'Stroke',
    );
    expect(strokes).toHaveLength(1);
    expect(strokes[0]?.getAttribute('data-style-key')).toBe('color');
    for (const group of panel.element.querySelectorAll('[role="group"]')) {
      expect(group.parentElement?.closest('[role="group"]')).toBeNull();
    }
  });

  it('is empty for the hand tool and says so', () => {
    viewport.setTool('hand');
    const onContentChange = vi.fn();
    const panel = mount({ onContentChange });
    expect(panel.element.hasAttribute('data-empty')).toBe(true);
    expect(keysOf(panel.element)).toEqual([]);
    expect(onContentChange).toHaveBeenLastCalledWith(false);
    viewport.setTool('pencil');
    expect(panel.element.hasAttribute('data-empty')).toBe(false);
    expect(onContentChange).toHaveBeenLastCalledWith(true);
  });

  it('a callback added by update hears the current state without a rebuild', () => {
    viewport.setTool('pencil');
    const panel = mount();
    const onContentChange = vi.fn();
    panel.update({ onContentChange });
    expect(onContentChange).toHaveBeenCalledTimes(1);
    expect(onContentChange).toHaveBeenCalledWith(true);
  });

  it('keys narrows the fields', () => {
    viewport.addShape();
    const panel = mount({ keys: ['color'] });
    expect(keysOf(panel.element)).toEqual(['color']);
    panel.update({ keys: ['strokeWidth', 'color'] });
    expect(keysOf(panel.element)).toEqual(['color', 'strokeWidth']);
  });

  it('uses the given swatches and the fill default with None', () => {
    viewport.addShape();
    const panel = mount({ swatches: { color: ['#123456'] } });
    const stroke = field(panel.element, 'color');
    expect([...stroke.querySelectorAll('.fieldnotes-ui-swatch[aria-label]')].length).toBe(1);
    button(field(panel.element, 'fillColor'), 'None');
    button(field(panel.element, 'fillColor'), '#ffc9c9');
  });

  it('a key on the font size field stays there; on a button it runs the shortcut', () => {
    addSelected(createText({ position: { x: 0, y: 0 } }));
    const panel = mount();
    const size = input(panel.element, 'fontSize');
    size.focus();
    size.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    commit(size, '500');
    expect(viewport.store.getAll()[0]).toMatchObject({ fontSize: 200 });

    viewport.store.clear();
    addSelected(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }));
    const dashed = button(panel.element, 'Dashed');
    dashed.focus();
    dashed.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }),
    );
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
  });

  it('a store update keeps the font size being typed, and change still commits it', () => {
    addSelected(createText({ position: { x: 0, y: 0 } }));
    const otherId = viewport.addShape();
    viewport.actions.run('select.all', { source: 'api' });
    const panel = mount();
    const size = input(panel.element, 'fontSize');
    size.focus();
    size.value = '3';
    viewport.store.update(otherId, { strokeWidth: 5 }, { origin: 'remote' });
    vi.advanceTimersToNextFrame();
    expect(size.value).toBe('3');
    commit(size, '36');
    expect(viewport.store.getAll().find((el) => el.type === 'text')).toMatchObject({
      fontSize: 36,
    });
  });

  it('applies a stroke style choice', () => {
    addSelected(createArrow({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }));
    const panel = mount();
    button(panel.element, 'Dotted').click();
    expect(viewport.store.getAll()[0]).toMatchObject({ strokeStyle: 'dotted' });
    expect(pressed(field(panel.element, 'strokeStyle'))).toEqual(['Dotted']);
  });

  it('syncs store updates at most once per frame', () => {
    const id = viewport.addShape();
    const panel = mount();
    const width = input(panel.element, 'strokeWidth');
    const details = vi.spyOn(viewport, 'getSelectionStyleDetails');
    for (let i = 1; i <= 200; i++) {
      viewport.store.update(id, { strokeWidth: (i % 24) + 1 }, { origin: 'remote' });
    }
    expect(details).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(details).toHaveBeenCalledTimes(1);
    expect(width.value).toBe('9');
    expect(input(panel.element, 'strokeWidth')).toBe(width);
  });

  it('a new selection with the same keys keeps the field nodes and focus', () => {
    viewport.addShape({ strokeWidth: 2 });
    const panel = mount();
    const width = input(panel.element, 'strokeWidth');
    width.focus();
    viewport.addShape({ strokeWidth: 6 });
    expect(input(panel.element, 'strokeWidth')).toBe(width);
    expect(document.activeElement).toBe(width);
    expect(width.value).toBe('6');
  });

  it('undo moves the pressed swatch back', () => {
    viewport.addShape({ strokeColor: '#1971c2' });
    const panel = mount();
    const stroke = field(panel.element, 'color');
    button(stroke, '#e03131').click();
    expect(pressed(stroke)).toEqual(['#e03131']);
    viewport.undo();
    expect(pressed(stroke)).toEqual(['#1971c2']);
  });

  it('takes string overrides and update', () => {
    viewport.addShape();
    const panel = mount({ strings: { formatPanel: 'Style', styleColor: 'Line colour' } });
    expect(panel.element.getAttribute('aria-label')).toBe('Style');
    expect(field(panel.element, 'color').getAttribute('aria-label')).toBe('Line colour');
    panel.update();
    expect(panel.element.getAttribute('aria-label')).toBe('Format');
    expect(field(panel.element, 'color').getAttribute('aria-label')).toBe('Stroke');
  });

  it('leaves nothing open and runs no frame after a double destroy', () => {
    const tracker = trackSubscriptions(viewport);
    const id = viewport.addShape();
    const panel = mount();
    const details = vi.spyOn(viewport, 'getSelectionStyleDetails');
    viewport.store.update(id, { strokeWidth: 5 }, { origin: 'remote' });
    panel.destroy();
    panel.destroy();
    vi.advanceTimersToNextFrame();
    expect(details).not.toHaveBeenCalled();
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
    expect(panel.element.isConnected).toBe(false);
  });

  it('survives the viewport being destroyed first', () => {
    const tracker = trackSubscriptions(viewport);
    viewport.setTool('pencil');
    const panel = mount();
    viewport.destroy();
    expect(() => panel.destroy()).not.toThrow();
    expect(tracker.open()).toBe(0);
    expect(panel.element.isConnected).toBe(false);
  });

  it('re-renders on a switch', () => {
    viewport.addShape();
    viewport.addShape();
    viewport.actions.run('select.all', { source: 'api' });
    const panel = mount();
    button(panel.element, 'Group');
    viewport.setStrings({
      tools: { hand: 'Hand' },
      actions: { 'view.zoom-in': 'Vergrößern', 'arrange.group': 'Gruppieren' },
    });
    expect(button(panel.element, 'Gruppieren').title).toMatch(/^Gruppieren/);
  });

  it('stops listening when destroyed', () => {
    viewport.addShape();
    viewport.addShape();
    viewport.actions.run('select.all', { source: 'api' });
    const unsubscribe = spyUnsubscribe(viewport);
    const panel = mount();
    panel.destroy();
    viewport.setStrings({ actions: { 'arrange.group': 'X' } });
    expect(button(panel.element, 'Group')).toBeTruthy();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

class MeasureLike implements Tool {
  readonly name = 'measure-like';
  onPointerDown(): void {
    return undefined;
  }
  onPointerMove(): void {
    return undefined;
  }
  onPointerUp(): void {
    return undefined;
  }
}

const hostSection = (id: string, log: string[] = []): FormatSection => ({
  id,
  when: () => true,
  render: () => {
    const element = document.createElement('div');
    element.textContent = id;
    log.push(`render ${id}`);
    return { element, destroy: () => log.push(`destroy ${id}`) };
  },
});
const sectionIds = (root: HTMLElement) =>
  [...root.children].map((el) =>
    el instanceof HTMLElement ? (el.dataset.styleKey ?? el.dataset.section) : undefined,
  );

describe('format panel sections', () => {
  it('renders a host section for a tool the package does not know and cleans it up', () => {
    const destroyed: string[] = [];
    const viewport = createViewport({ tools: [new SelectTool(), new MeasureLike()] });
    const panel = createFormatPanel(viewport, {
      sections: [
        {
          id: 'grid',
          when: (ctx) => ctx.toolName === 'measure-like' && ctx.selectedIds.length === 0,
          render: () => {
            const element = document.createElement('div');
            element.textContent = 'Grid';
            return { element, destroy: () => destroyed.push('grid') };
          },
        },
      ],
    });
    expect(panel.element.querySelector('[data-section="grid"]')).toBeNull();
    viewport.setTool('measure-like');
    expect(panel.element.querySelector('[data-section="grid"]')?.textContent).toBe('Grid');
    viewport.setTool('select');
    expect(destroyed).toEqual(['grid']);
    expect(panel.element.querySelector('[data-section="grid"]')).toBeNull();
  });

  it('orders style fields, package sections, host sections, then arrange', () => {
    viewport.setTool('arrow');
    const panel = mount({ sections: [hostSection('grid')] });
    expect(sectionIds(panel.element)).toEqual([
      'color',
      'strokeWidth',
      'strokeStyle',
      'arrow',
      'grid',
      'arrange',
    ]);
  });

  it('gives the section its context and drops it on update', () => {
    const seen: string[] = [];
    viewport.setTool('pencil');
    const panel = mount({
      sections: [
        {
          id: 'probe',
          when: (ctx) => ctx.tool === viewport.toolManager.activeTool,
          render: (ctx) => {
            seen.push(`${ctx.toolName}:${ctx.selectedIds.length}`);
            return document.createElement('div');
          },
        },
      ],
    });
    expect(seen).toEqual(['pencil:0']);
    panel.update({ sections: [] });
    expect(panel.element.querySelector('[data-section="probe"]')).toBeNull();
  });

  it('a section returning a bare element shows it, and a throwing when is skipped', () => {
    viewport.setTool('hand');
    const onContentChange = vi.fn();
    const bare: FormatSection = {
      id: 'bare',
      when: () => true,
      render: () => document.createElement('p'),
    };
    const broken: FormatSection = {
      id: 'broken',
      when: () => {
        throw new Error('broken');
      },
      render: () => document.createElement('div'),
    };
    const panel = mount({ sections: [broken, bare], onContentChange });
    expect(sectionIds(panel.element)).toEqual(['bare', 'arrange']);
    expect(panel.element.hasAttribute('data-empty')).toBe(false);
    expect(onContentChange).toHaveBeenLastCalledWith(true);
  });

  it('a section whose render throws is skipped and the others render', () => {
    viewport.setTool('hand');
    const broken: FormatSection = {
      id: 'broken',
      when: () => true,
      render: () => {
        throw new Error('broken');
      },
    };
    const panel = mount({ sections: [broken, hostSection('grid')] });
    expect(sectionIds(panel.element)).toEqual(['grid', 'arrange']);
  });

  it('runs the previous render destroy before each render', () => {
    const log: string[] = [];
    viewport.setTool('pencil');
    const panel = mount({ sections: [hostSection('grid', log)] });
    viewport.setTool('hand');
    panel.update({ sections: [hostSection('grid', log)] });
    expect(log).toEqual([
      'render grid',
      'destroy grid',
      'render grid',
      'destroy grid',
      'render grid',
    ]);
    expect(panel.element.querySelectorAll('[data-section="grid"]')).toHaveLength(1);
  });

  it('destroy runs each live section destroy once and leaves nothing open', () => {
    const tracker = trackSubscriptions(viewport);
    const log: string[] = [];
    viewport.setTool('eraser');
    const panel = mount({ sections: [hostSection('a', log), hostSection('b', log)] });
    log.length = 0;
    panel.destroy();
    panel.destroy();
    expect(log).toEqual(['destroy a', 'destroy b']);
    expect(tracker.open()).toBe(0);
  });
});
