# @fieldnotes/ui

Editor controls for a [Field Notes](https://github.com/IrakliDevelop/fieldnotes) board: a toolbar
with the registered tools, a zoom bar with undo and redo, a light, dark and system theme switch, a
format panel for the selection's style and the active tool's options, a layers panel, and a library
panel of saved items to drag or tap onto the board. Each piece is plain DOM that runs through the
viewport's actions, so a button does what the matching shortcut or command palette entry does.
`mountEditor` places them over the board and moves them as the container's width changes. The
package has no runtime dependencies and runs nothing at import.

## Install

```bash
pnpm add @fieldnotes/ui @fieldnotes/core
```

Requires `@fieldnotes/core >=0.116.0 <1.0.0`.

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

The layout follows the container's width; see [Layouts and sheets](#layouts-and-sheets).

Options pick the pieces and pass each one its options. `false` leaves a piece out; the returned
`toolbar`, `zoomBar`, `themeSwitch`, `formatPanel` or `layersPanel` is then `null`. The library
panel is the other way round: it is added only when you pass `library`, and `libraryPanel` is `null`
without it. Options set on `mountEditor` itself (`strings`, `injectStyles`, `styleRoot`, `document`)
apply to every piece that does not set its own. `update(options)` replaces all of them.

```ts
const editor = mountEditor(viewport, container, {
  themeSwitch: false,
  layersPanel: false,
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
import {
  createFormatPanel,
  createLayersPanel,
  createThemeSwitch,
  createToolbar,
  createZoomBar,
} from '@fieldnotes/ui';

const toolbar = createToolbar(viewport);
const zoomBar = createZoomBar(viewport);
const themeSwitch = createThemeSwitch(viewport, { themes: ['light', 'dark', 'system'] });
const formatPanel = createFormatPanel(viewport);
const layersPanel = createLayersPanel(viewport);
document
  .getElementById('chrome')
  ?.append(
    toolbar.element,
    zoomBar.element,
    themeSwitch.element,
    formatPanel.element,
    layersPanel.element,
  );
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
- `createFormatPanel(viewport, options?)`: style controls for the selection or the active tool, the
  tool options that are not styles, and the arrange buttons. See [Format panel](#format-panel).
- `createLayersPanel(viewport, options?)`: the board's layers, top first. See
  [Layers panel](#layers-panel).
- `createLibraryPanel(viewport, options)`: library items as thumbnails that insert on the board.
  See [Library panel](#library-panel).
- `createColorPicker(options)`: a swatch grid, a hex field and the browser's colour input. It takes
  no viewport, so it also works away from a board. `label` names the group, `value` marks the
  current colour, `swatches` replaces `DEFAULT_SWATCHES` (a swatch is a colour string or
  `{ color, label }`), `allowNone` adds a "None" swatch that reports `'none'`, `mixed` marks the
  group as mixed, and `theme` (`'light'` or `'dark'`) sets the colours when no piece around it does.
  `onChange` runs once per choice: a swatch press, a hex value committed with Enter or by leaving
  the field, or the browser's colour input closing.

```ts
import { createColorPicker, DEFAULT_FILL_SWATCHES } from '@fieldnotes/ui';

const picker = createColorPicker({
  label: 'Card colour',
  swatches: DEFAULT_FILL_SWATCHES,
  value: '#a5d8ff',
  theme: 'dark',
  onChange: (color) => console.log(color),
});
```

## Toolbar items

Without `items`, the toolbar shows `defaultToolbarItems(viewport)`: the built-in tools that are
registered, in a fixed order (select, hand, pencil, eraser, arrow, shape, text, note, frame, laser,
ping), with a rectangle and lasso flyout on the select tool and a rectangle, ellipse, diamond and
line flyout on the shape tool. The lasso entry sets the select tool's `marquee` option, so touch and
pen can draw a lasso without Alt. That list is re-read when a tool registers. `image` is not in it,
because the image tool needs a source from the host.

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
  read from the first tool registered under the name: "Measure tool" and the built-in `measure`
  glyph.
- `variants` with two or more entries turns the button into a flyout. Pressing the button activates
  the tool and opens the flyout; picking a variant passes its `options` to the tool's `setOptions`.
  The button shows the icon of the variant that matches the tool's current options. The flyout
  opens toward the larger visible part of the board and sets `data-side` (`up` or `down`) on
  `.fieldnotes-ui-flyout`.
- `beforeActivate` runs before a press or key on the button activates the tool, and may return a
  promise. When it returns `false` or rejects, the active tool and its options do not change. Only
  the latest activation finishes, so a slow gate cannot override a later press. Shortcuts and the
  command palette do not run it.
- `{ action: id }` runs the action and is disabled while the action reports itself disabled;
  `edit.undo` and `edit.redo` follow the history instead (`canUndo`, `canRedo`).

## Format panel

With one or more elements selected, the format panel shows the style controls the selection
supports and applies them through `viewport.applyStyleToSelection`, whatever tool is active. With
nothing selected, it shows the keys the active tool's `getStyle()` returns and applies them through
the tool's `setStyle`. A tool without `getStyle` shows no style controls. The style keys appear in
this order: `color` (stroke swatches), `fillColor` (fill swatches with "None"), `strokeWidth`
(1px to 24px), `opacity` (10% to 100%), `fontSize` (8px to 200px) and `strokeStyle` (solid, dashed or
dotted).

Below the style controls come the package's own sections for core tool options that are not style
keys, shown while nothing is selected and the tool is active: eraser size and mode, arrow routing,
text alignment and note size. With one image selected that is not locked and not on a locked
layer, an Alt text field follows: it sets the image's `alt`, trimmed and at most 2,000 characters,
and saves as one undo step when it changes or on a press anywhere outside it. An empty field clears
the alt text. Then the host's `sections`, then the arrange buttons (order, align,
distribute, flip, group, lock), each shown while its action is enabled. `arrange: false` leaves the
arrange buttons out.

- `keys` narrows which style keys may appear: `['color', 'strokeWidth']` never shows fill, opacity,
  font size or line style.
- `swatches` replaces the stroke palette (`color`, default `DEFAULT_SWATCHES`) or the fill palette
  (`fillColor`, default `DEFAULT_FILL_SWATCHES`).
- `sections` adds host blocks of controls. `when(ctx)` decides whether a section shows, and
  `render(ctx)` returns its element, or `{ element, destroy }` when it subscribes to something.
  `ctx` holds the `viewport`, the active `tool` and its `toolName` (`''` when none), and the
  `selectedIds`. Sections render again on every selection change, tool change and tool
  registration; the previous `destroy` runs first. A section whose `when` or `render` throws is
  left out.
- `onContentChange(hasContent)` runs after each render. An empty panel carries `data-empty` and is
  hidden.

```ts
import { createFormatPanel } from '@fieldnotes/ui';
import type { FormatSection } from '@fieldnotes/ui';

const smartGuides: FormatSection = {
  id: 'smart-guides',
  when: (ctx) => ctx.selectedIds.length === 0 && ctx.toolName === 'select',
  render: ({ viewport }) => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = viewport.smartGuides;
    box.addEventListener('change', () => viewport.setSmartGuides(box.checked));
    label.append(box, 'Smart guides');
    return label;
  },
};

