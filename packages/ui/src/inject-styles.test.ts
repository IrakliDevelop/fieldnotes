import { afterEach, describe, expect, it } from 'vitest';
import { injectStyles } from './inject-styles';
import { UI_STYLES } from './styles';

afterEach(() => {
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((s) => s.remove());
});

describe('injectStyles', () => {
  it('adds one style element to the document head across calls', () => {
    injectStyles();
    injectStyles(document);
    const styles = document.head.querySelectorAll('style[data-fieldnotes-ui]');
    expect(styles).toHaveLength(1);
    expect(styles[0]?.textContent).toBe(UI_STYLES);
  });

  it('gives a shadow root its own style element', () => {
    const root = document.createElement('div').attachShadow({ mode: 'open' });
    injectStyles(root);
    injectStyles(root);
    expect(root.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
    expect(document.head.querySelector('style[data-fieldnotes-ui]')).toBeNull();
  });

  it('injects into a document from another frame', () => {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    const doc = iframe.contentDocument;
    if (!doc) throw new Error('no frame document');
    injectStyles(doc);
    expect(doc.head.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
    iframe.remove();
  });
});
