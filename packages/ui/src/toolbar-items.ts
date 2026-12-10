import type { Viewport } from '@fieldnotes/core';
import { DEFAULT_UI_STRINGS } from './strings';
import type { UiStrings } from './strings';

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
export function defaultToolbarItems(
  viewport: Viewport,
  strings: UiStrings = DEFAULT_UI_STRINGS,
): ToolbarItem[] {
  return ORDER.filter((name) => viewport.toolManager.getTool(name) !== undefined).map((name) => {
    if (name === 'select') {
      return {
        tool: name,
        variants: [
          {
            id: 'rect',
            label: strings.selectRectangle,
            icon: 'select',
            options: { marquee: 'rect' },
          },
          { id: 'lasso', label: strings.selectLasso, icon: 'lasso', options: { marquee: 'lasso' } },
        ],
      };
    }
    if (name === 'shape') {
      return {
        tool: name,
        variants: [
          {
            id: 'rectangle',
            label: strings.shapeRectangle,
            icon: 'rectangle',
            options: { shape: 'rectangle' },
          },
          {
            id: 'ellipse',
            label: strings.shapeEllipse,
            icon: 'ellipse',
            options: { shape: 'ellipse' },
          },
          { id: 'line', label: strings.shapeLine, icon: 'line', options: { shape: 'line' } },
        ],
      };
    }
    return { tool: name };
  });
}
