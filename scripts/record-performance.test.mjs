import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./record-performance.mjs', import.meta.url));
const dirs = [];
after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

const scenarios = ['fit', 'zoom1'].flatMap((view) =>
  ['idle', 'pan', 'update', 'drag'].map((action) => ({
    key: `${view}/${action}`,
    view,
    action,
    p50Ms: 1.4600000381,
    p95Ms: 2.4399999619,
    maxMs: 9,
  })),
);
const evidence = {
  elementCount: 10011,
  browser: { name: 'chromium', version: '143.0.0.0' },
  runner: { os: 'Linux', name: 'GitHub Actions 7' },
  renderer: 'SwiftShader',
  timestamp: '2026-12-02T23:59:00.000Z',
  scenarios,
};
const boards = {
  'gate-grid/performance-gate-grid.json': evidence,
  'gate-plain/performance-gate-plain.json': { ...evidence, timestamp: '2026-12-03T00:01:00.000Z' },
  'gate-hybrid/performance-gate-hybrid.json': evidence,
};

async function run(files, ...args) {
  const dir = await mkdtemp(join(tmpdir(), 'record-performance-'));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true });
    await writeFile(join(dir, path), JSON.stringify(content));
  }
  const out = join(dir, 'out.json');
  const result = spawnSync(
    process.execPath,
    [script, dir, '--out', out, '--core-version', '1.2.3', ...args],
    { encoding: 'utf8' },
  );
  return { ...result, output: result.status === 0 ? await readFile(out, 'utf8') : undefined };
}

test('writes rounded numbers for every board with the latest evidence date', async () => {
  const { status, stderr, output } = await run(boards);
  assert.equal(status, 0, stderr);
  const rows = [
    { view: 'fit', action: 'idle', p50Ms: 1.5, p95Ms: 2.4 },
    { view: 'fit', action: 'pan', p50Ms: 1.5, p95Ms: 2.4 },
    { view: 'fit', action: 'update', p50Ms: 1.5, p95Ms: 2.4 },
    { view: 'fit', action: 'drag', p50Ms: 1.5, p95Ms: 2.4 },
    { view: 'zoom1', action: 'idle', p50Ms: 1.5, p95Ms: 2.4 },
    { view: 'zoom1', action: 'pan', p50Ms: 1.5, p95Ms: 2.4 },
    { view: 'zoom1', action: 'update', p50Ms: 1.5, p95Ms: 2.4 },
    { view: 'zoom1', action: 'drag', p50Ms: 1.5, p95Ms: 2.4 },
  ];
  const expected = {
    date: '2026-12-03',
    coreVersion: '1.2.3',
    browser: 'chromium 143.0.0.0',
    runner: 'Linux',
    renderer: 'SwiftShader',
    elementCount: 10011,
    boards: { grid: rows, plain: rows, hybrid: rows },
  };
  assert.equal(output, `${JSON.stringify(expected, null, 2)}\n`);
});

test('uses the highest retry of a board', async () => {
  const attempt = (p50Ms) => ({ ...evidence, scenarios: scenarios.map((s) => ({ ...s, p50Ms })) });
  const { status, stderr, output } = await run({
    ...boards,
    'gate-grid-retry2/performance-gate-grid.json': attempt(2),
    'gate-grid-retry10/performance-gate-grid.json': attempt(10),
  });
  assert.equal(status, 0, stderr);
  assert.equal(JSON.parse(output).boards.grid[0].p50Ms, 10);
});

const plain = 'gate-plain/performance-gate-plain.json';
for (const [name, files, message] of [
  ['a missing board', { 'a/performance-gate-grid.json': evidence }, /plain.*missing/],
  [
    'a board with 7 scenarios',
    { ...boards, [plain]: { ...evidence, scenarios: scenarios.slice(1) } },
    /plain.*7 scenarios/,
  ],
  [
    'a renderer mismatch',
    { ...boards, [plain]: { ...evidence, renderer: 'NVIDIA' } },
    /disagree.*renderer/,
  ],
  [
    'a browser version mismatch',
    { ...boards, [plain]: { ...evidence, browser: { name: 'chromium', version: '144.0.0.0' } } },
    /disagree.*browser/,
  ],
]) {
  test(`fails on ${name}`, async () => {
    const { status, stderr } = await run(files);
    assert.equal(status, 1);
    assert.match(stderr, message);
  });
}

test('rejects local evidence unless --allow-local is passed', async () => {
  const files = { ...boards, [plain]: { ...evidence, runner: { os: 'linux', name: 'local' } } };
  const rejected = await run(files);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /plain.*local/);
  const accepted = await run(files, '--allow-local');
  assert.equal(accepted.status, 0, accepted.stderr);
});
