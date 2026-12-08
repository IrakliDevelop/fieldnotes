import type { ElementStyle } from '../elements/element-style';

/** The tool option name that carries each supported `ElementStyle` key. */
export type ToolStyleMap = Partial<Record<keyof ElementStyle, string>>;

/** The default tool label: `pencil` gives `Pencil tool`. */
export function toolLabel(name: string): string {
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} tool`;
}

/** Reads the mapped style keys whose option is set. */
export function readToolStyle(options: object, map: ToolStyleMap): Partial<ElementStyle> {
  const values = new Map<string, unknown>(Object.entries(options));
  const style: Record<string, unknown> = {};
  for (const [key, option] of Object.entries(map)) {
    const value = option === undefined ? undefined : values.get(option);
    if (value !== undefined) style[key] = value;
  }
  return style;
}

/** Renames the supported keys of a style patch to tool options; other keys are dropped. */
export function toToolOptions(
  patch: Partial<ElementStyle>,
  map: ToolStyleMap,
): Record<string, unknown> {
  const values = new Map<string, unknown>(Object.entries(patch));
  const options: Record<string, unknown> = {};
  for (const [key, option] of Object.entries(map)) {
    const value = values.get(key);
    if (option !== undefined && value !== undefined) options[option] = value;
  }
  return options;
}
