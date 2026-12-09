// Zero specificity (`:where`) so any host rule wins; the ::after ring paints above canvas and DOM layer.
const BOARD_STYLES =
  ':where(.fieldnotes-board:focus-visible){outline:none}' +
  ':where(.fieldnotes-board:focus-visible)::after{content:"";position:absolute;inset:0;' +
  'pointer-events:none;z-index:2147483647;' +
  'box-shadow:inset 0 0 0 var(--fieldnotes-focus-ring-width,2px) ' +
  'var(--fieldnotes-focus-ring,var(--fieldnotes-theme-focus-ring,#3730a3))}';

/** One <style data-fieldnotes-board> in the shadow root `root` belongs to, else its document's head. */
export function ensureBoardStyles(root: Node): void {
  const doc = root instanceof Document ? root : (root.ownerDocument ?? document);
  const target = root instanceof ShadowRoot ? root : doc.head;
  if (target.querySelector('style[data-fieldnotes-board]')) return;
  const style = doc.createElement('style');
  style.setAttribute('data-fieldnotes-board', '');
  style.textContent = BOARD_STYLES;
  target.append(style);
}
