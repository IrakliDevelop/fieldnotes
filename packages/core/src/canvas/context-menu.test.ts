// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { ContextMenu } from './context-menu';
import type { ResolvedTheme } from './theme';
import { resolveTheme } from './theme';

function themed(initial: ResolvedTheme) {
  let theme = initial;
  const listeners = new Set<(t: ResolvedTheme) => void>();
  const dispose = vi.fn();
  const menu = new ContextMenu({
    onCommand: vi.fn(),
    onClose: vi.fn(),
    getTheme: () => theme,
    onThemeChange: (listener) => {
      listeners.add(listener);
      return () => {
        dispose();
        listeners.delete(listener);
      };
    },
  });
  const setTheme = (next: ResolvedTheme) => {
    theme = next;
    for (const listener of listeners) listener(next);
  };
  return { menu, setTheme, dispose };
}

const menuEl = () => document.querySelector('.fieldnotes-context-menu') as HTMLElement;

describe('ContextMenu', () => {
  it('renders one button per item and fires onCommand then closes', () => {
    const onCommand = vi.fn();
    const onClose = vi.fn();
    const menu = new ContextMenu({ onCommand, onClose });
    menu.open(
      [
        { label: 'Copy', action: 'copy' },
        { label: 'Delete', action: 'delete' },
      ],
      { x: 10, y: 10 },
    );
    const root = document.querySelector('.fieldnotes-context-menu') as HTMLElement;
    expect(root).toBeTruthy();
    const buttons = root.querySelectorAll('.fieldnotes-context-menu-item');
    expect(buttons.length).toBe(2);
    (buttons[0] as HTMLButtonElement).click();
    expect(onCommand).toHaveBeenCalledWith('copy');
    expect(menu.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalled();
    menu.dispose();
  });

  it('stacks at the maximum z-index so it paints above the ui editor layer', () => {
    const menu = new ContextMenu({ onCommand: vi.fn(), onClose: vi.fn() });
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    expect(menuEl().style.zIndex).toBe('2147483647');
    menu.dispose();
  });

  it('closes on Escape', () => {
    const menu = new ContextMenu({ onCommand: vi.fn(), onClose: vi.fn() });
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.isOpen()).toBe(false);
    menu.dispose();
  });

  it('consumes Escape when it closes so later listeners see it as handled', () => {
    const menu = new ContextMenu({ onCommand: vi.fn(), onClose: vi.fn() });
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    menu.dispose();
  });

  it('does not fire a disabled item', () => {
    const onCommand = vi.fn();
    const menu = new ContextMenu({ onCommand, onClose: vi.fn() });
    menu.open([{ label: 'Paste', action: 'paste', disabled: true }], { x: 0, y: 0 });
    const btn = document.querySelector('.fieldnotes-context-menu-item') as HTMLButtonElement;
    btn.click();
    expect(onCommand).not.toHaveBeenCalled();
    menu.dispose();
  });

  it('re-opening closes the previous menu (single instance)', () => {
    const menu = new ContextMenu({ onCommand: vi.fn(), onClose: vi.fn() });
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    menu.open([{ label: 'Delete', action: 'delete' }], { x: 5, y: 5 });
    expect(document.querySelectorAll('.fieldnotes-context-menu').length).toBe(1);
    menu.dispose();
  });

  it('renders a separator item as div.fieldnotes-context-menu-separator[role=separator] that is not focusable and has no click handler', () => {
    const onCommand = vi.fn();
    const menu = new ContextMenu({ onCommand, onClose: vi.fn() });
    menu.open(
      [
        { label: 'Cut', action: 'cut' },
        { separator: true },
        { label: 'Bring to Front', action: 'z-front' },
      ],
      { x: 0, y: 0 },
    );
    const root = document.querySelector('.fieldnotes-context-menu') as HTMLElement;
    expect(root.children.length).toBe(3);

    const sep = root.children[1] as HTMLElement;
    expect(sep.tagName).toBe('DIV');
    expect(sep.classList.contains('fieldnotes-context-menu-separator')).toBe(true);
    expect(sep.getAttribute('role')).toBe('separator');
    expect(sep.hasAttribute('tabindex')).toBe(false);

    // Clicking the separator should not fire onCommand
    sep.click();
    expect(onCommand).not.toHaveBeenCalled();

    // Buttons still work
    const buttons = root.querySelectorAll('.fieldnotes-context-menu-item');
    expect(buttons.length).toBe(2);
    menu.dispose();
  });

  it('opening twice leaves exactly one default stylesheet in the head', () => {
    const menu = new ContextMenu({ onCommand: vi.fn(), onClose: vi.fn() });
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    expect(document.head.querySelectorAll('style[data-fieldnotes-context-menu]').length).toBe(1);
    menu.dispose();
  });

  it('every default rule has zero specificity so a host class rule wins', () => {
    const menu = new ContextMenu({ onCommand: vi.fn(), onClose: vi.fn() });
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    const style = document.head.querySelector('style[data-fieldnotes-context-menu]');
    const rules = [...((style as HTMLStyleElement).sheet?.cssRules ?? [])];
    expect(rules.length).toBe(4);
    for (const rule of rules) {
      expect((rule as CSSStyleRule).selectorText.startsWith(':where(')).toBe(true);
    }
    menu.dispose();
  });

  it('sets dark theme colours as custom properties, never as inline colours', () => {
    const { menu } = themed(resolveTheme('dark'));
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    const el = menuEl();
    expect(el.style.getPropertyValue('--fieldnotes-context-menu-theme-bg')).toBe('#2a2b30');
    expect(el.style.getPropertyValue('--fieldnotes-context-menu-theme-fg')).toBe('#e8eaed');
    expect(el.style.getPropertyValue('--fieldnotes-context-menu-theme-focus-ring')).toBe('#a5b4fc');
    expect(el.style.color).toBe('');
    expect(el.style.background).toBe('');
    menu.dispose();
  });

  it('leaves the foreground property unset on the light theme', () => {
    const { menu } = themed(resolveTheme('light'));
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    expect(menuEl().style.getPropertyValue('--fieldnotes-context-menu-theme-fg')).toBe('');
    menu.dispose();
  });

  it('follows a theme change while open and unsubscribes once on close', () => {
    const { menu, setTheme, dispose } = themed(resolveTheme('dark'));
    menu.open([{ label: 'Copy', action: 'copy' }], { x: 0, y: 0 });
    const el = menuEl();
    setTheme(resolveTheme('light'));
    expect(el.style.getPropertyValue('--fieldnotes-context-menu-theme-bg')).toBe('#fff');
    expect(el.style.getPropertyValue('--fieldnotes-context-menu-theme-fg')).toBe('');
    menu.close();
    expect(dispose).toHaveBeenCalledTimes(1);
    menu.dispose();
  });
});

