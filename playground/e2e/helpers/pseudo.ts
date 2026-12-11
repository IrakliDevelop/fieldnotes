import type { Page } from '@playwright/test';

/** Every checked string in `scopes`, as `<where>: <text>`, minus the listed exclusions. */
function collect(
  page: Page,
  scopes: readonly string[],
): Promise<{ where: string; text: string }[]> {
  return page.evaluate((selectors) => {
    // Their children are user content; only their own attributes are library text.
    const ATTRIBUTES_ONLY = '.fieldnotes-board, [data-fn-placeholder]';
    const SKIPPED_TEXT =
      '.fieldnotes-key, .fieldnotes-ui-key, [data-note-toolbar] [data-format], style, script';
    const ATTRIBUTES = [
      'aria-label',
      'title',
      'placeholder',
      'aria-description',
      'data-fn-placeholder',
    ];
    const HEX = /^#[0-9a-f]{3,8}$/i;
    const found: { where: string; text: string }[] = [];
    const name = (el: Element): string =>
      `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`;
    const add = (el: Element, where: string, text: string): void => {
      const trimmed = text.trim();
      if (!trimmed) return;
      // Hex colour captions in the colour picker are values, not words.
      if (HEX.test(trimmed) && el.closest('.fieldnotes-ui-color-picker')) return;
      found.push({ where, text: trimmed });
    };
    const attributes = (el: Element): void => {
      // A library item's name is content, as element text on the board is.
      if (el.matches('.fieldnotes-ui-library-item')) return;
      for (const attribute of ATTRIBUTES) {
        const value = el.getAttribute(attribute);
        if (value !== null) add(el, `${name(el)}[${attribute}]`, value);
      }
    };
    const seen = new Set<Element>();
    for (const scope of document.querySelectorAll(selectors.join(', '))) {
      if (seen.has(scope)) continue;
      seen.add(scope);
      attributes(scope);
      if (scope.matches(ATTRIBUTES_ONLY)) continue;
      const walker = document.createTreeWalker(
        scope,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node instanceof Element) {
          seen.add(node);
          attributes(node);
          continue;
        }
        const parent = node.parentElement;
        if (!parent || parent.closest(SKIPPED_TEXT)) continue;
        // A scene hit's excerpt is board content; its badge and every action row are library text.
        if (
          parent.closest('.fieldnotes-palette-option:has(.fieldnotes-palette-badge)') &&
          !parent.closest('.fieldnotes-palette-badge')
        )
          continue;
        add(parent, name(parent), node.textContent ?? '');
      }
    }
    return found;
  }, scopes);
}

const BRACKETED = /\[[^[\]]*\]/g;

/** True when, with every `[…]` run removed (nested ones too), no run of two letters is left. */
function passes(text: string): boolean {
  let rest = text;
  for (let next = rest.replace(BRACKETED, ''); next !== rest; next = rest.replace(BRACKETED, ''))
    rest = next;
  return !/\p{L}{2,}/u.test(rest);
}

/** Strings in `scopes` that fail the check rule: after removing `[…]` runs and key-chip text, a run of two or more letters remains. */
export async function unbracketed(page: Page, scopes: readonly string[]): Promise<string[]> {
  return (await collect(page, scopes))
    .filter(({ text }) => !passes(text))
    .map(({ where, text }) => `${where}: ${text}`);
}

/** The same strings that still contain a `[…]` run. */
export async function bracketed(page: Page, scopes: readonly string[]): Promise<string[]> {
  return (await collect(page, scopes))
    .filter(({ text }) => /\[[^[\]]*\]/.test(text))
    .map(({ where, text }) => `${where}: ${text}`);
}
