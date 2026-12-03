import { readFileSync } from 'node:fs';
import { repoFile } from './versions';

const BOARDS = {
  plain: 'Plain board',
  grid: 'Board with a hex grid',
  hybrid: 'Strokes above a note',
} as const;
const VIEWS = { fit: 'Whole board in view', zoom1: 'Zoom 100%' } as const;
const ACTIONS = {
  idle: 'idle',
  pan: 'pan',
  update: 'edit one stroke',
  drag: 'drag one stroke',
} as const;

type Board = keyof typeof BOARDS;

interface Scenario {
  view: keyof typeof VIEWS;
  action: keyof typeof ACTIONS;
  p50Ms: number;
  p95Ms: number;
}

const SCENARIOS = (['fit', 'zoom1'] as const).flatMap((view) =>
  (['idle', 'pan', 'update', 'drag'] as const).map((action) => ({ view, action })),
);

/** The gate numbers `scripts/record-performance.mjs` writes to `performance.json`. */
export interface PerformanceNumbers {
  date: string;
  coreVersion: string;
  browser: string;
  runner: string;
  renderer: string;
  elementCount: number;
  boards: Record<Board, Scenario[]>;
}

const fail = (what: string) => new Error(`performance.json: ${what}`);

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw fail(`${what} must be an object`);
  return { ...value };
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string') throw fail(`${what} must be a string`);
  return value;
}

function finite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw fail(`${what} must be a number`);
  return value;
}

function parseBoard(value: unknown, what: string): Scenario[] {
  if (!Array.isArray(value) || value.length !== SCENARIOS.length) {
    throw fail(`${what} must have ${SCENARIOS.length} scenarios`);
  }
  return SCENARIOS.map(({ view, action }, i) => {
    const where = `${what} ${view}/${action}`;
    const scenario = record(value[i], where);
    if (scenario.view !== view || scenario.action !== action) throw fail(`${where} is missing`);
    return {
      view,
      action,
      p50Ms: finite(scenario.p50Ms, `${where} p50Ms`),
      p95Ms: finite(scenario.p95Ms, `${where} p95Ms`),
    };
  });
}

/** Validates and returns the numbers, or throws naming what is missing. */
export function parsePerformance(json: unknown): PerformanceNumbers {
  const numbers = record(json, 'the file');
  const boards = record(numbers.boards, 'boards');
  const date = text(numbers.date, 'date');
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw fail('date must be YYYY-MM-DD');
  return {
    date,
    coreVersion: text(numbers.coreVersion, 'coreVersion'),
    browser: text(numbers.browser, 'browser'),
    runner: text(numbers.runner, 'runner'),
    renderer: text(numbers.renderer, 'renderer'),
    elementCount: finite(numbers.elementCount, 'elementCount'),
    boards: {
      plain: parseBoard(boards.plain, 'boards.plain'),
      grid: parseBoard(boards.grid, 'boards.grid'),
      hybrid: parseBoard(boards.hybrid, 'boards.hybrid'),
    },
  };
}

/** One sentence on the run, then a headed Markdown table per board. */
export function performanceMarkdown(numbers: PerformanceNumbers): string {
  const { date, coreVersion, browser, runner, renderer, boards } = numbers;
  const tables = (['plain', 'grid', 'hybrid'] as const).map((board) => {
    const rows = boards[board].map(
      ({ view, action, p50Ms, p95Ms }) =>
        `| ${VIEWS[view]}, ${ACTIONS[action]} | ${p50Ms.toFixed(1)} | ${p95Ms.toFixed(1)} |`,
    );
    return `### ${BOARDS[board]}\n\n| Scenario | p50 ms | p95 ms |\n| --- | --- | --- |\n${rows.join('\n')}`;
  });
  const run = `Measured on ${date} with \`@fieldnotes/core\` ${coreVersion} in ${browser} on ${runner}, with the renderer \`${renderer}\`.`;
  return [run, ...tables].join('\n\n');
}

/** {@link performanceMarkdown} of `content/performance.json`, for the `::performance` directive. */
export function recordedPerformance(): string {
  const json = readFileSync(repoFile('website', 'content', 'performance.json'), 'utf8');
  return performanceMarkdown(parsePerformance(JSON.parse(json)));
}
