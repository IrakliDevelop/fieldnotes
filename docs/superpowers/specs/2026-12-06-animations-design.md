# Canvas animations, starting with Misty Step

Proposed design, 6 December 2026. The [implementation plan](../plans/2026-12-06-animations.md)
starts with a local demo. No new API or package has shipped. Source references use
[93ddde98](https://github.com/IrakliDevelop/fieldnotes/tree/93ddde98).

## What the player sees

The player selects a token, starts Misty Step and picks a destination within 30 feet.
The token moves immediately and remains selectable. Violet mist expands at the origin
while a mint ring gathers at the destination. Nothing travels through intervening squares.
The player can keep interacting while the effect fades. With reduced motion or effects
disabled, the same move completes instantly without decoration.

| Proposed timing | Drawing in world space                                       |
| --------------- | ------------------------------------------------------------ |
| 0–320 ms        | Expand the origin ring from 0.64 to 1.64 token radii.        |
| 60–480 ms       | Contract the destination ring from 1.65 to 0.99 token radii. |
| At 480 ms       | Clear the remaining pixels and stop requesting frames.       |

For each ring, clamp its local progress to 0–1, ease radius with cubic ease-out and fade
opacity with 1 − progress². Try twelve translucent circles and twelve small sparks per
ring. Derive angles from the particle index and elapsed time for repeatable rendering.
Use the token's half-width for a square token. Tune these choices in the demo.
No external runtime dependencies, media downloads or new rendering engine.

## Movement owns the jump

[The demo](../../../demo/main.ts) defines the kind with ID `teleport`, label `Misty Step`,
`counts: false` and `maxFeet: 30`. Hosts choose their own IDs. Bind the effect explicitly
to the host's kind. Other free moves and translated labels must work independently.

[MovementTracker.place](../../../packages/vtt/src/movement/movement-tracker.ts) already
calculates both world centers, applies snapping and validates range. It moves the token
and updates any movement record in one gesture. The placement-end event currently
provides only element ID, kind and success. Propose an optional readonly `travel` object
with copied `from` and `to` points on success. Capture the original center at acceptance,
before updating the store. A token can move while targeting is open. Use the constrained
destination, including on hex grids. Keep cancellation payloads unchanged.

The listener runs inside the gesture transaction. Queue the effect synchronously and
return without waiting, mutating elements or assuming server acceptance. Skip identical
points. Ignore general store updates, undo, redo, load and drag presence. Untracked
tokens have no movement record and an uncounted jump stores only its destination in
the new trail run. Reconstructing a cast from the persisted trail loses information.

## A reusable playback contract

Start with a private runner in the demo. A proposed clip has a finite positive duration
in milliseconds and a draw function receiving a Canvas 2D context and elapsed time.
The host supplies [registerOverlay and requestOverlayRender](../../../packages/core/src/canvas/viewport.ts).
Play returns an idempotent cancellation function. An optional key replaces an earlier
clip for the same token. Clear cancels all clips. Dispose also detaches subscriptions.

- Share one overlay and one active list per viewport. Start with a limit of eight casts,
  dropping the oldest cosmetic effect when full. Keep the playing token's state intact.
- Request an overlay frame on play. Sample a monotonic clock once per draw, remove
  expired clips, cull offscreen drawing and request the next pass while clips remain.
  On expiry the pass clears old pixels. On cancellation explicitly request a clearing
  pass. Avoid changing hook registration during iteration. Release unused registrations
  outside the draw callback when they would retain an otherwise unused canvas.
- Use the [existing render loop](../../../packages/core/src/canvas/render-loop.ts).
  It already schedules browser frames. Overlay passes clear the full overlay surface
  and redraw siblings and the active tool. Camera changes or a missing surface can
  require a full frame. Avoid per-clip timers, new canvases, blur filters and readbacks.
- Balance save and restore for each draw. Drop faulty clips and let siblings continue.
  Expire stale effects on tab resume. Cancel on token removal, correction, undo,
  replacement, loss of visibility or view teardown. Honor a host switch and the
  [system motion preference](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Media_queries/Using_for_accessibility).
- Keep effects out of history, snapshots, serialization, export, minimaps and sync.
  Existing [ping rendering](../../../packages/core/src/canvas/ping-pulse.ts) illustrates
  procedural drawing. [LingerOverlay](../../../packages/core/src/canvas/linger-overlay.ts)
  handles sender-specific hold and fade. Leave both unchanged during the pilot.

Prove reuse with a board search highlight. If both consumers fit, extract the generic
runner into an opt-in `@fieldnotes/animations` package with a structural host interface.
Keep spell presets in a proposed `@fieldnotes/vtt/effects` subpath returning compatible
clips. Core and existing VTT entry points must not import the runner. Defer a timeline
DSL, persistent effects and full token fades. A true dissolve would require separate
presentation overrides for canvas and DOM tokens, with selection and export tests.

## Visibility and shared play

[The fog plugin](../../../packages/vtt/src/fog/fog-plugin.ts) paints before overlays.
An effect can expose a concealed position or spill into fog. Start on unrestricted
boards or an authorized GM view. Suppress both endpoints if the viewer's permission
for either footprint is unknown. Recheck during playback. Never infer permission from
token visibility alone. See [movement visibility](../../../packages/vtt/README.md#movement-tracking).

For a later multiplayer design, authorize at the server after move acceptance. Check
origin access before the move, destination access afterward and movement audience.
Withhold the entire cue when either endpoint is private. No hidden coordinates may
reach an unauthorized socket. Use an allowlisted preset ID, bounded coordinates,
an event ID and short expiry. Deduplicate local echoes and discard stale cues. A lost
cue leaves the board correct. Do not relay arbitrary drawing code, URLs or frame data.

## Feasibility evidence

[Foundry's movement API](https://foundryvtt.com/api/v14/interfaces/foundry.types.TokenMovementActionConfig.html)
separates teleportation and animation options. [Make it Shiny](https://foundryvtt.com/packages/makeitshiny-dnd5e)
documents the 30-foot Misty Step interaction. [Sequencer's example](https://github.com/fantasycalendar/FoundryVTT-Sequencer/blob/master/docs/sample-macros.md#lightning-teleport)
coordinates multiple effects around a relocation. [Roll20](https://help.roll20.net/hc/en-us/articles/360037772833-Mod-Scripts-Function-Documentation)
distinguishes point effects from traveling emitters. [Owlbear Rodeo](https://docs.owlbear.rodeo/extensions/reference/items/effect/)
keeps shader effects local. The proposed pilot draws two local point effects.

An exploratory probe on 6 December used existing local builds, headless Chromium
149.0.7827.55, a 1440 × 900 CSS pixel viewport, 1,000 visible shapes and a tracked
40 × 40 shape. Each workload ran three times per pixel ratio, with ten warm-up frames
and 120 samples per run. Both rings drew simultaneously for the stress test. Values
are ranges of per-run p95 times from `getRenderStats().lastFrameMs`.

| Workload                           | Pixel ratio 1 | Pixel ratio 2 |
| ---------------------------------- | ------------: | ------------: |
| Empty overlay                      |    0.1–0.2 ms |        0.1 ms |
| One cast                           |        0.2 ms |        0.1 ms |
| Eight casts                        |    0.2–0.3 ms |        0.2 ms |
| 32 casts                           |        0.5 ms |        0.4 ms |
| One cast with full frame requested |    0.1–0.2 ms |    2.9–3.0 ms |

The render counter stayed flat for six browser frames after each trial. A separate
unsnapped mouse probe confirmed one effect on placement, zero feet spent, one-step
undo and no effect on Escape or an out-of-range click. It used known endpoint fixtures.
The scratch probe is outside the repository. These figures measure CPU render time
on one desktop. The [plan](../plans/2026-12-06-animations.md) calls for reproducible
measurements on real maps and mobile devices before setting release budgets.
