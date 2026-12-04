---
title: Performance
description: By the end of this page you know how long a frame takes on a board of 10,011 elements, and how to measure it on your own machine.
group: Guides
order: 10
---

## What is measured

The [performance gate](https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/core/e2e/perf-gate.e2e.ts)
opens a board of 10,011 elements: 10,000 [pencil](/docs/tools-and-input/) strokes, 10 sticky notes
and a [hex grid](/docs/tabletop-maps/). It times one frame of the render loop while the board is idle,
panned, edited once, and edited on every frame as in a drag. Each action runs with the whole board in
view and at zoom 100%.

The gate repeats this on two more boards without the grid: a plain one, and one where a sticky note
lies under all the strokes.

The gate runs every night in Chromium on a GitHub-hosted Linux runner. The runner has no GPU, so the
browser renders in software. The run fails when a scenario goes over its budget.

## Frame times

Half of the measured frames took the p50 time or less, and 95% took the p95 time or less.

::performance

## Reading the numbers

Idle, pan and drag frames take a few milliseconds because unchanged strokes are kept as bitmaps. A
single edit redraws its whole layer once, so the "edit one stroke" rows are the slowest. A GPU is
faster for those rows.

## What the nightly run does not cover

- Browsers other than Chromium
- Real GPUs
- Boards with many [HTML elements](/docs/html-elements/) or sticky notes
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

Run the gate on your GPU. It lists scenarios over budget without failing:

```bash
FIELDNOTES_PERF_GPU=1 pnpm --filter @fieldnotes/core e2e:perf
```