const formatPanel = createFormatPanel(viewport, {
  keys: ['color', 'fillColor', 'strokeWidth'],
  swatches: { color: ['#1e1e1e', { color: '#e03131', label: 'Red' }] },
  sections: [smartGuides],
});
```

A control applies when the user lets go: a slider on release, the browser's colour input when it
closes, the hex and font size fields on Enter or when focus leaves them. One drag is one undo step.
When the selected elements disagree on a key, its control shows "Mixed" beside the label, presses
no swatch and leaves the font size field empty; a choice then sets that key on every selected
element.

## Layers panel

The layers panel lists the layers top first and marks the active one with `aria-current`. Each row
has a drag handle, the name, show or hide, lock or unlock, an opacity slider (0% to 100%, applied
on release), move up, move down and delete.

- Pressing a name makes that layer active.
- Double-clicking a name, or pressing Enter or F2 on it, opens a name field. Enter or leaving the
  field saves the name; Escape cancels.
- Add layer (the plus button) adds "Layer 1", "Layer 2" and so on, taking the first unused name,
  and makes the new layer active.
- Delete is disabled on the last layer. Move up and move down are disabled at the ends.
- Dragging the handle reorders the layer; Escape during the drag cancels it. Alt+ArrowUp and
  Alt+ArrowDown on a name move the layer one place.

Adding a layer and each move is one undo step.

```ts
import { createLayersPanel } from '@fieldnotes/ui';

