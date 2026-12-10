// Zero specificity (`:where`) so any host rule on these class names wins.
const CONTEXT_MENU_STYLES =
  ':where(.fieldnotes-context-menu){' +
  'background:var(--fieldnotes-context-menu-bg,var(--fieldnotes-context-menu-theme-bg,#fff));' +
  'border:1px solid var(--fieldnotes-context-menu-border,var(--fieldnotes-context-menu-theme-border,#ccc));' +
  'color:var(--fieldnotes-context-menu-fg,var(--fieldnotes-context-menu-theme-fg,#1a1a1a))}' +
  ':where(.fieldnotes-context-menu-item){background:transparent;border:0;color:inherit;text-align:start}' +
  ':where(.fieldnotes-context-menu-item:hover,.fieldnotes-context-menu-item:focus-visible){' +
  'background:var(--fieldnotes-context-menu-active,var(--fieldnotes-context-menu-theme-active,#e0e0e0))}' +
  ':where(.fieldnotes-context-menu-item:focus-visible){' +
  'outline:2px solid var(--fieldnotes-context-menu-focus-ring,var(--fieldnotes-context-menu-theme-focus-ring,#3730a3));' +
  'outline-offset:-2px}';

/** Appends one <style data-fieldnotes-context-menu> to doc.head; later calls do nothing. */
export function ensureContextMenuStyles(doc: Document): void {
  if (doc.head.querySelector('style[data-fieldnotes-context-menu]')) return;
  const style = doc.createElement('style');
  style.setAttribute('data-fieldnotes-context-menu', '');
  style.textContent = CONTEXT_MENU_STYLES;
  doc.head.append(style);
}
