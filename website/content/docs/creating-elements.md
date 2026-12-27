---
title: Creating elements
description: By the end of this page you can add elements to a board from code as one undo step, describe a diagram as plain objects, save and open library files, and convert Excalidraw libraries.
group: Guides
order: 15
---

`viewport.insertElements` adds copies of elements you already have, such as a template or a library item. `viewport.createElements` builds elements from short descriptions called skeletons and adds them the same way. Library files hold sets of elements to reuse, and `convertExcalidrawLibrary` turns an Excalidraw library into the same items.

## Insert elements

::code{example="creating-elements" region="insert"}

`insertElements(elements, options)` treats `elements` as a template and leaves them unchanged:

- Every copy gets a new id. Parents, bound text, arrow bindings, groups and element links point at the new copies. A reference to an element outside the set is dropped, so an arrow bound to a missing element keeps a free end and an element link to one is removed.
- `editor`, `ownerId` and `audience` are removed.
- The copies land on the active layer, on top of everything else. A locked active layer still takes them, as a paste does.
- The insert is one undo step.

The options:

- `at`: the world point the set's bounding box is centred on. Without it the elements keep their positions.
- `select` (default `true`): selects the inserted elements that have no parent in the set, after switching to the select tool. On a board with no select tool nothing is selected, and the ids still come back.

The promise resolves to the ids of those top-level elements. The elements are checked as a paste is: extension elements your board did not register are removed, and anything else that fails the check rejects the promise with the board unchanged. It also rejects when `at` would move a coordinate out of the finite range.

Images are re-hosted as they are on paste. A `blob:` source is read into a data URL, or uploaded through the `assets` resolver when the board has one, and with a resolver a `data:` source is uploaded too. An image whose upload fails is left out and reported to `onImageError` with `reason: 'upload'`. The board does not otherwise check image sources, here or on paste. The sync relay refuses an image whose source is not `http:`, `https:`, `data:image/` or relative, and runs its `allowImageSrc` hook when one is set. Because of re-hosting, `insertElements` is asynchronous. With no image to re-host, the board changes before the promise settles.

The insert resolves to `[]` and changes nothing while a pointer gesture is in progress, inside `viewport.transaction`, or after `viewport.destroy()`. It is not queued for later. When the board becomes busy only after an upload, the files are already uploaded and go unused.

## Describe elements as skeletons

A skeleton is a plain object for one element. `createElements(skeletons, options)` builds them, then inserts them as `insertElements` does with the same options:

::code{example="creating-elements" region="skeleton"}

Every skeleton has `x` and `y` (arrows use `from` and `to` instead) and can have:

- `id`: a local name other skeletons in the same call use to refer to it. It never becomes the element's id.
- `group`: skeletons with the same string form one group.
- `rotation`: radians, clockwise. Frames ignore it, and arrows have none.
- `locked` and `link`. The store drops a link that is not `http`, `https`, `mailto` or an element link.

