# Undo in shared boards, layers after undo, and flat elements in frames

Packages: core minor, react patch, vue patch, svelte patch, angular patch
Roadmap: N27, N28, N33, N34

## Breaking

- `viewport.undo()`, `viewport.redo()`, `HistoryStack.undo()` and `HistoryStack.redo()` no longer throw
  when a command throws. They drop the step, log one `console.warn` and return `false`. Check the
  return value instead of catching.
- `parseState` and `viewport.loadJSON` no longer reject a board whose `activeLayerId` or element
  `layerId` names no layer in the file. They repair it. A host that used the error to refuse such
  files has to compare the ids itself.
- `layerManager.removeLayerDirect` on the last layer now puts an empty default layer in its place, and
  `loadSnapshot([])` leaves one default layer. The manager never has zero layers, and `create` fires
  for the replacement with the caller's `origin`.

## Added

- `viewport.moveElementToLayer(elementId, layerId)` moves an element and its descendants to another
  layer as one undo step.

## Changed

- Removing the active layer makes the top visible, unlocked layer active. Before, it could pick a
  hidden or locked one.
- `updateLayerDirect` moves the active layer when it hides or locks it, if another layer is visible
  and unlocked.
- Undoing "Add layer", or redoing a layer removal, moves elements other people put on that layer to
  the active layer. The last layer stays.
- Undoing a change puts back only the fields that change touched. Before, undoing a move also put back
  the old colour if someone else had recoloured the element since.
- Undo and redo of large additions and deletions are faster: redoing the deletion of 500 elements on a
  5,000-element board went from about 880 ms to about 17 ms in a local benchmark.

## Fixed

- Undoing "Add layer" left the board on a layer that no longer existed. New elements went to that
  layer, and the saved board did not open again. The board now switches to an existing layer, and
  boards already saved in that state open with all their elements.
- Undo and redo in a shared board could throw, apply half of a step and stop recording later changes,
  for example after someone labelled a shape you had added. A step now applies whole or changes
  nothing, and recording continues.
- Undoing a deletion brings the element back even when someone has since deleted the frame or shape it
  was in. It comes back outside any frame.
- Exactly horizontal or vertical arrows, strokes and lines inside a frame could not be clicked or
  erased, and lines were missing from SVG and PNG exports.
- `removeLayer` and `moveElement` from the React, Vue, Svelte and Angular layer hooks took one undo
  step per element. Each call is now one step.

## Upgrade order

- The React, Vue, Svelte and Angular packages call `viewport.moveElementToLayer`, so raise their
  `@fieldnotes/core` peer floor to the core version of this release.

## Docs

- `website/content/docs/layers.md`, Move elements between layers: "`viewport.moveElementToLayer(elementId,
layerId)` moves one element, and everything inside it, in one undo step. To move several in one step,
  wrap the calls in a transaction:" In the next paragraph, replace "makes the top remaining layer
  active" with "makes the top visible, unlocked layer active".
- `website/src/examples/layers.ts`, region `move`: call `viewport.moveElementToLayer(id, mapId)`.
- `website/content/docs/undo-and-history.md`, Undo and redo buttons: "They return `false` when nothing
  changed: there was no step, or someone else's edit means the step no longer applies. Such a step is
  dropped, and the next call goes on to the one before it." Add `moveElementToLayer` to the list of
  viewport methods that are one step.
- `packages/core/README.md`, layers example: use `viewport.moveElementToLayer(elementId, notes.id)`.
- `website/content/roadmap.md`, Built: "Undo in shared boards applies a whole step or nothing, and
  boards saved on a missing layer open again."
