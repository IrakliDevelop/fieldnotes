// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureBoardStyles } from './board-styles';

afterEach(() => {
  document.head.querySelectorAll('style[data-fieldnotes-board]').forEach((s) => s.remove());
  document.body.replaceChildren();
});

describe('ensureBoardStyles', () => {
  it('appends one stylesheet to the document head however often it runs', () => {
    ensureBoardStyles(document);
    ensureBoardStyles(document);
    expect(document.head.querySelectorAll('style[data-fieldnotes-board]').length).toBe(1);
  });

  it('puts the stylesheet in the shadow root that holds the container', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const container = document.createElement('div');
    shadow.append(container);
    ensureBoardStyles(container.getRootNode());
    expect(shadow.querySelectorAll('style[data-fieldnotes-board]').length).toBe(1);
    expect(document.head.querySelector('style[data-fieldnotes-board]')).toBeNull();
  });

  it("creates the style element with the root's own document", () => {
    const doc = document.implementation.createHTMLDocument();
    const host = doc.createElement('div');
    doc.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const create = vi.spyOn(doc, 'createElement');
    ensureBoardStyles(shadow);
    expect(create).toHaveBeenCalledWith('style');
  });

  it("puts the stylesheet in the head of the root's own document", () => {
    const doc = document.implementation.createHTMLDocument();
    const container = doc.createElement('div');
    doc.body.append(container);
    ensureBoardStyles(container.getRootNode());
    expect(doc.head.querySelectorAll('style[data-fieldnotes-board]').length).toBe(1);
    expect(document.head.querySelector('style[data-fieldnotes-board]')).toBeNull();
  });

  it("puts the stylesheet in the head of another window's document", () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const doc = frame.contentDocument;
    if (!doc) throw new Error('Missing iframe document');
    ensureBoardStyles(doc);
    expect(doc.head.querySelectorAll('style[data-fieldnotes-board]').length).toBe(1);
    expect(document.head.querySelector('style[data-fieldnotes-board]')).toBeNull();
  });

  it('gives every rule zero specificity so a host rule wins', () => {
    ensureBoardStyles(document);
    const style = document.head.querySelector<HTMLStyleElement>('style[data-fieldnotes-board]');
    const rules = [...(style?.sheet?.cssRules ?? [])];
    expect(rules.length).toBe(2);
    for (const rule of rules) {
      expect((rule as CSSStyleRule).selectorText.startsWith(':where(')).toBe(true);
    }
  });

  it('reads the ring colour and width from host, then theme, variables', () => {
    ensureBoardStyles(document);
    const text = document.head.querySelector('style[data-fieldnotes-board]')?.textContent;
    expect(text).toContain(
      'var(--fieldnotes-focus-ring,var(--fieldnotes-theme-focus-ring,#3730a3))',
    );
    expect(text).toContain('var(--fieldnotes-focus-ring-width,2px)');
  });
});
