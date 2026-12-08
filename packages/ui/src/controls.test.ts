import { describe, expect, it } from 'vitest';
import { createChoices, createField, createNumberField, createSlider } from './controls';
import { fill } from './strings';

function slider() {
  const commits: number[] = [];
  const s = createSlider(document, {
    label: 'Width',
    min: 1,
    max: 24,
    step: 1,
    onCommit: (v) => commits.push(v),
  });
  return { ...s, commits };
}

describe('createSlider', () => {
  it('commits a slider once, on change', () => {
    const { element, commits } = slider();
    for (const value of ['4', '9', '12']) {
      element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(commits).toEqual([]);
    element.dispatchEvent(new Event('change', { bubbles: true }));
    expect(commits).toEqual([12]);
  });

  it('builds a labelled range input', () => {
    const { element } = slider();
    expect(element.type).toBe('range');
    expect(element.className).toBe('fieldnotes-ui-slider');
    expect(element.getAttribute('aria-label')).toBe('Width');
  });

  it('show leaves the thumb alone while a press is in progress', () => {
    const { element, show } = slider();
    element.dispatchEvent(new Event('pointerdown'));
    element.value = '9';
    show(3);
    expect(element.value).toBe('9');
    element.dispatchEvent(new Event('change'));
    show(3);
    expect(element.value).toBe('3');
  });

  it.each(['pointerup', 'pointercancel'])(
    'a press ended by %s without change lets show sync',
    (type) => {
      const { element, show } = slider();
      element.dispatchEvent(new Event('pointerdown'));
      element.dispatchEvent(new Event(type));
      show(3);
      expect(element.value).toBe('3');
    },
  );

  it('show(undefined) leaves the value', () => {
    const { element, show } = slider();
    show(7);
    show(undefined);
    expect(element.value).toBe('7');
  });
});

describe('createNumberField', () => {
  function field() {
    const commits: number[] = [];
    const f = createNumberField(document, {
      label: 'Font size',
      min: 8,
      max: 200,
      placeholder: 'Mixed',
      onCommit: (v) => commits.push(v),
    });
    return { ...f, commits };
  }

  it('ignores a non-numeric value and restores the shown one', () => {
    const { element, show, commits } = field();
    show(16);
    element.value = 'abc';
    element.dispatchEvent(new Event('change'));
    expect(commits).toEqual([]);
    expect(element.value).toBe('16');
  });

  it.each([
    ['500', 200, '200'],
    ['1', 8, '8'],
  ])('clamps %s into range and shows it', (typed, committed, shown) => {
    const { element, commits } = field();
    element.value = typed;
    element.dispatchEvent(new Event('change'));
    expect(commits).toEqual([committed]);
    expect(element.value).toBe(shown);
  });

  it('show(undefined) empties it and shows the placeholder', () => {
    const { element, show } = field();
    show(16);
    show(undefined);
    expect(element.value).toBe('');
    expect(element.placeholder).toBe('Mixed');
    expect(element.type).toBe('number');
    expect(element.getAttribute('aria-label')).toBe('Font size');
  });
});

describe('createChoices', () => {
  it('presses exactly the shown value and none for undefined', () => {
    const picks: string[] = [];
    const choices = createChoices(
      document,
      [
        { label: 'Solid', value: 'solid' },
        { label: 'Dashed', value: 'dashed', text: '- -' },
      ],
      (v) => picks.push(v),
    );
    const buttons = [...choices.element.querySelectorAll('button')];
    expect(buttons.map((b) => [b.getAttribute('aria-label'), b.textContent])).toEqual([
      ['Solid', 'Solid'],
      ['Dashed', '- -'],
    ]);
    choices.show('dashed');
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    choices.show(undefined);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false']);
    buttons[0]?.click();
    expect(picks).toEqual(['solid']);
  });
});

describe('createField', () => {
  it('setMixed adds and removes the marker', () => {
    const field = createField(document, 'Stroke');
    expect(field.element.getAttribute('role')).toBe('group');
    expect(field.element.getAttribute('aria-label')).toBe('Stroke');
    expect(field.element.querySelector('.fieldnotes-ui-field-label')?.textContent).toBe('Stroke');
    field.setMixed(true, 'Mixed');
    expect(field.element.hasAttribute('data-mixed')).toBe(true);
    expect(field.element.querySelector('.fieldnotes-ui-mixed')?.textContent).toBe('Mixed');
    field.setMixed(false, 'Mixed');
    expect(field.element.hasAttribute('data-mixed')).toBe(false);
    expect(field.element.querySelector('.fieldnotes-ui-mixed')).toBeNull();
  });
});

describe('fill', () => {
  it('replaces placeholders', () => {
    expect(fill('Hide {name}', { name: 'Ink' })).toBe('Hide Ink');
    expect(fill('Layer {n}', { n: 3 })).toBe('Layer 3');
  });

  it('keeps a token with no value', () => {
    expect(fill('{x}', {})).toBe('{x}');
  });
});
