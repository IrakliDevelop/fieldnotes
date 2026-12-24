# Import Mermaid diagrams, and elbow arrows that end on their shapes

Packages: mermaid minor (new package), core minor
Roadmap: 3.13

## Added

New package `@fieldnotes/mermaid`:

- `importMermaid(viewport, text, options)` turns a Mermaid flowchart or sequence diagram into editable shapes, frames, notes and arrows, as one undo step. `parseMermaid(text, options)` returns the skeletons without a board.
- A diagram with syntax the importer does not know, or past its limits, throws `MermaidError` with the line and column, and nothing is inserted. What is left out, such as styling, and what is drawn differently, such as a stadium drawn as a rectangle, is returned in `ignored` and `approximated`.

Core:

- `ArrowSkeleton` takes `fixedSegments`, used with `routing: 'elbow'`.

## Changed

Core, in how saved boards are drawn:

- An elbow arrow bound to a diamond ends on the diamond's outline. It ended on the box around it. Labels sit half way along the arrow, so labels on such arrows move a little, on the board and in exports.
- A fixed segment that lies wholly inside a shape the arrow is bound to is no longer drawn and has no handle until the shape moves. It stays in the saved data.
- In a room, a client with an older core draws these arrows the old way. The shared data is the same for both.

## Fixed

Core:

- An elbow arrow that turned inside a shape it is bound to was drawn with its end, and its arrowhead, inside that shape. It now ends on the shape's edge.
- Dragging a segment of an elbow arrow could make the arrow jump when an earlier fixed segment was hidden inside its shape.
- Deleting a diamond leaves the freed end of its elbow arrows on the diamond's outline, where it was drawn.

## Known limits

- In flowcharts, outer links of a large fan cross the inner ones. A diagram of 40 or more nodes with a label on most links can have labels off their lines.
- 500 links take about 5 seconds to appear, nearly all of it in core's drawing of elbow arrows.
- Elbow arrows still end on the box around an ellipse or a rotated rectangle.

## Upgrade order

- `@fieldnotes/mermaid` needs `fixedSegments`, which core 0.117.0 does not have. Its core peer floor is `>=0.118.0`, the next core minor. If the release gives core another version, change the floor in `packages/mermaid/package.json` and its README.
- The release pull request sets the package's first version, 0.1.0. Publish core first, then `@fieldnotes/mermaid` with `--access public`.

## Docs

- `README.md`, `docs/agents/architecture.md` and `docs/wiki/packages/README.md` already list the package. Add it to the website's package list once it is on npm.
- `website/content/docs/`, where `createElements` is described: `ArrowSkeleton.fixedSegments` lists up to 16 `{ axis, value }` entries, which hold segments of an elbow arrow at an x or y.
- `website/content/roadmap.md`, Built: Import Mermaid flowcharts and sequence diagrams as editable shapes and arrows. Remove "Importing Mermaid diagrams." from Next, which `website/src/lib/roadmap.test.ts` and `website/e2e/pages.e2e.ts` also hold.
