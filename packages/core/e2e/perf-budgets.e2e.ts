import { test, expect } from '@playwright/test';
import { overBudget } from './fixtures/perf';
import type { PerfAction } from './fixtures/perf';

const MEASURED_P95_MS: Readonly<Record<PerfAction, number>> = {
  idle: 2.4,
  pan: 4.8,
  drag: 3.1,
  update: 429,
};
const ACTIONS: readonly PerfAction[] = ['idle', 'pan', 'update', 'drag'];

test.beforeEach(() => {
  test.skip(
    test.info().project.name !== 'desktop-chrome',
    'Needs no browser; one project is enough.',
  );
});

test('all 24 scenarios pass at their measured times', () => {
  const results = ['grid', 'plain', 'hybrid'].flatMap((board) =>
    ['fit', 'zoom1'].flatMap((view) =>
      ACTIONS.map((action) => ({
        key: `${board}/${view}/${action}`,
        action,
        p95Ms: MEASURED_P95_MS[action],
        mutationP95Ms: 0.9,
      })),
    ),
  );
  expect(results).toHaveLength(24);
  expect(overBudget(results)).toEqual([]);
});

test('each scenario over budget gets a line with its time and budget', () => {
  expect(
    overBudget([
      { key: 'grid/fit/idle', action: 'idle', p95Ms: 15.1, mutationP95Ms: 0 },
      { key: 'grid/fit/pan', action: 'pan', p95Ms: 4.8, mutationP95Ms: 0 },
      { key: 'plain/fit/pan', action: 'pan', p95Ms: 25.1, mutationP95Ms: 0 },
      { key: 'plain/fit/drag', action: 'drag', p95Ms: 25.1, mutationP95Ms: 0.9 },
      { key: 'plain/fit/update', action: 'update', p95Ms: 1_000.1, mutationP95Ms: 0.9 },
      { key: 'hybrid/zoom1/update', action: 'update', p95Ms: 429, mutationP95Ms: 10.1 },
      { key: 'hybrid/zoom1/drag', action: 'drag', p95Ms: 3.1, mutationP95Ms: 10.1 },
    ]),
  ).toEqual([
    'grid/fit/idle: frame p95 15.1 ms, budget 15 ms',
    'plain/fit/pan: frame p95 25.1 ms, budget 25 ms',
    'plain/fit/drag: frame p95 25.1 ms, budget 25 ms',
    'plain/fit/update: frame p95 1000.1 ms, budget 1000 ms',
    'hybrid/zoom1/update: store.update p95 10.1 ms, budget 10 ms',
    'hybrid/zoom1/drag: store.update p95 10.1 ms, budget 10 ms',
  ]);
});

test('a time equal to its budget passes', () => {
  expect(
    overBudget([
      { key: 'grid/fit/idle', action: 'idle', p95Ms: 15, mutationP95Ms: 0 },
      { key: 'grid/fit/pan', action: 'pan', p95Ms: 25, mutationP95Ms: 0 },
      { key: 'grid/fit/update', action: 'update', p95Ms: 1_000, mutationP95Ms: 10 },
      { key: 'grid/fit/drag', action: 'drag', p95Ms: 25, mutationP95Ms: 10 },
    ]),
  ).toEqual([]);
});

test('the store.update budget does not apply to idle scenarios', () => {
  expect(
    overBudget([{ key: 'grid/fit/idle', action: 'idle', p95Ms: 2.4, mutationP95Ms: 50 }]),
  ).toEqual([]);
});
