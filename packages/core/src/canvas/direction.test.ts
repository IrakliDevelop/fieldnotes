// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { isRtl } from './direction';

function mount(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

function computeDirection(direction: string): void {
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ direction } as CSSStyleDeclaration);
}

describe('isRtl', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it.each([
    ['<div dir="rtl"><span dir="ltr"><b></b></span></div>', false],
    ['<div dir="rtl"><b></b></div>', true],
    ['<div><b></b></div>', false],
  ])('walks to the nearest dir in %s when no direction is computed', (html, expected) => {
    const b = mount(html).querySelector('b');
    computeDirection('');
    expect(b && isRtl(b)).toBe(expected);
  });

  it('walks across a shadow root to its host', () => {
    const host = mount('<div dir="rtl"><span></span></div>').querySelector('span');
    const shadow = host?.attachShadow({ mode: 'open' });
    const b = document.createElement('b');
    shadow?.appendChild(b);
    computeDirection('');
    expect(isRtl(b)).toBe(true);
  });

  it('takes a CSS-only direction from computed style', () => {
    const b = mount('<b></b>').querySelector('b');
    computeDirection('rtl');
    expect(b && isRtl(b)).toBe(true);
  });

  it('lets a computed ltr win over an rtl dir above it', () => {
    const b = mount('<div dir="rtl"><b></b></div>').querySelector('b');
    computeDirection('ltr');
    expect(b && isRtl(b)).toBe(false);
  });
});
