import type { Viewport } from '@fieldnotes/core';

/** One choice in a tool's flyout. */
export interface ToolVariant {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  /** Passed to the tool's setOptions when picked. */
  readonly options: object;
}

/** A toolbar entry: a tool button, an action button or a separator. */
export type ToolbarItem =
  | {
      readonly tool: string;
      /** Runs before activation by click or key on the button; false cancels. */
      readonly beforeActivate?: () => boolean | Promise<boolean>;
      /** Two or more: the button opens a flyout. */
      readonly variants?: readonly ToolVariant[];
    }
  | { readonly action: string }
  | { readonly separator: true };

const SELECT_VARIANTS: readonly ToolVariant[] = [
  { id: 'rect', label: 'Rectangle selection', icon: 'select', options: { marquee: 'rect' } },
  { id: 'lasso', label: 'Lasso selection', icon: 'lasso', options: { marquee: 'lasso' } },
];

const SHAPE_VARIANTS: readonly ToolVariant[] = [
  { id: 'rectangle', label: 'Rectangle', icon: 'rectangle', options: { shape: 'rectangle' } },
  { id: 'ellipse', label: 'Ellipse', icon: 'ellipse', options: { shape: 'ellipse' } },
  { id: 'line', label: 'Line', icon: 'line', options: { shape: 'line' } },
];

// `image` is left out: it needs a host-supplied source through beforeActivate.
const ORDER = [
  'select',
  'hand',
  'pencil',
  'eraser',
  'arrow',
  'shape',
  'text',
  'note',
  'frame',
  'laser',
  'ping',
];

/** The built-in tools that are registered on the viewport, in toolbar order. */
export function defaultToolbarItems(viewport: Viewport): ToolbarItem[] {
  return ORDER.filter((name) => viewport.toolManager.getTool(name) !== undefined).map((name) => {
    if (name === 'select') return { tool: name, variants: SELECT_VARIANTS };
    if (name === 'shape') return { tool: name, variants: SHAPE_VARIANTS };
    return { tool: name };
  });
}
