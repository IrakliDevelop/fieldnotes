import { describe, expect, it } from 'vitest';
import { UI_STYLES } from './styles';

function rules(): CSSRule[] {
  const style = document.createElement('style');
  style.textContent = UI_STYLES;
  document.head.append(style);
  const sheet = style.sheet;
  style.remove();
  if (!sheet) throw new Error('no sheet');
  return [...sheet.cssRules];
}

function styleRules(list: CSSRule[]): CSSStyleRule[] {
  return list.flatMap((rule) => {
    if (rule instanceof CSSStyleRule) return [rule];
    if (rule instanceof CSSMediaRule) return styleRules([...rule.cssRules]);
    throw new Error(`unexpected rule: ${rule.cssText}`);
  });
}

const COMPOUND = /^\.fieldnotes-ui(-[a-z-]+)?(\[[^\]]+\]|::?[a-z-]+(\([^)]*\))?)*$/;
const ICON = /^svg\[data-icon='[a-z-]+'\]$/;

// Each compound is a prefixed class or an icon below one, so element, id and global selectors fail.
function isScoped(selector: string): boolean {
  return selector.split(',').every((part) =>
    part
      .trim()
      .split(/\s*[\s>+~]\s*/)
      .every((c, i) => COMPOUND.test(c) || (i > 0 && ICON.test(c))),
  );
}

function themeVariables(rule: CSSStyleRule | undefined): string[] {
  if (!rule) return [];
  return [...rule.style].filter((name) => name.startsWith('--fieldnotes-ui-theme-')).sort();
}

const oneLine = (selector: string) => selector.replace(/\s+/g, ' ');
const DARK_SELECTOR =
  ".fieldnotes-ui[data-fieldnotes-theme='dark'], .fieldnotes-ui[data-fieldnotes-theme='dark'] .fieldnotes-ui:not([data-fieldnotes-theme])";

