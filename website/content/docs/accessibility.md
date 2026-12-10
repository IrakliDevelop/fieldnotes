---
title: Accessibility
description: By the end of this page you know which keys move through a board, what the board announces and how to change it, how to turn off motion, how to restyle the focus ring, and where alt text for images goes.
group: Guides
order: 13
---

`@fieldnotes/core` gives the board a keyboard path through its elements, a label, a polite live region for the local selection and the results of edits, a `motion` option that follows `prefers-reduced-motion`, and a focus ring. `@fieldnotes/ui` adds an alt text field for images. The last section lists what is not covered.

## Keys

The board's wrapper has `tabindex="0"` with either shortcut scope, so Tab reaches it like any other control. These keys act only while the wrapper itself has focus, so the controls of a [live HTML element](/docs/html-elements/) keep their own Tab:

- Enter with nothing selected selects the first element in view, or the first element on the board when none is in view, and switches to the select tool.
- Tab and Shift+Tab select the next and previous element in reading order: rows from top to bottom, and from left to right inside a row. The order wraps at the ends. When the new selection is not fully in view, the camera moves just far enough to show it with a 24px margin.
- Escape clears the selection. Tab with nothing selected leaves the board for the next control on the page.
- Shift+F10 or the context menu key opens the [context menu](/docs/tools-and-input/#mouse-touch-and-pen) at the centre of the selection, or of the view when nothing is selected, with focus on its first item. It needs the select tool. Up and Down move through the items, Home and End jump to the ends, Escape or Tab closes the menu, and Escape, Tab or choosing an item returns focus to the board unless the chosen command moves it elsewhere, such as into a dialog.

Every element a click could select is a stop: locked elements are, elements on hidden or locked layers are not, and a member of a group selects its group. The arrow keys nudge the selection and the other [shortcuts](/docs/tools-and-input/#keyboard-shortcuts) work as before. Enter and Tab do nothing during a pointer gesture. During a [presentation](/docs/tools-and-input/#presentation), or while the [command palette](/docs/tools-and-input/#command-palette-and-find-on-the-board), [shortcuts help](/docs/tools-and-input/#shortcuts-help) or another of the board's dialogs is open, these keys do not move the selection, and Escape ends the presentation or closes the dialog instead.

Tab and Shift+Tab are the `select.cycle` and `select.cycle-reverse` actions, and Enter works only while `select.cycle` has a key. A board that should stay on one tool, such as a drawing board, disables both, which also turns off Enter:

```ts
viewport.shortcuts.disable('select.cycle');
viewport.shortcuts.disable('select.cycle-reverse');
```

Shortcuts help (press ?) lists Enter and Shift+F10 beside the rebindable shortcuts while they apply.

## What the board announces

The wrapper has `role="application"`, the label "Board", and a visually hidden hint that names Enter, Tab and Escape, and ? when shortcuts help is installed. A visually hidden `role="status"` region inside the wrapper speaks:

- the selection after each change you make: one element is described (below), several are "3 elements selected", and an empty selection is "Selection cleared";
- the result of delete, duplicate, paste, group, lock and unlock with a count ("Deleted 2 elements"), and of ungroup, both flips, undo and redo as a fixed phrase ("Undone"), only when the action changed something;
- the tool name when a tool shortcut, a toolbar button or the command palette switches tools; `viewport.setTool` stays silent;
- the slide during a presentation: "Slide 2 of 5", or "Slide 2 of 5: Budget" when the frame has a title.

Messages that arrive within 150ms are spoken together, and a result replaces the selection message it caused. While a pointer gesture is in progress the region waits, so a box selection is spoken once, when it ends. Changes from other people on a [shared board](/docs/multiplayer/) are never announced, and an element they remove from your selection drops out silently.

`viewport.announce(message)` speaks your own text through the same region. The `a11y` viewport option changes the rest:

```ts
const viewport = new Viewport(container, {
  a11y: {
    label: 'Sprint board',
    strings: { selectionCleared: 'Nothing selected', kinds: { note: 'Sticky note' } },
  },
});
```

- `label` replaces "Board" as the wrapper's accessible name.
- `strings` replaces any of the English phrases. `{count}`, `{elements}`, `{index}`, `{title}` and `{element}` are filled in where the default has them. `kinds` maps an element type, a shape kind or an `extensionType` to the word spoken for it, and is merged with the defaults one key at a time.
- `announce: false` leaves out the live region, and `viewport.announce` then does nothing.
- `application: false` leaves out `role="application"` and the hint and keeps the label and the live region, for a board that holds the page's own text. The board on this site's home page uses it.

While a note or text element is being edited, its text is a multi-line textbox named "Note text", "Text", or "Label" for the text inside a shape or on an arrow.

## How an element is described

| Element                           | Spoken                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------- |
| Note                              | "Note: " and its text                                                             |
| Text                              | "Text: " and its text                                                             |
| Rectangle, ellipse, diamond, line | "Rectangle", "Ellipse", "Diamond" or "Line", then ": " and its text if it has any |
| Arrow                             | "Arrow", its label, and "from" and "to" the elements it is attached to            |
| Image                             | "Image", then ": " and its alt text if it has any                                 |
| Frame                             | "Frame", then ": " and its title if it has one                                    |
| Stroke                            | "Drawing"                                                                         |
| HTML element                      | "Embedded content"                                                                |
| Element type from a plugin        | its `describe` result, else its kind and `searchText`, else its kind              |

Text longer than 80 characters is cut at the last word break within the first 80 and ends with "…". Alt text is spoken whole. An arrow end on a hidden layer is left out, and an end that is itself an arrow is spoken as "Arrow".

An [element type from a plugin](/docs/writing-a-plugin/#define-an-element-type) can say what it is with `describe`. The kind is the `kinds` string for its `extensionType`, or the part after the colon with a capital letter, so `my-app:marker` is "Marker":

```ts
const markerDefinition: ElementTypeDefinition<Marker> = {
  // ...
  describe: (el) => `Marker: ${el.label}`,
};
```

An empty or throwing `describe` falls back to `searchText`.

## Motion

`motion: 'system'`, the default, follows `prefers-reduced-motion` and keeps following it when the setting changes. `'reduced'` and `'full'` pin it. With motion reduced:

- a pan that ends in a flick stops where it is;
- the camera jumps instead of gliding when Tab reveals an element, the command palette reveals a result, a presentation changes slide, a link opens an element on the board, and a `RemoteFocusReceiver` follows another person;
- a ping shows one still ring instead of an expanding pulse;
- the command palette's outline around a found element disappears after 1.5 seconds without fading;
- `@fieldnotes/ui` buttons change colour without a transition.

The laser pointer's trail still fades, and a `CameraAnimator` you create yourself still animates: check `viewport.isMotionReduced()` before calling `animateTo`.

An explicit `panInertia` in the viewport options, `animate` in `presentation.start()`, or `animate` on a `RemoteFocusReceiver` wins over `motion`, so `animate: true` animates even with motion reduced.

`viewport.setMotion(setting)` changes the setting, `getMotion()` returns what was last set, `isMotionReduced()` returns the resolved value, and `onMotionChange(listener)` reports each change of that value and returns an unsubscribe function. The wrapper carries `data-fieldnotes-motion="full"` or `"reduced"` for your own CSS.

## The focus ring

When the board gets focus from the keyboard, core draws a 2px ring just inside the wrapper's edge, above the canvas and any HTML elements. A mouse, touch or pen press focuses the board without the ring in browsers that support the `focusVisible` option of `focus()`. The ring is the `focusRing` [theme token](/docs/theming/), `#3730a3` in light and `#a5b4fc` in dark, which also colours focus in the command palette, the context menu and the text editor.

Two CSS variables on the wrapper or any ancestor change it, and `transparent` removes it:

```css
.my-board {
  --fieldnotes-focus-ring: #b8322a;
  --fieldnotes-focus-ring-width: 3px;
}
```

The rules sit inside `:where(...)`, so any rule of your own on `.fieldnotes-board:focus-visible` wins. If you remove the ring, give the board another visible focus style. In `@fieldnotes/ui`, `--fieldnotes-ui-focus-ring` sets the colour of every control's ring.

## Alt text for images

`ImageElement.alt` holds an image's text alternative. It is saved only when it is not empty, so a board without alt text saves the same JSON as before. The board speaks it when the image is selected, and an SVG export writes it as the image's `<title>`.

Set it in one undo step:

```ts
viewport.transaction(() =>
  viewport.store.update(imageId, { alt: 'Floor plan of the ground floor' }),
);
```

The store cuts `alt` to 2,000 characters (`MAX_IMAGE_ALT_LENGTH`) when an image is added, updated or loaded, and the sync protocol rejects an image whose `alt` is longer. With one unlocked image selected, the [format panel](/docs/editor-interface/) shows an Alt text field that saves when it changes or when you press anywhere else.

## Not covered

- No claim of conformance to WCAG or any other standard.
- The board is a canvas with no hidden DOM copy of its elements. Apart from HTML elements, which are DOM nodes, only the label, the hint and the announcements describe it to assistive technology.
- Drawing, placing elements with a tool and resizing need a pointer. From the keyboard you can select, nudge, rotate and flip elements and run actions.
- The minimap is hidden from assistive technology (`aria-hidden="true"`).
- There is no high-contrast theme. Custom [theme tokens](/docs/theming/) can raise contrast.
- Changes made by other people are not announced.
- The announcement strings default to English, and no translations ship with the package. The `strings` table in [Translations](/docs/translations/) replaces them, and `a11y.strings` still works under it.
- The board has not been checked with a screen reader by hand.
