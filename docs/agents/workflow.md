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

Every shippable PR receives a version bump; instruction-only changes are exempt. Patch releases cover
fixes/refactors; minor releases add public API. For core, synchronize `packages/core/package.json`,
`VERSION` in `packages/core/src/index.ts`, and its assertion in `packages/core/src/index.test.ts`.
Update `CHANGELOG.md` for releases. Raise peer dependency floors when wrappers require a newer API.
Do not hand-edit `dist`; builds produce it. Whoever closes a roadmap item updates
`website/content/roadmap.md` in the same PR, appending the new Built line at the end: the page
numbers Built in shipping order. After a manual npm publish, re-run the Pages workflow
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
