import { appendFile, writeFile } from 'node:fs/promises';
import { test, expect } from './fixtures/canvas-page';
import {
  ELEMENT_COUNT,
  FRAME_P95_BUDGET_MS,
  MUTATION_P95_BUDGET_MS,
  formatTable,
  measure,
  openBoard,
  overBudget,
  percentile,
  setView,
  summarize,
} from './fixtures/perf';
import type { FrameSample, PerfAction, PerfBoard, PerfView, ScenarioResult } from './fixtures/perf';

const LONG_WARMUP_COUNT = 15;
const LONG_SAMPLE_COUNT = 90;
const WARMUP_COUNT = 6;
const SAMPLE_COUNT = 30;
// Past LIVE_IDLE_MS (250), so each `update` is a single edit, not the live path.
const UPDATE_PAUSE_MS = 300;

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
  test.describe.configure({ retries: process.env.CI ? 1 : 0 });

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
      let longRun: FrameSample[] = [];
      for (const view of VIEWS) {
        for (const action of ACTIONS) {
          const key = `${board}/${view}/${action}`;
          const isLongRun = key === 'grid/fit/update';
          await page.waitForTimeout(300); // a live element from the previous scenario cools down
          const samples = await withLabel(key, async () => {
            await setView(page, view);
            return measure(
              page,
              action,
              strokeId,
              isLongRun ? LONG_WARMUP_COUNT : WARMUP_COUNT,
              isLongRun ? LONG_SAMPLE_COUNT : SAMPLE_COUNT,
              UPDATE_PAUSE_MS,
            );
          });
          if (isLongRun) longRun = samples;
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
      const frames = longRun.map((s) => s.frameMs);
      const mutations = longRun.map((s) => s.mutationMs);
      const gate =
        board === 'grid'
          ? {
              warmupCount: LONG_WARMUP_COUNT,
              sampleCount: frames.length,
              samples: frames,
              p50Ms: percentile(frames, 0.5),
              p95Ms: percentile(frames, 0.95),
              maxMs: Math.max(...frames),
              budgetMs: FRAME_P95_BUDGET_MS.update,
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
        JSON.stringify(
          { elementCount: ELEMENT_COUNT, ...gate, ...environment, renderer, scenarios: results },
          null,
          2,
        ),
      );
      await testInfo.attach(fileName, { path: evidencePath, contentType: 'application/json' });

      const over = overBudget(results);
      // GPU runs are local and spike-prone; the nightly software-renderer run enforces the budgets.
      if (process.env.FIELDNOTES_PERF_GPU === '1') {
        console.log(over.join('\n') || 'all within budget');
        return;
      }
      expect(over, 'scenarios over budget').toEqual([]);
    });
  }
});
