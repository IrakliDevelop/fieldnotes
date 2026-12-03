# Performance Baseline

> Generated: 2026-10-18 against `@fieldnotes/core@0.88.1`
> Environment: Node 22, Linux (development machine)
> Run: `pnpm bench`

## Browser performance gate (10,011 elements)

> Calibrated: 2026-10-26 on Linux x64, Node 22.22.0, Playwright Chromium.
> Command: `pnpm --filter @fieldnotes/core e2e:perf`

The nightly `Performance gate` workflow opens `/?bench=10000`, which contains 10,000 strokes, 10
notes, and one grid. It measures three boards: `grid` as seeded, `plain` with the grid removed, and
`hybrid` with the grid removed and one note sent to back. Each board runs 2 views (`fit` and
`zoom1`) and 4 actions (`idle`, `pan`, `update`, `drag`). A scenario warms up 6 unrecorded frames,
then records `getRenderStats().lastFrameMs` and its phase timings for 30 frames. It measures
render-loop work only, not navigation, board seeding, or requestAnimationFrame scheduling.

An `update` waits 300 ms before each edit, so each edit stays off the live-element path. `drag`
makes the same edit with no pause; it reaches the live-element path only on a board whose frames
take under 250 ms. `grid/fit/update` records more than the others: 15 warm-up and 90 recorded
frames.

Every scenario is asserted against the p95 budget of its action, on every board and view:

| Action   | Frame p95 budget | `store.update` p95 budget |
| -------- | ---------------- | ------------------------- |
| `idle`   | 15 ms            | none                      |
| `pan`    | 25 ms            | none                      |
| `drag`   | 25 ms            | 10 ms                     |
| `update` | 1,000 ms         | 10 ms                     |

The `store.update` budget measures only the local update before a render is requested, so frame
timing and mutation cost stay independently diagnosable. A failing board names each scenario over
budget. CI retries a failing board once; local runs do not retry.

Each board test attaches `performance-gate-<board>.json` with its scenario rows and environment
metadata on every pass or assertion failure; the `grid` file also holds the 90 `grid/fit/update`
samples. The per-board tables go to stdout and, when `GITHUB_STEP_SUMMARY` is set, to the workflow
run summary.

`FIELDNOTES_PERF_GPU=1` adds GPU flags for local runs. It logs the scenarios over budget without
asserting them; the nightly software-renderer run asserts them. The file is skipped unless
`FIELDNOTES_PERF=1` (the `e2e:perf` script sets it), so pull-request CI skips it. It runs nightly
and by hand.

The tables below are Node microbenchmarks. They do not replace this browser render-loop gate.

## ElementStore spatial queries (500 elements)

| Benchmark                  | ops/s       | Mean (ms) | P99 (ms) |
| -------------------------- | ----------- | --------- | -------- |
| queryRect (viewport-sized) | ~265,000    | 0.0038    | 0.0061   |
| queryPoint (single point)  | ~380,000    | 0.0026    | 0.0042   |
| getAll (baseline linear)   | ~29,600,000 | 0.0000    | 0.0000   |

## getElementBounds

| Benchmark                       | ops/s       | Mean (ms) | P99 (ms) |
| ------------------------------- | ----------- | --------- | -------- |
| bounds for note (sized element) | ~12,200,000 | 0.0001    | 0.0009   |
| bounds for stroke (cached)      | ~18,500,000 | 0.0001    | 0.0001   |
| bounds for arrow (bezier)       | ~12,700,000 | 0.0001    | 0.0001   |

## boundsIntersect

| Benchmark        | ops/s       | Mean (ms) | P99 (ms) |
| ---------------- | ----------- | --------- | -------- |
| intersecting     | ~25,400,000 | 0.0000    | 0.0000   |
| non-intersecting | ~25,200,000 | 0.0000    | 0.0001   |

## Store mutations with spatial index

| Benchmark                 | ops/s  | Mean (ms) | P99 (ms) |
| ------------------------- | ------ | --------- | -------- |
| add 100 elements          | ~9,800 | 0.102     | 0.372    |
| loadSnapshot 500 elements | ~2,100 | 0.478     | 1.442    |

## RenderLoop frame

| Benchmark                                                          | ops/s  | Mean (ms) | P99 (ms) |
| ------------------------------------------------------------------ | ------ | --------- | -------- |
| 10,000 mixed elements over 4 layers                                | ~971   | 1.029     | 1.795    |
| drag one element in a 10k-element layer (per frame), 0.90.0 base   | ~948   | 1.055     | 3.255    |
| drag one element in a 10k-element layer (per frame), live elements | ~1,495 | 0.669     | 3.449    |

## Note creation

| Benchmark                   | ops/s | Mean (ms) | P99 (ms) |
| --------------------------- | ----- | --------- | -------- |
| createNote + store.add x100 | ~116  | 8.622     | 13.646   |

## Acceptance criteria

Per the migration plan: **no more than 5% performance degradation** from the pre-extension baseline.
The roadmap targets a 10,000-element perf gate (Phase 5); the store benches use 500 elements and the render-frame bench uses 10,000.
