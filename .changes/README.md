# Change notes

One file per pull request that changes a published package, named after the branch without its type:
`fix/layer-undo` writes `.changes/layer-undo.md`. The release pull request turns the notes into
`CHANGELOG.md` entries and docs, then deletes them. The rules are in
[docs/agents/workflow.md](../docs/agents/workflow.md#public-api-and-releases).

Copy this and leave out the parts that do not apply:

```markdown
# <what changed, in a few words>

Packages: core minor, sync patch
Roadmap: N27, N28

## Breaking

- <what breaks> — <what to write instead>

## Added

## Changed

## Fixed

- <what went wrong for the user, and what happens now>

## Upgrade order

- <only when one package must be upgraded before another>

## Docs

- `website/content/docs/multiplayer.md`: <the text to add or change>
- `website/content/roadmap.md`, Built: <the line to add>
```
