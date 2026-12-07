import { writeFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import type { Viewport } from '../src';
import { percentile } from './fixtures/perf';

const DPRS = [1, 2] as const;
const VIEWPORT = { width: 1440, height: 900 };
const BENCH_COUNT = 1000;
const RUNS = 3;
const WARMUP_COUNT = 10;
const SAMPLE_COUNT = 120;
const CLIP_MS = 10_000;

type Force = 'none' | 'overlay' | 'full';
interface Workload {
  readonly name: string;
  readonly clips: number;
  readonly force: Force;
}

const WORKLOADS: readonly Workload[] = [
  { name: 'empty', clips: 0, force: 'overlay' },
  { name: 'one', clips: 1, force: 'none' },
  { name: 'eight', clips: 8, force: 'none' },
  { name: 'thirtyTwo', clips: 32, force: 'none' },
  { name: 'oneFullFrame', clips: 1, force: 'full' },
];

interface RunSample {
  renderMs: number[];
  intervalMs: number[];
  idleFrames: number;
}

interface WorkloadResult {
  dpr: number;
  workload: string;
  renderP95Ms: number[];
  intervalP95Ms: number[];
  idleFrames: number[];
  runs: RunSample[];
}

interface Effects {
  play(count: number, durationMs: number): () => void;
}

const range = (values: readonly number[]) =>
  `${Math.min(...values).toFixed(2)}–${Math.max(...values).toFixed(2)}`;
const median = (values: readonly number[]) => percentile(values, 0.5);

test.describe.configure({ retries: 0 });

test('records the Misty Step overlay cost', async ({ browser }, testInfo) => {
  test.skip(
    process.env.FIELDNOTES_ANIMATION_PERF !== '1',
    'Set FIELDNOTES_ANIMATION_PERF=1 to run.',
  );
  test.skip(
    testInfo.project.name !== 'desktop-chrome',
    'The animation scenario runs only desktop-chrome.',
  );
  test.setTimeout(600_000);

  const results: WorkloadResult[] = [];
  for (const dpr of DPRS) {
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: VIEWPORT,
      deviceScaleFactor: dpr,
    });
    const page = await context.newPage();
    await page.goto(`/?bench=${BENCH_COUNT}`);
    await page.waitForSelector('#canvas canvas');
    await page.waitForFunction((count) => {
      const viewport = (window as unknown as { __fieldnotes_viewport?: Viewport })
        .__fieldnotes_viewport;
      return (
        viewport?.store.getElementsByType('stroke').length === count &&
        viewport.getRenderStats().frameCount > 0
      );
    }, BENCH_COUNT);

    for (const workload of WORKLOADS) {
      const runs: RunSample[] = [];
      for (let run = 0; run < RUNS; run++) {
        runs.push(
          await page.evaluate(
            async ({ workload, warmup, samples, clipMs }) => {
              const w = window as unknown as {
                __fieldnotes_viewport: Viewport;
                __fieldnotes_effects: Effects;
              };
              const viewport = w.__fieldnotes_viewport;
              const effects = w.__fieldnotes_effects;
              const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
              const frames = async (n: number) => {
                for (let i = 0; i < n; i++) await frame();
              };

              // A 1 ms clip registers the stress overlay and expires on its first draw.
              const cancel =
                workload.clips === 0 ? effects.play(1, 1) : effects.play(workload.clips, clipMs);
              if (workload.clips === 0) await frames(3);

              const renderMs: number[] = [];
              const intervalMs: number[] = [];
              let last = await frame();
              let lastCount = viewport.getRenderStats().frameCount;
              for (let i = 0; i < warmup + samples; i++) {
                if (workload.force === 'overlay') viewport.requestOverlayRender();
                if (workload.force === 'full') viewport.requestRender();
                const now = await frame();
                const stats = viewport.getRenderStats();
                if (i >= warmup) {
                  intervalMs.push(now - last);
                  // Only frames that actually painted carry a fresh render time.
                  if (stats.frameCount !== lastCount) renderMs.push(stats.lastFrameMs);
                }
                last = now;
                lastCount = stats.frameCount;
              }

              cancel();
              await frames(2); // the cancel's own repaint lands before the idle count
              const before = viewport.getRenderStats().frameCount;
              await frames(6);
              await new Promise((resolve) => setTimeout(resolve, 100));
              return {
                renderMs,
                intervalMs,
                idleFrames: viewport.getRenderStats().frameCount - before,
              };
            },
            { workload, warmup: WARMUP_COUNT, samples: SAMPLE_COUNT, clipMs: CLIP_MS },
          ),
        );
      }
      results.push({
        dpr,
        workload: workload.name,
        renderP95Ms: runs.map((r) => percentile(r.renderMs, 0.95)),
        intervalP95Ms: runs.map((r) => percentile(r.intervalMs, 0.95)),
        idleFrames: runs.map((r) => r.idleFrames),
        runs,
      });
    }
    await context.close();
  }

  const incremental = DPRS.map((dpr) => {
    const p95 = (name: string) =>
      median(results.find((r) => r.dpr === dpr && r.workload === name)?.renderP95Ms ?? []);
    return { dpr, eightOverEmptyP95Ms: p95('eight') - p95('empty') };
  });

  const lines = [
    '| DPR | Workload | Render p95 ms (min–max of 3) | Frame interval p95 ms (min–max of 3) | Idle frames |',
    '| --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.dpr} | ${r.workload} | ${range(r.renderP95Ms)} | ${range(r.intervalP95Ms)} | ${r.idleFrames.join(', ')} |`,
    ),
    '',
    ...incremental.map(
      (i) =>
        `Incremental render p95, eight over empty (median run), DPR ${i.dpr}: ${i.eightOverEmptyP95Ms.toFixed(2)} ms`,
    ),
  ];
  const table = lines.join('\n');
  console.log(table);

  const evidence = {
    browser: { name: testInfo.project.use.browserName ?? 'chromium', version: browser.version() },
    viewport: VIEWPORT,
    dprs: DPRS,
    benchCount: BENCH_COUNT,
    runs: RUNS,
    warmupCount: WARMUP_COUNT,
    sampleCount: SAMPLE_COUNT,
    nodeVersion: process.version,
    platform: process.platform,
    architecture: process.arch,
    timestamp: new Date().toISOString(),
    incremental,
    results,
  };
  const evidencePath = testInfo.outputPath('animation-perf.json');
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
  await testInfo.attach('animation-perf.json', {
    path: evidencePath,
    contentType: 'application/json',
  });
  await testInfo.attach('animation-perf.md', { body: table, contentType: 'text/markdown' });

  for (const r of results)
    expect(r.idleFrames, `${r.dpr}/${r.workload} idle frames`).toEqual([0, 0, 0]);
});