| `type`   | Fields and defaults                                                                                                                                                                                            |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `note`   | `text`, `html`, `width` and `height` (200 × 100), `backgroundColor` (`#ffeb3b`), `textColor` (`#000000`), `fontSize` (18)                                                                                      |
| `text`   | `text`, `html`, `fontSize` (16), `color` (`#1a1a1a`), `textAlign` (`left`), `width`. Without `width` the text sizes to its longest line and does not wrap; with it the text wraps at that width                |
| `shape`  | `shape` (`rectangle`, `ellipse`, `diamond` or `line`; default `rectangle`), `width` and `height` (100 × 100), `strokeColor` (`#000000`), `strokeWidth` (2), `fillColor` (`none`), `flip` (lines only), `label` |
| `arrow`  | `from`, `to`, `label`, `bend` (0), `routing` (`bezier` or `elbow`), `color` (`#000000`), `width` (2), `strokeStyle`, `fixedSegments` (elbow arrows only)                                                       |
| `frame`  | `title` (the strings table's frame name, else `Frame`), `color` (`#64748b`), `children`, `width` and `height`                                                                                                  |
| `image`  | `src`, `width` and `height` (300 × 200), `alt`                                                                                                                                                                 |
| `stroke` | `points` relative to `x` and `y`, each with an optional `pressure` from 0 to 1 (0.5), `color` (`#000000`), `width` (2), `opacity` (1)                                                                          |

Text is plain by default: it is escaped, and each line break becomes a new line. With `html: true` the text is HTML, sanitised as a note's text is.

### Labels, arrows and frames

::code{example="creating-elements" region="flowchart"}

- `label` on a rectangle, ellipse, diamond or arrow becomes its bound text. It is a string, or `{ text, html, fontSize, color }`; the font size defaults to 16 on shapes and 14 on arrows, and the colour to `#1a1a1a`. A shape grows taller to fit its label, as it does when you type. An empty label adds no text, and a label on a line is an error.
- An arrow end is a point, or `{ id }` to attach it to that skeleton. Notes, text, images and shapes take arrows. An attached end starts at the centre of the element after any growth for its label, and curved and straight arrows are drawn to the element's edge. An elbow arrow has no bend, so `bend` is ignored with `routing: 'elbow'`.
- `fixedSegments` holds segments of an elbow arrow in place. It lists up to 16 `{ axis, value }` entries: `axis: 'x'` pins a vertical segment at that x, `axis: 'y'` a horizontal one at that y. Other routings ignore it.
- `children` lists the frame's members by `id`. With neither `width` nor `height`, the frame fits around its children with 24px padding and a 24px title bar, and its `x` and `y` are ignored; with no children it is 80 × 48 at `x`, `y`. A frame with both is at least 80 × 48. A frame cannot be a child, and a skeleton can be in only one frame.

The built elements come in this order: frames, then the other elements in the order given, each container followed by its label, then arrows, each followed by its label.

### Errors

A skeleton that breaks a rule throws an `Error` reading `Skeleton <index>: <reason>`, where `<index>` counts from 0, and nothing is built or inserted. `createElements` rejects with it.

| Case                                                                                    | Reason                                                     |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| A `type` that is not one of the seven                                                   | `unknown type "<type>"`                                    |
| Two skeletons with the same `id`                                                        | `duplicate id "<id>"`                                      |
| An arrow end or frame child naming no skeleton                                          | `unknown id "<id>"`                                        |
| An arrow end naming a frame, an arrow or a stroke                                       | `an arrow cannot bind to a frame` (`an arrow`, `a stroke`) |
| Both arrow ends at the same point                                                       | `arrow has zero length`                                    |
| A frame listed as a frame's child                                                       | `a frame cannot be a frame child`                          |
| A skeleton listed by two frames (the index is the second frame's)                       | `"<id>" is in two frames`                                  |
| `label` on a line                                                                       | `a line cannot have a label`                               |
| A frame with only one of `width` and `height`                                           | `width and height go together`                             |
| `x`, `y`, `rotation`, `bend`, an arrow end's or a stroke point's `x` or `y`, a pressure | `<field> must be a finite number`                          |
| A negative or non-finite `width`, `height` or `strokeWidth`                             | `<field> must be a non-negative number`                    |
| A `fontSize`, including a label's, that is not above 0                                  | `fontSize must be positive`                                |
| `opacity` or a pressure outside 0 to 1                                                  | `<field> must be between 0 and 1`                          |
| A stroke with fewer than two points                                                     | `a stroke needs at least two points`                       |

Skeletons cover the built-in element types. Add extension elements with `insertElements`.

## Build without a board

`buildElements(skeletons, { registry, strings })` returns the elements `createElements` would insert, without a viewport. It needs `DOMParser`, because text is sanitised and measured as HTML. For exact text sizes it also needs a canvas, or a measurer set with `setTextMeasurer`. Pass `strings` for the default frame title; `createElements` passes the board's own.

## Library files

A library file holds named sets of elements. Its extension is `LIBRARY_FILE_EXTENSION` (`.fieldnoteslib`) and its MIME type `LIBRARY_MIME_TYPE` (`application/vnd.fieldnotes.library+json`). The file is JSON:

```json
{
  "type": "fieldnotes/library",
  "version": 1,
  "stateVersion": 6,
  "items": [{ "id": "…", "name": "Approval step", "elements": [] }]
}
```

`elements` are saved elements, as in a board saved with `exportJSON`, and `stateVersion` is the board format they were saved in.

::code{example="creating-elements" region="library"}

`createLibraryItem(viewport, ids, name)` makes an item from `ids` (the selection when left out), their frame children and their bound text. HTML elements and the host fields `editor`, `ownerId` and `audience` are left out, and the elements move so their bounding box starts at (0, 0). It returns `null` when nothing is left. `serializeLibrary(items)` writes the file.

The [library panel](/docs/libraries/) in `@fieldnotes/ui` gives users these items as thumbnails to drag or tap onto the board, and imports and exports library files.

`parseLibrary(input, registry)` reads a file as text or as parsed JSON. Treat any library file as untrusted. It returns `null` when the file:

- is text longer than 16 MiB (16 × 1024 × 1024 characters);
- is not JSON, or its `type` is not `fieldnotes/library`;
- has a `version` other than 1, or a `stateVersion` that is not a whole number from 1 to the board format this version of `@fieldnotes/core` saves;
- has no `items` array, more than 1,000 items, or an item with more than 2,000 elements.

Otherwise it returns the items it can read. Each item is cleaned:

- HTML elements are removed, and so are images whose source is not `http:`, `https:`, `data:image/` or relative. References to removed elements are dropped.
- A link that is not `http`, `https`, `mailto` or an element link is removed.
- Elements saved in an older board format are upgraded. Extension elements `registry` does not know are removed; pass `viewport.elementRegistry`.
- A name that is not a string is dropped, and a longer one is cut to 200 characters. An id seen earlier in the file is replaced.

An item is skipped when it has no id, when its elements fail the checks a board load makes, when any coordinate, size or arrow bend is beyond 1e9 either way, or when no element is left.

Library content keeps the licence its author gave it.

## Convert an Excalidraw library

::code{example="creating-elements" region="excalidraw"}

`convertExcalidrawLibrary(input)` reads an Excalidraw library (`.excalidrawlib`) as text or as parsed JSON, version 2 (`libraryItems`) or version 1 (`library`). It reads only what it is given and fetches nothing. It returns `{ items, skipped }`, or `null` when the input is not an Excalidraw library, is text longer than 16 MiB, has more than 1,000 items or an item with more than 2,000 elements, or has a line or freehand drawing with more than 100,000 points.

A version 2 item keeps its name, cut to 200 characters, and its id unless the id is missing or repeated. Elements keep their positions from the file; `insertElements` with `at` places them.

| Excalidraw                      | Field Notes                                                                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rectangle, ellipse, diamond     | A shape of that kind. A `transparent` background becomes no fill, and any other background a solid fill                                                                                                     |
| Line with two points            | A line shape                                                                                                                                                                                                |
| Line with more points, freedraw | A stroke, with the drawing's pressures (0.5 where there are none) and opacity                                                                                                                               |
| Text                            | A text element. Text inside a rectangle, ellipse, diamond or arrow becomes that element's label; a second text in the same container stays free text                                                        |
| Arrow                           | An arrow. Attached ends stay attached to shapes and text, dashed and dotted lines are kept, an elbow arrow stays an elbow arrow, and a curved arrow with three or more points bends toward its middle point |
| Frame                           | A frame with its name and children. A frame smaller than 80 × 48 is skipped and its children stay                                                                                                           |
| Angle, group, link, locked      | Rotation, the outermost group, the link unless Field Notes refuses it, locked                                                                                                                               |

These are lost:

- the hand-drawn look (roughness), and hachure and cross-hatch fills, which become solid;
- dashed and dotted outlines on shapes, rounded corners and fonts;
- opacity on anything but strokes;
- start arrowheads and arrowhead styles;
- the fill of a closed line with more than two points;
- groups inside groups;
- where an attached arrow meets its element: arrow ends point at the element's centre.

A font size or stroke width above 1,000 takes the default, and so does a colour longer than 256 characters. An arrow attached to an element that was skipped, an arrow, a frame or a line with more than two points ends free at its drawn point. An arrow attached at both ends to the same element, or to two elements with the same centre, ends free at its drawn points. An arrow whose drawn ends meet and that does not join two elements is skipped.

`skipped` counts what was left out, by key: `deleted` for deleted elements, `arrow` for skipped arrows whose ends meet, the element's type for images, embeds, unknown types, repeated ids, elements with missing or out-of-range geometry and undersized frames, and `unknown` for an element with no type. An item that still cannot be built, or would not survive a save and reload as a library file, is dropped and its elements counted under `error`. An item with nothing left is dropped. A skipped element never fails the file.

## Diamonds

`shape: 'diamond'` draws a diamond whose corners are the midpoints of its box's sides. `new ShapeTool({ shape: 'diamond' })`, or `setOptions({ shape: 'diamond' })` on the registered shape tool, draws one; Shift keeps it square, as for a rectangle.

- Its text sits in the middle half of the box. It grows for its text so that box is the text's height plus 8px, and edits like a rectangle's.
- A click hits anywhere in its box, as for an ellipse.
- Arrows attached to a diamond end on its outline, also when it is rotated.
- [Accessibility](/docs/accessibility/#how-an-element-is-described) lists how the board describes it.
