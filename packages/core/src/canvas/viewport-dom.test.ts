// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
  applyBoardTheme,
  createWrapper,
  createCanvas,
  createDomLayer,
  createPaintStack,
} from './viewport-dom';
import { resolveTheme } from './theme';

describe('viewport-dom', () => {
  it('createWrapper is a relative, overflow-hidden div', () => {
    const el = createWrapper(document);
    expect(el.tagName).toBe('DIV');
    expect(el.style.position).toBe('relative');
    expect(el.style.overflow).toBe('hidden');
  });
  it('createWrapper marks the board so the focus ring stylesheet applies', () => {
    const el = createWrapper(document);
    expect(el.classList.contains('fieldnotes-board')).toBe(true);
    expect(document.head.querySelector('style[data-fieldnotes-board]')).not.toBeNull();
  });
  it('applyBoardTheme sets the theme mark and the focus ring colour', () => {
    const el = createWrapper(document);
    applyBoardTheme(el, resolveTheme('dark'));
    expect(el.dataset.fieldnotesTheme).toBe('dark');
    expect(el.style.getPropertyValue('--fieldnotes-theme-focus-ring')).toBe('#a5b4fc');
    applyBoardTheme(el, resolveTheme({ base: 'light', tokens: { focusRing: '#ff0000' } }));
    expect(el.dataset.fieldnotesTheme).toBe('light');
    expect(el.style.getPropertyValue('--fieldnotes-theme-focus-ring')).toBe('#ff0000');
  });
  it('createCanvas is an absolutely-positioned canvas', () => {
    const el = createCanvas();
    expect(el.tagName).toBe('CANVAS');
    expect(el.style.position).toBe('absolute');
  });
  it('createDomLayer is a non-interactive camera-transformed overlay', () => {
    const el = createDomLayer();
    expect(el.tagName).toBe('DIV');
    expect(el.style.pointerEvents).toBe('none');
    expect(el.style.transformOrigin).toBe('0 0');
  });
  it('createPaintStack is an untransformed internal stack root', () => {
    const el = createPaintStack();
    expect(el.dataset['fieldnotesPaintStack']).toBe('');
    expect(el.style.transformOrigin).toBe('');
  });
  it('content stays ltr', () => {
    expect(createDomLayer().dir).toBe('ltr');
    expect(createPaintStack().dir).toBe('ltr');
  });
});