describe('UI_STYLES', () => {
  it('scopes every selector part to the fieldnotes-ui prefix', () => {
    const all = styleRules(rules());
    expect(all.length).toBeGreaterThan(5);
    for (const rule of all) expect(rule.selectorText).toSatisfy(isScoped);
  });

  it.each([
    '.fieldnotes-ui button',
    '.fieldnotes-ui #x',
    '.fieldnotes-uix',
    'div.fieldnotes-ui',
    "svg[data-icon='undo']",
  ])('the scope check rejects %s', (selector) => {
    expect(isScoped(selector)).toBe(false);
  });

  it('declares the same nine theme variables for light and dark', () => {
    const all = styleRules(rules());
    const light = themeVariables(all.find((r) => r.selectorText === '.fieldnotes-ui'));
    const dark = themeVariables(all.find((r) => oneLine(r.selectorText) === DARK_SELECTOR));
    expect(light).toEqual([
      '--fieldnotes-ui-theme-accent',
      '--fieldnotes-ui-theme-accent-ink',
      '--fieldnotes-ui-theme-border',
      '--fieldnotes-ui-theme-focus-ring',
      '--fieldnotes-ui-theme-hover',
      '--fieldnotes-ui-theme-ink',
      '--fieldnotes-ui-theme-ink-muted',
      '--fieldnotes-ui-theme-shadow',
      '--fieldnotes-ui-theme-surface',
    ]);
    expect(dark).toEqual(light);
  });

  it('draws every focus-visible outline from the focus ring variable', () => {
    const outlined = styleRules(rules()).filter(
      (r) => r.selectorText.includes(':focus-visible') && r.style.getPropertyValue('outline'),
    );
    expect(outlined).toHaveLength(4);
    for (const rule of outlined) {
      expect(rule.style.getPropertyValue('outline')).toBe(
        '2px solid var(--fieldnotes-ui-focus-ring, var(--fieldnotes-ui-board-focus-ring, var(--fieldnotes-ui-theme-focus-ring, #3730a3)))',
      );
    }
  });

  it('never declares the board focus ring, so a nested piece inherits it', () => {
    const declared = styleRules(rules()).filter((r) =>
      r.style.getPropertyValue('--fieldnotes-ui-board-focus-ring'),
    );
    expect(declared).toEqual([]);
  });

  it('rings the alt text field from the focus ring variable', () => {
    const rule = styleRules(rules()).find((r) =>
      r.selectorText.split(',').some((s) => s.trim() === '.fieldnotes-ui-alt:focus-visible'),
    );
    expect(rule?.style.getPropertyValue('outline')).toContain('var(--fieldnotes-ui-focus-ring');
  });

  it('stops every transition under reduced motion, from the media query and the board', () => {
    const all = styleRules(rules());
    const parts = (r: CSSStyleRule) => r.selectorText.split(',').map((s) => oneLine(s.trim()));
    const stopped = all.filter((r) => r.style.getPropertyValue('transition') === 'none');
    const media = stopped
      .filter(
        (r) =>
          r.parentRule instanceof CSSMediaRule &&
          r.parentRule.media.mediaText === '(prefers-reduced-motion: reduce)',
      )
      .flatMap(parts);
    const board = stopped.filter((r) => r.parentRule === null).flatMap(parts);
    const moving = all
      .filter((r) => {
        const transition = r.style.getPropertyValue('transition');
        return transition !== '' && transition !== 'none';
      })
      .flatMap(parts);
    expect(moving.length).toBeGreaterThan(0);
    for (const selector of moving) {
      expect(media).toContain(`.fieldnotes-ui:not([data-fieldnotes-motion='full']) ${selector}`);
      expect(board).toContain(`.fieldnotes-ui[data-fieldnotes-motion='reduced'] ${selector}`);
    }
  });

  it('gives a nested piece without its own theme the dark variables', () => {
    expect(styleRules(rules()).map((r) => oneLine(r.selectorText))).toContain(DARK_SELECTOR);
  });

  it('gives the layers panel one fixed width default', () => {
    const widths = styleRules(rules())
      .filter((r) => r.selectorText.includes('fieldnotes-ui-layers-panel'))
      .map((r) => r.style.getPropertyValue('width'))
      .filter((width) => width && width !== 'auto');
    expect(widths).toEqual(['var(--fieldnotes-ui-layers-width, 300px)']);
  });

  it('lets a library item scroll the grid vertically but never select text or open a callout', () => {
    const item = styleRules(rules()).find((r) => r.selectorText === '.fieldnotes-ui-library-item');
    expect(item?.style.getPropertyValue('touch-action')).toBe('pan-y');
    expect(item?.style.getPropertyValue('user-select')).toBe('none');
    // jsdom's CSSOM drops the prefixed property, so it is read from the text.
    expect(UI_STYLES).toMatch(/\n\.fieldnotes-ui-library-item \{[^}]*-webkit-touch-callout: none;/);
  });

  it('hides a hidden island or toggle in the editor', () => {
    const hidden = styleRules(rules()).filter(
      (r) => r.style.getPropertyValue('display') === 'none',
    );
    const selectors = hidden.flatMap((r) => r.selectorText.split(',').map((s) => s.trim()));
    expect(selectors).toEqual(
      expect.arrayContaining([
        '.fieldnotes-ui-editor > .fieldnotes-ui-island[hidden]',
        '.fieldnotes-ui-corner > .fieldnotes-ui-island[hidden]',
        '.fieldnotes-ui-panel-toggles > .fieldnotes-ui-button[hidden]',
      ]),
    );
  });

  it('keeps panels below the toolbar in every tier so a flyout is never covered', () => {
    const all = styleRules(rules());
    // Only top-level rules; a tier or media rule would leave another tier uncovered.
    const zIndexes = all
      .filter((r) => r.parentRule === null && r.style.getPropertyValue('z-index'))
      .flatMap((r) =>
        r.selectorText
          .split(',')
          .map((s) => [s.trim(), r.style.getPropertyValue('z-index')] as const),
      );
    expect(zIndexes).toEqual(
      expect.arrayContaining([
        ['.fieldnotes-ui-editor > .fieldnotes-ui-toolbar', '2'],
        ['.fieldnotes-ui-editor > .fieldnotes-ui-format-panel', '1'],
        ['.fieldnotes-ui-editor > .fieldnotes-ui-layers-panel', '1'],
      ]),
    );
    const tiered = zIndexes.filter(([selector]) => selector.includes('data-fieldnotes-ui-layout'));
    expect(tiered).toEqual([]);
  });

  it('presses an open panel toggle like a pressed button', () => {
    const pressed = styleRules(rules()).find((r) =>
      r.selectorText.includes(".fieldnotes-ui-button[aria-pressed='true']"),
    );
    expect(pressed?.selectorText.split(',').map((s) => oneLine(s.trim()))).toContain(
      ".fieldnotes-ui-panel-toggles > .fieldnotes-ui-button[aria-expanded='true']",
    );
  });

  it('lays out with logical properties except the centred wide toolbar, and mirrors undo and redo', () => {
    const physical =
      /(^|[\s;{])(left|right|padding-left|padding-right|margin-left|margin-right)\s*:/gm;
    expect([...UI_STYLES.matchAll(physical)].map((m) => m[0].trim())).toEqual(['left:']);
    expect(UI_STYLES).toContain('\n  left: 50%;\n  transform: translateX(-50%);');
    const mirror = styleRules(rules()).find((r) =>
      r.selectorText.includes(":dir(rtl) svg[data-icon='undo']"),
    );
    expect(mirror?.selectorText).toContain(":dir(rtl) svg[data-icon='redo']");
    expect(mirror?.style.getPropertyValue('transform')).toBe('scaleX(-1)');
  });

  it('places the theme switch through the corner, not as an editor child', () => {
    const selectors = styleRules(rules()).map((r) => r.selectorText);
    expect(selectors.join(',')).not.toContain('> .fieldnotes-ui-theme-switch');
    expect(selectors).toContain('.fieldnotes-ui-corner');
  });
});
