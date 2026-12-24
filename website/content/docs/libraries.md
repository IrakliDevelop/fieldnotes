---
title: Libraries
description: By the end of this page your board has a library panel that inserts saved items, keeps them in localStorage and imports Excalidraw libraries.
group: Guides
order: 16
---

The library panel in `@fieldnotes/ui` shows [library items](/docs/creating-elements/#library-files) as thumbnails. Tapping or dragging one puts a copy on the board. The panel also adds the selection as a new item, imports Field Notes and Excalidraw library files, exports the list and removes items. It stores nothing itself: it shows the `items` you pass and calls `onItemsChange` with the whole new list.

## Add the panel to the editor

`mountEditor` adds a library toggle and panel when you pass `library`. `createLocalLibrary` keeps the list in `localStorage`:

::code{example="libraries" region="mount"}

- The library toggle sits after the layers toggle. In the wide layout (901px or more with a fine pointer) the panel opens on the right, where the layers panel does, and only one of the two is open at a time. In a narrower container, or with a coarse pointer, it opens as a sheet above the toolbar.
- `update(options)` replaces every option, so pass the same options with the new `items`, as above. `editor.libraryPanel` is the panel, or `null` without `library`.

## Keep the library in localStorage

`createLocalLibrary(key?, options?)` returns `{ items, set, subscribe }` for the list stored under `key` (default `fieldnotes-library`):

- `set(items)` saves the list as a library file and calls every subscriber. When storage is full, blocked or missing, the list is kept in memory only.
- `subscribe(listener)` returns a function that unsubscribes.
- `seed` is the list used while the key has never been written. Once `set` runs, the stored list wins, including an empty one.
- `registry` is passed to [`parseLibrary`](/docs/creating-elements/#library-files) when the list is read, so extension elements survive a reload. Pass `viewport.elementRegistry`.

A stored list from a newer version is never overwritten: the library starts empty and changes stay in memory. A damaged list, or one with items `parseLibrary` drops, is copied to `<key>:unreadable` before the first save. When that key already holds a different text, nothing is saved until your app removes it. Pass `onError(error, reason)` to tell the user; the reasons are `newer-version`, `unreadable`, `read-failed` and `write-failed`. It is called once per reason until the next successful save. The first read can call it before `createLocalLibrary` returns, so do not use the returned library inside it. Images with a `blob:` source are not kept across a reload.

Changes from other tabs are merged by item id, so read the list a subscriber gets after `set` and do not reuse the one you passed.

To keep the library on your server or in IndexedDB instead, pass your own `items` and `onItemsChange`; see [Place the panel yourself](#place-the-panel-yourself).

## Insert an item

- A tap, click, Enter or Space on an item inserts it at the centre of the view.
- With a mouse or pen, a drag starts once the pointer moves 4px. With touch, hold the item still for 300ms, then drag; moving more than 8px first scrolls the grid instead. A thumbnail follows the pointer, and letting go over the board inserts the item centred on the pointer.
- Escape, a second finger or other pointer, or letting go off the board or over the editor's controls cancels the drag.
- In `mountEditor`, in a narrower container or with a coarse pointer, the library sheet hides when a drag starts and stays closed after it, so the board is free to drop on. In the wide layout the panel stays open.

The inserted copies go through [`insertElements`](/docs/creating-elements/#insert-elements): they are selected, and the insert is one [undo step](/docs/undo-and-history/). The board [announces](/docs/accessibility/#what-the-board-announces) "Inserted" and the item's name to screen readers. An item without a name is called by its place in the grid: "Item 3".

## Add, import, export and remove

- Add selection makes an item from the selection with [`createLibraryItem`](/docs/creating-elements/#library-files) and appends it. It is disabled while nothing is selected.
- Import opens a file picker for `.fieldnoteslib`, `.excalidrawlib` and `.json` files up to 16 MiB. The file is read with `parseLibrary`, and when that fails, with `convertExcalidrawLibrary`. The items read are appended, and the board [announces](/docs/accessibility/#what-the-board-announces) how many were imported and how many elements were skipped. A larger file, or one neither can read, adds nothing, and the board announces that it is not a library Field Notes can read.
- Export downloads the list as `library.fieldnoteslib`. It is disabled while the library is empty.
- Each item has a remove button, and Delete or Backspace removes the focused item. Removing asks for no confirmation and cannot be undone: the item is gone from the list you store.

## Limits

The panel keeps the list within what `parseLibrary` reads, since it reads a file over any limit as no library at all: 1,000 items, 2,000 elements per item and 16 MiB of library file text.

- Import appends the items that fit under 1,000, in file order, and the board announces how many were left out. When none fit, it adds nothing and announces that the library is full.
- Add selection adds nothing and announces why when the library already holds 1,000 items or the selection has more than 2,000 elements.
- When the new list would save as more than 16 MiB, Add selection or Import adds nothing and the board announces that the library is full.

[Convert an Excalidraw library](/docs/creating-elements/#convert-an-excalidraw-library) lists what an Excalidraw item keeps and loses on import.

Thumbnails are SVG images drawn in the board's theme and redrawn when the theme changes. They leave out images whose source is not a `data:` or `blob:` URL, so building one never contacts another host. Inserting the item loads its images as the board loads any image.

## Keyboard

The grid is one tab stop. Left and Right move one item, reversed when the page is [right to left](/docs/translations/#right-to-left). Up and Down move one row, Home and End go to the first and last item, and Delete or Backspace removes the focused item. These keys stay in the grid, so Delete there never deletes the selection on the board.

## Place the panel yourself

`createLibraryPanel(viewport, options)` returns `{ element, update, destroy }` like the [other pieces](/docs/editor-interface/#place-the-pieces-yourself). This one keeps the list on a server:

::code{example="libraries" region="panel"}

Treat a stored or downloaded list as untrusted and read it with `parseLibrary`. `onDragStart` and `onDragEnd` run when a drag starts and when it ends by a drop or a cancel, for example to hide your own sheet during the drag.

## Framework components

Each binding has a `LibraryPanel` component under its `/ui` subpath that mounts `createLibraryPanel`. Its `options` are required. `Editor` passes `library` through like any other editor option.

- React: `<LibraryPanel options={library} />` from `@fieldnotes/react/ui`.
- Vue: `<LibraryPanel :options="library" />` from `@fieldnotes/vue/ui`.
- Svelte: `<LibraryPanel options={library} />` from `@fieldnotes/svelte/ui`.
- Angular: `<fn-library-panel [options]="library" />` (`LibraryPanel`) from `@fieldnotes/angular/ui`.

Put it inside the binding's canvas component, and pass new options with the new `items` after each `onItemsChange`.

## Translate the labels

The panel's labels and announcements are `UiStrings` keys starting with `library`, such as `libraryAdd` and `libraryImported`. The [`@fieldnotes/ui` README](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/ui/README.md#strings) lists them with their English defaults; see [Translations](/docs/translations/).

## Licences

Library content keeps the licence its author gave it. Check the licence of a library file before you ship it as a seed or share it with your app's users.
