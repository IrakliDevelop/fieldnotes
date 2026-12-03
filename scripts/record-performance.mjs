import { readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: join(root, 'website/content/performance.json') },
    'core-version': { type: 'string' },
    'allow-local': { type: 'boolean', default: false },
  },
});

function fail(message) {
  console.error(`Performance record: ${message}`);
  process.exit(1);
}

const [dir] = positionals;
if (!dir) fail('pass the directory that holds the gate evidence.');

const retry = (path) => Number(/-retry(\d+)/.exec(path)?.[1] ?? 0);
const round = (ms) => Math.round(ms * 10) / 10;

const paths = await readdir(dir, { recursive: true });
const evidence = {};
for (const board of ['grid', 'plain', 'hybrid']) {
  const [path] = paths
    .filter((file) => basename(file) === `performance-gate-${board}.json`)
    .sort((a, b) => retry(b) - retry(a));
  if (!path) fail(`${board} board is missing from ${dir}.`);
  const result = JSON.parse(await readFile(join(dir, path), 'utf8'));
  if (result.scenarios.length !== 8) {
    fail(`${board} board has ${result.scenarios.length} scenarios, expected 8.`);
  }
  if (result.runner.name === 'local' && !values['allow-local']) {
    fail(`${board} board was measured on a local machine; pass --allow-local to accept it.`);
  }
  evidence[board] = result;
}

const results = Object.values(evidence);
const { browser, renderer, runner, elementCount } = evidence.grid;
if (results.some((result) => result.browser.version !== browser.version)) {
  fail('boards disagree on the browser version.');
}
if (results.some((result) => result.renderer !== renderer)) {
  fail('boards disagree on the renderer.');
}

const { version } = JSON.parse(await readFile(join(root, 'packages/core/package.json'), 'utf8'));
const record = {
  date: results
    .map(({ timestamp }) => timestamp)
    .sort()
    .at(-1)
    .slice(0, 10),
  coreVersion: values['core-version'] ?? version,
  browser: `${browser.name} ${browser.version}`,
  runner: runner.os,
  renderer,
  elementCount,
  boards: Object.fromEntries(
    Object.entries(evidence).map(([board, { scenarios }]) => [
      board,
      scenarios.map(({ view, action, p50Ms, p95Ms }) => ({
        view,
        action,
        p50Ms: round(p50Ms),
        p95Ms: round(p95Ms),
      })),
    ]),
  ),
};
await writeFile(values.out, `${JSON.stringify(record, null, 2)}\n`);
