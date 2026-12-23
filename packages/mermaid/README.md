# @fieldnotes/mermaid

Turns Mermaid flowchart text into editable shapes, frames and arrows on a
[Field Notes](https://github.com/IrakliDevelop/fieldnotes) board. Sequence diagrams are not
supported yet: they throw `MermaidError`.

Requires `@fieldnotes/core >=0.116.2 <1.0.0`. No runtime dependencies.

## Importing a flowchart

```ts
import { MermaidError, importMermaid } from '@fieldnotes/mermaid';

try {
  const { ids, ignored, approximated } = await importMermaid(viewport, text);
} catch (error) {
  if (error instanceof MermaidError) console.log(error.line, error.column, error.message);
}
```

`importMermaid` parses and lays out the whole text before it touches the board, then inserts it
with `viewport.createElements` as one undo step. Without `at` it centres the diagram on the current
view; it does not move the camera. It also takes `select` from `InsertElementsOptions`, and
`fontSize` for labels: 16 by default, from 4 to 200, else it throws a `RangeError`. `ids` is
empty when a gesture or transaction is open on the board.

`parseMermaid(text, options)` returns the same result without a board:
`{ kind, skeletons, ignored, approximated }`. Pass `skeletons` to `buildElements` or
`viewport.createElements`.

## What is drawn

- Nodes become rectangles, diamonds or circles (ellipses with equal sides) sized to their label.
  Labels longer than 244 px wrap.
- Links become elbow arrows bound to their nodes: dashed for `-.->`, 4 px wide for `==>`.
- A subgraph becomes a frame holding its nodes. A subgraph around another subgraph becomes a title
  text above its contents.
- Labels stay plain text; `click` links are kept only for http, https and mailto.

## What is listed instead of drawn as written

`ignored` lists what was left out, each with its line:

- styling: `style`, `classDef`, `class`, `:::` and `linkStyle`
- `%%` comments, `%%{...}%%` directives and front matter
- `title`, `accTitle` and `accDescr`
- `direction` inside a subgraph
- invisible links (`~~~`); their nodes are kept
- `click` callbacks, tooltips and targets, links that are not http, https or mailto, and clicks on
  a node the diagram does not have
- the `flowchart-elk` renderer name

`approximated` lists what is drawn differently, each with its line:

- shapes core has no shape for (stadium, cylinder, hexagon and others) become rectangles; a double
  circle becomes an ellipse
- headless, two-headed, circle and cross links become one-headed arrows
- a second link between the same two nodes becomes a curved arrow
- a link from a node to itself starts at a free point beside the node
- a link to a subgraph ends at a free point on its border, so it does not follow the frame

## Limits

50,000 characters, 2,000 per line, 500 nodes, 1,000 links, 500 characters per label, 128 per id,
subgraphs 8 deep, and 20,000 bend points for links that span several ranks. Text past a limit
throws `MermaidError`, as does a diagram with no nodes.
