import { formatBinding } from '@fieldnotes/core';
import type { KeyStrings } from '@fieldnotes/core';

type Labels = readonly (readonly [string, string])[];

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
export function shortcutText(
  binding: string,
  mac: boolean,
  keys?: Partial<KeyStrings>,
): { hint: string; aria: string } {
  const aria: Labels = [
    ['ctrl', 'Control'],
    ['mod', mac ? 'Meta' : 'Control'],
    ['meta', 'Meta'],
    ['alt', 'Alt'],
    ['shift', 'Shift'],
  ];
  return {
    hint: formatBinding(binding, { mac, keys }),
    aria: format(binding, aria, ARIA_KEYS, '+'),
  };
}
