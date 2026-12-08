import { describe, expect, it } from 'vitest';
import { shortcutText } from './shortcut-text';

describe('shortcutText', () => {
  it.each([
    ['v', false, { hint: 'V', aria: 'V' }],
    ['mod+z', false, { hint: 'Ctrl+Z', aria: 'Control+Z' }],
    ['mod+shift+z', true, { hint: 'Cmd+Shift+Z', aria: 'Meta+Shift+Z' }],
  ])('formats %s (mac %s)', (binding, mac, expected) => {
    expect(shortcutText(binding, mac)).toEqual(expected);
  });
});
