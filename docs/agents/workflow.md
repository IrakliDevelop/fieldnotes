# Workflow and verification

## Work loop

1. Establish scope: inspect status, branch, nearby source, tests, exports, and callers.
2. For substantive product changes, honor design/spec/plan approval gates requested by the user.
3. Write or identify a test that distinguishes old from desired behavior.
4. Make the smallest coherent change; avoid unrelated cleanup. The thinking tier writes the
   task brief; a coding-tier agent makes the change (see [delegation.md](delegation.md)).
5. Run the narrow test, then the affected package build. DTS builds catch errors Vitest misses.
6. Review the diff, public surface, generated artifacts, docs, and version implications.
7. Run the appropriate verification tier and provide an evidence-based handoff. On multi-task
   branches the deslop task runs first (see [delegation.md](delegation.md)).

Pure refactors move behavior mechanically. Do not combine a refactor and behavior fix. Existing tests
must remain unchanged; compare public declarations and relevant visual output when applicable.

## Branches

Name branches `<type>/<short-description>` in lowercase kebab case, for example
`feat/website-favicon` or `fix/sync-server-publisher-wake`. The type is a commit type: `feat`,
`fix`, `chore`, `docs`, `refactor`, `test`, or `perf`. Leave out tool or agent names such as
`claude/` and generated suffixes. If a harness creates the worktree branch with such a name, run
`git branch -m <type>/<short-description>` before the first push: renaming a pushed branch closes
its open PR.

## Verification matrix

| Change class           | Required minimum                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Docs/agent tooling     | `pnpm agent:check`, `pnpm agent:format:check`                                                                                               |
| One package internals  | focused test, package test/build, lint, format check                                                                                        |
| Core public API/model  | core tests/build, export assertions, affected wrapper/sync builds                                                                           |
| Rendering/input/export | core tests/build, relevant Playwright test, `fieldnotes-browser-check` smoke; manual device smoke if automation cannot cover it (pen input) |
| Sync protocol/client   | sync tests/build plus server tests/build                                                                                                    |
| Server/auth/filtering  | server tests/build plus shared sync tests and adversarial authorization cases                                                               |
| Redis adapter          | redis tests/build; state if Redis integration was unavailable                                                                               |
| React binding          | react tests/build plus core build and React example build                                                                                   |
| Cross-cutting/release  | `pnpm verify`, then relevant e2e/integration environments                                                                                   |

```bash
pnpm agent:check
pnpm --filter @fieldnotes/core test -- src/canvas/camera.test.ts
pnpm --filter @fieldnotes/core test
pnpm --filter @fieldnotes/core build
pnpm --filter @fieldnotes/core e2e
pnpm verify
```

Never claim a check passed unless it ran in the current worktree. Never regenerate a baseline without
explaining the intended visual change.

## Public API and releases

Work merges to `master` in feature PRs and ships together in one release PR, about every two to three
weeks or when the owner asks.

**Feature PR.** Do not change package versions, peer ranges, `VERSION`, `CHANGELOG.md`,
`website/content/roadmap.md`, or the tests that pin them. A PR that changes a published package adds
one change note instead, `.changes/<branch-without-type>.md` (format in `.changes/README.md`). READMEs
and docs pages describe the version on npm, so their new text goes in the note's Docs section too.
PRs that change no published package need no note.

**Breaking API changes** are allowed. List each one in the note under Breaking with what to write
instead, and update every caller in this repository in the same PR. Two contracts stay: a saved board
from any released version still opens, and a change that needs the client and the relay upgraded in a
certain order says so in the note.

**Release PR** (`chore/release-<date>`), one at a time, with no feature PR merged while it is open:

1. Bump each package named in the notes once, by the highest level any note asks for. Fixes and
   refactors are a patch; new API or a breaking change is a minor while the package is below 1.0.
   For core, synchronize `packages/core/package.json`, `VERSION` in `packages/core/src/index.ts`, and
   its assertion in `packages/core/src/index.test.ts`. Raise peer dependency floors when a package
   needs a newer one.
2. Write the `CHANGELOG.md` entries, breaking changes first, and apply the Docs sections. Built lines
   go at the end of the list in `website/content/roadmap.md`: the page numbers them in shipping order.
3. Delete the notes and keep `.changes/README.md`.
4. Run `pnpm verify:ci`, the e2e suites, and a copy review.

**Urgent fix.** A bug that loses work, stops a relay, or exposes hidden data can ship alone: branch
from the last published commit, bump only the affected packages, and merge the fix to `master` too.

Do not hand-edit `dist`; builds produce it. After a manual npm publish, re-run the Pages workflow
(`workflow_dispatch`) so the site shows the new versions. Once every bumped package is on npm,
the owner runs `git fetch --tags`, then `pnpm release:tag` on the published commit and pushes the
tags it prints; the script tags whatever the manifests say and does not ask npm. `pnpm bundle:check`
limits in `scripts/bundle-limits.json` are the gzip sizes on CI's Node plus 1,024 bytes; they are
lowered after a bundle shrinks and raised only with the owner's say. After a release that changes
rendering, download the `performance-gate-results` artifact of the next nightly run that passes and
run `pnpm perf:record <dir>`, then commit `website/content/performance.json`.

## Handoff format

State the outcome, key files and decisions, checks actually run, anything unverified, and risks or one
useful next step. Mention unrelated worktree changes only when they affect safety.
