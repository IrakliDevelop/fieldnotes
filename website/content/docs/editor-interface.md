---
title: Editor interface
description: By the end of this page your board has a toolbar, a format panel and a layers panel, and you know how to restyle them.
group: Guides
order: 12
---

`@fieldnotes/ui` builds editor controls around a board: a toolbar with the registered tools, a zoom bar with undo and redo, a light, dark and system theme switch, a format panel for the selection's style, a layers panel and, when you pass a library, a [library panel](/docs/libraries/). The toolbar, zoom bar and arrange buttons run the viewport's actions, so a button does what its shortcut or command palette entry does.

## Install

```bash
npm install @fieldnotes/core @fieldnotes/ui
```

`@fieldnotes/ui` is plain DOM with no runtime dependencies, runs nothing at import, and needs `@fieldnotes/core` 0.115.0 or later.

## Mount the editor

`mountEditor(viewport, container, options)` puts every piece over the board in one call:

::code{example="editor-interface" region="mount"}

- The layout follows the container's width. At 901px or more with a fine pointer, the toolbar sits top centre, the format panel on the left and the layers panel on the right. Below that, or with a coarse pointer, the toolbar moves to the bottom and the panels open as sheets above it, one at a time.
- Each option takes a piece's options, or `false` to leave the piece out. `update(options)` replaces them, and `destroy()` removes the controls.
- The select button opens a flyout with Rectangle selection and [Lasso selection](/docs/tools-and-input/#lasso-and-flip), so touch and pen can draw a lasso without Alt. The shape button's flyout has rectangle, ellipse, [diamond](/docs/creating-elements/#diamonds) and line.
- The format panel shows the style controls of the selection, or of the active tool when nothing is selected, followed by the tool's other options and the arrange buttons. The arrange buttons include [flip](/docs/tools-and-input/#lasso-and-flip) horizontally and vertically. `keys` limits which style controls appear. A slider applies when you let go, so one drag is one [undo step](/docs/undo-and-history/). With one unlocked image selected, an Alt text field sets the image's [alt text](/docs/accessibility/#alt-text-for-images); it saves when it changes or when you press anywhere else, as one undo step.
- The layers panel lists the [layers](/docs/layers/) top first. Each row can rename, hide, lock, move or delete its layer, or set its opacity, and dragging the handle reorders it.
- `library` adds a library toggle after the layers toggle and a [library panel](/docs/libraries/) that opens where the layers panel does, one at a time. Without it there is no library toggle.

## Place the pieces yourself

Each piece has its own function, which returns `{ element, update, destroy }`. Put `element` wherever your layout needs it:

::code{example="editor-interface" region="pieces"}

A piece destroys itself when the viewport is destroyed. A piece you place yourself sits in your own stacking order: give it a z-index that keeps it above the board's [HTML elements](/docs/html-elements/). `createColorPicker(options)` builds the format panel's colour picker on its own, with no viewport.

## Add your own tools and sections

This board adds the marker tool from [Writing a plugin](/docs/writing-a-plugin/) to the toolbar, and a smart guides checkbox to the format panel while the select tool is active:

::code{example="editor-interface" region="sections"}

- `{ tool: 'marker' }` shows a button for the tool registered as `marker`. Its label and icon id come from the tool's `label` and `icon`. The marker tool has neither, so the button reads "Marker tool" and uses the icon id `marker`.
- `registerIcons` gives an icon id a glyph: SVG path data for a 24 by 24 stroked icon. A button whose icon id has no glyph shows its label as text.
- An item whose tool isn't registered yet is skipped, and appears once the tool registers.
- `when(ctx)` decides whether a section shows. `ctx` holds the `viewport`, the active `tool` and its `toolName`, and the `selectedIds`. `render(ctx)` returns the section's element, or `{ element, destroy }` when it subscribes to something. Sections render again on every selection change and tool change.

## Change the look

Every piece's root has the class `fieldnotes-ui` and `data-fieldnotes-theme="light"` or `"dark"`, following the board's [theme](/docs/theming/). Colours, corner radius, gap, font and panel widths come from `--fieldnotes-ui-*` CSS variables. Set one on the container or any other ancestor to use it in both themes, or scope it to one theme:

```css
.my-board {
  --fieldnotes-ui-radius: 6px;
}
.my-board .fieldnotes-ui[data-fieldnotes-theme='dark'] {
  --fieldnotes-ui-surface: #1e1e22;
}
```

Keyboard focus on a control shows a 2px ring in the board theme's `focusRing` colour; `--fieldnotes-ui-focus-ring` replaces it. Each root also carries `data-fieldnotes-motion="full"` or `"reduced"` from the board's [motion setting](/docs/accessibility/#motion), and buttons drop their colour transition when it is `reduced`.

The [`@fieldnotes/ui` README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/ui/README.md#theming) lists every variable with its light and dark value, and the class names, which stay the same across releases.

The first piece adds one `<style data-fieldnotes-ui>` to the document head. Under a strict content security policy, turn that off and import the same CSS as a file:

::code{example="editor-interface" region="styles"}

For a board inside a shadow root, `mountEditor` puts the style in the shadow root.

## Translate the labels

`strings` replaces the interface's own labels, such as the panel titles and the layer buttons. `DEFAULT_UI_STRINGS` holds the English ones, and the [`@fieldnotes/ui` README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/ui/README.md#strings) lists every key. The flyout variants (`selectRectangle`, `selectLasso`, `shapeRectangle`, `shapeEllipse`, `shapeDiamond`, `shapeLine`) and the zoom level (`zoomPercent`) are keys too. An entry that takes a layer name or a number can be a function of it.

Tool and action names and the key names in shortcut hints come from the board's strings table. `boardStrings` passes a table to `viewport.setStrings`, and the toolbar, zoom bar and format panel relabel in place when it changes. [Translations](/docs/translations/#editor-interface-and-framework-components) shows both together.

## Right to left

Under `dir="rtl"` on the page, the container or a shadow host, or a CSS `direction: rtl`, the wide layout puts the format panel and the zoom bar on the right and the layers and library panels on the left. Left and Right reverse in the toolbar, the theme switch and the library grid, a flyout lines up with its button's right edge, and the undo and redo icons are mirrored. Other icons and the board's content stay as they are. See [Translations](/docs/translations/#right-to-left).

## Framework components

Each binding wraps the pieces as components under a `/ui` subpath: `Editor` runs `mountEditor`, and `Toolbar`, `ZoomBar`, `ThemeSwitch`, `FormatPanel`, `LayersPanel`, `LibraryPanel` and `ColorPicker` each mount one piece. They go inside the binding's canvas component, except `ColorPicker`, which needs no board. Install `@fieldnotes/ui` beside the binding.

- React: `import { Editor } from '@fieldnotes/react/ui';`, then `<Editor options={EDITOR} />` inside `<FieldNotesCanvas>`. See the [React README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/react/README.md#editor-interface).
- Vue: `import { Editor } from '@fieldnotes/vue/ui';`, then `<Editor :options="editor" />` in the default slot of `<FieldNotesCanvas>`. See the [Vue README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/vue/README.md#editor-interface).
- Svelte: `import { Editor } from '@fieldnotes/svelte/ui';`, then `<Editor options={EDITOR} />` inside `<FieldNotesCanvas>`. See the [Svelte README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/svelte/README.md#editor-interface).
- Angular: `import { Editor } from '@fieldnotes/angular/ui';`, then `<fn-editor [options]="editor" />` inside `<fn-canvas>`. See the [Angular README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/angular/README.md#editor-interface).

A new options object re-renders the piece, so keep the options in a constant or a field that is set once.

## What it leaves to your app

There is no menu bar. Saving and loading the board ([Saving and loading](/docs/saving-and-loading/)), exporting it ([Export to PNG, SVG and PDF](/docs/export/)) and the people in a shared room ([Multiplayer](/docs/multiplayer/)) need your own buttons. `createIcon(id)` returns a toolbar glyph as an `<svg>` element, or `null` when no glyph has the id, so those buttons can match the toolbar.
