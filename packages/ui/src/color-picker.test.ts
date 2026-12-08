import { afterEach, describe, expect, it } from 'vitest';
import { createColorPicker, DEFAULT_FILL_SWATCHES } from './color-picker';
import type { ColorPickerOptions } from './color-picker';

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

const mount = (options: Partial<ColorPickerOptions> = {}) => {
  const changes: string[] = [];
  const picker = createColorPicker({
    label: 'Stroke',
    onChange: (c) => changes.push(c),
    ...options,
  });
  document.body.append(picker.element);
  return { picker, changes };
};
const hexField = (root: HTMLElement) => {
  const found = root.querySelector<HTMLInputElement>('input.fieldnotes-ui-hex');
  if (!found) throw new Error('no hex field');
  return found;
};
const pressed = (root: HTMLElement) =>
  [...root.querySelectorAll('[aria-pressed="true"]')].map((b) => b.getAttribute('aria-label'));
const key = (target: Element, k: string) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

describe('createColorPicker', () => {
  it('reports one change per choice and shows the current colour', () => {
    const changes: string[] = [];
    const picker = createColorPicker({
      label: 'Fill',
      value: '#ffc9c9',
      allowNone: true,
      swatches: DEFAULT_FILL_SWATCHES,
      onChange: (c) => changes.push(c),
    });
    expect(picker.element.getAttribute('aria-label')).toBe('Fill');
    expect(pressed(picker.element)).toEqual(['#ffc9c9']);
    picker.element.querySelector<HTMLButtonElement>('[aria-label="None"]')?.click();
    const more = picker.element.querySelector<HTMLInputElement>('input[type="color"]');
    if (!more) throw new Error('no colour input');
    more.value = '#123456';
    more.dispatchEvent(new Event('input', { bubbles: true }));
    more.dispatchEvent(new Event('input', { bubbles: true }));
    more.dispatchEvent(new Event('change', { bubbles: true }));
    expect(changes).toEqual(['none', '#123456']);
  });

  it('builds the field, swatch and more-colour markup', () => {
    const { picker } = mount({ value: '#1E1E1E' });
    expect([...picker.element.classList].sort()).toEqual([
      'fieldnotes-ui',
      'fieldnotes-ui-color-picker',
      'fieldnotes-ui-field',
    ]);
    const first = picker.element.querySelector('button.fieldnotes-ui-swatch');
    expect(first?.getAttribute('title')).toBe('#1e1e1e');
    expect(first?.getAttribute('aria-pressed')).toBe('true');
    const chip = first?.querySelector<HTMLSpanElement>('span.fieldnotes-ui-swatch-chip');
    expect(chip?.style.background).toBe('rgb(30, 30, 30)');
    const more = picker.element.querySelector(
      'label.fieldnotes-ui-swatch.fieldnotes-ui-swatch-more',
    );
    expect(more?.querySelector('input[type="color"]')?.getAttribute('aria-label')).toBe(
      'More colours',
    );
    expect(picker.element.querySelectorAll('button.fieldnotes-ui-swatch')).toHaveLength(8);
    expect(hexField(picker.element).value).toBe('#1e1e1e');
    expect(hexField(picker.element).maxLength).toBe(7);
    expect(hexField(picker.element).getAttribute('aria-label')).toBe('Hex colour');
  });

  it('commits a short hex on Enter as lower-case #rrggbb', () => {
    const { picker, changes } = mount();
    const hex = hexField(picker.element);
    hex.value = '#ABC';
    key(hex, 'Enter');
    expect(changes).toEqual(['#aabbcc']);
    expect(hex.value).toBe('#aabbcc');
  });

  it('reports Enter and the change that follows on blur once', () => {
    const { picker, changes } = mount();
    const hex = hexField(picker.element);
    hex.value = '#123456';
    key(hex, 'Enter');
    hex.dispatchEvent(new Event('change', { bubbles: true }));
    expect(changes).toEqual(['#123456']);
  });

  it('does not report the value already shown', () => {
    const { picker, changes } = mount({ value: '#e03131' });
    const hex = hexField(picker.element);
    hex.value = '#E03131';
    hex.dispatchEvent(new Event('change', { bubbles: true }));
    expect(changes).toEqual([]);
  });

  it('restores the shown value for an invalid hex', () => {
    const { picker, changes } = mount({ value: '#e03131' });
    const hex = hexField(picker.element);
    hex.value = 'zzz';
    key(hex, 'Enter');
    expect(changes).toEqual([]);
    expect(hex.value).toBe('#e03131');
  });

  it('Escape restores the shown value and keeps focus', () => {
    const { picker, changes } = mount({ value: '#e03131' });
    const hex = hexField(picker.element);
    hex.focus();
    hex.value = '#000';
    key(hex, 'Escape');
    expect(hex.value).toBe('#e03131');
    expect(document.activeElement).toBe(hex);
    expect(changes).toEqual([]);
  });

  it('Enter and Escape in the hex field stay inside the picker', () => {
    const { picker } = mount({ value: '#e03131' });
    const reached: string[] = [];
    document.body.addEventListener('keydown', (event) => reached.push(event.key));
    const hex = hexField(picker.element);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    hex.dispatchEvent(enter);
    hex.dispatchEvent(escape);
    expect(enter.defaultPrevented).toBe(true);
    expect(escape.defaultPrevented).toBe(true);
    expect(reached).toEqual(['Enter']);
  });

  it('resets the colour input when the value is not a hex colour', () => {
    const { picker } = mount({ value: '#e03131' });
    const more = picker.element.querySelector<HTMLInputElement>('input[type="color"]');
    expect(more?.value).toBe('#e03131');
    picker.update({ label: 'Stroke', value: 'none', onChange: () => undefined });
    expect(more?.value).toBe('#000000');
  });

  it('update moves the pressed swatch and keeps a focused hex field', () => {
    const options: ColorPickerOptions = {
      label: 'Stroke',
      value: '#1e1e1e',
      onChange: () => undefined,
    };
    const picker = createColorPicker(options);
    document.body.append(picker.element);
    const hex = hexField(picker.element);
    hex.focus();
    hex.value = '#00';
    picker.update({ ...options, value: '#e03131' });
    expect(hex.value).toBe('#00');
    expect(pressed(picker.element)).toEqual(['#e03131']);
    expect(hexField(picker.element)).toBe(hex);
    expect(document.activeElement).toBe(hex);
  });

  it('update with no argument resets the optional options and keeps label and onChange', () => {
    const { picker, changes } = mount({
      label: 'Fill',
      allowNone: true,
      value: '#ffc9c9',
      theme: 'dark',
    });
    picker.update();
    expect(picker.element.querySelector('[aria-label="None"]')).toBeNull();
    expect(picker.element.getAttribute('aria-label')).toBe('Fill');
    expect(picker.element.querySelector('.fieldnotes-ui-field-label')?.textContent).toBe('Fill');
    expect(picker.element.hasAttribute('data-fieldnotes-theme')).toBe(false);
    expect(pressed(picker.element)).toEqual([]);
    picker.element.querySelector<HTMLButtonElement>('[aria-label="#e03131"]')?.click();
    expect(changes).toEqual(['#e03131']);
  });

  it('mixed shows the Mixed marker and presses nothing', () => {
    const { picker } = mount({ mixed: true, value: '#1e1e1e' });
    expect(picker.element.querySelector('.fieldnotes-ui-mixed')?.textContent).toBe('Mixed');
    expect(pressed(picker.element)).toEqual([]);
  });

  it('names a labelled swatch by its label', () => {
    const { picker, changes } = mount({ swatches: [{ color: '#000000', label: 'Ink' }] });
    const ink = picker.element.querySelector<HTMLButtonElement>('button[aria-label="Ink"]');
    expect(ink?.title).toBe('Ink');
    ink?.click();
    expect(changes).toEqual(['#000000']);
  });

  it('theme sets data-fieldnotes-theme', () => {
    const { picker } = mount({ theme: 'dark' });
    expect(picker.element.getAttribute('data-fieldnotes-theme')).toBe('dark');
  });

  it('takes string overrides', () => {
    const { picker } = mount({ allowNone: true, strings: { colorNone: 'Aucun' } });
    expect(
      picker.element.querySelector('.fieldnotes-ui-swatch-none')?.getAttribute('aria-label'),
    ).toBe('Aucun');
  });

  it('injects styles unless told not to', () => {
    mount({ injectStyles: false });
    expect(document.head.querySelector('style[data-fieldnotes-ui]')).toBeNull();
    mount();
    expect(document.head.querySelector('style[data-fieldnotes-ui]')).not.toBeNull();
  });

  it('builds in the given document', () => {
    const other = document.implementation.createHTMLDocument('other');
    const picker = createColorPicker({
      label: 'Stroke',
      document: other,
      onChange: () => undefined,
    });
    expect(picker.element.ownerDocument).toBe(other);
    expect(other.head.querySelector('style[data-fieldnotes-ui]')).not.toBeNull();
  });

  it('destroy removes the element and is safe twice', () => {
    const { picker } = mount();
    picker.destroy();
    picker.destroy();
    expect(picker.element.isConnected).toBe(false);
  });
});
