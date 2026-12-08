// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Viewport } from './viewport';
import { createDefaultTools } from '../tools/default-tools';
import { PencilTool } from '../tools/pencil-tool';
import { ImageTool } from '../tools/image-tool';
import { LaserTool } from '../tools/laser-tool';
import { PingTool } from '../tools/ping-tool';
import type { SelectTool } from '../tools/select-tool';
import { createArrow, createShape } from '../elements/element-factory';

let container: HTMLDivElement;
let viewport: Viewport;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  viewport = new Viewport(container, {
    tools: [...createDefaultTools(), new ImageTool(), new LaserTool(), new PingTool()],
  });
});

afterEach(() => {
  viewport.destroy();
  container.remove();
  vi.useRealTimers();
});

describe('tool actions', () => {
  it('report the active tool as checked', () => {
    viewport.setTool('pencil');
    expect(viewport.actions.isChecked('tool.pencil')).toBe(true);
    expect(viewport.actions.isChecked('tool.select')).toBe(false);
  });

  it('take the label from the tool', () => {
    viewport.toolManager.register(new PencilTool({ name: 'highlighter', label: 'Highlighter' }));
    expect(viewport.actions.get('tool.highlighter')?.label).toBe('Highlighter');
  });

  it.each([
    ['select', 'Select tool'],
    ['hand', 'Hand tool'],
    ['pencil', 'Pencil tool'],
    ['eraser', 'Eraser tool'],
    ['arrow', 'Arrow tool'],
    ['note', 'Note tool'],
    ['text', 'Text tool'],
    ['shape', 'Shape tool'],
    ['frame', 'Frame tool'],
    ['image', 'Image tool'],
    ['laser', 'Laser tool'],
    ['ping', 'Ping tool'],
  ])('built-in %s has label %s and its name as icon', (name, label) => {
    const tool = viewport.toolManager.getTool(name);
    expect([tool?.label, tool?.icon]).toEqual([label, name]);
    const action = viewport.actions.get(`tool.${name}`);
    expect([action?.label, action?.icon]).toEqual([label, name]);
  });
});

function select(ids: string[]): void {
  viewport.toolManager.getTool<SelectTool>('select')?.setSelection(ids);
}

function addShapes(xs: number[]): string[] {
  return xs.map((x) => {
    const shape = createShape({
      position: { x, y: x },
      size: { w: 20, h: 20 },
      layerId: viewport.layerManager.activeLayerId,
    });
    viewport.store.add(shape);
    return shape.id;
  });
}

describe('selection style support', () => {
  it('lists strokeStyle for a default arrow, which the details omit', () => {
    const arrow = createArrow({
      from: { x: 0, y: 0 },
      to: { x: 50, y: 50 },
      layerId: viewport.layerManager.activeLayerId,
    });
    viewport.store.add(arrow);
    select([arrow.id]);
    expect(viewport.getSelectionStyleSupport()).toEqual(['color', 'strokeWidth', 'strokeStyle']);
    expect(viewport.getSelectionStyleDetails()?.applicable).toEqual(['color', 'strokeWidth']);
  });

  it('is empty with no selection', () => {
    expect(viewport.getSelectionStyleSupport()).toEqual([]);
  });
});

describe('arrange actions', () => {
  it('align left lines up three shapes in one undo step', () => {
    const ids = addShapes([0, 100, 250]);
    select(ids);
    expect(viewport.runAction('arrange.align-left')).toBe(true);
    expect(ids.map((id) => viewport.store.getById(id)?.position.x)).toEqual([0, 0, 0]);
    viewport.undo();
    expect(ids.map((id) => viewport.store.getById(id)?.position.x)).toEqual([0, 100, 250]);
  });

  it('distribute is disabled with two shapes selected', () => {
    select(addShapes([0, 100]));
    expect(viewport.actions.isEnabled('arrange.align-left')).toBe(true);
    expect(viewport.actions.isEnabled('arrange.distribute-horizontal')).toBe(false);
  });
});

describe('keyboard scope', () => {
  it('runs shortcuts while focus is inside an added keyboard scope', () => {
    const bar = document.createElement('div');
    const button = document.createElement('button');
    const field = document.createElement('input');
    bar.append(button, field);
    document.body.append(bar);
    const press = (target: HTMLElement) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    button.focus();
    press(button);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    const remove = viewport.addKeyboardScope(bar);
    press(button);
    expect(viewport.toolManager.activeTool?.name).toBe('pencil');
    viewport.setTool('select');
    field.focus();
    press(field);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    remove();
    button.focus();
    press(button);
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    bar.remove();
  });

  it('moves focus to the board on a board press while a scoped button has focus', () => {
    const bar = document.createElement('div');
    const button = document.createElement('button');
    bar.append(button);
    document.body.append(bar);
    viewport.addKeyboardScope(bar);
    button.focus();
    const wrapper = container.firstElementChild;
    wrapper?.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', bubbles: true }),
    );
    expect(document.activeElement).toBe(wrapper);
    bar.remove();
  });
});

describe('theme spec', () => {
  it('returns the constructor option, then what setTheme last received', () => {
    const dark = new Viewport(document.createElement('div'), { theme: 'dark' });
    expect(dark.getThemeSpec()).toBe('dark');
    dark.setTheme('system');
    expect(dark.getThemeSpec()).toBe('system');
    dark.destroy();
  });

  it('fires onThemeSpecChange for light to system on a light OS, while onThemeChange does not', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const specs: unknown[] = [];
    const themes = vi.fn();
    viewport.onThemeSpecChange((spec) => specs.push(spec));
    viewport.onThemeChange(themes);
    viewport.setTheme('system');
    expect(specs).toEqual(['system']);
    expect(themes).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('onDestroy', () => {
  it('fires once, after plugin disposal', () => {
    const order: string[] = [];
    const board = new Viewport(document.createElement('div'), {
      plugins: [
        {
          name: 'probe',
          start: (context) => {
            context.addDisposer(() => order.push('plugin'));
            return undefined;
          },
        },
      ],
    });
    board.onDestroy(() => order.push('destroy'));
    board.destroy();
    board.destroy();
    expect(order).toEqual(['plugin', 'destroy']);
  });

  it('skips a listener removed by its disposer', () => {
    const listener = vi.fn();
    viewport.onDestroy(listener)();
    viewport.destroy();
    expect(listener).not.toHaveBeenCalled();
  });

  it('runs the next listener when one throws', () => {
    const next = vi.fn();
    viewport.onDestroy(() => {
      throw new Error('boom');
    });
    viewport.onDestroy(next);
    viewport.destroy();
    expect(next).toHaveBeenCalledOnce();
  });
});
