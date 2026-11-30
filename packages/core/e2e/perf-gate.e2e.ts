import { appendFile, writeFile } from 'node:fs/promises';
import { test, expect } from './fixtures/canvas-page';
import {
  ELEMENT_COUNT,
  formatTable,
  measure,
  openBoard,
  percentile,
  setView,
  summarize,
} from './fixtures/perf';
import type { FrameSample, PerfAction, PerfBoard, PerfView, ScenarioResult } from './fixtures/perf';

const GATED_WARMUP_COUNT = 15;
const GATED_SAMPLE_COUNT = 90;
const WARMUP_COUNT = 6;
const SAMPLE_COUNT = 30;
// Past LIVE_IDLE_MS (250), so each `update` is a single edit, not the live path.
const UPDATE_PAUSE_MS = 300;
const P95_BUDGET_MS = 4_695;
const MUTATION_P95_BUDGET_MS = 2;

const BOARDS: readonly PerfBoard[] = ['grid', 'plain', 'hybrid'];
const VIEWS: readonly PerfView[] = ['fit', 'zoom1'];
const ACTIONS: readonly PerfAction[] = ['idle', 'pan', 'update', 'drag'];

async function withLabel<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

test.use({
  launchOptions: {
    args:
      process.env.FIELDNOTES_PERF_GPU === '1'
        ? ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default']
        : [],
  },
});

test.describe('10,000 element performance gate', () => {
  test.describe.configure({ retries: 0 });

  for (const board of BOARDS) {
    test(`measures the ${board} board`, async ({ page }, testInfo) => {
      test.skip(process.env.FIELDNOTES_PERF !== '1', 'Set FIELDNOTES_PERF=1 to run the gate.');
      test.setTimeout(600_000);
      test.skip(
        testInfo.project.name !== 'desktop-chrome',
        'The nightly performance gate runs only desktop-chrome.',
      );

      const strokeId = await withLabel(board, () => openBoard(page, board));
      const results: ScenarioResult[] = [];
      let gated: FrameSample[] = [];
      for (const view of VIEWS) {
        for (const action of ACTIONS) {
          const key = `${board}/${view}/${action}`;
          const isGated = key === 'grid/fit/update';
          await page.waitForTimeout(300); // a live element from the previous scenario cools down
          const samples = await withLabel(key, async () => {
            await setView(page, view);
            return measure(
              page,
              action,
              strokeId,
              isGated ? GATED_WARMUP_COUNT : WARMUP_COUNT,
              isGated ? GATED_SAMPLE_COUNT : SAMPLE_COUNT,
              isGated ? 0 : UPDATE_PAUSE_MS,
            );
          });
          if (isGated) gated = samples;
          results.push(summarize(board, view, action, samples));
        }
      }
      console.log(`${board} board\n${formatTable(results, false)}`);

      const renderer = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl');
        const info = gl?.getExtension('WEBGL_debug_renderer_info');
        const name: unknown = info && gl?.getParameter(info.UNMASKED_RENDERER_WEBGL);
        return typeof name === 'string' ? name : 'unknown';
      });
      const summaryPath = process.env.GITHUB_STEP_SUMMARY;
      if (summaryPath) {
        await appendFile(
          summaryPath,
          `### ${board} board · ${renderer}\n\n${formatTable(results, true)}\n\n`,
        );
      }
      const browser = page.context().browser();
      const environment = {
        browser: {
          name: testInfo.project.use.browserName ?? 'chromium',
          version: browser?.version() ?? 'unknown',
        },
        playwrightProject: testInfo.project.name,
        nodeVersion: process.version,
        architecture: process.arch,
        runner: {
          os: process.env.RUNNER_OS ?? process.platform,
          name: process.env.RUNNER_NAME ?? 'local',
        },
        commit: process.env.GITHUB_SHA ?? null,
        timestamp: new Date().toISOString(),
      };
      const frames = gated.map((s) => s.frameMs);
      const mutations = gated.map((s) => s.mutationMs);
      const gate =
        board === 'grid'
          ? {
              elementCount: ELEMENT_COUNT,
              warmupCount: GATED_WARMUP_COUNT,
              sampleCount: frames.length,
              samples: frames,
              p50Ms: percentile(frames, 0.5),
              p95Ms: percentile(frames, 0.95),
              maxMs: Math.max(...frames),
              budgetMs: P95_BUDGET_MS,
              mutationSamples: mutations,
              mutationP50Ms: percentile(mutations, 0.5),
              mutationP95Ms: percentile(mutations, 0.95),
              mutationMaxMs: Math.max(...mutations),
              mutationBudgetMs: MUTATION_P95_BUDGET_MS,
            }
          : undefined;
      const fileName = `performance-gate-${board}.json`;
      const evidencePath = testInfo.outputPath(fileName);
      await writeFile(
        evidencePath,
        JSON.stringify({ ...gate, ...environment, renderer, scenarios: results }, null, 2),
      );
      await testInfo.attach(fileName, { path: evidencePath, contentType: 'application/json' });

      if (!gate) return;
      // GPU runs are local and spike-prone; the nightly software-renderer run enforces the budgets.
      if (process.env.FIELDNOTES_PERF_GPU === '1') {
        console.log(
          `grid/fit/update budgets not asserted on a GPU run: frame p95 ${gate.p95Ms.toFixed(1)} ms (limit ${P95_BUDGET_MS} ms), store.update p95 ${gate.mutationP95Ms.toFixed(1)} ms (limit ${MUTATION_P95_BUDGET_MS} ms)`,
        );
        return;
      }
      expect(gate.p95Ms, 'grid/fit/update frame p95').toBeLessThanOrEqual(P95_BUDGET_MS);
      expect(gate.mutationP95Ms, 'grid/fit/update store.update p95').toBeLessThanOrEqual(
        MUTATION_P95_BUDGET_MS,
      );
    });
  }
});
