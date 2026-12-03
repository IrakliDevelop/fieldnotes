import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Viewport } from '../../src';

/** A board variant made from the demo's `?bench=10000` board. */
export type PerfBoard = 'grid' | 'plain' | 'hybrid';
/** `fit` is the whole board in view; `zoom1` is zoom 1 at the content centre. */
export type PerfView = 'fit' | 'zoom1';
/** What happens before each measured frame. */
export type PerfAction = 'idle' | 'pan' | 'update' | 'drag';

/** Render stats of one frame, plus the `store.update` time when the action mutates. */
export interface FrameSample {
  frameMs: number;
  layersMs: number;
  compositeMs: number;
  backgroundMs: number;
  overlayMs: number;
  mutationMs: number;
}

/** Summary of one board/view/action scenario. */
export interface ScenarioResult {
  key: string;
  board: PerfBoard;
  view: PerfView;
  action: PerfAction;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  layersP50Ms: number;
  compositeP50Ms: number;
  backgroundP50Ms: number;
  overlayP50Ms: number;
  otherP50Ms: number;
  mutationP95Ms: number;
  samples: number[];
}

/** Elements on the demo's `?bench=10000` board: 10,000 strokes, 10 notes, one grid. */
export const ELEMENT_COUNT = 10_011;

/** Frame-time p95 budget of each action, on every board and view. */
export const FRAME_P95_BUDGET_MS: Readonly<Record<PerfAction, number>> = {
  idle: 15,
  pan: 25,
  drag: 25,
  update: 1_000,
};
/** `store.update` p95 budget of the `update` and `drag` scenarios. */
export const MUTATION_P95_BUDGET_MS = 10;

/** Nearest-rank percentile; 0 for no samples. */
export function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1] ?? 0;
}

/** Resolves to the id of the stroke that `update` and `drag` move. */
export async function openBoard(page: Page, board: PerfBoard): Promise<string> {
  await page.goto('/?bench=10000');
  await page.waitForSelector('#canvas canvas');
  await page.waitForFunction((count) => {
    const viewport = (window as unknown as { __fieldnotes_viewport?: Viewport })
      .__fieldnotes_viewport;
    return (
      viewport?.store.count === count &&
      viewport.store.getElementsByType('stroke').length > 0 &&
      viewport.getRenderStats().frameCount > 0
    );
  }, ELEMENT_COUNT);

  const shape = await page.evaluate((board) => {
    const { store } = (window as unknown as { __fieldnotes_viewport: Viewport })
      .__fieldnotes_viewport;
    if (board !== 'grid') {
      for (const el of [...store.getAll()]) {
        if (el.type !== 'stroke' && el.type !== 'note') store.remove(el.id);
      }
    }
    const note = store.getElementsByType('note')[0];
    if (board === 'hybrid' && note) store.sendToBack(note.id);
    return {
      grids: store.getElementsByType('extension').filter((e) => e.extensionType === 'vtt:grid')
        .length,
      firstType: store.getAll()[0]?.type,
    };
  }, board);
  expect(shape.grids, 'grid count').toBe(board === 'grid' ? 1 : 0);
  if (board === 'hybrid') expect(shape.firstType, 'bottom element').toBe('note');

  await setView(page, 'zoom1');
  return page.evaluate(() => {
    const viewport = (window as unknown as { __fieldnotes_viewport: Viewport })
      .__fieldnotes_viewport;
    const stroke = viewport.store
      .queryRect(viewport.getVisibleRect())
      .find((e) => e.type === 'stroke');
    if (!stroke) throw new Error('No stroke in the zoom1 view');
    return stroke.id;
  });
}

