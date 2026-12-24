# @fieldnotes/core

The framework-free canvas engine of Field Notes: drawing tools, shapes, notes, layers and live HTML elements on an infinite board.

## Features

- **Infinite canvas** — pan, zoom, pinch-to-zoom
- **Freehand drawing** — pencil tool with stroke smoothing and pressure-sensitive width
- **Sticky notes** — editable text notes with customizable colors
- **Arrows** — curved bezier and elbow arrows with element binding
- **Shapes** — rectangles, ellipses and diamonds with fill and stroke
- **Frames**: explicit, non-nested groups that clip their children
- **Text** — standalone text elements with font size and alignment
- **Images** — drag & drop or programmatic placement (canvas-rendered for proper layer ordering)
- **HTML embedding** — add any DOM element as a fully interactive canvas citizen
- **Canvas-routed HTML painters** — register a painter to draw `html` elements on the canvas (screen, minimap, and export) instead of the DOM, with typed element activation events
- **Layers** — named layers with visibility, locking, and absolute ordering
- **Select & multi-select** — click, drag box, move, resize (layer-aware)
- **Undo / redo** — history of the last 100 steps
- **State serialization** — export/import JSON snapshots with automatic migration
- [**Export**](https://fieldnotesjs.dev/docs/export/): PNG, SVG and PDF export
- [**Theming**](https://fieldnotesjs.dev/docs/theming/): light, dark or system board themes, colour token overrides, and exports in the board's theme
- **Performance instrumentation** — `getRenderStats()` and `logPerformance()` for frame timing
- **Touch & tablet** — Pointer Events API, pinch-to-zoom, two-finger pan, stylus pressure
- **Zero dependencies** — vanilla TypeScript, no framework required
- **Tree-shakeable** — ESM + CJS output

## Install

```bash
npm install @fieldnotes/core
```

### Domain packages

Core is domain-agnostic. VTT-specific features (grid, fog of war, measurement, templates, tokens) live in [`@fieldnotes/vtt`](../vtt/):

```bash
npm install @fieldnotes/vtt
```

## Quick Start

```typescript
import { Viewport, createDefaultTools, defaultFeatures } from '@fieldnotes/core';

// Mount on any container element; createDefaultTools() returns hand, select, pencil, eraser,
// arrow, note, text, shape and frame tools, and select starts active
const viewport = new Viewport(document.getElementById('canvas'), {
  background: { pattern: 'dots', spacing: 24 },
  tools: createDefaultTools(),
  plugins: defaultFeatures(), // command palette, shortcuts help and presentation
});

// Restore and persist the board
const saved = localStorage.getItem('board');
if (saved) viewport.loadJSON(saved);
let saveTimer: ReturnType<typeof setTimeout> | undefined;
viewport.onStateChange(() => {
  // Fires on every change, including each camera move; save once changes settle
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem('board', viewport.exportJSON()), 250);
});

// Clean up when done
viewport.destroy();
```

Pass `tools: [...]` instead (for example `[...createDefaultTools(), new ImageTool()]`) to
choose your own set, or register tools later with `viewport.toolManager.register(tool)`.

Your container element needs a defined size (width/height). The canvas fills its container.

`viewport.onDestroy(listener)` calls the listener once, after `destroy()` has run every disposer
including plugin disposal, and returns an unsubscribe function. `viewport.getThemeSpec()` returns
what was last passed to `setTheme` (or the `theme` option). `viewport.onThemeSpecChange(listener)`
fires on every `setTheme` call, including a switch from `'light'` to `'system'` on a light OS that
leaves the resolved theme unchanged.

### Optional features

`Viewport` installs no tools and no optional features by itself, so a bundle carries only what you
import. Each feature is a plugin for the `plugins` option:

- `paletteFeature(options?)`: the [command palette and shortcuts help](https://fieldnotesjs.dev/docs/tools-and-input/#command-palette-and-find-on-the-board).
- `presentationFeature()`: [presentation mode](https://fieldnotesjs.dev/docs/tools-and-input/#presentation) behind `viewport.presentation`.
- `minimapFeature()`: the overview minimap in the bottom-right corner.
- `defaultFeatures(options?)`: `paletteFeature` and `presentationFeature` together.

Export works the same way: `exportImage(viewport, options?)`, `exportSvg(viewport, options?)` and
`exportPdf(viewport, options?)` are functions that take the viewport.

## Embedding HTML Elements

The main differentiator — embed any DOM node as a fully interactive canvas element:

```typescript
const card = document.createElement('div');
card.innerHTML = '<h3>My Card</h3><button>Click me</button>';

// Buttons, inputs, links — everything works
card.querySelector('button').addEventListener('click', () => {
  console.log('Clicked inside the canvas!');
});

const elementId = viewport.addHtmlElement(card, { x: 100, y: 200 }, { w: 250, h: 150 });
```

HTML elements pan, zoom, resize, and interleave by layer/`index` with canvas-rendered content. They
use a **two-mode interaction model**:

- **Default** — the element can be selected, dragged, and resized like any other element
- **Double-click** — enters interact mode, making buttons, inputs, and links work
- **Escape** or **click outside** — exits interact mode

You can also exit interact mode programmatically:

```typescript
viewport.stopInteracting();
```

## Adding Images

```typescript
// Programmatic
viewport.addImage('https://example.com/photo.jpg', { x: 0, y: 0 });
viewport.addImage('/assets/map.png', { x: 0, y: 0 }, { w: 800, h: 600 });

// Drag & drop is handled automatically — drop images onto the canvas
```

> **Important: Use URLs, not base64 data URLs.** Images are stored inline in the serialized state. A single base64-encoded photo can be 2-5MB, which will blow past the `localStorage` ~5MB quota and make JSON exports impractical. Upload images to your server or CDN and use the URL. For dropped, pasted and imported images, set `assets` (see the ViewportOptions reference). For offline/local-first apps, store blobs in IndexedDB and reference them by URL.

## Adding Shapes

```typescript
// Default: a centered 100×100 rectangle
const id = viewport.addShape();

// Override shape, size, position, and colors
viewport.addShape({
  shape: 'ellipse',
  size: { w: 200, h: 120 },
  position: { x: 0, y: 0 },
  strokeColor: '#1d4ed8',
  fillColor: '#dbeafe',
  strokeWidth: 2,
});
```

`addShape(opts?): string` creates a shape in a single undo step, selects the new shape, and returns its id. With no options it places a 100×100 rectangle centered in the current viewport — a keyboard-friendly path to shape creation.

`shape: 'diamond'` draws a diamond whose corners are the midpoints of its box's sides. The shape
tool draws one with `new ShapeTool({ shape: 'diamond' })` or `setOptions({ shape: 'diamond' })`.
Its bound text sits in the middle half of the box, and the diamond grows so that box is the text's
height plus 8px. Clicks hit its whole box, as for an ellipse. Curved and straight arrows attached
to it end on its outline, also when it is rotated. Elbow arrows meet a corner; on a rotated
diamond they land where they would on a rotated rectangle, at the middle of a side of the
unrotated box.

## Creating elements

```typescript
const ids = await viewport.createElements(
  [
    { type: 'shape', id: 'ask', x: 0, y: 0, width: 160, height: 60, label: 'Request' },
    {
      type: 'shape',
      id: 'check',
      shape: 'diamond',
      x: 0,
      y: 120,
      width: 160,
      height: 100,
      label: 'Approved?',
    },
    { type: 'arrow', from: { id: 'ask' }, to: { id: 'check' }, label: 'review' },
    { type: 'frame', x: 0, y: 0, title: 'Release', children: ['ask', 'check'] },
  ],
  { at: { x: 0, y: 0 } },
);
```

`viewport.insertElements(elements, options?)` adds copies of `elements` with new ids as one undo
step and resolves to the ids of the copies with no parent in the set:

- Parents, bound text, arrow bindings, groups and element links are remapped to the copies; a
  reference to an element outside the set is dropped. `editor`, `ownerId` and `audience` are
  removed.
- The copies land on the active layer, on top, even when that layer is locked, as a paste does.
- `at` centres the set's bounding box on a world point; without it positions are kept. `select`
  (default `true`) selects the inserted elements, switching to the select tool when one is
  registered.
- The elements are checked as a paste is. Extension elements the board did not register are
  removed; anything else invalid, or an `at` that moves a coordinate out of the finite range,
  rejects the promise with the board unchanged.
- Images are re-hosted as on paste (`blob:` sources, and `data:` sources when `assets` is set). A
  failed upload leaves the image out and calls `onImageError`. As on paste, the board does not
  otherwise check image sources; the sync relay refuses disallowed schemes and runs its
  `allowImageSrc` hook when set.
- It resolves to `[]` without changes during a pointer gesture, inside `viewport.transaction` or
  after `destroy()`. An insert that becomes busy after an upload has already uploaded its files.

`viewport.createElements(skeletons, options?)` builds elements from skeletons, then inserts them
the same way. `buildElements(skeletons, { registry, strings }?)` builds them without a board; it
needs `DOMParser`, and a canvas or `setTextMeasurer` for exact text sizes. Skeleton types are
`note`, `text`, `shape`, `arrow`, `frame`, `image` and `stroke`; each has `x` and `y` (arrows have
`from` and `to`), and optional `id` (a local name other skeletons refer to), `group`, `rotation`,
`locked` and `link`.

- Plain text is escaped; `html: true` passes HTML, sanitised as a note's text is.
- A `label` on a rectangle, ellipse, diamond or arrow becomes bound text, and the shape grows to
  fit it. An empty label adds nothing; a label on a line is an error.
- An arrow end `{ id }` attaches to that note, text, image or shape and starts at its centre.
  Elbow arrows ignore `bend`.
- A frame with neither `width` nor `height` fits its `children` with 24px padding.
- A bad skeleton throws `Skeleton <index>: <reason>` before anything is built, such as
  `duplicate id "a"`, `unknown id "b"` or `an arrow cannot bind to a frame`.

Extension elements go through `insertElements`. [Creating elements](https://fieldnotesjs.dev/docs/creating-elements/)
lists every field, default and error.

## Library files

A library file (`LIBRARY_FILE_EXTENSION`, `.fieldnoteslib`; `LIBRARY_MIME_TYPE`,
`application/vnd.fieldnotes.library+json`) is JSON:
`{ type: 'fieldnotes/library', version: 1, stateVersion, items: [{ id, name?, elements }] }`.

```typescript
const item = createLibraryItem(viewport, viewport.getSelectedIds(), 'Approval step');
const text = serializeLibrary(item ? [item] : []);

const items = parseLibrary(text, viewport.elementRegistry); // null when the file is invalid
const [first] = items ?? [];
if (first) await viewport.insertElements(first.elements, { at: { x: 0, y: 0 } });
```

- `createLibraryItem(viewport, ids?, name?)` takes `ids` (default: the selection) with their frame
  children and bound text, leaves out HTML elements and host fields, and moves the set so its
  bounding box starts at (0, 0). It returns `null` when nothing remains.
- `parseLibrary(input, registry?)` reads untrusted text or parsed JSON. It returns `null` for text
  over 16 MiB, a wrong `type`, a `version` other than 1, an unknown `stateVersion`, more than 1,000
  items or an item with more than 2,000 elements. It removes HTML elements, images whose source is
  not `http:`, `https:`, `data:image/` or relative, and disallowed links; skips items whose
  elements fail the board's checks or have a coordinate, size or arrow bend beyond 1e9; renames
  repeated item ids; and cuts names to 200 characters.

`convertExcalidrawLibrary(input)` turns an Excalidraw library (version 1 or 2, text or parsed
JSON) into `{ items, skipped }`, or `null` when it is not one. It fetches nothing. Shapes, lines,
freedraw, text, labels, arrows with their bindings, and frames convert; `skipped` counts what was
left out by key (`deleted`, the element type, `unknown`, and `error` for an item that could not be
built). The conversion loses the hand-drawn look, hachure and cross-hatch fills (they become
solid), dashed and dotted shape outlines, rounded corners, fonts, opacity except on strokes, start arrowheads
and arrowhead styles, fills of closed multi-point lines and nested groups, and arrow ends point at
element centres. [Creating elements](https://fieldnotesjs.dev/docs/creating-elements/#convert-an-excalidraw-library)
has the full mapping. Library content keeps the licence its author gave it.

## Image Export

Export the canvas as a PNG image:

```typescript
const blob = await exportImage(viewport, {
  scale: 2, // pixel density (default 2)
  padding: 20, // world-space padding around content (default 0)
  background: '#fff', // fill color
  filter: (el) => el.type !== 'html', // optional per-element filter
  imageTimeoutMs: 10_000, // maximum wait per image
  maxDimension: 16_384, // maximum output width or height
  maxPixels: 67_108_864, // maximum output pixel count
  onAssetError: ({ elementId, src, reason }) => {
    console.warn(`Could not export ${elementId} (${reason}): ${src}`);
  },
});
```

`frameId` exports one root frame's exact content rectangle and only its descendants. It leaves out
the frame title, border, padding chrome, and unrelated overlap. Empty frames still produce exact-size
output. `frameId` works with `exportImage()` and `exportSvg()`. For raster export it conflicts with
`region`, so supplying both throws. `filter`, explicit `background`, HTML renderers and painters,
image diagnostics, registry capabilities, and render hooks still apply. Frame PNG export defaults to
transparent; JPEG retains its opaque default.

See the [export guide](https://fieldnotesjs.dev/docs/export/). Remote images are
requested with anonymous CORS using their original URLs. PNG and PDF exports draw a placeholder when
an image fails; `onAssetError` reports `cors`, `load`, `timeout`, or `encode`, and without a callback
each failed URL logs one `console.warn`. `exportSvg` writes text, notes and labels as SVG text and
can embed font faces you supply. `exportPdf` resolves to a PDF with one picture page per frame, or
one for the board, and keeps element links clickable.

`embedScene: true` stores the exported elements in the PNG or SVG, so the file can be opened again
as a board. The scene holds every element inside the export bounds, including ones that fog or
render hooks paint over, so never embed it in an export for viewers who must not see those
elements. PDF links still point at elements under fog; pass `links: false` when sharing a fogged
board. `readSceneFile` reads the scene back, and dropping the file on a board inserts it:

```typescript
const png = await exportImage(viewport, { embedScene: true });
const state = png ? await readSceneFile(png) : null;
if (state) viewport.loadState(state);
```

Application-owned HTML embeds require an explicit rasterization hook. Return a ready canvas-compatible
image source; Field Notes applies the element's size, rotation, paint order, and layer opacity in both
PNG and SVG exports:

```typescript
const options = {
  htmlTimeoutMs: 10_000,
  renderHtml: async (element) => {
    const node = document.querySelector(`[data-element-id="${element.id}"]`);
    return node ? rasterizeToCanvas(node) : null; // application or library implementation
  },
  onHtmlError: ({ elementId, reason }) => {
    console.warn(`Could not export HTML element ${elementId}: ${reason}`);
  },
};

const png = await exportImage(viewport, options);
const svg = await exportSvg(viewport, options);
```

Without `renderHtml`, embeds remain omitted and can be observed through `onHtmlError`.

## Performance Monitoring

```typescript
// Get a snapshot of render stats
const stats = viewport.getRenderStats();
// { fps, avgFrameMs, p95FrameMs, lastGridMs, frameCount }

// Log stats to console every 2 seconds (returns stop function)
const stop = viewport.logPerformance(2000);
// [FieldNotes] fps=60 frame=1.2ms p95=2.1ms grid=0.1ms
stop(); // stop logging
```

## Camera Control

```typescript
const { camera } = viewport;

camera.pan(100, 50); // pan by offset
camera.moveTo(0, 0); // jump to position
camera.setZoom(2); // set zoom level
camera.zoomAt(1.5, { x: 400, y: 300 }); // zoom toward screen point

const world = camera.screenToWorld({ x: e.clientX, y: e.clientY });
const screen = camera.worldToScreen({ x: 0, y: 0 });

camera.onChange(() => {
  /* camera moved */
});

const removeConstraint = camera.addConstraint((next) => ({
  ...next,
  zoom: Math.min(next.zoom, 2),
}));
removeConstraint();
```

Constraints run in registration order for every camera mutation and animation. The function
returned by `addConstraint` unregisters that constraint.

## Presentation

Install `presentationFeature()` (or `defaultFeatures()`) in `plugins` first; without it
`presentation.start()` throws.

```ts
const presentation = createPresentationSource(viewport);

viewport.presentation.start();
viewport.presentation.next();
viewport.presentation.onChange(() => {
  console.log(viewport.presentation.getState());
});
presentation.subscribe(() => renderPresentation(presentation.getSnapshot()));
```

`start()` steps through every frame on a visible layer, in scene order, unless you pass `slides`. Right/Down arrow, PageDown and Space go forward; Left/Up arrow, PageUp and Shift+Space go back; Home and End jump to the first and last slide; Escape exits. These keys can't be rebound. `createPresentationSource(viewport)` exposes the same state as a `subscribe`/`getSnapshot` source for framework stores. Give the host container an opaque background, because the fullscreen backdrop is black.

## Element Store

Direct access to canvas elements:

```typescript
const { store } = viewport;

const all = store.getAll(); // visible scene order: layer, then depth-first hierarchy
const el = store.getById('some-id'); // includes a remote orphan retained for repair
const strokes = store.getElementsByType('stroke');
const children = store.getChildren('some-id');
const descendants = store.getDescendants('some-id');

store.update('some-id', { locked: true });
store.remove('some-id');
viewport.setParent('child-id', 'parent-id');

store.on('add', (el) => console.log('added', el));
store.on('remove', (el) => console.log('removed', el));
store.on('update', ({ previous, current }) => {
  /* ... */
});
```

`getAll`, type queries, and spatial queries use the visible hierarchy projection. A remote child
whose parent has not arrived remains available through `getById` but is omitted from those queries.
An extension parent can define `clipBounds` as an axis-aligned world rectangle; it clips descendants,
and nested parent clips intersect. `FrameElement` is a built-in root-only parent. Frames do not nest
or rotate, and geometry alone never adds a child. Use `FrameTool` or `createFrame()` to make one:

```ts
const frame = createFrame({
  position: { x: 0, y: 0 },
  size: { w: 320, h: 180 },
  layerId: viewport.layerManager.activeLayerId,
});
store.add(frame);
viewport.addToFrame(frame.id, [elementId]);
viewport.removeFromFrame(frame.id, [elementId]);
viewport.dissolveFrame(frame.id);
```

Resizing a frame keeps its children at their existing geometry. Deleting a frame deletes its
subtree. Dissolving it removes the frame and preserves direct children as roots.

## Undo / Redo

```typescript
viewport.undo();
viewport.redo();

viewport.history.canUndo; // boolean
viewport.history.canRedo; // boolean
viewport.history.onChange(() => {
  /* update UI */
});
```

## Layers

Organize elements into named layers with visibility, lock, and ordering controls. All elements on a higher layer render above all elements on a lower layer, regardless of individual z-index.

```typescript
const { layerManager } = viewport;

// Create layers
const background = layerManager.activeLayer; // "Layer 1" exists by default
layerManager.renameLayer(background.id, 'Map');
const tokens = layerManager.createLayer('Tokens');
const notes = layerManager.createLayer('Notes');

// Set active layer — new elements are created on the active layer
layerManager.setActiveLayer(tokens.id);

// Visibility and locking
layerManager.setLayerVisible(background.id, false); // hide
layerManager.setLayerLocked(background.id, true); // prevent selection/editing

// Move elements between layers
viewport.moveElementToLayer(elementId, notes.id); // one undo step

// Reorder layers
layerManager.reorderLayer(tokens.id, 5); // higher order = renders on top

// Query
layerManager.getLayers(); // sorted by order
layerManager.isLayerVisible(id);
layerManager.isLayerLocked(id);

// Listen for changes
layerManager.on('change', () => {
  /* update UI */
});
```

Locked layers prevent selection, erasing, and arrow binding on their elements. Hidden layers are invisible and non-interactive. The active layer cannot be hidden or locked — if you try, it automatically switches to the next available layer.

## State Serialization

```typescript
// Save
const json = viewport.exportJSON();
localStorage.setItem('canvas', json);

// Load
viewport.loadJSON(localStorage.getItem('canvas'));
```

> **Note:** Serialized state includes all layers and element `layerId` assignments. States saved before layers were introduced are automatically migrated — elements are placed on a default "Layer 1".

> **Two equivalent pairs:** `exportJSON()` / `loadJSON()` work with strings and are the
> canonical choice for persistence. `exportState()` / `loadState()` work with in-memory
> `CanvasState` objects, skipping the JSON round-trip — this is what `AutoSave` uses. The
> module-level `exportState` / `parseState` functions are no longer exported; use the
> `Viewport` methods.

## Tool Switching

```typescript
viewport.setTool('pencil');
viewport.setTool('hand');

viewport.toolManager.onChange((toolName) => {
  console.log('switched to', toolName);
});
```

## Keyboard shortcuts

Defaults (remappable): `Delete`/`Backspace` delete · `Escape` deselect · `mod+Z` undo ·
`mod+Y`/`mod+Shift+Z` redo · `mod+A` select all · `mod+C/V/D` copy/paste/duplicate ·
`[`/`]` z-order (with `mod` = to back/front) · `Shift+1` zoom-to-fit · `mod+=` zoom in ·
`mod+-` zoom out · `mod+0` reset zoom to 100% · arrows nudge · `Shift+H`/`Shift+V` flip · tool keys `V` select,
`H` hand, `P` pencil, `E` eraser, `A` arrow, `N` note, `T` text, `S` shape, `F` frame, and `L` laser when a `LaserTool` is registered · `mod+K` opens the command palette · `?` opens shortcuts help.

`mod` = Ctrl or Cmd. Shortcuts fire only while the canvas has focus (click it once or Tab to it);
pass `shortcuts: { scope: 'window' }` for page-wide handling.

While the board's wrapper itself has focus, Enter with nothing selected selects the first element
in view, Tab and Shift+Tab (`select.cycle`, `select.cycle-reverse`) move the selection through the
elements in reading order and bring each into view, and Escape clears the selection. Tab with
nothing selected leaves the board. Disabling `select.cycle` also turns off Enter. Shift+F10 or the
context menu key opens the context menu at the selection. See
[Accessibility](https://fieldnotesjs.dev/docs/accessibility/#keys).
`viewport.addKeyboardScope(element)` makes focus inside `element` (a toolbar outside the
container, say) count as inside the board for shortcuts, and returns a disposer. Text fields still
skip shortcuts.

```ts
const viewport = new Viewport(el, {
  shortcuts: {
    bindings: {
      'edit.duplicate': 'mod+shift+d', // remap
      'tool.pencil': ['p', 'b'], // multiple bindings
      'edit.copy': null, // disable
      'tool.my-custom-tool': 'f', // any registered tool works
    },
  },
});

viewport.shortcuts.rebind('edit.undo', 'mod+u');
viewport.shortcuts.disable('select.all');
viewport.shortcuts.reset(); // back to defaults
viewport.shortcuts.getBindings(); // current table (canonical ids) — render a settings UI
```

> **0.86 migration (pre-1.0):** `getBindings()` returns canonical map keys immediately. Legacy
> inputs remain temporarily accepted by `ViewportOptions.shortcuts.bindings`,
> `rebind`/`disable`/`reset`, and action `get`/`run`/`isEnabled`, but they do not preserve legacy
> keys in returned maps. Migrate persisted maps and key comparisons now: `undo` → `edit.undo` and
> `tool:pencil` → `tool.pencil`. Input aliases are removed in 0.88.0.

## Accessibility and motion

The board's wrapper has `role="application"`, an `aria-label` ("Board") and a polite live region
that speaks the local selection and the results of edits; changes from other people are not
announced. The [Accessibility](https://fieldnotesjs.dev/docs/accessibility/) page lists what it
says and what is not covered.

```ts
const viewport = new Viewport(el, {
  motion: 'reduced', // 'system' (default) follows prefers-reduced-motion
  a11y: { label: 'Sprint board', strings: { selectionCleared: 'Nothing selected' } },
});

viewport.announce('Board saved'); // through the same live region
viewport.setMotion('system');
viewport.getMotion(); // 'system'
viewport.isMotionReduced(); // the resolved value
viewport.onMotionChange((reduced) => console.log(reduced)); // returns an unsubscribe function
```

With motion reduced, pan flicks don't coast, core's camera moves jump instead of gliding, pings
hold still and the command palette's find outline doesn't fade. An explicit `panInertia`, or
`animate` on `presentation.start()` or a `RemoteFocusReceiver`, wins over `motion`. The wrapper
carries `data-fieldnotes-motion="full"` or `"reduced"`.

Keyboard focus draws a 2px ring inside the wrapper in the `focusRing` theme token (`#3730a3` light,
`#a5b4fc` dark). `--fieldnotes-focus-ring` and `--fieldnotes-focus-ring-width` on the wrapper or an
ancestor override it; `--fieldnotes-focus-ring: transparent` removes it.

## Actions

Every keyboard shortcut and context-menu entry is backed by a named **action** in the registry. Use `viewport.actions` to inspect, run, or extend them.

| Field            | Type                                   | Description                                                                                                  |
| ---------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `id`             | `string`                               | Namespaced unique id, e.g. `'edit.undo'`, `'tool.pencil'`                                                    |
| `label`          | `string \| (ctx) => string`            | Human-readable label                                                                                         |
| `keywords`       | `readonly string[]`                    | Search terms for command palette or filtering (optional)                                                     |
| `icon`           | `string`                               | Identifier only (e.g. `'undo'`); UI layers map it to a glyph. Core never renders it (optional)               |
| `shortcut`       | `readonly string[]`                    | Default key bindings (user rebinding overrides) (optional)                                                   |
| `allowShift`     | `boolean`                              | Match with or without Shift held (e.g. nudge). Default `false` (optional)                                    |
| `menu`           | `{ group, order }`                     | Context-menu placement (omit to hide from menu) (optional)                                                   |
| `enabled`        | `(ctx) => boolean`                     | Guard; disabled actions are hidden from the menu (optional)                                                  |
| `checked`        | `(ctx) => boolean`                     | On or pressed state, read with `isChecked(id)`. Default: never checked (optional)                            |
| `preventDefault` | `boolean`                              | Call `preventDefault` on the triggering keyboard event. Default `true` (optional)                            |
| `perform`        | `(ctx, invocation) => void \| boolean` | The action body. Returning `false` means "nothing happened" (keyboard then leaves the browser default alone) |

```ts
viewport.actions.list(); // all registered actions
viewport.actions.run('edit.undo', { source: 'api' }); // programmatic trigger
viewport.actions.onChange(() => {
  /* rebuild UI */
});
viewport.actions.isChecked('tool.pencil'); // false when unknown or without `checked`
viewport.actions.onStateChange(() => {
  /* re-read isEnabled and isChecked */
});
```

`actions.onStateChange(listener)` fires at most once per animation frame after a selection,
history, tool, gesture, element, layer, theme or presentation change. It is separate from
`viewport.onStateChange`. A plugin whose actions depend on its own state calls
`actions.notifyStateChange()` when that state changes.

The eight `arrange.align-*` actions (`left`, `center`, `right`, `top`, `middle`, `bottom`) and
`arrange.distribute-*` actions (`horizontal`, `vertical`) run
[`alignSelection` and `distributeSelection`](#aligning-the-selection). They have no shortcut and no
context-menu entry.

Plugins register actions through the configure context:

```ts
configure(ctx) {
  ctx.registerAction({
    id: 'stamp.apply',
    label: 'Apply stamp',
    shortcut: ['mod+shift+s'],
    menu: { group: 'stamp', order: 10 },
    enabled: (a) => a.selectedIds.length > 0,
    perform: (a) => { /* ... */ },
  });
}
```

> New action definitions passed to `viewport.actions.register()` or `ctx.registerAction()` must
> use canonical ids. Recognized legacy aliases are rejected with their canonical replacement;
> legacy lookup and input compatibility remains available until 0.88.0.

## Command palette, find and shortcuts help

`mod+K` opens the command palette. An empty query lists enabled actions with their current keys.
Typing filters actions and finds notes, text, arrow labels and frame titles, without regard to case or accents. Down and Up move through results and move the camera to the active board result. Enter runs an action or reveals a board result and closes the palette. Escape closes it. `?` opens shortcuts help, which lists current bindings.

```ts
viewport.palette.open('budget');
viewport.shortcutsHelp.open();
new Viewport(el, { plugins: [paletteFeature({ strings: { placeholder: 'Suche' } })] });
```

These need `paletteFeature()` (or `defaultFeatures()`) in `plugins`; without it `mod+K` and `?` do
nothing and `viewport.palette` and `viewport.shortcutsHelp` are inert. Use `--fieldnotes-palette-*` custom
properties to style the dialogs. They mount in the host container with `position: fixed`; if that container has a CSS `transform` or `filter`, they are placed against it instead of the window.

## Translations

The text core shows or speaks comes from one strings table; the
[Translations](https://fieldnotesjs.dev/docs/translations/#not-translated) page lists what it leaves
out. `DEFAULT_BOARD_STRINGS` is the English table; pass a translated copy, or only the keys you
change, as `strings`. A missing key falls back on its own: the `strings` table, then the older
option for that key (`a11y.strings`, the palette's `strings`, `placeholder`, `fontSizePresets`
labels), then English. The [Translations](https://fieldnotesjs.dev/docs/translations/) page lists
the sections and what switching does.

```ts
const viewport = new Viewport(el, {
  strings: { actions: { 'edit.undo': 'Annuler' }, names: { layer: 'Calque {n}' } },
});

viewport.setStrings({ actions: { 'edit.undo': 'Rückgängig' } }); // replaces the whole table
viewport.setStrings(); // back to the older options and English
viewport.getStrings(); // the resolved BoardStrings
viewport.onStringsChange((strings) => console.log(strings.a11y.board)); // once per setStrings
viewport.string('my-app.pinCount', { count: 3 }, '{count} pins'); // an `extra` entry, filled
viewport.actions.label('edit.undo'); // what the action shows now
```

- An entry is a template with `{name}` slots or a function of its values, for plurals.
  `formatString(entry, values)` fills one; a function that throws is reported (`reportError`, else
  the console) and gives `''`.
- `resolveBoardStrings(input, fallback?)` resolves a table without a viewport.
- `formatBinding(binding, { mac, keys })` prints a shortcut binding such as `'mod+z'` as key text,
  with key names from the table's `keys`.
- `actions.label(id)` returns the table's `actions[id]`, then for `tool.<name>` the table's
  `tools[name]`, then the action's own label, and `''` for an unknown id.
- A tool reads the table with `ctx.getStrings?.()`, and an element renderer with
  `context.strings`, which is absent in exports.
- Exported types: `BoardStrings`, `BoardStringsInput`, `StringEntry`, `StringValues`,
  `KeyStrings`.

## Changing Tool Options at Runtime

All drawing tools support `setOptions()` for changing color, width, and other settings without re-creating the tool:

```typescript
// Get a tool by name (type-safe with generics)
const pencil = viewport.toolManager.getTool<PencilTool>('pencil');
const arrow = viewport.toolManager.getTool<ArrowTool>('arrow');
const note = viewport.toolManager.getTool<NoteTool>('note');

// Change colors
pencil?.setOptions({ color: '#ff0000' });
arrow?.setOptions({ color: '#ff0000' });
note?.setOptions({ backgroundColor: '#e8f5e9' });

// Change stroke width
pencil?.setOptions({ width: 5 });
arrow?.setOptions({ width: 3 });
```

### Stroke Smoothing

The pencil tool automatically smooths freehand strokes using Ramer-Douglas-Peucker point simplification and Catmull-Rom curve fitting. You can control the smoothing tolerance:

```typescript
new PencilTool({
  smoothing: 1.5, // default — higher = smoother, lower = more detail
});

// Or at runtime
pencil?.setOptions({ smoothing: 3 });
```

### Pressure-Sensitive Width

When using a stylus (Apple Pencil, Surface Pen), stroke width varies based on pressure automatically. Width scales from 0.4 × `width` at pressure 0 to 1.8 × `width` at full pressure. Input that reports pressure 0 (a mouse, or a device without pressure) is drawn at pressure 0.5, which is 1.1 × `width`.

Stroke points include pressure data in the `StrokePoint` type:

```typescript
interface StrokePoint {
  x: number;
  y: number;
  pressure: number; // 0-1
}
```

## Custom Tools

Implement the `Tool` interface to create your own tools:

```typescript
import type { Tool, ToolContext, PointerState } from '@fieldnotes/core';

const myTool: Tool = {
  name: 'my-tool',

  onPointerDown(state: PointerState, ctx: ToolContext) {
    const world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    // state.pressure is available for stylus input (0-1)
  },

  onPointerMove(state: PointerState, ctx: ToolContext) {
    // called during drag
  },

  onPointerUp(state: PointerState, ctx: ToolContext) {
    // finalize action
    ctx.store.add(myElement);
    ctx.requestRender();
  },

  // Optional
  onActivate(ctx) {
    ctx.setCursor?.('crosshair');
  },
  onDeactivate(ctx) {
    ctx.setCursor?.('default');
  },
  renderOverlay(canvasCtx) {
    /* draw preview on canvas */
  },
};

viewport.toolManager.register(myTool);
viewport.setTool('my-tool');
```

A tool can also set `label` and `icon` (an icon id that UI layers map to a glyph), and implement
`getStyle()` and `setStyle(patch)`: `getStyle()` returns the `ElementStyle` keys the tool supports
with their current values, and `setStyle(patch)` maps those keys to the tool's own options through
`setOptions`, ignoring the rest. Every built-in tool has a label and an icon; the pencil, arrow,
shape, text, note, laser and ping tools implement `getStyle` and `setStyle`.

## Configuration

### Viewport Options

```typescript
new Viewport(container, {
  camera: {
    minZoom: 0.1, // default: 0.1
    maxZoom: 10, // default: 10
  },
  background: {
    pattern: 'dots', // 'dots' | 'grid' | 'none' (default: 'dots')
    spacing: 24, // grid spacing in px (default: 24)
    color: '#d0d0d0', // dot/line color (default: '#d0d0d0')
  },
  // Called for every drop before core acts; return false to let core handle it
  onDrop: (event, worldPosition) => {
    /* handle drop */
  },
  // Called for every paste core would handle; return false to let core handle it
  onPaste: (event, worldPosition) => {
    if (readOnly) return true; // the host owns the paste, so nothing is inserted
    return false;
  },
  // Uploads dropped, pasted and imported images instead of storing them as base64
  assets: {
    upload: async (file) => ({ src: await uploadImage(file) }), // application implementation
  },
  // Called when an image element fails to load; failed images render a gray
  // placeholder. Falls back to console.warn when unset.
  onImageError: ({ src, elementIds, reason }) => {
    /* handle broken image */
  },
});
```

### ViewportOptions reference

- `camera?: CameraOptions` — `minZoom` / `maxZoom` (defaults `0.1` / `10`).
- `background?: BackgroundOptions` — `pattern`, `spacing`, `color`.
- `fontSizePresets?: FontSizePreset[]` — custom font-size steps for the note toolbar.
- `toolbar?: boolean` — show/hide the note formatting toolbar (default `true`).
- `placeholder?: string` — placeholder text shown in empty notes.
- `strings?: BoardStringsInput`: the strings table, any section and key optional. See
  [Translations](#translations).
- `shortcuts?: ShortcutOptions` — seed the keyboard shortcut table with custom bindings (use canonical action ids like `'edit.undo'`, `'tool.pencil'`).
- `onHtmlElementMount?` — called after `loadState` for HTML elements that need content injected.
- `onDrop?` — called for every drop before core acts. Return `false` to let core handle it;
  `true` or nothing means the host handled the drop.
- `onPaste?` — called for every paste core would handle: images, text, links, board and scene
  files, and Field Notes clipboard data. Return `false` to let core handle it; `true` or nothing
  means the host handled the paste. When `onPaste` is set, core calls `preventDefault` only after
  it returns `false`.
- `assets?: AssetResolver` — `upload(file, { kind })` resolves to `{ src }` for dropped, pasted and
  imported images. Without it images are stored inline as base64.
- `onOpenLink?(link, event)` — called before an element's link opens; `event` is `null` for
  keyboard, menu and command palette opens. Return `true` to open it yourself, for example to move
  to another board.
- `onImageError?` — called when an image element fails to load (`reason: 'load'`) or its upload
  fails (`reason: 'upload'`).
- `wheel?: 'pan' | 'zoom'` (default `'pan'`): a plain wheel or two-finger trackpad scroll pans,
  and Shift+wheel pans sideways. `'zoom'` makes the plain wheel zoom at the pointer. Ctrl/Cmd+wheel
  and trackpad pinch zoom in both. An `embedded` board leaves the plain wheel to the page either way.
- `motion?: 'system' | 'full' | 'reduced'` (default `'system'`): `'system'` follows
  `prefers-reduced-motion`. Reduced motion turns off pan inertia and animated camera moves; an
  explicit `panInertia` or a feature's `animate` wins.
- `a11y?: A11yOptions`: `label` (the board's accessible name, default `'Board'`), `strings`
  (partial `A11yStrings` replacing the announced phrases), `announce: false` (no live region) and
  `application: false` (no `role="application"` or key hint; the label and live region stay).
- `panBufferMargin?: number` (default `256`) — CSS-pixel margin cached beyond the viewport so
  small pans re-composite instead of re-rasterizing the layers and grid. Larger = more pan
  reuse, more memory per layer. Set `0` to disable (exact-viewport caches) on memory-tight hosts.

### Tool Options

```typescript
new PencilTool({ color: '#ff0000', width: 3, smoothing: 1.5 });
new EraserTool({ radius: 30 }); // radius is screen pixels (converted to world units per zoom); mode: 'partial' (default) splits strokes at the erased span; mode: 'stroke' deletes the whole stroke
new ArrowTool({ color: '#333', width: 2 });
new SelectTool({ marquee: 'lasso' }); // plain drag on empty space draws a lasso; Alt+drag draws the box
```

`SelectToolOptions.marquee` is `'rect'` (default) or `'lasso'`, and `selectTool.setMarquee(shape)`
changes it at runtime. Alt+drag always gives the other shape; on Linux desktops GNOME and KDE take
Alt+drag for moving windows, so offer the setting there. The lasso selects an element whose centre
it encloses or whose bounds it crosses. Shift+drag adds to the selection with either shape.

`PencilTool` also accepts `opacity` (0–1), `blendMode` (`'source-over'` | `'multiply'`), and `name` — so a highlighter tool is just a named pencil variant with multiply blending:

```typescript
// Register a highlighter alongside the standard pencil
viewport.toolManager.register(
  new PencilTool({
    name: 'highlighter',
    color: '#facc15',
    width: 12,
    opacity: 0.4,
    blendMode: 'multiply',
  }),
);
viewport.setTool('highlighter');
```

`ShapeTool` supports a `'line'` shape kind that draws a straight segment between two points. Hold **Shift** while drawing to snap to 45° increments. Lines are hit-tested by proximity to the segment, and `ShapeElement.flip` records which diagonal of the bounding box the line runs along. When a line is selected, it shows two endpoint drag-handles instead of bounding-box resize handles — drag one endpoint to reshape the line while the other stays anchored.

### Bound text

Double-click or double-tap a rectangle, ellipse, diamond or arrow to edit its text. Select one and press Enter to run the `selection.edit-text` action. See [Tools and input](https://fieldnotesjs.dev/docs/tools-and-input/#mouse-touch-and-pen) for the full interaction rules. Rectangles, ellipses and diamonds grow for their text, do not shrink automatically, and cannot resize below the text's height. Arrow labels are text elements positioned at the curve midpoint. Arrows never grow.

`createBoundText(container, options)` creates the text child. `viewport.setBoundText(id, html)`
creates, updates, or removes one and keeps the text change and any container growth in one undo
step. `getBoundText` and `isBoundTextContainer` read the relation. The child has `wrap` and
`autoResize`; wrapping uses the container's text box, and `autoResize` controls whether free text
shrinks to its content while editing. `measureText` measures text for a host's own layout.
The third `createBoundText` argument defaults to the global registry; private extensions should pass `viewport.elementRegistry`.

An extension element definition can implement `boundTextLayout(el)`, returning the text `box` and an optional `grow(el, height)` that returns the element grown to fit. `setBoundText` adds the child and any growth as one undo step; if you add the child with `store.add` instead, wrap the call in `viewport.transaction`.

`ArrowElement.label` and the `label` option of `createArrow` are deprecated; use `setBoundText`.
Loading a board turns each `label` into a text element on its arrow, and the next save stores that
element instead.

### Elbow arrows

Create an elbow arrow with `routing: 'elbow'`. `fixedSegments` pins a vertical segment at an `x`
value or a horizontal segment at a `y` value. An arrow accepts up to
`MAX_ARROW_FIXED_SEGMENTS` pins. `resetArrowRoute` removes the pins in one undo step.

```typescript
const arrow = createArrow({
  from: { x: 0, y: 0 },
  to: { x: 240, y: 160 },
  routing: 'elbow',
  fixedSegments: [{ axis: 'x', value: 120 }],
});
viewport.store.add(arrow);
viewport.resetArrowRoute(arrow.id);
```

An elbow route uses visible nearby shapes and bounded search. If its search cannot find a route,
the arrow draws its authored orthogonal path, which can cross a shape. Readers with different
visible elements can see different detours. Bound labels use the authored path, so a label can sit
away from a local detour.

Old clients draw the bezier approximation and preserve elbow fields while editing existing arrows.
An old client that reconstructs an arrow with `createArrow` can drop `routing` and
`fixedSegments`.

Undo restores local gesture fields without reverting external edits received during that gesture.
Cancelling an arrow endpoint, curved midpoint, or elbow segment handle restores its own fields and
keeps external edits.

When an external container geometry update arrives during a gesture, a bound label can retain its
last local layout until an authoritative label or layout update arrives. Direct-store hosts provide
that update. Label geometry edits made locally in that transaction are not recorded as a separate
undo step; text and style edits remain undoable.

```typescript
const arrow = createArrow({ from: { x: 0, y: 0 }, to: { x: 200, y: 0 } });
viewport.store.add(arrow);
viewport.setBoundText(arrow.id, 'depends on');
new NoteTool({ backgroundColor: '#fff9c4', size: { w: 200, h: 150 } });
new ImageTool({ size: { w: 400, h: 300 } });
```

## Element Types

All elements share a base shape:

```typescript
interface BaseElement {
  id: string;
  type: string;
  position: { x: number; y: number };
  index: string; // fractional order key; pass '' to factories to place on top
  version: number; // bumped by the store on every local update
  editor?: string; // set by sync
  locked: boolean;
  layerId: string;
}
```

| Type     | Key Fields                                                                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stroke` | `points: StrokePoint[]`, `color`, `width`, `opacity`                                                                                                              |
| `note`   | `size`, `text`, `backgroundColor`, `textColor`                                                                                                                    |
| `arrow`  | `from`, `to`, `bend`, `routing`, `fixedSegments`, `color`, `width`, `fromBinding`, `toBinding`                                                                    |
| `image`  | `size`, `src`, `flipX`, `flipY` (optional, saved only when `true`), `alt` (optional, saved only when non-empty, at most `MAX_IMAGE_ALT_LENGTH` = 2000 characters) |
| `shape`  | `size`, `shape` (`rectangle` \| `ellipse` \| `diamond` \| `line`), `strokeColor`, `fillColor`, `flip` (`boolean` — which bbox diagonal a line runs along)         |
| `text`   | `size`, `text`, `fontSize`, `color`, `textAlign`                                                                                                                  |
| `html`   | `size`                                                                                                                                                            |

Custom element types, plugins, render hooks, and services are covered in [Extending Field Notes](../../docs/EXTENDING.md).
An element type definition can provide `searchText` for the text that board search matches, and
`describe` for what the live region says when the element is the selection (`searchText` is used
when `describe` is absent).

## Styling the Selection

A normalized `ElementStyle` interface lets you read and apply visual properties across all element types through a single, consistent shape. The `SelectTool` emits a selection-change event; `Viewport` exposes four methods that together cover reactive UIs.

### `ElementStyle` interface

```typescript
interface ElementStyle {
  color?: string; // stroke color / text color
  fillColor?: string; // fill / background color
  strokeWidth?: number; // line width in world-space units
  opacity?: number; // 0–1
  fontSize?: number; // px
}
```

#### Mapping across element types

| `ElementStyle` field | `stroke`  | `arrow` | `shape`       | `note`            | `text`     |
| -------------------- | --------- | ------- | ------------- | ----------------- | ---------- |
| `color`              | `color`   | `color` | `strokeColor` | `textColor`       | `color`    |
| `fillColor`          | —         | —       | `fillColor`   | `backgroundColor` | —          |
| `strokeWidth`        | `width`   | `width` | `strokeWidth` | —                 | —          |
| `opacity`            | `opacity` | —       | —             | —                 | —          |
| `fontSize`           | —         | —       | —             | (via toolbar)     | `fontSize` |

### Conversion helpers

```typescript
import { styleToPatch, getElementStyle } from '@fieldnotes/core';

// ElementStyle → element-specific patch object
const patch = styleToPatch(element, { color: '#e00', strokeWidth: 3 });
store.update(element.id, patch);

// element → normalized ElementStyle
const style = getElementStyle(element);
```

### Viewport methods

- **`viewport.getSelectedIds()`** — returns the current selection as a referentially-stable array (the same array reference is reused across calls when the selection has not changed — safe for `useSyncExternalStore` equality checks).
- **`viewport.setSelection(ids)`**: selects `ids` as a click would: unknown ids, bound text and elements on hidden or locked layers are dropped, and a group member selects its group. Switches to the select tool first when any id is selectable.
- **`viewport.clearSelection()`**: empties the selection without switching tools. Both are ignored while a pointer gesture is in progress.
- **`viewport.onSelectionChange(listener)`** — subscribes to selection changes; returns an unsubscribe function. The listener receives the new stable id array.
- **`viewport.getSelectionStyle()`** — returns an `ElementStyle` containing only the properties that are identical across every selected element. Properties that differ are omitted.
- **`viewport.applyStyleToSelection(style)`** — applies the given `ElementStyle` to all selected elements in a single undo step.
- **`viewport.getSelectionStyleSupport()`**: the `ElementStyle` keys the selected elements' types can take, including keys no selected element has set.

### `SelectTool.onSelectionChange`

```typescript
const selectTool = viewport.toolManager.getTool<SelectTool>('select');
selectTool?.onSelectionChange((ids) => {
  console.log('selected:', ids);
});
```

### Example

```typescript
// Apply a red stroke to everything currently selected — one undo step
viewport.applyStyleToSelection({ color: '#ff0000' });

// Read back the shared style for a UI color picker
const style = viewport.getSelectionStyle();
// style.color is defined only if all selected elements share the same color

// React to selection changes
const unsub = viewport.onSelectionChange((ids) => {
  setSelectedIds(ids); // ids is referentially stable — safe for deps arrays
});
// call unsub() to unsubscribe
```

## Aligning the Selection

Two methods on `Viewport` let you snap or space selected elements in one undo step.

- **`viewport.alignSelection(edge)`**: `edge`: `AlignEdge` = `'left' | 'center-x' | 'right' | 'top' | 'middle' | 'bottom'`; aligns unlocked selected roots to the corresponding edge or center of their bounding box. Locked selected roots are ignored for bounds and eligibility. Needs 2+ unlocked roots.
- **`viewport.distributeSelection(axis)`**: `axis`: `DistributeAxis` = `'horizontal' | 'vertical'`; evenly spaces unlocked selected roots' centers along the axis. Locked selected roots are ignored for bounds and eligibility. Needs 3+ unlocked roots.

```typescript
viewport.alignSelection('left'); // flush left edges
viewport.alignSelection('center-x'); // center on vertical axis
viewport.alignSelection('middle'); // center on horizontal axis
viewport.distributeSelection('horizontal'); // equal horizontal spacing
```

## Flipping the selection

**`viewport.flipSelection(axis)`** (`FlipAxis` = `'horizontal' | 'vertical'`) mirrors the unlocked
selected roots about the centre line of their bounds in one undo step; Shift+H and Shift+V run
`arrange.flip-horizontal` and `arrange.flip-vertical`. Strokes, arrows and lines are mirrored and
bound arrows stay attached. Images toggle `flipX` or `flipY`, which the canvas and the PNG, SVG and
PDF exports draw mirrored. Text, notes and HTML elements move to their mirrored place without
mirroring their content. A frame moves, and its children flip with it. An extension element type can implement `interaction.flip`.

## Smart Alignment Guides

Call `viewport.setSmartGuides(true)` to enable drag-time alignment snapping. While dragging a selection, its edges and centers snap to the edges and centers of nearby visible elements (within 6 screen pixels), and guide lines are drawn at each matched alignment. The result is still committed as a single undo step.

```typescript
viewport.setSmartGuides(true); // enable
viewport.setSmartGuides(false); // disable (default)
```

## Grouping

Group elements so they select, move, delete, z-order, and align as a single unit.

- **`viewport.groupSelection()`** — groups the current selection under a new id.
- **`viewport.ungroupSelection()`** — dissolves any groups in the current selection.

Each is one undo step. Selecting any member selects its whole group, so to edit a single member individually, ungroup first. Pasting or duplicating a group keeps the copies grouped under a fresh id.

```typescript
viewport.groupSelection(); // Ctrl/Cmd+G
viewport.ungroupSelection(); // Ctrl/Cmd+Shift+G
```

The shortcuts are rebindable as `arrange.group` and `arrange.ungroup`.

## Rotation

Select a single element and a rotate handle appears above the selection box. Drag it to rotate the element about its center; hold **Shift** to snap to 15° increments. Notes, text, images, HTML embeds, shapes, and strokes can all be rotated.

Hit-testing, marquee selection, and resize are all rotation-aware: resizing a rotated element keeps the opposite corner fixed in the element's local frame. Rotation is reflected in PNG export and round-trips through serialization (`rotation?` on elements, stored in radians).

## Context menu & lock

Right-click (desktop) or touch long-press (tablet) opens a context menu over the canvas with Cut/Copy/Paste/Duplicate/Delete, z-order (to front / forward / backward / to back), Lock/Unlock, and Add link, Remove link and Open link. The menu is core-provided (plain DOM) and selects the element under the pointer if it isn't already selected. Opt out with `new Viewport(el, { contextMenu: false })`.

The menu takes its background, border, text and hover colours from the board theme. Override them
with `--fieldnotes-context-menu-bg`, `--fieldnotes-context-menu-border`,
`--fieldnotes-context-menu-fg` and `--fieldnotes-context-menu-active` on `:root` or `body`, or in a
rule on `.fieldnotes-context-menu`, because the menu is appended to `document.body`. Any rule
against the `.fieldnotes-context-menu` or `.fieldnotes-context-menu-item` classes wins over these
defaults.

Lock with **`viewport.toggleLockSelection()`** or **Ctrl/Cmd+Shift+L**; a lock badge appears on the selection. Locked elements stay selectable but can't be moved, resized, or rotated. **Ctrl/Cmd+X** cuts the selection. The shortcuts are rebindable as `arrange.toggle-lock` and `edit.cut`.

You can drive any menu action programmatically with **`viewport.runAction(name)`** (e.g. `'edit.cut'`, `'edit.paste'`, `'arrange.toggle-lock'`). It returns whether the action ran. You can also use the actions API: `viewport.actions.run('edit.cut', { source: 'api' })`. **`viewport.canPaste()`** reports whether the board's in-memory clipboard holds copied elements; it doesn't read the system clipboard.

## Built-in Interactions

| Input                | Action              |
| -------------------- | ------------------- |
| Scroll wheel         | Pan                 |
| Shift + wheel        | Pan sideways        |
| Ctrl/Cmd + wheel     | Zoom at the pointer |
| Middle-click drag    | Pan                 |
| Space + drag         | Pan                 |
| Two-finger pinch     | Zoom                |
| Two-finger drag      | Pan                 |
| Shift + drag (empty) | Add to selection    |
| Alt + drag (empty)   | Lasso selection     |
| Shift+H / Shift+V    | Flip selection      |
| Delete / Backspace   | Remove selected     |
| Ctrl+Z / Cmd+Z       | Undo                |
| Ctrl+Shift+Z / Cmd+Y | Redo                |
| Double-click note    | Edit text           |
| Double-click HTML    | Enter interact mode |
| Escape               | Exit interact mode  |

## Live Stroke Preview

Peers can watch a pencil or highlighter stroke while it is drawn. `PencilTool.onPreview` emits a
preview at most every 50 ms with the stroke's last 120 points, keyed by the id the committed stroke
will have. `RemoteStrokeOverlay` draws remote previews on the overlay and drops each one when that
stroke is added to the store, the sender cancels, 3 s pass without an update, or `remove(sender)`
runs. Wire `onPreview` on every `PencilTool` instance, the highlighter included. Wire it like the
laser, for example with a `SyncClient`:

```ts
import { PencilTool, RemoteStrokeOverlay, toStrokePreviewPresence } from '@fieldnotes/core';

const overlay = new RemoteStrokeOverlay(viewport);
const pencil = viewport.toolManager.getTool('pencil');
if (pencil instanceof PencilTool) {
  pencil.onPreview((preview) => client.sendPresence(toStrokePreviewPresence(preview)));
}
client.onPresence((from, data) => overlay.apply(from, data));
client.onPresenceLeave((from) => overlay.remove(from));
// later: overlay.dispose();
```

The hub filters presence per lane and role, not per layer, so do not forward previews for strokes
on audience-restricted layers.

## Browser Support

Works in all modern browsers supporting Pointer Events API and HTML5 Canvas.

## Versioning

`@fieldnotes/core` and `@fieldnotes/react` are versioned independently. The react
package's `peerDependencies` declare the compatible core range. Pre-1.0, minor
versions may contain breaking changes. The core peer range is bounded at the next major rather than per-minor; if a core minor
ever breaks the wrapper, a coordinated react release raises the lower bound.

## License

MIT
