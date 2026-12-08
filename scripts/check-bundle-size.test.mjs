import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-bundle-size.mjs', import.meta.url));
const dirs = [];
after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

async function run(limits, ...args) {
  const dir = await mkdtemp(join(tmpdir(), 'bundle-check-'));
  dirs.push(dir);
  await writeFile(join(dir, 'used-mod.ts'), "export const used = 'x'.repeat(4000);\n");
  await writeFile(join(dir, 'unused-mod.ts'), 'export const unused = 1;\n');
  await writeFile(
    join(dir, 'barrel.ts'),
    "export * from './used-mod';\nexport * from './unused-mod';\n",
  );
  await writeFile(join(dir, 'app.ts'), "import { used } from './barrel';\nconsole.log(used);\n");
  await writeFile(
    join(dir, 'core-app.ts'),
    "import { Viewport } from '@fieldnotes/core';\nnew Viewport(document.body);\n",
  );
  const limitsPath = join(dir, 'limits.json');
  await writeFile(limitsPath, JSON.stringify(limits));
  return spawnSync(process.execPath, [script, '--limits', limitsPath, '--fixtures', dir, ...args], {
    encoding: 'utf8',
  });
}

test('fails and names the fixture when its gzip size exceeds the limit', async () => {
  const result = await run({ app: { gzip: 10, forbidden: [] } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /app/);
  assert.match(result.stderr, /Limits are measured on CI/);
  assert.ok(result.stderr.includes(process.version), result.stderr);
});

test('fails and names the module when a contributing input matches a forbidden entry', async () => {
  const result = await run({ app: { gzip: 100000, forbidden: ['/used-mod'] } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /app.*used-mod\.ts/);
  assert.doesNotMatch(result.stderr, /Limits are measured on CI/);
});

test('passes when within limits and forbidden modules contribute no output bytes', async () => {
  const result = await run({ app: { gzip: 100000, forbidden: ['unused-mod', 'barrel'] } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /app/);
  assert.ok(result.stdout.endsWith(`(Node ${process.version})\n`), result.stdout);
});

test('prints only JSON with --json', async () => {
  const result = await run({ app: { gzip: 100000, forbidden: [] } }, '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(Object.keys(JSON.parse(result.stdout)), ['app']);
});

test('leaves a package listed in external out of the bundle instead of aliasing it', async () => {
  const limit = { gzip: 2000, forbidden: [] };
  const external = await run({ 'core-app': { ...limit, external: ['@fieldnotes/core'] } });
  assert.equal(external.status, 0, external.stderr);
  const bundled = await run({ 'core-app': limit });
  assert.equal(bundled.status, 1);
  assert.match(bundled.stderr, /core-app is \d+ bytes gzipped, limit 2000/);
});