const layersPanel = createLayersPanel(viewport, {
  strings: { layersPanel: 'Map layers', layerNew: 'Map {n}' },
});
```

## Library panel

The library panel shows library items as thumbnails in a grid (see
[Library files](https://fieldnotesjs.dev/docs/creating-elements/#library-files)). It stores
nothing: it shows `items` and calls `onItemsChange` with the whole new list after an add, import or
remove. Pass the same options with the new `items` to `update`.

- A tap, click, Enter or Space on an item inserts it at the centre of the view, selected, as one
  undo step.
- With a mouse or pen, a drag starts once the pointer moves 4px. With touch, hold the item still
  for 300ms; moving more than 8px first scrolls the grid. Letting go over the board inserts the
  item centred on the pointer. Escape, a second pointer, or letting go off the board or over a
  `fieldnotes-ui` control cancels the drag. `onDragStart` and `onDragEnd` run when a drag starts
  and when it ends by a drop or a cancel.
- Add selection appends an item made with `createLibraryItem`, and is disabled while nothing is
  selected.
- Import reads a `.fieldnoteslib`, `.excalidrawlib` or `.json` file up to 16 MiB with
  `parseLibrary`, then `convertExcalidrawLibrary`, and appends the items.
- Export downloads `library.fieldnoteslib`, and is disabled while the list is empty.
- The remove button on an item, or Delete or Backspace on it, removes it. There is no confirmation
  and no undo step.
- Thumbnails are SVG images in the board's theme. They leave out images whose source is not a
  `data:` or `blob:` URL, so drawing one never contacts another host.

The panel announces inserts, adds, removes and imports through `viewport.announce`.

`createLocalLibrary(key?, options?)` keeps a list in `localStorage` under `key` (default
`fieldnotes-library`) and returns `{ items, set, subscribe }`. `seed` is used while the key has
never been written, and `registry` goes to `parseLibrary` when the list is read. A full or blocked
store keeps the list in memory.

A stored list from a newer version is never overwritten: the library starts empty and changes stay
in memory. A damaged list, or one with items `parseLibrary` drops, is copied to `<key>:unreadable`
before the first save. When that key already holds a different text, nothing is saved until your app
removes it. Pass `onError(error, reason)` to tell the user; the reasons are `newer-version`,
`unreadable`, `read-failed` and `write-failed`. It is called once per reason until the next
successful save. The first read can call it before `createLocalLibrary` returns, so do not use the
returned library inside it. Images with a `blob:` source are not kept across a reload.

Changes from other tabs are merged by item id, so read the list a subscriber gets after `set` and do
not reuse the one you passed.

```ts
import { createLocalLibrary, mountEditor } from '@fieldnotes/ui';

