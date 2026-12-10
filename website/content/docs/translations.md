---
title: Translations
description: By the end of this page your board, its editor interface and your plugins show your own strings and switch language while the board runs, and the board and editor interface lay out right to left.
group: Guides
order: 14
---

The text `@fieldnotes/core` shows or speaks comes from one strings table: action and tool names, key names in shortcut hints, the command palette and shortcuts help, the live region, the note editor, and the names of new frames and layers. [Not translated](#not-translated) lists the exceptions. `@fieldnotes/ui` has a second table for its own labels, and plugins add entries of their own. No translations ship with the packages. English is the default, and you supply the rest.

## Pass a table

Copy `DEFAULT_BOARD_STRINGS`, translate the values and pass the result as `strings`. A table can also hold only the keys you want to change:

::code{example="translations" region="table"}

Each key you leave out falls back on its own, so a partial table never blanks a label, and a key set to `undefined` counts as left out. `viewport.getStrings()` returns the resolved table, and `resolveBoardStrings(table)` resolves one without a viewport.

The sections are:

- `actions`: action labels by id, such as `edit.undo`. Lock and Unlock are `arrange.toggle-lock:lock` and `arrange.toggle-lock:unlock`, and Add link and Edit link are `link.set:add` and `link.set:edit`. An entry under the plain id, such as `arrange.toggle-lock`, replaces both. An action with no entry keeps its own `label`.
- `tools`: tool names by tool name, such as `pencil`. They label toolbar buttons, and the live region speaks `tools[name]` when a shortcut, a toolbar button or the command palette switches tools. In labels, `actions['tool.pencil']` wins over `tools.pencil`.
- `keys`: the key names in shortcut hints, such as `ctrl` and `escape`. The arrows, and on a Mac the modifier symbols and ⌫, are not entries. `formatBinding(binding, { mac, keys })` prints a binding the same way.
- `help`: the fixed rows of the [shortcuts help](/docs/tools-and-input/#shortcuts-help), such as Paste and the presentation keys.
- `palette`: the [command palette](/docs/tools-and-input/#command-palette-and-find-on-the-board) and help dialog text. `groups` holds the help headings by action namespace, and `types` the result badges by element type.
- `a11y`: the board's accessible name (`board`), its hint, everything the [live region](/docs/accessibility/#what-the-board-announces) says, element descriptions, and the names of the note toolbar's bold, italic, underline and strikethrough buttons.
- `editor`: the empty note placeholder, the link field placeholder, the placeholder of an HTML element with no mount handler, and the font-size preset names keyed by size in px.
- `names`: the names given to new frames and layers.
- `minimap`: the expand and collapse labels of the framework bindings' `Minimap` component.
- `extra`: entries for plugins and other packages, with keys prefixed by their owner.

### Older options

The options that came before the table still work: `a11y.strings`, the palette's `strings` (`paletteFeature({ strings })`), `placeholder` and the labels in `fontSizePresets`. For each key the order is the `strings` table, then the older option, then English. `a11y.label` still wins over the table's `a11y.board`.

## Templates, functions and plurals

A string entry fills `{name}` slots, such as `'Layer {n}'`. An entry that takes values can also be a function of them, which is how a language with more than one plural form counts:

::code{example="translations" region="plural"}

The entries that take values, and what they get:

| Entry                                                                   | Values                    |
| ----------------------------------------------------------------------- | ------------------------- |
| `a11y.selected`, `a11y.many`, `palette.results`                         | `count`                   |
| `a11y.deleted`, `duplicated`, `pasted`, `grouped`, `locked`, `unlocked` | `elements`, `count`       |
| `a11y.slide`                                                            | `index`, `count`          |
| `a11y.slideTitled`                                                      | `index`, `count`, `title` |
| `a11y.arrowFrom`, `a11y.arrowTo`                                        | `element`                 |
| `a11y.description`                                                      | `kind`, `text`            |
| `editor.htmlTypeWidget`                                                 | `type`                    |
| `names.layer`                                                           | `n`                       |

`elements` is `a11y.one` for one element, and `a11y.many` filled with the count otherwise. A function that throws is reported (`reportError`, else the console) and its string is empty. `formatString(entry, values)` fills an entry the same way for your own code.

## Switch language

`viewport.setStrings(table)` replaces the table. It does not merge with the last one, and `setStrings()` with no table goes back to the older options and English. `onStringsChange` fires once for each call with the resolved table, and `viewport.actions.label(id)` returns what an action shows now:

::code{example="translations" region="switch"}

After a switch:

- The board's label and hint, the note editor and note toolbar, and the labels of tools and actions use the new table. A note being edited keeps its text, caret and undo step, and only its labels change.
- An open context menu, link prompt, command palette or shortcuts help closes, and opens in the new language next time. When one of them had focus, focus returns to the board.
- Nothing is announced. The elements, layers, undo history and saved board do not change.
- The board redraws. Element renderers that read `context.strings` and tools that read `ctx.getStrings?.()` get the new table on their next frame. `context.strings` is absent in exports.

The table belongs to one viewport, like its [theme](/docs/theming/). Peers on a [shared board](/docs/multiplayer/) can each use their own.

## Editor interface and framework components

`mountEditor` takes `boardStrings` for the board's table beside `strings` for the [editor interface](/docs/editor-interface/)'s own labels:

::code{example="translations" region="editor"}

`mountEditor` calls `setStrings(boardStrings)` when it mounts, and again when `update()` gets a different object. The toolbar, zoom bar and format panel change their labels in place.

The canvas components of the React, Vue, Svelte and Angular bindings take a `strings` prop with the same table. It is reactive: a new object calls `setStrings`, unless every section is the same object as before, and `undefined` leaves the viewport's table alone. The `Editor` components of the React, Vue and Svelte bindings pass `boardStrings` through with the rest of their options.

Use one of the two. Both replace the table, so a board given `strings` on its canvas component and `boardStrings` in its editor ends up with whichever was set last. Keep the table in a constant or a field that is set once.

## Plugins and tabletop tools

A plugin labels its actions and tools through `actions` and `tools` like the built-in ones. For other text it reads an `extra` entry with `viewport.string(key, values, fallback)`. When the table has no entry, the fallback is used, and with no fallback the key itself shows:

::code{example="translations" region="plugin"}

An `extra` function gets its values as `string | number`.

`@fieldnotes/vtt` reads three `extra` keys, with English defaults in `DEFAULT_VTT_STRINGS`:

| Key                 | Default                    | Values             |
| ------------------- | -------------------------- | ------------------ |
| `vtt.distance`      | `{feet} ft`                | `feet`             |
| `vtt.movementLeft`  | `{distance} · {left} left` | `distance`, `left` |
| `vtt.placementHint` | `Click where to appear`    |                    |

The [tabletop tools](/docs/tabletop-maps/) take their names from `tools.measure`, `tools.path`, `tools.fog` and `tools.template`.

## Names of new frames and layers

A frame you draw or make from the selection is named with `names.frame`, and a new layer with `names.layer`, including the first layer of a new board when the table arrives as the `strings` option or the canvas component's `strings` prop. `mountEditor({ boardStrings })` and the `Editor` components set the table after the viewport exists, so the first layer stays "Layer 1" while later layers and frames use the table. The name is stored like a name you typed: switching language later does not rename anything, and other people on a shared board see the stored name. A saved board with no layers still loads with one layer named "Layer 1". In the editor's layers panel, a `layerNew` entry in the editor's own `strings` wins over `names.layer`.

## Right to left

The board and the editor read their direction from the computed style, so `dir="rtl"` on the page, the board's container or a shadow host, or a CSS `direction: rtl`, all lay them out right to left.

- The context menu opens to the left of the pointer, and the menu and the note toolbar take the board's direction.
- The built-in minimap sits in the bottom-left corner.
- In the editor interface's wide layout, the format panel and the zoom bar move to the right and the layers panel to the left. Left and Right reverse in the toolbar and the theme switch, a flyout lines up with its button's right edge, and the undo and redo icons are mirrored.
- A note or text element being edited takes its direction from its own text.

These stay as they are:

- Board content. Notes and HTML elements stay left to right on a right-to-left page, so they look the same as on the canvas and in exports.
- Labels that name a direction on the screen, such as Align left, Nudge left, Rotate 90° CW and Flip horizontally.
- The map inside the minimap.
- Left and Right in a [presentation](/docs/tools-and-input/#presentation), which still go to the previous and next slide.
- Up and Down in the toolbar's flyouts and the context menu.

## Not translated

- Developer errors and console warnings.
- The key names in `aria-keyshortcuts`.
- VTT template labels in [exported](/docs/export/) images, SVG and PDF, which are drawn in English.
- VTT template labels in the built-in minimap, whose canvas draws elements without the table and so stays in English, as exports do.
- The placeholder of an HTML element already on the board, which keeps its text until it mounts again.