/** Rejects when `zoom1` shows fewer than 100 strokes. */
export async function setView(page: Page, view: PerfView): Promise<void> {
  await page.evaluate((view) => {
    const viewport = (window as unknown as { __fieldnotes_viewport: Viewport })
      .__fieldnotes_viewport;
    viewport.fitToContent();
    if (view === 'fit') return;
    const r = viewport.getVisibleRect();
    viewport.camera.setZoom(1);
    viewport.centerCameraAt({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    const strokes = viewport.store
      .queryRect(viewport.getVisibleRect())
      .filter((e) => e.type === 'stroke').length;
    if (strokes < 100) throw new Error(`zoom1 view shows ${strokes} strokes, expected >= 100`);
  }, view);
}

/** Returns the last `count` of `warmup + count` frames of `action`; `update` waits `pauseMs` first. */
export async function measure(
  page: Page,
  action: PerfAction,
  strokeId: string,
  warmup: number,
  count: number,
  pauseMs: number,
): Promise<FrameSample[]> {
  return page.evaluate(
    async ({ action, strokeId, warmup, count, pauseMs }) => {
      const viewport = (window as unknown as { __fieldnotes_viewport: Viewport })
        .__fieldnotes_viewport;
      const stroke = viewport.store.getById(strokeId);
      if (!stroke) throw new Error(`Stroke ${strokeId} is missing`);
      const { x, y } = stroke.position;
      const mutates = action === 'update' || action === 'drag';

      const nextFrame = (before: number): Promise<void> =>
        new Promise((resolve, reject) => {
          let frames = 0;
          const check = (): void => {
            if (viewport.getRenderStats().frameCount > before) return resolve();
            if (++frames === 120) {
              return reject(new Error('Render frame did not advance within 120 animation frames'));
            }
            requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        });

      const samples: FrameSample[] = [];
      for (let i = 0; i < warmup + count; i++) {
        const away = i % 2 === 0;
        if (action === 'update' && pauseMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, pauseMs));
        }
        const before = viewport.getRenderStats().frameCount;
        if (action === 'pan') viewport.camera.pan(away ? 3 : -3, 0);
        let mutationMs = 0;
        if (mutates) {
          const start = performance.now();
          viewport.store.update(strokeId, { position: { x: away ? x + 1 : x, y } });
          mutationMs = performance.now() - start;
        }
        viewport.requestRender();
        await nextFrame(before);
        if (i < warmup) continue;
        const stats = viewport.getRenderStats();
        samples.push({
          frameMs: stats.lastFrameMs,
          layersMs: stats.layersMs,
          compositeMs: stats.compositeMs,
          backgroundMs: stats.backgroundMs,
          overlayMs: stats.overlayMs,
          mutationMs,
        });
      }
      // An odd frame total (grid/fit/update) leaves the stroke moved; put it back.
      if (mutates && (warmup + count) % 2 === 1) {
        viewport.store.update(strokeId, { position: { x, y } });
      }
      return samples;
    },
    { action, strokeId, warmup, count, pauseMs },
  );
}

/** Reduces a scenario's samples to the reported percentiles and phase medians. */
export function summarize(
  board: PerfBoard,
  view: PerfView,
  action: PerfAction,
  samples: readonly FrameSample[],
): ScenarioResult {
  const frames = samples.map((s) => s.frameMs);
  const p50 = (pick: (s: FrameSample) => number): number => percentile(samples.map(pick), 0.5);
  return {
    key: `${board}/${view}/${action}`,
    board,
    view,
    action,
    p50Ms: percentile(frames, 0.5),
    p95Ms: percentile(frames, 0.95),
    maxMs: Math.max(...frames),
    layersP50Ms: p50((s) => s.layersMs),
    compositeP50Ms: p50((s) => s.compositeMs),
    backgroundP50Ms: p50((s) => s.backgroundMs),
    overlayP50Ms: p50((s) => s.overlayMs),
    // RenderLoop leaves hybrid runs and full-canvas extensions (the grid) untimed; their cost lands here.
    otherP50Ms: p50((s) => s.frameMs - s.layersMs - s.compositeMs - s.backgroundMs - s.overlayMs),
    mutationP95Ms: percentile(
      samples.map((s) => s.mutationMs),
      0.95,
    ),
    samples: frames,
  };
}

/** One line per scenario over its budget; empty when all pass. */
export function overBudget(
  results: readonly Pick<ScenarioResult, 'key' | 'action' | 'p95Ms' | 'mutationP95Ms'>[],
): string[] {
  const lines: string[] = [];
  for (const { key, action, p95Ms, mutationP95Ms } of results) {
    const budgetMs = FRAME_P95_BUDGET_MS[action];
    if (p95Ms > budgetMs) {
      lines.push(`${key}: frame p95 ${p95Ms.toFixed(1)} ms, budget ${budgetMs} ms`);
    }
    const mutates = action === 'update' || action === 'drag';
    if (mutates && mutationP95Ms > MUTATION_P95_BUDGET_MS) {
      lines.push(
        `${key}: store.update p95 ${mutationP95Ms.toFixed(1)} ms, budget ${MUTATION_P95_BUDGET_MS} ms`,
      );
    }
  }
  return lines;
}

/** One row per scenario, as aligned text or as a GitHub Markdown table. */
export function formatTable(results: readonly ScenarioResult[], markdown: boolean): string {
  const header = [
    'key',
    'p50',
    'p95',
    'max',
    'layers p50',
    'composite p50',
    'background p50',
    'overlay p50',
    'other p50',
    'mutation p95',
  ];
  const rows = results.map((r) => [
    r.key,
    ...[
      r.p50Ms,
      r.p95Ms,
      r.maxMs,
      r.layersP50Ms,
      r.compositeP50Ms,
      r.backgroundP50Ms,
      r.overlayP50Ms,
      r.otherP50Ms,
      r.mutationP95Ms,
    ].map((ms) => ms.toFixed(1)),
  ]);
  if (markdown) {
    return [header, header.map(() => '---'), ...rows]
      .map((cells) => `| ${cells.join(' | ')} |`)
      .join('\n');
  }
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => row[i]?.length ?? 0)),
  );
  return [header, ...rows]
    .map((cells) =>
      cells
        .map((cell, i) => (i === 0 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0)))
        .join('  '),
    )
    .join('\n');
}
