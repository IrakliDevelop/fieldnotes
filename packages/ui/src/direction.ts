/** Computed `direction` when the browser reports one; else the nearest `dir`, crossing shadow roots. */
export function isRtl(el: Element): boolean {
  const computed = getComputedStyle(el).direction;
  if (computed === 'rtl' || computed === 'ltr') return computed === 'rtl';
  // jsdom computes no direction, so walk the dir attributes instead.
  let node: Element | null = el;
  while (node) {
    const dir = node.getAttribute('dir');
    if (dir === 'rtl' || dir === 'ltr') return dir === 'rtl';
    const parent: Element | null = node.parentElement;
    const root = node.getRootNode();
    node = parent ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return false;
}
