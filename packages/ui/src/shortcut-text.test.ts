import { describe, expect, it } from 'vitest';
import { shortcutText } from './shortcut-text';

describe('shortcutText', () => {
  it.each([
    ['v', false, { hint: 'V', aria: 'V' }],
    ['mod+z', false, { hint: 'Ctrl+Z', aria: 'Control+Z' }],
    ['mod+shift+z', true, { hint: '⇧⌘Z', aria: 'Meta+Shift+Z' }],
  ])('formats %s (mac %s)', (binding, mac, expected) => {
    expect(shortcutText(binding, mac)).toEqual(expected);
  });

  // Expected hints are what core's formatBinding returns for the same input.
  it.each([
    ['v', 'V', 'V'],
    ['mod+z', 'Ctrl+Z', '⌘Z'],
    ['mod+shift+z', 'Ctrl+Shift+Z', '⇧⌘Z'],
    ['escape', 'Esc', 'Esc'],
    ['delete', 'Del', 'Del'],
    ['arrowleft', '←', '←'],
    ['pageup', 'PgUp', 'PgUp'],
    ['shift+alt+x', 'Alt+Shift+X', '⌥⇧X'],
  ])('shows %s as the command palette does', (binding, off, mac) => {
    expect(shortcutText(binding, false).hint).toBe(off);
    expect(shortcutText(binding, true).hint).toBe(mac);
  });

  it('prints key names from the given table and keeps the aria names', () => {
    expect(shortcutText('mod+z', false, { ctrl: 'Strg' })).toEqual({
      hint: 'Strg+Z',
      aria: 'Control+Z',
    });
  });

  it.each([
    ['escape', 'Escape'],
    ['arrowleft', 'ArrowLeft'],
    ['pagedown', 'PageDown'],
    ['space', 'Space'],
    ['shift+alt+x', 'Alt+Shift+X'],
  ])('names %s with aria-keyshortcuts key values', (binding, aria) => {
    expect(shortcutText(binding, false).aria).toBe(aria);
  });
});
