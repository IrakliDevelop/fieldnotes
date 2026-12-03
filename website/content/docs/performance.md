---
title: Performance
description: By the end of this page you know how long a frame takes on a board of 10,011 elements, and how to measure it on your own machine.
group: Guides
order: 10
---

## What is measured

The [performance gate](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/core/e2e/perf-gate.e2e.ts)
opens a board of 10,011 elements: 10,000 pencil strokes, 10 sticky notes and a hex grid. It times one
frame of the render loop while the board is idle, panned, edited once, and edited on every frame as in
a drag. Each action runs with the whole board in view and at zoom 100%.

The plain board is the same board without the grid. The third board also has no grid, and one sticky
note lies under all the strokes.

The gate runs every night in Chromium on a GitHub-hosted Linux runner. The runner has no GPU, so the
browser renders in software. The run fails when a scenario goes over its budget.

## Frame times

Half of the measured frames took the p50 time or less, and 95% took the p95 time or less.

::performance

## Reading the numbers

Idle, pan and drag frames take a few milliseconds because unchanged strokes are kept as bitmaps. A
single edit redraws its whole layer once. That is the slow case, in the "edit one stroke" rows. A GPU
is faster for those rows.

## What the gate does not cover

- Browsers other than Chromium
- Real GPUs
- Boards with many HTML elements or sticky notes
- Phones

## Measure your own machine

Clone the repository and run the gate:

```bash
git clone https://github.com/IrakliDevelop/fieldnotes.git
cd fieldnotes
pnpm install
pnpm build
pnpm --filter @fieldnotes/core exec playwright install chromium
pnpm --filter @fieldnotes/core e2e:perf
```

For a GPU run, set `FIELDNOTES_PERF_GPU=1`:

```bash
FIELDNOTES_PERF_GPU=1 pnpm --filter @fieldnotes/core e2e:perf
```
