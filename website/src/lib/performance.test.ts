import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePerformance, performanceMarkdown } from './performance';

const RECORDED = readFileSync(new URL('../../content/performance.json', import.meta.url), 'utf8');

const SCENARIOS = ['fit', 'zoom1'].flatMap((view) =>
  ['idle', 'pan', 'update', 'drag'].map((action) => ({ view, action, p50Ms: 1.5, p95Ms: 20 })),
);

const NUMBERS = {
  date: '2026-01-02',
  coreVersion: '1.2.3',
  browser: 'chromium 150.0',
  runner: 'Linux',
  renderer: 'SwiftShader',
  elementCount: 10_011,
  boards: { grid: SCENARIOS, plain: SCENARIOS, hybrid: SCENARIOS },
};

describe('parsePerformance', () => {
  it('returns the recorded numbers', () => {
    expect(parsePerformance(JSON.parse(RECORDED))).toEqual(JSON.parse(RECORDED));
  });

  const withGrid = (grid: unknown) => ({ ...NUMBERS, boards: { ...NUMBERS.boards, grid } });

  it.each([
    ['a missing date', { ...NUMBERS, date: undefined }, 'date'],
    ['a date with a time', { ...NUMBERS, date: '2026-01-02T03:04' }, 'date'],
    ['a missing core version', { ...NUMBERS, coreVersion: undefined }, 'coreVersion'],
    ['a missing board', withGrid(undefined), 'boards.grid'],
    ['7 scenarios', withGrid(SCENARIOS.slice(1)), 'boards.grid'],
    [
      'a repeated scenario',
      withGrid([...SCENARIOS.slice(1), SCENARIOS[1]]),
      'boards.grid fit/idle',
    ],
    [
      'a non-finite number',
      withGrid([{ ...SCENARIOS[0], p95Ms: Infinity }, ...SCENARIOS.slice(1)]),
      'boards.grid fit/idle',
    ],
  ])('rejects %s', (_, json, missing) => {
    expect(() => parsePerformance(json)).toThrow(`performance.json: ${missing}`);
  });
});

describe('performanceMarkdown', () => {
  const lines = performanceMarkdown(parsePerformance(NUMBERS)).split('\n');

  it('opens with the date, core version, browser, runner and renderer', () => {
    for (const part of ['2026-01-02', '1.2.3', 'chromium 150.0', 'Linux', 'SwiftShader']) {
      expect(lines[0]).toContain(part);
    }
  });

  it('has one headed table of 8 scenarios per board', () => {
    expect(lines.filter((line) => line.startsWith('### '))).toEqual([
      '### Plain board',
      '### Board with a hex grid',
      '### Strokes above a note',
    ]);
    expect(lines.filter((line) => line.endsWith('| 1.5 | 20.0 |'))).toHaveLength(24);
    expect(lines).toContain('| Whole board in view, idle | 1.5 | 20.0 |');
    expect(lines).toContain('| Zoom 100%, drag one stroke | 1.5 | 20.0 |');
  });
});
