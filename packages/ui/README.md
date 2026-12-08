# @fieldnotes/ui

Editor controls for a [Field Notes](https://github.com/IrakliDevelop/fieldnotes) board: a toolbar
with the registered tools, a zoom bar with undo and redo, and a light, dark and system theme switch.
Each piece is plain DOM that runs through the viewport's actions, so a button does what the
matching shortcut or command palette entry does. `mountEditor` places all three over the board and
moves them as the container's width changes. The package has no runtime dependencies and runs
nothing at import.

## Install

```bash
pnpm add @fieldnotes/ui @fieldnotes/core
```

Requires `@fieldnotes/core >=0.112.0 <1.0.0`.

## Quick start

```ts
import { Viewport, createDefaultTools } from '@fieldnotes/core';
import { mountEditor } from '@fieldnotes/ui';

const container = document.getElementById('board');
if (!container) throw new Error('Missing #board');
const viewport = new Viewport(container, { tools: createDefaultTools() });
const editor = mountEditor(viewport, container);
```

`mountEditor` appends one root to `container` and sets `position: relative` on the container when
its computed position is `static`. A detached container has no computed position, so set
`position` yourself when you mount before the container is in the document. `destroy()` restores
the container's previous inline `position`.

The layout follows the container's width. Wide (901px or more with a fine pointer): toolbar top
centre, zoom bar bottom left. Narrow (601px to 900px, or a coarse pointer): toolbar at the bottom,
zoom bar top left with only fit, undo and redo. Compact (600px or less): as narrow, with a tighter
theme switch. The theme switch sits top right in every layout. The root carries the current tier in
`data-fieldnotes-ui-layout`.

Options pick the pieces and pass each one its options. `false` leaves a piece out; the returned
`toolbar`, `zoomBar` and `themeSwitch` are then `null`. Options set on `mountEditor` itself
(`strings`, `injectStyles`, `styleRoot`) apply to every piece that does not set its own.
`update(options)` replaces all of them.

```ts
const editor = mountEditor(viewport, container, {
  themeSwitch: false,
  toolbar: { strings: { toolbar: 'Drawing tools' } },
});
editor.update({ themeSwitch: {} });
editor.destroy();
```

## The pieces

Each piece is created against a viewport and returned as `{ element, update, destroy }`. You place
`element` yourself. `update(options)` replaces the piece's options and re-renders it; `update()`
with no argument resets it to the defaults. `destroy()` removes the element, its listeners and its
subscriptions, and is safe to call twice. A piece also destroys itself when the viewport is
destroyed.

```ts
import { createThemeSwitch, createToolbar, createZoomBar } from '@fieldnotes/ui';

const toolbar = createToolbar(viewport);
const zoomBar = createZoomBar(viewport);
const themeSwitch = createThemeSwitch(viewport, { themes: ['light', 'dark', 'system'] });
document.getElementById('chrome')?.append(toolbar.element, zoomBar.element, themeSwitch.element);
```

- `createToolbar(viewport, options?)`: one button per item, `aria-pressed` on the active tool, and
  the shortcut as a hint in the button's corner and in its title. The hint is the action's first
  binding, with keys written the way the command palette writes them: `edit.undo` reads `⌘Z` on a
  Mac and `Ctrl+Z` elsewhere.
- `createZoomBar(viewport, options?)`: zoom out, the zoom percentage (press it to reset to 100%),
  zoom in, zoom to fit, undo and redo. Undo and redo are disabled when the history has no step to
  take.
- `createThemeSwitch(viewport, options?)`: three radios that call `viewport.setTheme`. `themes`
  replaces the three choices with any three theme specs, in light, dark, system order, and the
  radio whose spec is current is checked.

## Toolbar items

Without `items`, the toolbar shows `defaultToolbarItems(viewport)`: the built-in tools that are
registered, in a fixed order (select, hand, pencil, eraser, arrow, shape, text, note, frame, laser,
ping), with a rectangle, ellipse and line flyout on the shape tool. That list is re-read when a
tool registers. `image` is not in it, because the image tool needs a source from the host.

An item is a tool, an action or a separator. An item whose tool or action is not registered is
skipped and appears once it registers. A tool unregistered after mount keeps its button until the
next render or `update()`.

```ts
import { ImageTool } from '@fieldnotes/core';
import { createToolbar, defaultToolbarItems } from '@fieldnotes/ui';

const image = new ImageTool();
viewport.toolManager.register(image);

const toolbar = createToolbar(viewport, {
  items: [
    ...defaultToolbarItems(viewport),
    { tool: 'measure' }, // appears once a `measure` tool is registered
    {
      tool: 'pencil',
      variants: [
        { id: 'fine', label: 'Fine pen', icon: 'pencil', options: { width: 2 } },
        { id: 'bold', label: 'Bold pen', icon: 'highlighter', options: { width: 8 } },
      ],
    },
    {
      tool: 'image',
      beforeActivate: () => {
        const src = prompt('Image URL');
        if (!src) return false;
        image.setSrc(src);
        return true;
      },
    },
    { separator: true },
    { action: 'edit.delete' },
  ],
});
```

- `{ tool: 'measure' }` shows a button for any tool registered under that name, here the
  `MeasureTool` from `@fieldnotes/vtt`. Its label and icon come from the tool's `label` and `icon`,
  read from the first tool registered under the name. `MeasureTool` sets neither, so the button
  reads "Measure tool" until a `measure` glyph is registered (see [Icons](#icons)).
- `variants` with two or more entries turns the button into a flyout. Pressing the button activates
  the tool and opens the flyout; picking a variant passes its `options` to the tool's `setOptions`.
  The button shows the icon of the variant that matches the tool's current options.
- `beforeActivate` runs before a press or key on the button activates the tool, and may return a
  promise. When it returns `false` or rejects, the active tool and its options do not change. Only
  the latest activation finishes, so a slow gate cannot override a later press. Shortcuts and the
  command palette do not run it.
- `{ action: id }` runs the action and is disabled while the action reports itself disabled;
  `edit.undo` and `edit.redo` follow the history instead (`canUndo`, `canRedo`).

## Theming

Every root carries the class `fieldnotes-ui`, `data-fieldnotes-theme="light"` or `"dark"` from the
board's resolved theme, and a matching `color-scheme`. Each colour and the shadow read the host
variable first, then the package's theme value, then the light literal. `radius`, `control-radius`,
`gap` and `font` have no theme value: the host variable, then the literal. Set a host variable on
the container or any other ancestor to use it in both themes, or scope it to one theme:

```css
.my-board {
  --fieldnotes-ui-radius: 6px;
}
.my-board .fieldnotes-ui[data-fieldnotes-theme='dark'] {
  --fieldnotes-ui-surface: #1e1e22;
}
```

| Variable                         | Light                                                   | Dark                                                      |
| -------------------------------- | ------------------------------------------------------- | --------------------------------------------------------- |
| `--fieldnotes-ui-surface`        | `#ffffff`                                               | `#2a2b30`                                                 |
| `--fieldnotes-ui-border`         | `#e4e4e7`                                               | `#4b4b4b`                                                 |
| `--fieldnotes-ui-hover`          | `#fafaf9`                                               | `#3b3d42`                                                 |
| `--fieldnotes-ui-ink`            | `#18181b`                                               | `#e8eaed`                                                 |
| `--fieldnotes-ui-ink-muted`      | `#71717a`                                               | `#9aa0a6`                                                 |
| `--fieldnotes-ui-accent`         | `#e0e7ff`                                               | `#1c3a5e`                                                 |
| `--fieldnotes-ui-accent-ink`     | `#3730a3`                                               | `#a5b4fc`                                                 |
| `--fieldnotes-ui-shadow`         | `0 1px 2px rgb(0 0 0 / 6%), 0 4px 16px rgb(0 0 0 / 8%)` | `0 1px 2px rgb(0 0 0 / 40%), 0 4px 16px rgb(0 0 0 / 50%)` |
| `--fieldnotes-ui-radius`         | `12px`                                                  | `12px`                                                    |
| `--fieldnotes-ui-control-radius` | `8px`                                                   | `8px`                                                     |
| `--fieldnotes-ui-gap`            | `12px`                                                  | `12px`                                                    |
| `--fieldnotes-ui-font`           | `14px/1.4 system-ui, sans-serif`                        | `14px/1.4 system-ui, sans-serif`                          |

The class names are stable, so CSS written against them keeps working across releases:
`fieldnotes-ui`, `fieldnotes-ui-island`, `fieldnotes-ui-button`, `fieldnotes-ui-button-label`,
`fieldnotes-ui-key` (the shortcut hint), `fieldnotes-ui-separator`, `fieldnotes-ui-toolbar`,
`fieldnotes-ui-toolbar-strip`, `fieldnotes-ui-flyout`, `fieldnotes-ui-zoom-bar`,
`fieldnotes-ui-zoom-step`, `fieldnotes-ui-theme-switch` and `fieldnotes-ui-editor`. Every selector
in the stylesheet carries the `fieldnotes-ui` prefix; there are no element selectors and no resets.

## Styles without injection

By default the first piece adds one `<style data-fieldnotes-ui>` to the document head. For a strict
content security policy, turn that off and link the same CSS as a file:

```ts
import '@fieldnotes/ui/styles.css';

mountEditor(viewport, container, { injectStyles: false });
```

For a board inside a shadow root, pass `styleRoot` so the style goes into the shadow root.
`mountEditor` does this on its own when the container is inside one.

```ts
createToolbar(viewport, { styleRoot: shadowRoot });
```

`UI_STYLES` is the stylesheet as a string, and `injectStyles(target)` adds it to a document or
shadow root once, for hosts that manage style tags themselves.

## Icons

Built-in glyphs cover the built-in tools, the shape variants, `highlighter`, `image`, undo, redo,
the zoom controls and the theme choices. `registerIcons` adds or replaces glyphs by id for one
document; a glyph is SVG path data for a 24×24 stroked icon. A tool or action whose `icon` id has no
glyph shows its label as text.

```ts
import { registerIcons } from '@fieldnotes/ui';

registerIcons({ measure: 'M2 12h20 M6 8v8 M18 8v8' });
```

Register glyphs before mounting. A mounted toolbar or theme switch picks them up on its next
render or `update()`.

The built-in icon path data is adapted from [Lucide](https://lucide.dev):

```text
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any purpose with or without
fee is hereby granted, provided that the above copyright notice and this permission notice appear
in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
OF THIS SOFTWARE.
```

## Strings

The labels the package writes itself come from `UiStrings`. Pass `strings` to a piece or to
`mountEditor` to override any of them; `DEFAULT_UI_STRINGS` holds the English defaults. Tool and
action labels come from core (the tool's `label`, the action's `label`), so they match the command
palette.

| Key           | Default            | Used for                           |
| ------------- | ------------------ | ---------------------------------- |
| `toolbar`     | `Tools`            | The toolbar's accessible name      |
| `zoomBar`     | `Zoom and history` | The zoom bar's accessible name     |
| `themeSwitch` | `Theme`            | The theme switch's accessible name |
| `themeLight`  | `Light theme`      | The light radio                    |
| `themeDark`   | `Dark theme`       | The dark radio                     |
| `themeSystem` | `System theme`     | The system radio                   |

```ts
createThemeSwitch(viewport, { strings: { themeSystem: 'Match my device' } });
```

## Keyboard

- The toolbar is one tab stop on the active tool. Left and right arrows move between buttons, Home
  and End jump to the first and last, and Tab leaves the toolbar.
- In a flyout, up and down arrows move between variants, and Escape closes it and returns focus to
  the button.
- In the theme switch, left and right arrows move between the radios and apply the theme.
- Board shortcuts keep working while a button has focus: `p` switches to the pencil. Inside a piece,
  Tab and the arrow keys belong to the piece, so they move focus instead of cycling or nudging the
  selection. A text field inside a piece does not fire shortcuts.

## Stacking

The `mountEditor` root is `position: absolute; inset: 0; z-index: 2147483647`, the same z-index as
the board's layer of HTML elements, and is appended after the board, so the controls paint above
HTML elements on the board. The root ignores pointer events and each island takes them back, so the
board stays drawable around the controls. A press that starts on a control draws nothing.

A host placing single pieces owns their stacking: position each `element` and give it a z-index that
keeps it above the board's HTML elements.

## React

`@fieldnotes/react/ui` wraps the pieces as `<Editor>`, `<Toolbar>`, `<ZoomBar>` and
`<ThemeSwitch>`. See the [React README](../react/README.md#editor-interface).

## Not built yet

- Format panel
- Colour picker
- Layers panel
- Vue, Svelte and Angular components

## License

MIT
