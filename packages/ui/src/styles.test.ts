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

function themeVariables(rule: CSSStyleRule | undefined): string[] {
  if (!rule) return [];
  return [...rule.style].filter((name) => name.startsWith('--fieldnotes-ui-theme-')).sort();
}

describe('UI_STYLES', () => {
  it('scopes every selector part to the fieldnotes-ui prefix', () => {
    const all = styleRules(rules());
    expect(all.length).toBeGreaterThan(5);
    for (const rule of all) {
      for (const part of rule.selectorText.split(',')) {
        expect(part.trim()).toMatch(/^\.fieldnotes-ui/);
      }
    }
  });

  it('declares the same eight theme variables for light and dark', () => {
    const all = styleRules(rules());
    const light = themeVariables(all.find((r) => r.selectorText === '.fieldnotes-ui'));
    const dark = themeVariables(
      all.find((r) => r.selectorText === ".fieldnotes-ui[data-fieldnotes-theme='dark']"),
    );
    expect(light).toEqual([
      '--fieldnotes-ui-theme-accent',
      '--fieldnotes-ui-theme-accent-ink',
      '--fieldnotes-ui-theme-border',
      '--fieldnotes-ui-theme-hover',
      '--fieldnotes-ui-theme-ink',
      '--fieldnotes-ui-theme-ink-muted',
      '--fieldnotes-ui-theme-shadow',
      '--fieldnotes-ui-theme-surface',
    ]);
    expect(dark).toEqual(light);
  });
});
