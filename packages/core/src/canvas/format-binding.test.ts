import { describe, expect, it } from 'vitest';
import { formatBinding } from './format-binding';

describe('formatBinding', () => {
  it.each([
    ['mod+k', true, '⌘K'],
    ['mod+k', false, 'Ctrl+K'],
    ['mod+shift+z', true, '⇧⌘Z'],
    ['mod+shift+z', false, 'Ctrl+Shift+Z'],
    ['alt+mod+x', false, 'Ctrl+Alt+X'],
    ['ctrl+alt+shift+meta+x', false, 'Ctrl+Alt+Shift+Win+X'],
    ['ctrl+alt+x', true, '⌃⌥X'],
    ['shift+1', false, 'Shift+1'],
    ['arrowleft', false, '←'],
    [' ', false, 'Space'],
    ['space', false, 'Space'],
    ['escape', false, 'Esc'],
    ['backspace', true, '⌫'],
    ['backspace', false, 'Backspace'],
    ['pagedown', false, 'PgDn'],
    ['?', false, '?'],
    ['mod+]', false, 'Ctrl+]'],
    ['meta+k', false, 'Win+K'],
    ['enter', false, 'Enter'],
    ['shift+', false, 'Shift'],
    ['constructor', false, 'Constructor'],
  ])('renders %s on mac=%s as %s', (binding, mac, expected) => {
    expect(formatBinding(binding, { mac })).toBe(expected);
  });

  it('prints English key names with no options', () => {
    expect(formatBinding('mod+shift+z')).toBe('Ctrl+Shift+Z');
    expect(formatBinding('meta+k')).toBe('Win+K');
  });

  it('prints translated key names, falling back per key', () => {
    expect(formatBinding('mod+shift+z', { keys: { ctrl: 'Strg', shift: 'Umschalt' } })).toBe(
      'Strg+Umschalt+Z',
    );
    expect(formatBinding('backspace', { keys: { backspace: 'Rücktaste' } })).toBe('Rücktaste');
    expect(formatBinding('alt+space', { keys: { alt: 'Option', space: 'Leertaste' } })).toBe(
      'Option+Leertaste',
    );
    expect(formatBinding('arrowleft', { keys: { home: 'Pos1' } })).toBe('←');
  });

  it('keeps Mac modifier symbols and ⌫ but translates other keys on mac', () => {
    expect(formatBinding('mod+shift+z', { mac: true, keys: { ctrl: 'Strg' } })).toBe('⇧⌘Z');
    expect(formatBinding('escape', { mac: true, keys: { escape: 'Échap' } })).toBe('Échap');
    expect(formatBinding('backspace', { mac: true, keys: { backspace: 'Rücktaste' } })).toBe('⌫');
  });
});