const library = createLocalLibrary('my-app-library', { registry: viewport.elementRegistry });
const options = (items: typeof library.items) => ({
  library: { items, onItemsChange: library.set },
});
const editor = mountEditor(viewport, container, options(library.items));
library.subscribe((items) => editor.update(options(items)));
```

See [Libraries](https://fieldnotesjs.dev/docs/libraries/) for the whole guide.

## Layouts and sheets

`mountEditor` measures the container and picks one of three layouts. The root carries it in
`data-fieldnotes-ui-layout`.

- Wide (901px or more with a fine pointer): toolbar top centre, zoom bar bottom left. The format
  panel sits on the left below the toolbar whenever it has something to show. The layers panel
  opens on the right, and so does the library panel, one at a time.
- Narrow (601px to 900px, or a coarse pointer): toolbar at the bottom, zoom bar top left with only
  fit, undo and redo. The panels open as sheets above the toolbar, one at a time. The library
  sheet hides when a drag starts and stays closed after it.
- Compact (600px or less): as narrow, with a 2px gap between the panel toggles and the theme
  switch.

The theme switch sits top right in every layout, after the panel toggles. The layers toggle, and the
library toggle after it when you pass `library`, show in every layout; the format toggle shows below
wide and is disabled while the format panel has nothing to show. A toggle has `aria-expanded` and
shows pressed while its panel is open, and the root names the open panel in
`data-fieldnotes-ui-sheet` (`format`, `layers` or `library`). Opening a panel with the keyboard
moves focus to its first control.

Escape with focus in the open panel or on its toggle closes the panel and returns focus to the
toggle. Escape in the hex field or a layer's name field stays in that field: it restores the hex
value or cancels the rename. When a panel hides while it holds focus, focus moves to its toggle,
or to the board when the toggle is hidden.

## Theming

Every root carries the class `fieldnotes-ui`, `data-fieldnotes-theme="light"` or `"dark"` from the
board's resolved theme, and a matching `color-scheme`. Each colour and the shadow read the host
variable first, then the package's theme value, then the light literal. `radius`, `control-radius`,
`gap`, `font`, `panel-width` and `layers-width` have no theme value: the host variable, then the
literal. The two widths size the format panel and the layers and library panels in the wide layout;
below wide the panels span the container. Set a host variable on the container or any other ancestor
to use it in both themes, or scope it to one theme:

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
| `--fieldnotes-ui-focus-ring`     | `#3730a3`                                               | `#a5b4fc`                                                 |
| `--fieldnotes-ui-shadow`         | `0 1px 2px rgb(0 0 0 / 6%), 0 4px 16px rgb(0 0 0 / 8%)` | `0 1px 2px rgb(0 0 0 / 40%), 0 4px 16px rgb(0 0 0 / 50%)` |
| `--fieldnotes-ui-radius`         | `12px`                                                  | `12px`                                                    |
| `--fieldnotes-ui-control-radius` | `8px`                                                   | `8px`                                                     |
| `--fieldnotes-ui-gap`            | `12px`                                                  | `12px`                                                    |
| `--fieldnotes-ui-font`           | `14px/1.4 system-ui, sans-serif`                        | `14px/1.4 system-ui, sans-serif`                          |
| `--fieldnotes-ui-panel-width`    | `232px`                                                 | `232px`                                                   |
| `--fieldnotes-ui-layers-width`   | `300px`                                                 | `300px`                                                   |

`--fieldnotes-ui-focus-ring` colours the 2px keyboard focus ring on buttons, swatches, sliders, fields and layer names.
Without it, the ring follows the board theme's `focusRing` token, so a custom token reaches the ui
controls too.

Every root also carries `data-fieldnotes-motion="full"` or `"reduced"`, the board's resolved
`motion` setting, kept current. Buttons drop their 120ms colour transition when it is `"reduced"`.

The class names are stable, so CSS written against them keeps working across releases:
`fieldnotes-ui`, `fieldnotes-ui-island`, `fieldnotes-ui-button`, `fieldnotes-ui-button-label`,
`fieldnotes-ui-key` (the shortcut hint), `fieldnotes-ui-separator`, `fieldnotes-ui-toolbar`,
`fieldnotes-ui-toolbar-strip`, `fieldnotes-ui-flyout`, `fieldnotes-ui-zoom-bar`,
`fieldnotes-ui-zoom-step`, `fieldnotes-ui-theme-switch` and `fieldnotes-ui-editor`.

- Panels: `fieldnotes-ui-panel` (every panel), `fieldnotes-ui-format-panel`,
  `fieldnotes-ui-layers-panel`, `fieldnotes-ui-library-panel`.
- Fields in the format panel: `fieldnotes-ui-field`, `fieldnotes-ui-field-label`,
  `fieldnotes-ui-field-body`, `fieldnotes-ui-mixed` (the "Mixed" marker), `fieldnotes-ui-slider`,
  `fieldnotes-ui-number`, `fieldnotes-ui-choices`, `fieldnotes-ui-alt` (the alt text field).
- Colour picker: `fieldnotes-ui-color-picker`, `fieldnotes-ui-swatch`, `fieldnotes-ui-swatch-chip`,
  `fieldnotes-ui-swatch-none`, `fieldnotes-ui-hex`, `fieldnotes-ui-color-input`.
- Layers panel: `fieldnotes-ui-layers-header`, `fieldnotes-ui-layers-list`,
  `fieldnotes-ui-layer-row`, `fieldnotes-ui-layer-grip`, `fieldnotes-ui-layer-name`,
  `fieldnotes-ui-layer-name-input`.
- Library panel: `fieldnotes-ui-library-header`, `fieldnotes-ui-library-grid`,
  `fieldnotes-ui-library-cell`, `fieldnotes-ui-library-item`, `fieldnotes-ui-library-thumb`,
  `fieldnotes-ui-library-remove`, `fieldnotes-ui-library-empty`.
