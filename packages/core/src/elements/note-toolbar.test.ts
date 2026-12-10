// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NoteToolbar } from './note-toolbar';
import { resolveTheme } from '../canvas/theme';
import { DEFAULT_BOARD_STRINGS, resolveBoardStrings } from '../canvas/board-strings';

describe('NoteToolbar', () => {
  it('applies dark chrome to a shown toolbar', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.setTheme(resolveTheme('dark'));
    toolbar.show(container);
    const element = toolbar.getElement();
    const button = element?.querySelector<HTMLElement>('[data-format="bold"]');
    const select = element?.querySelector<HTMLSelectElement>('select');
    expect(element?.style.background).toBe('rgb(42, 43, 48)');
    expect(element?.style.border).toBe('1px solid rgb(75, 75, 75)');
    expect(button?.style.color).toBe('rgb(232, 234, 237)');
    expect(select?.style.background).toBe('rgb(42, 43, 48)');
    expect(select?.style.color).toBe('rgb(232, 234, 237)');
    toolbar.hide();
  });
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    Object.defineProperty(container, 'getBoundingClientRect', {
      value: () => ({ top: 100, left: 50, bottom: 200, right: 250, width: 200, height: 100 }),
    });
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('restyles the shown toolbar and active button in place', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const element = toolbar.getElement();
    const button = element?.querySelector<HTMLElement>('[data-format="bold"]');
    const select = element?.querySelector<HTMLSelectElement>('select');
    vi.spyOn(document, 'queryCommandState').mockReturnValue(true);
    toolbar.setTheme(resolveTheme('dark'));
    document.dispatchEvent(new Event('selectionchange'));
    expect(toolbar.getElement()).toBe(element);
    expect(select?.style.background).toBe('rgb(42, 43, 48)');
    expect(button?.style.background).toBe('rgb(59, 61, 66)');
    expect(button?.style.borderColor).toBe('rgb(75, 75, 75)');
    toolbar.hide();
  });

  it('keeps light toolbar styles free of text color and active border at #bbb', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const element = toolbar.getElement();
    const button = element?.querySelector<HTMLElement>('[data-format="bold"]');
    const select = element?.querySelector<HTMLSelectElement>('select');
    vi.spyOn(document, 'queryCommandState').mockReturnValue(true);
    document.dispatchEvent(new Event('selectionchange'));
    expect(element?.style.background).toBe('rgb(255, 255, 255)');
    expect(element?.style.border).toBe('1px solid rgb(204, 204, 204)');
    expect(element?.style.color).toBe('');
    expect(button?.style.color).toBe('');
    expect(select?.style.color).toBe('');
    expect(select?.style.background).toBe('rgb(255, 255, 255)');
    expect(button?.style.borderColor).toBe('rgb(187, 187, 187)');
    toolbar.hide();
  });

  it('uses an overridden light toolbar border for active format buttons', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.setTheme(resolveTheme({ base: 'light', tokens: { toolbarBorder: '#ff0000' } }));
    toolbar.show(container);
    const button = toolbar.getElement()?.querySelector<HTMLElement>('[data-format="bold"]');
    vi.spyOn(document, 'queryCommandState').mockReturnValue(true);
    document.dispatchEvent(new Event('selectionchange'));
    expect(button?.style.borderColor).toBe('rgb(255, 0, 0)');
    toolbar.hide();
  });

  it('creates toolbar element on show', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    expect(document.querySelector('[data-note-toolbar]')).not.toBeNull();
    toolbar.hide();
  });

  it('removes toolbar element on hide', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    toolbar.hide();
    expect(document.querySelector('[data-note-toolbar]')).toBeNull();
  });

  it('contains bold button', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const btn = toolbar.getElement()?.querySelector('[data-format="bold"]');
    expect(btn).not.toBeNull();
    toolbar.hide();
  });

  it('contains italic button', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const btn = toolbar.getElement()?.querySelector('[data-format="italic"]');
    expect(btn).not.toBeNull();
    toolbar.hide();
  });

  it('contains underline button', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const btn = toolbar.getElement()?.querySelector('[data-format="underline"]');
    expect(btn).not.toBeNull();
    toolbar.hide();
  });

  it('contains strikethrough button', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const btn = toolbar.getElement()?.querySelector('[data-format="strikethrough"]');
    expect(btn).not.toBeNull();
    toolbar.hide();
  });

  it('contains font size selector', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const select = toolbar.getElement()?.querySelector('select');
    expect(select).not.toBeNull();
    toolbar.hide();
  });

  it('font size selector has correct presets', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const select = toolbar.getElement()?.querySelector('select') as HTMLSelectElement | null;
    const values = Array.from(select?.options ?? []).map((o) => o.value);
    expect(values).toEqual(['14', '18', '24', '32']);
    toolbar.hide();
  });

  it('positions above note by default', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const el = toolbar.getElement();
    expect(el?.style.position).toBe('fixed');
    toolbar.hide();
  });

  it('executes bold command on button click', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true);
    const btn = toolbar.getElement()?.querySelector('[data-format="bold"]') as HTMLElement;
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(execSpy).toHaveBeenCalledWith('bold');
    execSpy.mockRestore();
    toolbar.hide();
  });

  it('prevents default on button pointerdown to keep focus', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const btn = toolbar.getElement()?.querySelector('[data-format="bold"]') as HTMLElement;
    const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
    btn.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    toolbar.hide();
  });

  it('hide is safe to call when not shown', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    expect(() => toolbar.hide()).not.toThrow();
  });

  it('updatePosition repositions the toolbar', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    toolbar.updatePosition();
    const el = toolbar.getElement();
    expect(el?.style.position).toBe('fixed');
    toolbar.hide();
  });

  it('uses the position provider instead of the editing node', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container, () => new DOMRect(80, 160, 120, 40));
    expect(toolbar.getElement()?.style.top).toBe('104px');
    toolbar.hide();
  });

  it('accepts custom font size presets', () => {
    const toolbar = new NoteToolbar(
      [
        { label: 'Tiny', size: 10 },
        { label: 'Huge', size: 48 },
      ],
      () => DEFAULT_BOARD_STRINGS,
    );
    toolbar.show(container);
    const select = toolbar.getElement()?.querySelector('select') as HTMLSelectElement | null;
    const values = Array.from(select?.options ?? []).map((o) => o.value);
    expect(values).toEqual(['10', '48']);
    const labels = Array.from(select?.options ?? []).map((o) => o.textContent);
    expect(labels).toEqual(['Tiny', 'Huge']);
    toolbar.hide();
  });

  it('format buttons have 44px minimum touch target', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const buttons = toolbar.getElement()?.querySelectorAll('button');
    if (!buttons) return;
    for (const btn of buttons) {
      expect(btn.style.minWidth).toBe('44px');
      expect(btn.style.height).toBe('44px');
    }
    toolbar.hide();
  });

  it('font size select has 44px height', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const select = toolbar.getElement()?.querySelector('select') as HTMLSelectElement | null;
    expect(select?.style.height).toBe('44px');
    toolbar.hide();
  });

  it('toolbar height is 52px', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const el = toolbar.getElement();
    expect(el?.style.height).toBe('52px');
    toolbar.hide();
  });

  it('applies font-size to the whole note when there is no text selection', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    const node = document.createElement('div');
    node.contentEditable = 'true';
    node.innerHTML = 'hello world';
    document.body.appendChild(node);
    window.getSelection()?.removeAllRanges();

    toolbar.show(node);
    const select = toolbar.getElement()?.querySelector('select') as HTMLSelectElement;
    select.value = '32';
    select.dispatchEvent(new Event('change'));

    expect(node.innerHTML).toContain('font-size: 32px');
    expect(node.textContent).toBe('hello world');
    toolbar.hide();
    node.remove();
  });

  it('button names', () => {
    const toolbar = new NoteToolbar(undefined, () => DEFAULT_BOARD_STRINGS);
    toolbar.show(container);
    const buttons = [...(toolbar.getElement()?.querySelectorAll('button') ?? [])];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Bold',
      'Italic',
      'Underline',
      'Strikethrough',
    ]);
    expect(buttons.map((b) => b.textContent)).toEqual(['B', 'I', 'U', 'S']);
    toolbar.hide();
    const german = new NoteToolbar(undefined, () =>
      resolveBoardStrings({ a11y: { bold: 'Fett' } }),
    );
    german.show(container);
    const bold = german.getElement()?.querySelector('[data-format="bold"]');
    expect(bold?.getAttribute('aria-label')).toBe('Fett');
    expect(bold?.getAttribute('title')).toBe('Fett');
    german.hide();
  });

  it('rtl: follows a right-to-left board', () => {
    const page = document.createElement('div');
    page.dir = 'rtl';
    document.body.appendChild(page);
    const toolbar = new NoteToolbar(
      undefined,
      () => DEFAULT_BOARD_STRINGS,
      () => page,
    );
    toolbar.show(container);
    const element = toolbar.getElement();
    expect(element?.dir).toBe('rtl');
    expect(element?.querySelector('select')?.style.marginInlineStart).toBe('4px');
    toolbar.hide();
    page.remove();
  });
});
