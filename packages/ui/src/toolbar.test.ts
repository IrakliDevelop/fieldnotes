import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HandTool, LaserTool, PencilTool, SelectTool } from '@fieldnotes/core';
import type { ShapeTool, Viewport } from '@fieldnotes/core';
import { createToolbar } from './toolbar';
import { defaultToolbarItems } from './toolbar-items';
import { createViewport, destroyViewports } from './test-utils/create-viewport';
import { trackSubscriptions } from './test-utils/track-subscriptions';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
});

afterEach(() => {
  destroyViewports();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

const mount = (viewport: Viewport, options?: Parameters<typeof createToolbar>[1]) => {
  const bar = createToolbar(viewport, options);
  document.body.append(bar.element);
  return bar;
};
const button = (root: HTMLElement, label: string) => {
  const found = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};
const keydown = (target: Element, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const defaultShapeVariants = (viewport: Viewport) => {
  const shape = defaultToolbarItems(viewport).find(
    (item) => 'tool' in item && item.tool === 'shape',
  );
  return shape && 'variants' in shape ? shape.variants : undefined;
};
const active = (viewport: Viewport) => viewport.toolManager.activeTool?.name;

describe('createToolbar', () => {
  it('shows a tool registered after mount and marks the active tool', () => {
    const viewport = createViewport({ tools: [new SelectTool(), new HandTool()] });
    const bar = createToolbar(viewport);
    const names = () =>
      [...bar.element.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(names()).toEqual(['Select tool', 'Hand tool']);
    viewport.toolManager.register(new PencilTool());
    expect(names()).toEqual(['Select tool', 'Hand tool', 'Pencil tool']);
    viewport.setTool('pencil');
    vi.advanceTimersToNextFrame();
    expect(bar.element.querySelector('[aria-pressed="true"]')?.getAttribute('aria-label')).toBe(
      'Pencil tool',
    );
  });

  it('activates a tool on click', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    button(bar.element, 'Hand tool').click();
    expect(active(viewport)).toBe('hand');
  });

  it('shows the shortcut and follows a rebinding', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const select = button(bar.element, 'Select tool');
    expect(select.getAttribute('aria-keyshortcuts')).toBe('V');
    expect(select.querySelector('.fieldnotes-ui-key')?.textContent).toBe('V');
    expect(select.title).toBe('Select tool (V)');
    viewport.shortcuts.rebind('tool.select', 'q');
    const rebound = button(bar.element, 'Select tool');
    expect(rebound.getAttribute('aria-keyshortcuts')).toBe('Q');
    expect(rebound.querySelector('.fieldnotes-ui-key')?.textContent).toBe('Q');
  });

  it('shows the label as text when the icon has no glyph', () => {
    const viewport = createViewport();
    viewport.toolManager.register(
      new LaserTool({ name: 'zap', label: 'Zap tool', icon: 'no-glyph' }),
    );
    const bar = mount(viewport, { items: [{ tool: 'zap' }] });
    const zap = button(bar.element, 'Zap tool');
    expect(zap.querySelector('.fieldnotes-ui-button-label')?.textContent).toBe('Zap tool');
    expect(zap.querySelector('svg')).toBeNull();
    expect(zap.title).toBe('Zap tool');
  });

  it('lets beforeActivate cancel or allow activation', async () => {
    const viewport = createViewport();
    const bar = mount(viewport, {
      items: [
        { tool: 'hand', beforeActivate: () => false },
        { tool: 'pencil', beforeActivate: async () => true },
        { tool: 'eraser', beforeActivate: () => Promise.reject(new Error('no')) },
      ],
    });
    button(bar.element, 'Hand tool').click();
    await flush();
    expect(active(viewport)).toBe('select');
    button(bar.element, 'Eraser tool').click();
    await flush();
    expect(active(viewport)).toBe('select');
    button(bar.element, 'Pencil tool').click();
    expect(active(viewport)).toBe('select');
    await flush();
    expect(active(viewport)).toBe('pencil');
  });

  it('changes nothing when a flyout tool gate cancels', async () => {
    const viewport = createViewport();
    let allow = true;
    const gate = vi.fn(() => allow);
    const items = [
      { tool: 'shape', beforeActivate: gate, variants: defaultShapeVariants(viewport) },
    ];
    const bar = mount(viewport, { items });
    const shape = button(bar.element, 'Shape tool');
    const icon = () => shape.querySelector('path')?.getAttribute('d');
    const before = icon();
    allow = false;
    shape.click();
    await flush();
    expect(bar.element.querySelector('[role="menu"]')).toBeNull();
    expect(active(viewport)).toBe('select');
    allow = true;
    shape.click();
    await flush();
    viewport.setTool('hand');
    allow = false;
    button(bar.element, 'Ellipse').click();
    await flush();
    expect(viewport.toolManager.getTool<ShapeTool>('shape')?.getOptions().shape).toBe('rectangle');
    expect(active(viewport)).toBe('hand');
    vi.advanceTimersToNextFrame();
    expect(icon()).toBe(before);
  });

  it('runs an async flyout gate once per activation', async () => {
    const viewport = createViewport();
    const gate = vi.fn(async () => true);
    const items = [
      { tool: 'shape', beforeActivate: gate, variants: defaultShapeVariants(viewport) },
    ];
    const bar = mount(viewport, { items });
    button(bar.element, 'Shape tool').click();
    await flush();
    expect(active(viewport)).toBe('shape');
    button(bar.element, 'Ellipse').click();
    await flush();
    expect(gate).toHaveBeenCalledTimes(1);
    expect(viewport.toolManager.getTool<ShapeTool>('shape')?.getOptions().shape).toBe('ellipse');
  });

  it('opens no flyout for a button a re-render removed while the gate was pending', async () => {
    const viewport = createViewport();
    let resolve: (ok: boolean) => void = () => undefined;
    const gate = () => new Promise<boolean>((r) => (resolve = r));
    const items = [
      { tool: 'shape', beforeActivate: gate, variants: defaultShapeVariants(viewport) },
    ];
    const bar = mount(viewport, { items });
    button(bar.element, 'Shape tool').click();
    await flush();
    bar.update({ items });
    resolve(true);
    await flush();
    expect(bar.element.querySelector('[role="menu"]')).toBeNull();
    expect(active(viewport)).toBe('shape');
  });

  it('lets only the latest activation finish', async () => {
    const viewport = createViewport();
    let resolve: (ok: boolean) => void = () => undefined;
    const gate = () => new Promise<boolean>((r) => (resolve = r));
    const bar = mount(viewport, {
      items: [{ tool: 'pencil', beforeActivate: gate }, { tool: 'hand' }],
    });
    button(bar.element, 'Pencil tool').click();
    await flush();
    button(bar.element, 'Hand tool').click();
    resolve(true);
    await flush();
    expect(active(viewport)).toBe('hand');
  });

  it('picks a shape variant from the flyout', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const shape = button(bar.element, 'Shape tool');
    expect(shape.getAttribute('aria-haspopup')).toBe('menu');
    shape.click();
    expect(active(viewport)).toBe('shape');
    expect(shape.getAttribute('aria-expanded')).toBe('true');
    const items = [...bar.element.querySelectorAll('[role="menu"] [role="menuitemradio"]')];
    expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([
      'Rectangle',
      'Ellipse',
      'Diamond',
      'Line',
    ]);
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ]);
    button(bar.element, 'Ellipse').click();
    expect(viewport.toolManager.getTool<ShapeTool>('shape')?.getOptions().shape).toBe('ellipse');
    expect(bar.element.querySelector('[role="menu"]')).toBeNull();
    expect(shape.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(shape);
    expect(shape.querySelector('path')?.getAttribute('d')).toBe(
      'M2 12a10 7 0 1 0 20 0a10 7 0 1 0-20 0',
    );
  });

  it('picks the diamond from the shape flyout', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    button(bar.element, 'Shape tool').click();
    button(bar.element, 'Diamond').click();
    expect(viewport.toolManager.getTool<ShapeTool>('shape')?.getOptions().shape).toBe('diamond');
  });

  it('activates select and opens its flyout in one click, and a second click closes it', () => {
    const viewport = createViewport();
    viewport.setTool('pencil');
    const bar = mount(viewport);
    const select = button(bar.element, 'Select tool');
    expect(select.getAttribute('aria-haspopup')).toBe('menu');
    select.click();
    expect(active(viewport)).toBe('select');
    expect(select.getAttribute('aria-expanded')).toBe('true');
    select.click();
    expect(select.getAttribute('aria-expanded')).toBe('false');
    expect(bar.element.querySelector('[role="menu"]')).toBeNull();
    expect(active(viewport)).toBe('select');
  });

  it.each(['mouse', 'touch'])(
    'picks lasso from the select flyout with a %s click and follows setMarquee',
    (pointerType) => {
      const viewport = createViewport();
      const tracker = trackSubscriptions(viewport);
      const bar = mount(viewport);
      const select = button(bar.element, 'Select tool');
      const icon = () => select.querySelector('path')?.getAttribute('d');
      const rectIcon = icon();
      select.click();
      button(bar.element, 'Lasso selection').dispatchEvent(
        new PointerEvent('click', { bubbles: true, detail: 1, pointerType }),
      );
      const tool = viewport.toolManager.getTool<SelectTool>('select');
      expect(tool?.getOptions().marquee).toBe('lasso');
      expect(icon()).toBe(
        'M7 22a5 5 0 0 1-2-4 M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1 M5 14a2 2 0 1 0 0 4a2 2 0 1 0 0-4',
      );
      tool?.setMarquee('rect');
      expect(icon()).toBe(rectIcon);
      select.click();
      expect(button(bar.element, 'Rectangle selection').getAttribute('aria-checked')).toBe('true');
      bar.destroy();
      expect(tracker.open()).toBe(0);
    },
  );

  it('opens the flyout toward the visible part of the board', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const board = viewport.domLayer.parentElement;
    if (!board) throw new Error('no board');
    const rect = (top: number, bottom: number) =>
      DOMRect.fromRect({ y: top, height: bottom - top });
    const side = (boardTop: number, boardBottom: number, barTop: number, height = 800) => {
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height);
      vi.spyOn(board, 'getBoundingClientRect').mockReturnValue(rect(boardTop, boardBottom));
      vi.spyOn(bar.element, 'getBoundingClientRect').mockReturnValue(rect(barTop, barTop + 40));
      const shape = button(bar.element, 'Shape tool');
      shape.click();
      const value = bar.element.querySelector<HTMLElement>('[role="menu"]')?.dataset['side'];
      shape.click();
      return value;
    };
    expect(side(0, 800, 700)).toBe('up');
    expect(side(0, 800, 20)).toBe('down');
    // The board runs past the window; the toolbar sits near the window bottom.
    expect(side(0, 2000, 740)).toBe('up');
  });

  it('focuses a flyout entry on a pointer open and the board or the button after a pick', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const board = viewport.domLayer.parentElement;
    const shape = button(bar.element, 'Shape tool');
    const pointerClick = (target: HTMLElement) =>
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    shape.focus();
    pointerClick(shape);
    expect(document.activeElement?.getAttribute('role')).toBe('menuitemradio');
    pointerClick(button(bar.element, 'Ellipse'));
    expect(document.activeElement).toBe(board);
    shape.focus();
    pointerClick(shape);
    button(bar.element, 'Ellipse').click();
    expect(document.activeElement).toBe(shape);
  });

  it('moves within the flyout and closes it on Escape', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const shape = button(bar.element, 'Shape tool');
    shape.click();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Rectangle');
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent) => reached.push(event.key);
    window.addEventListener('keydown', onKey);
    const down = keydown(button(bar.element, 'Rectangle'), 'ArrowDown');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Ellipse');
    keydown(button(bar.element, 'Ellipse'), 'ArrowUp');
    keydown(button(bar.element, 'Rectangle'), 'ArrowUp');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Line');
    const escape = keydown(button(bar.element, 'Line'), 'Escape');
    window.removeEventListener('keydown', onKey);
    expect(reached).toEqual([]);
    expect([down.defaultPrevented, escape.defaultPrevented]).toEqual([true, true]);
    expect(bar.element.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(shape);
  });

  it('closes the flyout when focus leaves it and keeps it when focus returns to its toggle', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const outside = document.createElement('button');
    document.body.append(outside);
    const shape = button(bar.element, 'Shape tool');
    shape.click();
    button(bar.element, 'Ellipse').focus();
    shape.focus();
    expect(shape.getAttribute('aria-expanded')).toBe('true');
    expect(bar.element.querySelector('.fieldnotes-ui-flyout')).not.toBeNull();
    outside.focus();
    expect(shape.getAttribute('aria-expanded')).toBe('false');
    expect(bar.element.querySelector('.fieldnotes-ui-flyout')).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it('closes the flyout when focus moves from a menu entry to an outside element', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const outside = document.createElement('button');
    document.body.append(outside);
    const shape = button(bar.element, 'Shape tool');
    shape.click();
    button(bar.element, 'Ellipse').focus();
    outside.focus();
    expect(shape.getAttribute('aria-expanded')).toBe('false');
    expect(bar.element.querySelector('.fieldnotes-ui-flyout')).toBeNull();
  });

  it('points the toggle at its menu only while the flyout is open', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const shape = button(bar.element, 'Shape tool');
    shape.click();
    const menu = bar.element.querySelector('[role="menu"]');
    expect(menu?.id).toMatch(/^fieldnotes-ui-/);
    expect(shape.getAttribute('aria-controls')).toBe(menu?.id);
    keydown(button(bar.element, 'Rectangle'), 'Escape');
    expect(shape.hasAttribute('aria-controls')).toBe(false);
  });

  it('closes the flyout when another item is activated or on a press outside', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    button(bar.element, 'Shape tool').click();
    button(bar.element, 'Hand tool').click();
    expect(bar.element.querySelector('[role="menu"]')).toBeNull();
    expect(active(viewport)).toBe('hand');
    button(bar.element, 'Shape tool').click();
    button(bar.element, 'Rectangle').dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    expect(bar.element.querySelector('[role="menu"]')).not.toBeNull();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(bar.element.querySelector('[role="menu"]')).toBeNull();
  });

  it('keeps one tab stop and wraps arrow movement without reaching the window', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    const buttons = [...bar.element.querySelectorAll<HTMLButtonElement>('button')];
    expect(
      buttons.filter((b) => b.tabIndex === 0).map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Select tool']);
    const last = buttons.at(-1);
    if (!last) throw new Error('no buttons');
    last.focus();
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent) => reached.push(event.key);
    window.addEventListener('keydown', onKey);
    const right = keydown(last, 'ArrowRight');
    expect(document.activeElement).toBe(buttons[0]);
    keydown(buttons[0] ?? last, 'ArrowLeft');
    expect(document.activeElement).toBe(last);
    keydown(last, 'Home');
    expect(document.activeElement).toBe(buttons[0]);
    keydown(buttons[0] ?? last, 'End');
    window.removeEventListener('keydown', onKey);
    expect(document.activeElement).toBe(last);
    expect(right.defaultPrevented).toBe(true);
    expect(reached).toEqual([]);
  });

  it('reverses the arrow keys under rtl', () => {
    const viewport = createViewport();
    const container = document.createElement('div');
    container.dir = 'rtl';
    document.body.append(container);
    const bar = createToolbar(viewport);
    container.append(bar.element);
    const [first, second] = bar.element.querySelectorAll<HTMLButtonElement>('button');
    if (!first || !second) throw new Error('no buttons');
    first.focus();
    keydown(first, 'ArrowLeft');
    expect(document.activeElement).toBe(second);
    keydown(second, 'ArrowRight');
    expect(document.activeElement).toBe(first);
  });

  it('opens the flyout from the button inline-start edge under rtl, and from offsetLeft in ltr', () => {
    const viewport = createViewport();
    const container = document.createElement('div');
    document.body.append(container);
    const bar = createToolbar(viewport);
    container.append(bar.element);
    const strip = bar.element.querySelector<HTMLElement>('[role="toolbar"]');
    const select = button(bar.element, 'Select tool');
    if (!strip) throw new Error('no strip');
    const right = (value: number) => DOMRect.fromRect({ x: value - 40, width: 40 });
    const open = (buttonRight: number, scrollLeft: number) => {
      vi.spyOn(bar.element, 'getBoundingClientRect').mockReturnValue(right(400));
      vi.spyOn(select, 'getBoundingClientRect').mockReturnValue(right(buttonRight));
      strip.scrollLeft = scrollLeft;
      select.click();
      const menu = bar.element.querySelector<HTMLElement>('[role="menu"]');
      const style = { left: menu?.style.left, right: menu?.style.right };
      select.click();
      return style;
    };
    container.dir = 'rtl';
    expect(open(360, 0)).toEqual({ left: '', right: '40px' });
    expect(open(240, -120)).toEqual({ left: '', right: '160px' });
    container.dir = 'ltr';
    vi.spyOn(select, 'offsetLeft', 'get').mockReturnValue(40);
    expect(open(360, 0)).toEqual({ left: '40px', right: '' });
  });

  it('measures the rtl flyout from the toolbar padding edge, inside its border', () => {
    const viewport = createViewport();
    const container = document.createElement('div');
    container.dir = 'rtl';
    document.body.append(container);
    const bar = createToolbar(viewport);
    container.append(bar.element);
    bar.element.style.borderRightWidth = '1px';
    const select = button(bar.element, 'Select tool');
    vi.spyOn(bar.element, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, width: 400 }),
    );
    vi.spyOn(select, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 320, width: 40 }),
    );
    select.click();
    expect(bar.element.querySelector<HTMLElement>('[role="menu"]')?.style.right).toBe('39px');
  });

  it('moves the tab stop to the active tool and keeps focus across a re-render', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    button(bar.element, 'Hand tool').click();
    vi.advanceTimersToNextFrame();
    expect(button(bar.element, 'Hand tool').tabIndex).toBe(0);
    expect(button(bar.element, 'Select tool').tabIndex).toBe(-1);
    button(bar.element, 'Pencil tool').focus();
    viewport.shortcuts.rebind('tool.select', 'q');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Pencil tool');
  });

  it('disables undo and redo items from the history', () => {
    const viewport = createViewport();
    const bar = mount(viewport, { items: [{ action: 'edit.undo' }, { action: 'edit.redo' }] });
    expect(button(bar.element, 'Undo').disabled).toBe(true);
    expect(button(bar.element, 'Redo').disabled).toBe(true);
    viewport.addShape();
    expect(button(bar.element, 'Undo').disabled).toBe(false);
    button(bar.element, 'Undo').click();
    expect(button(bar.element, 'Undo').disabled).toBe(true);
    expect(button(bar.element, 'Redo').disabled).toBe(false);
  });

  it('disables an action item until it can run', () => {
    const viewport = createViewport();
    const bar = mount(viewport, { items: [{ action: 'edit.delete' }, { separator: true }] });
    const remove = bar.element.querySelector('button');
    expect(remove?.disabled).toBe(true);
    expect(remove?.querySelector('.fieldnotes-ui-key')?.textContent).toBe('Del');
    const id = viewport.addShape({ position: { x: 0, y: 0 } });
    viewport.toolManager.getTool<SelectTool>('select')?.setSelection([id]);
    vi.advanceTimersToNextFrame();
    expect(remove?.disabled).toBe(false);
    expect(bar.element.querySelectorAll('.fieldnotes-ui-separator')).toHaveLength(1);
    remove?.click();
    expect(viewport.store.getById(id)).toBeUndefined();
  });

  it('renders nothing for an unregistered tool or action', () => {
    const bar = mount(createViewport(), { items: [{ tool: 'nope' }, { action: 'nope.nope' }] });
    expect(bar.element.querySelectorAll('button')).toHaveLength(0);
  });

  it('replaces its items on update and restores the defaults without arguments', () => {
    const bar = mount(createViewport());
    const count = bar.element.querySelectorAll('button').length;
    bar.update({ items: [{ tool: 'hand' }] });
    expect(bar.element.querySelectorAll('button')).toHaveLength(1);
    bar.update();
    expect(bar.element.querySelectorAll('button')).toHaveLength(count);
  });

  it('labels from the board table', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const viewport = createViewport({
      strings: {
        tools: { pencil: 'Bleistift' },
        keys: { shift: 'Umschalt' },
        actions: { 'acme.go': 'Los' },
      },
    });
    viewport.actions.register({
      id: 'acme.go',
      label: 'Go',
      shortcut: ['shift+g'],
      perform: () => undefined,
    });
    const bar = mount(viewport, { items: [{ tool: 'pencil' }, { action: 'acme.go' }] });
    expect(button(bar.element, 'Bleistift').title).toBe('Bleistift (P)');
    expect(button(bar.element, 'Los').title).toBe('Los (Umschalt+G)');
  });

  it('labels the strip from strings', () => {
    const bar = mount(createViewport(), { strings: { toolbar: 'Outils' } });
    const strip = bar.element.querySelector('[role="toolbar"]');
    expect(strip?.getAttribute('aria-label')).toBe('Outils');
    expect(strip?.getAttribute('aria-orientation')).toBe('horizontal');
  });

  it('leaves nothing open after destroy with the flyout open', () => {
    const viewport = createViewport();
    // The shape tool adds its own window listeners on activation; keep them out of the count.
    viewport.setTool('shape');
    const tracker = trackSubscriptions(viewport);
    const bar = mount(viewport);
    button(bar.element, 'Shape tool').click();
    expect(bar.element.querySelector('[role="menu"]')).not.toBeNull();
    bar.destroy();
    bar.destroy();
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
    expect(bar.element.isConnected).toBe(false);
  });

  it('counts the option subscriptions of the flyout tools and releases them', () => {
    const viewport = createViewport();
    const tracker = trackSubscriptions(viewport);
    const bar = createToolbar(viewport, { items: [{ tool: 'hand' }] });
    const withoutFlyout = tracker.open();
    bar.update(); // the defaults include the select and shape flyouts
    expect(tracker.open()).toBe(withoutFlyout + 2);
    bar.destroy();
    expect(tracker.open()).toBe(0);
  });

  it('ignores update after destroy', () => {
    const viewport = createViewport();
    const tracker = trackSubscriptions(viewport);
    const bar = mount(viewport);
    bar.destroy();
    bar.update({ items: [{ tool: 'hand' }] });
    expect(tracker.open()).toBe(0);
    expect(bar.element.querySelectorAll('button').length).toBeGreaterThan(1);
  });

  it('puts the tab stop on the first enabled control when no tool is pressed', () => {
    const bar = mount(createViewport(), { items: [{ action: 'edit.delete' }, { tool: 'hand' }] });
    expect(button(bar.element, 'Hand tool').tabIndex).toBe(0);
    expect(button(bar.element, 'Delete').tabIndex).toBe(-1);
  });

  it('survives the viewport being destroyed first', () => {
    const viewport = createViewport();
    const tracker = trackSubscriptions(viewport);
    const bar = mount(viewport);
    viewport.destroy();
    expect(() => bar.destroy()).not.toThrow();
    expect(tracker.open()).toBe(0);
    expect(bar.element.isConnected).toBe(false);
  });

  it('re-renders on a switch', () => {
    const viewport = createViewport();
    const bar = mount(viewport);
    button(bar.element, 'Hand tool').focus();
    viewport.setStrings({
      tools: { hand: 'Hand' },
      actions: { 'view.zoom-in': 'Vergrößern', 'arrange.group': 'Gruppieren' },
    });
    expect(document.activeElement).toBe(button(bar.element, 'Hand'));
  });

  it('stops listening when destroyed', () => {
    const viewport = createViewport();
    const tracker = trackSubscriptions(viewport);
    const bar = mount(viewport);
    bar.destroy();
    viewport.setStrings({ tools: { hand: 'X' } });
    expect(button(bar.element, 'Hand tool')).toBeTruthy();
    expect(tracker.open()).toBe(0);
  });
});
