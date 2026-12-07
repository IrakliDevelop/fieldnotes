import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function planTags(packages, existing) {
  return packages
    .filter((pkg) => !pkg.private)
    .map((pkg) => `${pkg.name}@${pkg.version}`)
    .filter((tag) => !existing.has(tag));
}

// Importing this file (agent:check runs every test) must never create tags.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const packages = readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) =>
      JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8')),
    );
  const tags = planTags(packages, new Set(git('tag', '--list').split('\n').filter(Boolean)));
  const dryRun = process.argv.includes('--dry-run');

  if (tags.length === 0) {
    console.log('Every package version already has a tag.');
  } else if (dryRun) {
    console.log(`Would tag HEAD with:\n${tags.join('\n')}`);
  } else {
    for (const tag of tags) git('tag', '-a', tag, '-m', tag);
    console.log(`Tagged HEAD. Push the tags with:\ngit push origin ${tags.join(' ')}`);
  }
  if (dryRun) {
    console.log(
      'Checked local tags only. If the remote has tags this clone lacks, run `git fetch --tags` and run this again.',
    );
  }
}
