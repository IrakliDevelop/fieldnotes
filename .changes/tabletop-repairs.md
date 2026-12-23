# Tabletop repairs: fog undo, fog on load, area templates, teleports and frame drags

Packages: vtt minor, core minor
Roadmap: N31, N32, N36, N49

## Breaking

- `@fieldnotes/vtt` needs the `@fieldnotes/core` release that ships with this note: a teleport calls the new `SelectTool.moveElements`. Raise vtt's core peer floor to it.
- Fog edits are undo steps on every viewport that uses `createFogPlugin`. To start a board with an empty history, edit the fog before you create the viewport, or call `viewport.history.clear()` after the setup.
- A `FogManager` created with `onCommand` keeps its fog edits out of the viewport's undo history. Leave `onCommand` out to get them there.
- `FogManager.initialize` on a board without fog no longer produces a command. Listen to `manager.on('change', …)` instead.
- Dragging a frame counts as movement for every tracked token inside it. Call `tracker.untrack(id)` for tokens that must not count.

## Added

- core: `SelectTool.moveElements(ids, dx, dy, ctx)` moves unlocked elements with their children and bound arrows, and returns `false` when nothing may move.
- vtt: `FogManager.on('command', listener)` receives each undoable fog edit.
- vtt: `MovementTrackerHost` takes an optional `layerManager`. `Viewport` already has it; a custom host passes it so that `startPlacement` refuses elements on a locked layer.

## Changed

- Setting up fog on a board that has none is not an undo step, so that one Ctrl+Z too many does not remove the fog and show players the map. After `disable()` and a new `initialize()`, undo does not bring the old fog back.
- `FogManager.setBounds` with the current bounds does nothing.
- Loading a board whose fog generation was used before can give the fog a new generation id.
- Arrow keys no longer move a selected element whose layer was locked after it was selected.

## Fixed

- Loading a saved board during a session changed the fog for the game master only. Players now get the loaded fog, also when the board was loaded while disconnected. A board loaded before the first connection replaces the room's fog, tiles included, only if it holds a different fog generation; with the same generation the room's fog wins, as before.
- Ctrl+Z after a fog edit undid the edit before it and left the fog alone. Each fog gesture is now one undo step.
- Undo and redo of a fog edit skip cells that someone else changed since, and an undo of a fog reset does nothing once someone else has changed the fog. Two limits remain: fog edited offline, undo included, replaces whole tiles (128 by 128 cells) on reconnect, and redoing your own reveal shows its cells again if someone else hid them while your undo already had them hidden.
- A second finger or a cancelled touch during an area template drag placed the half-drawn template. It now places nothing.
- A teleported token left its bound arrows behind, and a teleported frame its contents. Both now move along, in one undo step.
- A token on a locked layer could be teleported.

## Upgrade order

- None between client and relay: the fog messages keep their format.

## Docs

- `packages/vtt/README.md`, Fog of War: "Fog edits join the viewport's undo history, one step per gesture. Setting up fog on a board that has none is not a step. Undo skips cells that another person changed since."
- `packages/vtt/README.md`, after the first `MovementTracker` paragraph: "Dragging a frame counts for the tracked tokens inside it, once each. Teleporting or nudging a frame does not."
- `website/content/docs/tabletop-maps.md`, Paint the fog: add "Each stroke is one undo step, and undo leaves cells alone that another game master changed since."
- `website/content/roadmap.md`, Built: "Fog edits can be undone, loading a board updates everyone's fog, and teleports and frame drags carry tokens, arrows and movement along."
