type Labels = readonly (readonly [string, string])[];

// Mirrors core's formatBinding (palette-model.ts), which is not exported, so hints read the same.
const MAC_HINT: Labels = [
  ['ctrl', '⌃'],
  ['alt', '⌥'],
  ['shift', '⇧'],
  ['mod', '⌘'],
  ['meta', '⌘'],
];
const HINT: Labels = [
  ['ctrl', 'Ctrl'],
  ['mod', 'Ctrl'],
  ['alt', 'Alt'],
  ['shift', 'Shift'],
  ['meta', 'Win'],
];
const HINT_KEYS: Readonly<Record<string, string>> = {
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  ' ': 'Space',
  space: 'Space',
  escape: 'Esc',
  delete: 'Del',
  backspace: 'Backspace',
  enter: 'Enter',
  tab: 'Tab',
  home: 'Home',
  end: 'End',
  pageup: 'PgUp',
  pagedown: 'PgDn',
};
const ARIA_KEYS: Readonly<Record<string, string>> = {
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  ' ': 'Space',
  space: 'Space',
  escape: 'Escape',
  delete: 'Delete',
  backspace: 'Backspace',
  enter: 'Enter',
  tab: 'Tab',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
};

function format(
  binding: string,
  modifierLabels: Labels,
  keys: Readonly<Record<string, string>>,
  separator: string,
): string {
  const parts = new Set(binding.split('+'));
  const labels: string[] = [];
  for (const [modifier, label] of modifierLabels) {
    if (parts.delete(modifier)) labels.push(label);
  }
  const key = [...parts][0] ?? '';
  const keyLabel = Object.hasOwn(keys, key)
    ? keys[key]
    : key.charAt(0).toUpperCase() + key.slice(1);
  return [...labels, keyLabel].filter(Boolean).join(separator);
}

/** Internal. Core's palette uses the same test, so hints read the same in both. */
export const isMac = (): boolean => /Mac|iPhone|iPad|iPod/.test(navigator.platform);

/** Shows a binding such as `mod+shift+z` as the palette's key text and as `aria-keyshortcuts` names. */
export function shortcutText(binding: string, mac: boolean): { hint: string; aria: string } {
  const aria: Labels = [
    ['ctrl', 'Control'],
    ['mod', mac ? 'Meta' : 'Control'],
    ['meta', 'Meta'],
    ['alt', 'Alt'],
    ['shift', 'Shift'],
  ];
  const hintKeys = mac ? { ...HINT_KEYS, backspace: '⌫' } : HINT_KEYS;
  return {
    hint: format(binding, mac ? MAC_HINT : HINT, hintKeys, mac ? '' : '+'),
    aria: format(binding, aria, ARIA_KEYS, '+'),
  };
}
