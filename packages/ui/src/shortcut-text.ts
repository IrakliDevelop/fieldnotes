// [hint off Mac, hint on Mac, aria off Mac, aria on Mac]; other parts are capitalized.
const MODIFIERS = new Map<string, readonly [string, string, string, string]>([
  ['mod', ['Ctrl', 'Cmd', 'Control', 'Meta']],
  ['ctrl', ['Ctrl', 'Ctrl', 'Control', 'Control']],
  ['meta', ['Win', 'Cmd', 'Meta', 'Meta']],
]);

/** Shows a binding such as `mod+shift+z` as key text and as `aria-keyshortcuts` names. */
export function shortcutText(binding: string, mac: boolean): { hint: string; aria: string } {
  const parts = binding.split('+');
  const text = (offset: 0 | 2) =>
    parts
      .map((part) => {
        const names = MODIFIERS.get(part);
        if (names) return names[offset + (mac ? 1 : 0)];
        return part.charAt(0).toUpperCase() + part.slice(1);
      })
      .join('+');
  return { hint: text(0), aria: text(2) };
}
