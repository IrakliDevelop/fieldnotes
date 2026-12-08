import { describe, expect, it } from 'vitest';
import { createButton } from './button';

describe('createButton', () => {
  it('renders the label text when no glyph has the icon id', () => {
    const button = createButton(document, { label: 'Lasso', icon: 'no-such-icon' });
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Lasso');
    expect(button.title).toBe('Lasso');
    expect(button.querySelector('.fieldnotes-ui-button-label')?.textContent).toBe('Lasso');
    expect(button.querySelector('svg')).toBeNull();
  });

  it('renders the icon and the hint', () => {
    const button = createButton(document, { label: 'Pencil', icon: 'pencil', hint: 'P' });
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.querySelector('.fieldnotes-ui-button-label')).toBeNull();
    expect(button.querySelector('.fieldnotes-ui-key')?.textContent).toBe('P');
  });
});