describe('ContextMenu keyboard', () => {
  const items = [
    { label: 'Cut', action: 'cut' },
    { label: 'Paste', action: 'paste', disabled: true },
    { separator: true as const },
    { label: 'Delete', action: 'delete' },
    { label: 'Lock', action: 'lock' },
  ];
  const buttons = () => [...menuEl().querySelectorAll('button')];
  const label = () => document.activeElement?.textContent;

  function setup() {
    const board = document.createElement('div');
    board.tabIndex = 0;
    document.body.append(board);
    board.focus();
    const onReturnFocus = vi.fn();
    const onCommand = vi.fn();
    const menu = new ContextMenu({ onCommand, onClose: vi.fn(), onReturnFocus, board });
    const press = (key: string): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(event);
      return event;
    };
    const cleanup = () => {
      menu.dispose();
      board.remove();
    };
    return { board, menu, onReturnFocus, onCommand, press, cleanup };
  }

  it('exposes menu roles and marks disabled items', () => {
    const { menu, cleanup } = setup();
    menu.open(items, { x: 0, y: 0 });
    expect(menuEl().getAttribute('role')).toBe('menu');
    expect(buttons().map((b) => b.getAttribute('role'))).toEqual([
      'menuitem',
      'menuitem',
      'menuitem',
      'menuitem',
    ]);
    expect(buttons().map((b) => b.getAttribute('aria-disabled'))).toEqual([
      null,
      'true',
      null,
      null,
    ]);
    cleanup();
  });

  it('focuses the first enabled item only when asked', () => {
    const { board, menu, cleanup } = setup();
    menu.open(items, { x: 0, y: 0 });
    expect(document.activeElement).toBe(board);
    menu.open(items, { x: 0, y: 0 }, { focus: true });
    expect(label()).toBe('Cut');
    cleanup();
  });

  it('moves among enabled items with arrows, wrapping, and jumps with Home and End', () => {
    const { menu, press, cleanup } = setup();
    menu.open(items, { x: 0, y: 0 }, { focus: true });
    press('ArrowDown');
    expect(label()).toBe('Delete');
    press('ArrowDown');
    expect(label()).toBe('Lock');
    press('ArrowDown');
    expect(label()).toBe('Cut');
    press('ArrowUp');
    expect(label()).toBe('Lock');
    press('Home');
    expect(label()).toBe('Cut');
    press('End');
    expect(label()).toBe('Lock');
    cleanup();
  });

  it('closes on Escape with focus inside and returns focus once', () => {
    const { menu, onReturnFocus, press, cleanup } = setup();
    menu.open(items, { x: 0, y: 0 }, { focus: true });
    press('Escape');
    expect(menu.isOpen()).toBe(false);
    expect(onReturnFocus).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('closes on Tab, returns focus once and prevents the default', () => {
    const { menu, onReturnFocus, press, cleanup } = setup();
    menu.open(items, { x: 0, y: 0 }, { focus: true });
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(menu.isOpen()).toBe(false);
    expect(onReturnFocus).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('returns focus after a keyboard choice but not after a mouse click from the board', () => {
    const { board, menu, onReturnFocus, onCommand, cleanup } = setup();
    menu.open(items, { x: 0, y: 0 }, { focus: true });
    (document.activeElement as HTMLButtonElement).click();
    expect(onCommand).toHaveBeenCalledWith('cut');
    expect(onReturnFocus).toHaveBeenCalledTimes(1);

    board.focus();
    menu.open(items, { x: 0, y: 0 });
    buttons()[3]?.click();
    expect(onCommand).toHaveBeenLastCalledWith('lock');
    expect(onReturnFocus).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('leaves keys alone while focus is in a control outside the board', () => {
    const { menu, press, cleanup } = setup();
    const outside = document.createElement('input');
    document.body.append(outside);
    menu.open(items, { x: 0, y: 0 });
    outside.focus();
    expect(press('ArrowDown').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(outside);
    expect(press('Tab').defaultPrevented).toBe(false);
    expect(menu.isOpen()).toBe(true);
    outside.remove();
    cleanup();
  });

  it('ArrowDown from the focused board or from no focus moves into the menu', () => {
    const { board, menu, press, cleanup } = setup();
    menu.open(items, { x: 0, y: 0 });
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(label()).toBe('Cut');
    board.focus();
    board.blur();
    expect(document.activeElement).toBe(document.body);
    expect(press('ArrowUp').defaultPrevented).toBe(true);
    expect(label()).toBe('Lock');
    cleanup();
  });

  it.each(['Escape', 'Tab', 'ArrowDown'])('keeps %s from reaching window listeners', (key) => {
    const { menu, press, cleanup } = setup();
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    menu.open(items, { x: 0, y: 0 }, { focus: true });
    press(key);
    window.removeEventListener('keydown', seen);
    expect(seen).not.toHaveBeenCalled();
    cleanup();
  });
});

describe('ContextMenu rtl', () => {
  const items = [{ label: 'Copy', action: 'copy' }];

  function open(dir: 'rtl' | 'ltr', pos: { x: number; y: number }, height = 30) {
    const page = document.createElement('div');
    page.dir = dir;
    const board = document.createElement('div');
    page.appendChild(board);
    document.body.appendChild(page);
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width: 120, height } as DOMRect);
    const menu = new ContextMenu({ onCommand: vi.fn(), board });
    menu.open(items, pos);
    const el = menuEl();
    return {
      el,
      cleanup: () => {
        menu.dispose();
        rect.mockRestore();
        page.remove();
      },
    };
  }

  it('opens toward inline-start with its right edge at the pointer', () => {
    const { el, cleanup } = open('rtl', { x: 300, y: 40 });
    expect(el.style.left).toBe('180px');
    expect(el.dir).toBe('rtl');
    cleanup();
  });

  it('clamps an rtl menu at the left edge', () => {
    const { el, cleanup } = open('rtl', { x: 50, y: 40 });
    expect(el.style.left).toBe('0px');
    cleanup();
  });

  it('leaves an ltr menu at the pointer with no dir', () => {
    const { el, cleanup } = open('ltr', { x: 300, y: 40 });
    expect(el.style.left).toBe('300px');
    expect(el.hasAttribute('dir')).toBe(false);
    cleanup();
  });

  it('clamps an rtl menu vertically as before', () => {
    const { el, cleanup } = open('rtl', { x: 300, y: window.innerHeight - 50 }, 200);
    expect(el.style.top).toBe(`${window.innerHeight - 250}px`);
    cleanup();
  });
});
