import { DEFAULT_BOARD_STRINGS } from './board-strings';
import type { KeyStrings } from './board-strings';

/** A shortcut-map binding as key text; `mac` (default false) prints ⌃⌥⇧⌘ and ⌫, `keys` names the rest. */
export function formatBinding(
  binding: string,
  options?: { mac?: boolean; keys?: Partial<KeyStrings> },
): string {
  const mac = options?.mac ?? false;
  // Skips undefined so a host's `{ ctrl: undefined }` never blanks a default.
  const given = Object.entries(options?.keys ?? {}).filter(([, value]) => value !== undefined);
  const k: KeyStrings = { ...DEFAULT_BOARD_STRINGS.keys, ...Object.fromEntries(given) };
  const modifiers = new Set(binding.split('+'));
  const labels: string[] = [];
  const modifierLabels: readonly (readonly [string, string])[] = mac
    ? [
        ['ctrl', '⌃'],
        ['alt', '⌥'],
        ['shift', '⇧'],
        ['mod', '⌘'],
        ['meta', '⌘'],
      ]
    : [
        ['ctrl', k.ctrl],
        ['mod', k.ctrl],
        ['alt', k.alt],
        ['shift', k.shift],
        ['meta', k.meta],
      ];
  for (const [modifier, label] of modifierLabels) {
    if (modifiers.delete(modifier)) labels.push(label);
  }
  const key = [...modifiers][0] ?? '';
  const names: Record<string, string> = {
    arrowleft: '←',
    arrowright: '→',
    arrowup: '↑',
    arrowdown: '↓',
    ' ': k.space,
    space: k.space,
    escape: k.escape,
    delete: k.delete,
    backspace: mac ? '⌫' : k.backspace,
    enter: k.enter,
    tab: k.tab,
    home: k.home,
    end: k.end,
    pageup: k.pageup,
    pagedown: k.pagedown,
  };
  const keyLabel =
    names[key] ?? (key.length === 1 ? key.toUpperCase() : key[0]?.toUpperCase() + key.slice(1));
  return [...labels, keyLabel].filter(Boolean).join(mac ? '' : '+');
}
