import { UI_STYLES } from './styles';

/** Internal. Throws `new Error('@fieldnotes/ui needs a document; call it in the browser')` without one. */
export function requireDocument(): Document {
  if (typeof document === 'undefined') {
    throw new Error('@fieldnotes/ui needs a document; call it in the browser');
  }
  return document;
}

/** Adds one <style data-fieldnotes-ui> to the document head or the shadow root; later calls do nothing. */
export function injectStyles(target: Document | ShadowRoot = requireDocument()): void {
  // `in`, not instanceof: a document from another frame has its own Document class.
  const doc = 'head' in target ? target : target.ownerDocument;
  const parent = 'head' in target ? target.head : target;
  if (parent.querySelector('style[data-fieldnotes-ui]')) return;
  const style = doc.createElement('style');
  style.setAttribute('data-fieldnotes-ui', '');
  style.textContent = UI_STYLES;
  parent.append(style);
}
