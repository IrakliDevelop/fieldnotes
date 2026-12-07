import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-agent-docs.mjs', import.meta.url));
const repo = fileURLToPath(new URL('..', import.meta.url));
const dirs = [];
after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

async function run(remove) {
  const dir = await mkdtemp(join(tmpdir(), 'agent-docs-check-'));
  dirs.push(dir);
  const paths = [
    'AGENTS.md',
    'docs/agents',
    'docs/wiki/README.md',
    '.agents/skills',
    '.claude/skills',
    '.claude/agents/fn-decision-advisor.md',
    '.codex/agents/fn-decision-advisor.toml',
    '.codex/config.toml',
    'packages/core/src/index.ts',
  ];
  for (const entry of await readdir(join(repo, 'packages'), { withFileTypes: true })) {
    if (entry.isDirectory()) paths.push(`packages/${entry.name}/package.json`);
  }
  for (const path of paths) {
    // verbatimSymlinks keeps the relative .claude/skills targets the script checks.
    await cp(join(repo, path), join(dir, path), { recursive: true, verbatimSymlinks: true });
  }
  if (remove) await rm(join(dir, remove), { recursive: true });
  const result = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  return { status: result.status, output: result.stdout + result.stderr };
}

test('passes on an unmodified copy of the agent docs', async () => {
  const result = await run();
  assert.equal(result.status, 0, result.output);
});

test('fails and names docs/agents/delegation.md when it is missing', async () => {
  const result = await run('docs/agents/delegation.md');
  assert.equal(result.status, 1);
  assert.ok(result.output.includes('docs/agents/delegation.md'), result.output);
});

test('fails and names fieldnotes-copy when the copy skill is missing', async () => {
  const result = await run('.agents/skills/fieldnotes-copy');
  assert.equal(result.status, 1);
  assert.ok(result.output.includes('Missing required skill: fieldnotes-copy'), result.output);
});
