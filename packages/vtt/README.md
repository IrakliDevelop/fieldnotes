# @fieldnotes/vtt

VTT domain tools and overlays for the [Field Notes](https://github.com/IrakliDevelop/fieldnotes)
canvas SDK. Framework-free vanilla TypeScript.

This package provides tabletop-specific features that compose with `@fieldnotes/core` via the
Viewport plugin system: fog of war, measurement tools, grid snapping, and map templates. It also
owns the fog sync protocol types and CRDT logic used by `@fieldnotes/sync` for real-time fog
collaboration.

Grids and area templates adapt their colours to the [board theme](https://fieldnotesjs.dev/docs/theming/). Fog keeps its own colours.

`MeasureTool`, `TemplateTool`, `PathTool` and `FogTool` set a `label` ("Measure tool", "Template
tool", "Path tool", "Fog tool") and an `icon` id (`measure`, `template`, `path`, `fog`), so a
[`@fieldnotes/ui`](../ui/README.md) toolbar item such as `{ tool: 'measure' }` shows them like the
core tools. `@fieldnotes/ui` has glyphs for `measure`, `template` and `fog`; the path tool's button
shows its label. The measure and path tools map `getStyle`/`setStyle` to their `color` option, and
the template tool maps `color`, `strokeWidth` and `opacity` to its `strokeColor`, `strokeWidth` and
`opacity` options, so the format panel edits them. The template tool's `setStyle` ignores
`fillColor`, because the format panel's fill "None" would not clear a template fill; set the
template fill with `setOptions`.

## Install

```bash
pnpm add @fieldnotes/vtt @fieldnotes/core
```

Requires `@fieldnotes/core` `>=0.117.0 <1.0.0` (peer dependency).

## Register element types

Before using grid or template elements, register their type definitions with the core serializer:

```typescript
import { registerVttElementTypes } from '@fieldnotes/vtt';

registerVttElementTypes();
```

## Fog of War

Tile-based fog of war with CRDT sync, undo/redo integration, and configurable rendering styles.

```typescript
import { Viewport } from '@fieldnotes/core';
import { createFogPlugin, FogManager, FogTool } from '@fieldnotes/vtt';

const container = document.querySelector('#canvas');
if (!(container instanceof HTMLElement)) throw new Error('Missing canvas container');
const fogManager = new FogManager();
fogManager.initialize({
  bounds: { x: 0, y: 0, w: 4096, h: 4096 },
  base: 'covered',
  cellSize: 32,
});
const fogPlugin = createFogPlugin({ manager: fogManager });
const viewport = new Viewport(container, { plugins: [fogPlugin] });

// Reveal/conceal with the fog tool
const fogTool = new FogTool(fogManager, { operation: 'reveal' });
viewport.toolManager.register(fogTool);
```

Fog edits join the viewport's undo history, one step per gesture. Setting up fog on a board that has
none is not a step. Undo skips cells that another person changed since.

### Fog sync

Fog state syncs across clients through the generic sync plugin contract. The VTT client factory
encapsulates pending edits, offline capture, snapshot merge/replay, and rollback protection while
keeping `@fieldnotes/sync` domain-neutral.

```typescript
import { SyncClient } from '@fieldnotes/sync';
import { createFogClientPlugin } from '@fieldnotes/vtt/sync';

const client = new SyncClient({
  store,
  transport,
  clientId: 'client-1',
  plugins: [createFogClientPlugin({ manager: fogManager })],
});
```

Server and Redis deployments use `createFogServerPlugin` from `@fieldnotes/vtt/server` and
`createFogBackendPlugin()` from `@fieldnotes/vtt/redis` respectively. These retain the v3
`fog-meta`/`fog-patch` wire format.

`createFogServerPlugin` throws unless it gets `authorize`, which decides who may change the fog,
or `allowAnyWriter: true`, which lets every room member change it. Passing both also throws.
`authorize` must return `true` to admit a write; any other value, a throw or a rejection denies it.

```typescript
import { createFogServerPlugin } from '@fieldnotes/vtt/server';

const fog = createFogServerPlugin({ authorize: ({ role }) => role === 'gm' });
```

`filterSnapshot(snapshot, viewer)` redacts the fog snapshot a viewer joins with, and
`filterOp(op, viewer)` redacts each live `fog-meta` or `fog-patch` op the same way; returning
`null` withholds it. Pass the two together: either one without the other throws, since live ops
or the join snapshot would bypass the redaction.
A hub older than 0.32.0 never calls `filterOp`, so it sends live fog ops to every viewer
unfiltered.

When a game master hides cells, the other clients also get a message with a mask of those cells, so
that their redo does not show them again. The relay asks `authorize` and `filterOp` about it as a
`fog-patch` that hides the cells, and a viewer gets it only if `filterOp` returns the patch unchanged.
Without `filterOp`, every member receives the outline of each hide.

Without `seesUnderFog`, fog is a display aid: every client in the room receives the elements under
it. Pass `seesUnderFog(viewer, element)` and the relay stops sending an element that is fully under
fog to a viewer, unless the hook returns `true` for that viewer and element. The option withholds
elements only; only `filterSnapshot` and `filterOp` redact the fog itself:

```typescript
const fog = createFogServerPlugin({
  authorize: ({ role }) => role === 'gm',
  seesUnderFog: (viewer, element) => viewer.role === 'gm' || element.ownerId === viewer.userId,
});
```

The `ownerId` half is only safe when `createSyncServer` also gets an `authorize` hook: only then
does the hub stamp `ownerId` from the authenticated user, and without it a player can send an
element with any `ownerId`. If `seesUnderFog` throws, the relay treats it as `false` for that viewer and element.

An element is fully covered when its bounds lie inside the fog bounds and every fog cell they
touch is covered. A cell with no tile takes the fog's `base`. Grids are never covered, an area
template uses its template bounds, and a movement record follows the last point of its trail (a
record with an empty trail counts as covered). When the fog changes, the relay removes the
elements a viewer lost and sends the ones it gained.

These still reach every viewer: the fog mask (unless `filterSnapshot` and `filterOp` redact it),
the map image and any other element only partly under fog, presence (cursors and drags), the ids
of deleted elements, and elements of custom extension types, whose position the relay cannot know. To withhold one of those elements, give it an audience the
viewer's `canRead` denies and hide its layer with `canReadLayer`, as the `@fieldnotes/sync-server`
read filtering section shows.

`seesUnderFog` needs `@fieldnotes/sync-server` 0.33.0 and `resolvePresenceAudience` on the hub,
which throws at startup without it. From 0.35.0 the hub also requires `authorize`, so that players
cannot change or clear what the fog hides. Upgrade every relay instance before turning it on. The
presence audience takes effect only when the hub also has `canRead`, so pass both to keep a DM's
drag of a hidden token from players.
`isCoveredByFog(snapshot, bounds)` from `@fieldnotes/vtt/server` is the coverage check on its own.

When the fog stored in Redis is damaged, the relay cannot tell what it hides. With `seesUnderFog` it
then sends no elements to the viewers the hook does not exempt, until the fog is set up again. A
backend that wraps the one from `createFogBackendPlugin()` has to pass its `read` method on to get
this:

```typescript
read: (room) => (inner.read ? inner.read(room) : inner.snapshot(room)),
```

### Managed authority fog

Managed authority rooms opt in with `createFogAuthorityClientExtension()` from
`@fieldnotes/vtt/sync` and `createFogAuthorityServerExtension()` from
`@fieldnotes/vtt/server`. These adapters require the managed-authority APIs shipped by
`@fieldnotes/sync` and `@fieldnotes/sync-server` 0.26.0. The package peer ranges are
`@fieldnotes/core` `>=0.117.0 <1.0.0`, `@fieldnotes/sync` `>=0.28.0 <1.0.0`,
`@fieldnotes/sync-server` `>=0.33.0 <1.0.0`, and `@fieldnotes/sync-redis` `>=0.14.0 <1.0.0`;
the three sync peers are optional. The exact checkpoint requirement is `fog/fog/1`, and the
server owns `fog-meta` and `fog-patch` only when the factory is installed.

`prepareFogAuthorityIntent()` and `applyFogAuthorityIntent()` expose immutable, bounded pure
transitions for an application driver. Patches are atomic, contain at most 64 unique canonical
tiles, and the stored snapshot contains at most 256 tiles. Wrong generations, stale/equal LWW
records, malformed or out-of-bounds tiles, and capacity overflow reject without changing state.
Generation replacement clears prior tiles. Rejections do not replay a local draft; applications
must offer explicit retry, reapply-as-new, or discard behavior. A checkpoint must contain the full
validated fog extension state; partial deltas fall back to checkpoint recovery.

### Fog rendering

Fog supports solid and procedural rendering styles:

```typescript
import { FogRenderer, resolveFogStyle, renderFogStylePreview } from '@fieldnotes/vtt';
```

## Measure Tool

Distance measurement with ruler-style overlays and shared presence for collaborative measurement.

```typescript
import { MeasureTool, RemoteMeasureOverlay } from '@fieldnotes/vtt';

const measure = new MeasureTool({ feetPerCell: 5 });
measure.onMeasurement((emission) => console.log(emission?.feet));
viewport.toolManager.register(measure);
```

## Movement tracking

`MovementTracker` counts how far tracked tokens are dragged with the select tool and stores the
feet spent in a synced `vtt:movement` record, one per token (`registerVttElementTypes()` registers
the type). A record from another epoch counts as empty, so a new turn id starts a new count.

Dragging a frame counts for the tracked tokens inside it, once each. Teleporting or nudging a frame
does not.

```typescript
import {
  DEFAULT_MOVEMENT_BANDS_COLORS,
  MovementTracker,
  RemoteMovementOverlay,
  isMovementPresence,
  toMovementPresence,
} from '@fieldnotes/vtt';

const movement = new MovementTracker(viewport, { feetPerCell: 5 });
const [walk, dash] = DEFAULT_MOVEMENT_BANDS_COLORS;

// Turn start and end; reset and teleport buttons.
movement.track(tokenId, {
  epoch: turnId,
  bands: [
    { feet: 30, color: walk },
    { feet: 60, color: dash },
  ],
  visibility: 'all',
});
movement.untrack(tokenId);
movement.reset(tokenId);
movement.startPlacement(tokenId, { id: 'teleport', counts: false, maxFeet: 30 });
// On success, onPlacementEnd reports travel.from and travel.to world centers.

// Live drags for peers. Send nothing when toMovementPresence returns null (DM-only movement).
const overlay = new RemoteMovementOverlay(viewport);
movement.onMovement((emission) => {
  const presence = toMovementPresence(emission);
  if (presence) client.sendPresence(presence);
});
client.onPresence((from, data) => {
  if (isMovementPresence(data)) overlay.apply(from, data);
});
```

On the server, `withMovementAuthorize` wraps `authorize` and judges a record op as an edit of its
token; its second argument looks up the token by room and id.

```typescript
import { getMovementVisibility, withMovementAuthorize } from '@fieldnotes/vtt/server';

const DM_AUDIENCE = 'dm';
// hostAudience is your own resolver for every other element; canRead, canReadLayer and
// resolvePresenceAudience are your read hooks.

createSyncServer({
  backend,
  authenticate,
  authorize: withMovementAuthorize(authorize, {
    getElement: async (room, id) => {
      const record = await backend.getRecord(room, id);
      return record?.kind === 'element' ? record.element : undefined;
    },
  }),
  resolveAudience: (ctx) =>
    getMovementVisibility(ctx.element) === 'dm' ? DM_AUDIENCE : hostAudience(ctx),
  canRead,
  canReadLayer,
  resolvePresenceAudience,
});
```

- Map a record's `'dm'` visibility to `DM_AUDIENCE` in both the client's and the server's
  `resolveAudience`. `resolveMovementVisibility` picks the visibility for a move.
- Visibility must be `'dm'` for any element players cannot read, such as a token on a DM-only
  layer. The hub filters presence by one audience per lane and role from
  `resolvePresenceAudience`, not per token, so `'dm'` is what keeps the drag private.
  `resolveMovementVisibility` returns `'dm'` whenever `readableByPlayers` is false.
- `setVisibility(id, 'dm')` during a drag of that token emits `null` on `onMovement`, so peers drop
  the drag they already see.
- Undoing a token's deletion may lose its running total: the record's upsert can reach the hub
  before the token's.
- Keep the sync client's default `flushIntervalMs`: at 0 ms, an undo can briefly send peers a
  record's older visibility.

## Grid

Grid snapping, constraint services, and distance metrics supporting square, hex, and custom grids.

```typescript
import { Viewport } from '@fieldnotes/core';
import { createGridPlugin, GridControllerKey, registerVttElementTypes } from '@fieldnotes/vtt';

registerVttElementTypes();
const viewport = new Viewport(container, { plugins: [createGridPlugin()] });
const grid = viewport.getService(GridControllerKey);
grid?.add({ gridType: 'square', cellSize: 40 });
```

`grid.onChange(listener)` also reports a grid that changed through undo, a loaded board or another
member. `GridController`, `GridConstraintService` and `pathDistanceCells` are exported for use without
the plugin.

## Template

Map template placement tool for dropping pre-defined layouts onto the canvas.

```typescript
import { TemplateTool } from '@fieldnotes/vtt';

const template = new TemplateTool({ templateShape: 'cone', feetPerCell: 5 });
viewport.toolManager.register(template);
```

## Strings

The text vtt draws on the board comes from the board's strings table, under `extra`.
`DEFAULT_VTT_STRINGS` holds the English entries, and `VttStringKey` names the keys:

| Key                 | Default                    | Values                                                     | Used for                                                 |
| ------------------- | -------------------------- | ---------------------------------------------------------- | -------------------------------------------------------- |
| `vtt.distance`      | `{feet} ft`                | `feet`, rounded                                            | Measure, path, template and movement distances           |
| `vtt.movementLeft`  | `{distance} · {left} left` | `distance` (filled `vtt.distance`), `left` (feet, rounded) | A tracked token's movement within a band                 |
| `vtt.placementHint` | `Click where to appear`    |                                                            | The `startPlacement` hint when `options.hint` is not set |

An entry can be a function of its values, which it gets as `string | number`. Tool names come
from the table's `tools` section, under `measure`, `path`, `fog` and `template`. Template labels
in exported images, SVG and PDF stay in English.

```typescript
viewport.setStrings({
  tools: { measure: 'Outil de mesure' },
  extra: { 'vtt.distance': '{feet} pieds' },
});
```

See [Translations](https://fieldnotesjs.dev/docs/translations/#plugins-and-tabletop-tools).

## Fog Redis persistence

Lua scripts and preprocessing helpers for Redis-backed fog persistence, used by
`@fieldnotes/sync-redis`:

```typescript
import {
  FOG_META_LWW_SCRIPT,
  FOG_PATCH_LWW_SCRIPT,
  tileIntersectsDefinition,
  parseFogRedisMetaResult,
  parseFogRedisPatchResult,
} from '@fieldnotes/vtt/redis';
```

For authority mode, `assembleFogAuthorityRedisScriptV1()` prepends the fixed planner/apply library
to trusted host Lua. The SDK does **not** provide a production authority driver. The application
must assemble the library into its one guarded `EVAL`, pass the complete assembled source unchanged
to its script runner, and keep every final `KEYS` entry in one Redis Cluster hash slot. Invoking fog
as a separate script is not an authority commit.

The host must finish authorization, fencing, deadline, type, generation, dedupe, and plan validation
before its first write. Its Redis ACL must allow the fixed planner reads, including exact
`MEMORY USAGE <key> SAMPLES 0`, `HLEN`, `HEXISTS`, `HKEYS`, `HSTRLEN`, and bounded `HGET`, plus the
fixed `HSET`, `HDEL`, and `DEL` writes used by the approved plan. Application revision, receipt,
outbox, provisioning, ownership, and same-authority proof remain application responsibilities.

## License

MIT
