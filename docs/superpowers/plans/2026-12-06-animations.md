# Implementation plan for canvas animations

Start with the [Misty Step design and measurements](../specs/2026-12-06-animations-design.md).
All tasks are open. The first milestone is a local, optional effect in the demo.
The proposed SDK package comes after a second use case. No external runtime dependencies.

## Resume on another machine

Check out current master, read [AGENTS.md](../../../AGENTS.md) and follow the
[workflow](../../agents/workflow.md) and [delegation guide](../../agents/delegation.md).
Use a clean checkout with the repository's Node and pnpm versions. Record the current
base SHA in each implementation brief. Start with task 1.

```sh
git switch master
git pull --ff-only origin master
git switch -c feat/misty-step-effects
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @fieldnotes/vtt test -- src/movement/place-tool.test.ts
```

The research baseline was 93ddde98. Recheck the current placement event, render hooks
and tool initialization before implementing. The demo must register the select tool
so cancellation restores a usable selection.

## Milestone 1. Local Misty Step

### 1. Expose accepted world centers

- [ ] In [place-tool.test.ts](../../../packages/vtt/src/movement/place-tool.test.ts),
      assert that a successful placement emits one result with the original center
      and the snapped destination. Use a click offset from the snapped point. Cover
      untracked tokens and a token moved while targeting is open.
- [ ] Extend `MovementPlacementResult` in [movement-tracker.ts](../../../packages/vtt/src/movement/movement-tracker.ts)
      with optional readonly `travel` containing readonly copies of `from` and `to`.
      Pass the existing start and end through the success path. Preserve cancellation
      shape and existing fields. Check callers and exact-object assertions.
- [ ] Verify out-of-range retry, Escape, pinch takeover, lock, deletion and tool
      change. Preserve movement totals, selection and one-step undo. Keep persisted
      records and the sync protocol unchanged.
- [ ] Run the focused test above, the VTT suite and build, and check declarations.
      Treat the additive public API as a minor release under the repository workflow.

### 2. Build the private playback loop

- [ ] Add a small runner under `demo/animations/` and co-locate tests. Start with a
      fake clock and fake overlay host. Assert that a finished clip clears its last
      pixels and requests no further frames.
- [ ] Implement the design's play, keyed replacement, cancel, clear and dispose
      semantics. Test multiple simultaneous clips, the eight-cast cap, invalid
      durations, a throwing painter, tab resume and repeated teardown.
- [ ] Test that a disabled or reduced-motion host skips the effect and that changing
      the preference clears active work. Keep the runner independent of movement,
      spell IDs, frameworks and browser globals at module import time.
- [ ] Run `pnpm --filter fieldnotes-demo test` and `pnpm --filter fieldnotes-demo build`.

### 3. Connect the preset and verify interaction

- [ ] Add a pure two-ring painter under `demo/animations/`. Use the design's timing
      table. Test a fixed clock before arrival, during overlap and after expiry.
- [ ] In [demo/main.ts](../../../demo/main.ts), listen for successful placement with
      the demo's teleport ID and distinct centers. Gate both footprints on visibility.
      If permission cannot be established, skip the effect. Cancel on a subsequent
      move or invalidation and detach all listeners during teardown.
- [ ] Extend [movement.e2e.ts](../../../packages/core/e2e/movement.e2e.ts) to verify
      immediate placement, zero feet spent, one undo and no replay on undo or redo.
      Check mouse, touch and pen, panning and zoom during playback, square and hex
      snapping, disabled effects, fog and cancellation. Verify unchanged exports.
- [ ] Run demo tests and build, core tests and build, VTT tests and build, then
      `pnpm --filter @fieldnotes/core e2e -- e2e/movement.e2e.ts`. Run lint and
      format checks. Record browser evidence per the repository guide.

### 4. Measure before extraction

- [ ] Add a repeatable scenario beside [the performance gate](../../../packages/core/e2e/perf-gate.e2e.ts).
      Reproduce the design's empty, one, eight and 32 cast workloads at pixel ratios
      1 and 2. Bypass the production cap only in the painter stress test. Compare
      overlay invalidation to full-frame requests. Record frame intervals separately
      from CPU render durations and verify zero extra idle paints.
- [ ] Profile a textured map with fog, selection and other overlays on desktop,
      an iPad and a modest phone. Record browser, hardware, viewport, pixel ratio,
      warm-up, sample count and p95. Flag any device coverage gaps.
- [ ] Target at most 1 ms incremental p95 for eight casts over the empty overlay
      on agreed reference devices. Treat this as a proposed budget. If missed,
      reduce particle count or concurrency and repeat before adding another renderer.

## Milestone 2. Prove reuse and decide on packaging

- [ ] Build a local search-result pulse using the same runner. Confirm both consumers
      can share elapsed time, cancellation and scheduling without domain-specific APIs.
- [ ] If the contract holds, extract `@fieldnotes/animations` and an optional
      `@fieldnotes/vtt/effects` preset entry. Check public types, tree shaking,
      ESM and CommonJS builds, package metadata and import-time browser safety.
      Keep the generic package free of VTT and framework imports.
- [ ] Add a bundle fixture for the runner plus one preset. Target at most 3 KiB
      gzipped and verify existing entry points pull in no effect code. Run
      `pnpm bundle:check` and `pnpm verify`. Document opt-in usage and disposal.
      Leave existing pings and camera animations alone.

## Milestone 3. Design authorized multiplayer separately

- [ ] Specify cue delivery, audience checks, expiry, deduplication and mixed-version
      fallback before changing any protocol. Missing cues must never delay placement.
- [ ] Test denied moves, DM-only movement, split visibility, revocation, stale events,
      reconnect, duplicate echoes and server corrections. Inspect outbound frames to
      prove hidden coordinates never reach unauthorized viewers, including fan-out.
- [ ] Run the sync and server verification matrix, including Redis integration if
      fan-out changes. Keep multiplayer disabled until those privacy tests pass.

Defer token opacity overrides, video assets, a timeline editor and persistent effects.
Revisit each only when a concrete use case requires it.