- `mountEditor`'s top right corner: `fieldnotes-ui-corner`, `fieldnotes-ui-panel-toggles`,
  `fieldnotes-ui-toggle-format`, `fieldnotes-ui-toggle-layers`, `fieldnotes-ui-toggle-library`.

Every selector in the stylesheet carries the `fieldnotes-ui` prefix; there are no element selectors
and no resets.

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

For a board in another frame, pass `document` so the piece builds its element in that document and
injects its style there. `mountEditor` passes the container's `ownerDocument` on its own.

```ts
const frame = document.querySelector('iframe');
if (frame?.contentDocument) createToolbar(viewport, { document: frame.contentDocument });
```

## Icons

Built-in glyphs cover the built-in tools, the shape variants, `lasso`, `highlighter`, `image`, undo,
redo, the zoom controls and the theme choices. The panels add `palette`, `layers`, `plus`, `trash`,
`delete`, `eye`, `eye-off`, `lock`, `unlock`, `chevron-up`, `chevron-down`, `grip`, `library`,
`upload` and `download`, and the tabletop tools from `@fieldnotes/vtt` get `measure`, `template` and
`fog`. A tool or action whose `icon` id has no glyph shows its label as text: the path tool reads
"Path tool", and the arrange buttons other than `flip-horizontal` and `flip-vertical` show their
action labels.

`registerIcons` adds or replaces glyphs by id for one document; a glyph is SVG path data for a
24×24 stroked icon. `createIcon(id)` returns that glyph as an `<svg>` element, or `null` when no
glyph has the id, for host buttons that should match the toolbar. Both take an optional document
for another frame.

```ts
import { createIcon, registerIcons } from '@fieldnotes/ui';

registerIcons({ path: 'M4 19c4-8 8 0 16-14 M4 19h.01 M20 5h.01' });
const icon = createIcon('path');
if (icon) document.getElementById('route-button')?.append(icon);
```

Register glyphs before mounting. A mounted piece picks them up on its next render or `update()`.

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
action labels come from core's `viewport.actions.label(id)`, and the key names in shortcut hints
from the board's `keys`, so they match the command palette.

In the layer strings, `{name}` is the layer's name and `{n}` is the number of the new layer;
`{percent}` in `zoomPercent` is the zoom level. In the library strings, `{name}` is the item's name,
or its `libraryItem` label with `{n}` its place in the grid. The default `libraryImported` is a
function: it writes "Imported 3 items; 2 elements skipped", with "1 item" and "1 element" for one,
and leaves out the part after the semicolon when nothing was skipped. The default
`libraryImportLimited` writes "Imported 400 items; 200 items left out because the library is full".
An entry that takes a value can also be a function of it, as `layerHide` is in the example below. A
new layer from the layers panel is named with `layerNew` when you set it, and otherwise with the
board's `names.layer`.

