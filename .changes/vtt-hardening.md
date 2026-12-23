# Grid plugin, fog storage fixes and less dead code in vtt

Packages: vtt minor
Roadmap: M1

## Breaking

Nothing in this repository used these names.

- `@fieldnotes/vtt`: `createHexGridTile`, `renderHexGridTiled` and the type `HexGridTile` are gone. Use `renderHexGrid`.
- `@fieldnotes/vtt`: `FogManager.applyTilesDirect` and `FogManager.restoreHistoryState` are gone. Use `applyPatchDirect({ tiles })`, and `loadState(state)` with a new `definition.generation`: `restoreHistoryState` made a new one each time.
- `@fieldnotes/vtt`: the option `FogSyncControllerOptions.sessionSnapshot` and the type `FogSyncSessionSnapshot` are gone, with `FogSyncController.isEnabled` and `FogSyncController.snapshotSession` in `@fieldnotes/vtt/sync`. Keep one `createFogClientPlugin` for as long as the client id lives instead: it remembers edits made while disconnected.
- `@fieldnotes/vtt/server`: `FogLedger.getTile` and `FogLedger.applyMetaAuthoritative` are gone, also on the ledger that `FogSyncController.getLedger()` returns. Read tiles from `snapshot()`.

## Added

- `createGridPlugin()` builds the `GridController` of a viewport. Get it with `viewport.getService(GridControllerKey)`. Its `onChange` listeners also hear about a grid that changed through undo, a loaded board or another member. Undoing a replaced grid calls them twice: with `null`, then with the old grid. `new GridController({...})` still works, so no host has to move.
- `FogBackendService` may have a `read(room)` method that answers `'unreadable'` when the relay cannot tell from the stored fog what is hidden. The type is in `@fieldnotes/vtt/redis`. A backend without `read` works as before, so it does not get the two damaged-fog fixes below.

## Changed

- `GridControllerDeps.toolContext` and `defaultGridSize` were never read. They are optional and deprecated.
- `GridController.add` without the `vtt:grid` element type throws before it removes the old grid.
- The CommonJS build of `@fieldnotes/vtt/server` no longer contains canvas drawing code.

## Fixed

- **A relay that loads vtt with `require` never stored fog in Redis.** It kept the fog in memory without an error, so a restart, or a relay that joined later, had none. Relays that use `import` were not affected.
- **Damaged fog settings in Redis showed players every element.** With `seesUnderFog` set, the relay now withholds elements from everybody whom `seesUnderFog` does not exempt until the fog is set up again. Until then players see an empty board.
- **A damaged fog tile in Redis showed players the elements it hid** when the fog starts out revealed. The relay now withholds every element in that case too, until the fog is set up again.
- A fog tile that Redis held under the wrong coordinate could replace the right one and show players a hidden area.
- A grid change that threw left its undo step open, so the next edit was undone together with it.

## Upgrade order

- The fog fixes work in each relay on its own. With several relays on one Redis, players on a relay that still runs the old version can receive hidden elements, so upgrade all of them.
- A host that wraps the Redis `FogBackendService` in an object of its own, as Rollkeeper's relay does, has to pass `read` on. Without it, damaged fog still shows players hidden elements once the host sets `seesUnderFog`:

  ```ts
  read: (room) => (inner.read ? inner.read(room) : inner.snapshot(room)),
  ```

- Only for relays that load vtt with `require` and keep fog in Redis: restart all relay instances together, then have the game master set the fog up again. Redis holds no fog for those rooms yet, or old fog from an earlier setup, and until the fog is set up again `seesUnderFog` withholds nothing.

## Docs

- `packages/vtt/README.md`, grid section, and `website/content/docs/tabletop-maps.md`: show the plugin first.

  ```ts
  registerVttElementTypes();
  const viewport = new Viewport(container, { plugins: [createGridPlugin()] });
  const grid = viewport.getService(GridControllerKey);
  grid?.add({ gridType: 'square', cellSize: 40 });
  ```

- `docs/adr/0006-snapping-as-service.md`: the controller no longer writes to the tool context.
