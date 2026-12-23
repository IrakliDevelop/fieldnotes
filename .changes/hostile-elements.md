# Hostile and broken elements, and a fog redo that showed hidden cells

Packages: vtt minor, core patch
Roadmap: N37, and the fog redo limit left by N32

## Added

- vtt: game master clients tell each other which fog cells they hid, in a new sync message of the kind `vtt:fog-conceal`. `createFogClientPlugin` and `createFogServerPlugin` handle it. It carries a mask of the hidden cells and no fog tiles.

## Changed

- vtt: the relay calls the `authorize` option of `createFogServerPlugin` for this message too, with a `fog-patch` that hides the named cells and a `current` that shows them revealed. A member who may not hide fog cannot send it.
- vtt: the relay also calls `filterOp` with such a patch, whose tile data is the mask. A viewer receives the message only if `filterOp` returns the patch unchanged.
- **Without a `filterOp`, every member receives the masks.** That includes the outline of a hide over fog that was already hidden, which was not sent before. Pass a `filterOp` if players must not learn it.
- vtt: after a reconnect in a room where another game master has changed the fog, undo and redo of your earlier fog edits can hide cells but no longer show them, and undo of an earlier fog reset does nothing.
- core: `generateKeyBetween(a, null)` and `generateNKeysBetween(a, null, n)` return the maximum key instead of throwing when no key fits above `a`. The keys of `generateNKeysBetween` stop increasing once they reach it. Elements with equal keys are ordered by id.
- core: an arrow bound to an element that cannot be bound, such as a stroke or a frame, drops that binding when the element moves. The arrow end stays where it was.

## Fixed

- Redo of a fog reveal showed cells that another game master had hidden in the meantime.
- A grid, area template or movement path with a tiny cell size or a huge radius froze the board, from a file or from another member. Grids are now drawn with at most 10,000 lines per axis or 1,000,000 hexes, and not at all past that. A movement path keeps its tinted cells up to 10,000 cell steps, on a square grid counted once for every cell of the token's footprint; past that only the path and its distance are drawn. A hex template of more than 200 cells in radius is drawn as a plain shape.
- A fog definition with a tiny cell size could freeze the relay while it checked which elements a player may see.
- An element with the maximum order key made every later add on its layer throw.
- Moving a stroke that an arrow was bound to threw an error.

## Known limits

- A reveal made at the same moment as the hide, or a redo pressed while disconnected, can still show the cells.
- A hide made offline does not cover cells that someone revealed meanwhile. A hide message lost with a dying connection is not sent again.
- Rooms that use the fog authority extension do not carry the message, so there the redo behaves as before.
- Exporting a whole board that holds a template of an absurd size is still refused.

## Upgrade order

- Relay first, then the game masters' clients. Until both are upgraded, fog works as before, with the redo limit still there. Several relays behind one Redis pass the message on only once all of them are upgraded.