`mountEditor`'s `boardStrings` option passes the board's strings table to `viewport.setStrings`: on
mount when it is set, and on `update()` when it is a different object, so leaving it out of an
update resets the table. The toolbar, zoom bar and format panel relabel in place when the board's
table changes. Use `boardStrings` or a framework canvas component's `strings` prop, not both; each
replaces the table. See [Translations](https://fieldnotesjs.dev/docs/translations/).

| Key                    | Default                                                       | Used for                                                |
| ---------------------- | ------------------------------------------------------------- | ------------------------------------------------------- |
| `toolbar`              | `Tools`                                                       | The toolbar's accessible name                           |
| `zoomBar`              | `Zoom and history`                                            | The zoom bar's accessible name                          |
| `themeSwitch`          | `Theme`                                                       | The theme switch's accessible name                      |
| `themeLight`           | `Light theme`                                                 | The light radio                                         |
| `themeDark`            | `Dark theme`                                                  | The dark radio                                          |
| `themeSystem`          | `System theme`                                                | The system radio                                        |
| `formatPanel`          | `Format`                                                      | The format panel's accessible name and toggle           |
| `layersPanel`          | `Layers`                                                      | The layers panel's title, accessible name and toggle    |
| `styleColor`           | `Stroke`                                                      | The stroke colour picker                                |
| `styleFill`            | `Fill`                                                        | The fill colour picker                                  |
| `styleStrokeWidth`     | `Width`                                                       | The stroke width slider                                 |
| `styleOpacity`         | `Opacity`                                                     | The opacity slider                                      |
| `styleFontSize`        | `Font size`                                                   | The font size field                                     |
| `styleStrokeStyle`     | `Line`                                                        | The line style choices                                  |
| `strokeSolid`          | `Solid`                                                       | A line style                                            |
| `strokeDashed`         | `Dashed`                                                      | A line style                                            |
| `strokeDotted`         | `Dotted`                                                      | A line style                                            |
| `mixed`                | `Mixed`                                                       | A control whose selected elements disagree              |
| `colorNone`            | `None`                                                        | The no-fill swatch                                      |
| `colorMore`            | `More colours`                                                | The browser's colour input                              |
| `colorHex`             | `Hex colour`                                                  | The hex field                                           |
| `arrange`              | `Arrange`                                                     | The arrange buttons                                     |
| `eraser`               | `Eraser`                                                      | The eraser's options                                    |
| `eraserSize`           | `Size`                                                        | The eraser's size slider                                |
| `eraserPartial`        | `Partial`                                                     | An eraser mode                                          |
| `eraserStroke`         | `Whole stroke`                                                | An eraser mode                                          |
| `arrowRouting`         | `Routing`                                                     | The arrow tool's routing                                |
| `routingBezier`        | `Curved`                                                      | An arrow routing                                        |
| `routingElbow`         | `Elbow`                                                       | An arrow routing                                        |
| `textAlign`            | `Alignment`                                                   | The text tool's alignment                               |
| `alignLeft`            | `Left`                                                        | A text alignment                                        |
| `alignCenter`          | `Centre`                                                      | A text alignment                                        |
| `alignRight`           | `Right`                                                       | A text alignment                                        |
| `noteSize`             | `Note size`                                                   | The note tool's size                                    |
| `sizeSmall`            | `Small`                                                       | A note size                                             |
| `sizeMedium`           | `Medium`                                                      | A note size                                             |
| `sizeLarge`            | `Large`                                                       | A note size                                             |
| `imageAlt`             | `Alt text`                                                    | The image alt text field                                |
| `layerList`            | `Layer list`                                                  | The layers panel's list of layers                       |
| `layerAdd`             | `Add layer`                                                   | The add layer button                                    |
| `layerName`            | `Layer name`                                                  | The rename field                                        |
| `layerNew`             | `Layer {n}`                                                   | A new layer                                             |
| `layerHide`            | `Hide {name}`                                                 | The hide button                                         |
| `layerShow`            | `Show {name}`                                                 | The show button                                         |
| `layerLock`            | `Lock {name}`                                                 | The lock button                                         |
| `layerUnlock`          | `Unlock {name}`                                               | The unlock button                                       |
| `layerOpacity`         | `{name} opacity`                                              | A layer's opacity slider                                |
| `layerMoveUp`          | `Move {name} up`                                              | The move up button                                      |
| `layerMoveDown`        | `Move {name} down`                                            | The move down button                                    |
| `layerDelete`          | `Delete {name}`                                               | The delete button                                       |
| `layerDrag`            | `Reorder {name}`                                              | The drag handle                                         |
| `selectRectangle`      | `Rectangle selection`                                         | The select tool's rectangle variant                     |
| `selectLasso`          | `Lasso selection`                                             | The select tool's lasso variant                         |
| `shapeRectangle`       | `Rectangle`                                                   | The shape tool's rectangle variant                      |
| `shapeEllipse`         | `Ellipse`                                                     | The shape tool's ellipse variant                        |
| `shapeDiamond`         | `Diamond`                                                     | The shape tool's diamond variant                        |
| `shapeLine`            | `Line`                                                        | The shape tool's line variant                           |
| `zoomPercent`          | `{percent}%`                                                  | The zoom level in the zoom bar                          |
| `libraryPanel`         | `Library`                                                     | The library panel's title, accessible name and toggle   |
| `libraryItems`         | `Library items`                                               | The library panel's grid of items                       |
| `libraryItem`          | `Item {n}`                                                    | An item without a name                                  |
| `libraryAdd`           | `Add selection`                                               | The add selection button                                |
| `libraryImport`        | `Import`                                                      | The import button                                       |
| `libraryExport`        | `Export`                                                      | The export button                                       |
| `libraryRemove`        | `Remove {name}`                                               | An item's remove button                                 |
| `libraryEmpty`         | `Select something and add it here, or import a library file.` | The empty library                                       |
| `libraryInserted`      | `Inserted {name}`                                             | Announced after an insert                               |
| `libraryAdded`         | `Added {name} to the library`                                 | Announced after Add selection                           |
| `libraryRemoved`       | `Removed {name}`                                              | Announced after a remove                                |
| `libraryImported`      | (function)                                                    | Announced after an import                               |
| `libraryImportFailed`  | `This file is not a library Field Notes can read.`            | Announced when an import fails                          |
| `libraryImportLimited` | (function)                                                    | Announced after an import that met the 1,000-item limit |
| `libraryFull`          | `The library is full.`                                        | Announced when an add or import would pass a limit      |
| `libraryItemTooLarge`  | `The selection is too large to add to the library.`           | Announced when a selection has over 2,000 elements      |

```ts
createThemeSwitch(viewport, { strings: { themeSystem: 'Match my device' } });
createLayersPanel(viewport, { strings: { layerHide: ({ name }) => `Masquer ${name}` } });
```

## Keyboard

- The toolbar is one tab stop on the active tool. Left and right arrows move between buttons, Home
  and End jump to the first and last, and Tab leaves the toolbar.
- In a flyout, up and down arrows move between variants, and Escape closes it and returns focus to
  the button.
- In the theme switch, left and right arrows move between the radios and apply the theme.
- Board shortcuts keep working while a button has focus: `p` switches to the pencil. Inside a piece,
  Tab and the arrow keys belong to the piece, so they move focus instead of cycling or nudging the
  selection.
- A pointer click on a button hands focus back to the board, so Space pans right after it. So does
  a pointer change on a slider, checkbox, radio or colour input. Keyboard presses keep focus where
  it is.
- Fields do not run shortcuts: keys typed in the hex, font size, alt text or layer name field stay
  in the field, and `Ctrl+Z` there does not undo a board step.
- On a layer's name, Alt+ArrowUp and Alt+ArrowDown move the layer, and Enter or F2 renames it.
- The library grid is one tab stop. Left and right arrows move one item, up and down one row, Home
  and End go to the ends, and Delete or Backspace removes the focused item. These keys stay in the
  grid, so Delete there never deletes the board selection.
- Escape closes an open panel from inside it or from its toggle. In the hex field and the layer
  name field, Escape stays in the field.

## Right to left

The pieces read their direction from the computed style, so `dir="rtl"` on the page, the container
or a shadow host, or a CSS `direction: rtl`, lays them out right to left. The stylesheet uses
logical properties: in the wide layout the format panel and the zoom bar sit on the right and the
layers and library panels and the panel toggles on the left, and the toolbar stays centred. Left and
right arrows reverse in the toolbar, the theme switch and the library grid, a flyout lines up with
its button's right edge, and the `undo` and `redo` icons are mirrored. Up and down in a flyout, the
other icons and the board's content stay as they are.

## Stacking

The `mountEditor` root is `position: absolute; inset: 0; z-index: 2147483647`, the same z-index as
the board's layer of HTML elements, and is appended after the board, so the controls paint above
HTML elements on the board. The root ignores pointer events and each island takes them back, so the
board stays drawable around the controls. A press that starts on a control draws nothing.

A host placing single pieces owns their stacking: position each `element` and give it a z-index that
keeps it above the board's HTML elements.

## Framework components

Each binding wraps the pieces as components under a `/ui` subpath, with `@fieldnotes/ui` as an
optional peer:

- React: `@fieldnotes/react/ui`, see the [React README](../react/README.md#editor-interface).
- Vue: `@fieldnotes/vue/ui`, see the [Vue README](../vue/README.md#editor-interface).
- Svelte: `@fieldnotes/svelte/ui`, see the [Svelte README](../svelte/README.md#editor-interface).
- Angular: `@fieldnotes/angular/ui`, see the
  [Angular README](../angular/README.md#editor-interface).

## Not built yet

- Live preview while dragging a slider
- Glyphs for the order, align, distribute, group and lock buttons
- A menu bar

## License

MIT
