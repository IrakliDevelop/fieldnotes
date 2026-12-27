# @fieldnotes/mermaid

Turns Mermaid flowchart and sequence diagram text into editable shapes, frames, notes and arrows
on a [Field Notes](https://github.com/IrakliDevelop/fieldnotes) board.

Requires `@fieldnotes/core >=0.118.0 <1.0.0`. No runtime dependencies.

## Importing a diagram

```ts
import { MermaidError, importMermaid } from '@fieldnotes/mermaid';

try {
  const { ids, ignored, approximated } = await importMermaid(viewport, text);
} catch (error) {
  if (error instanceof MermaidError) console.log(error.line, error.column, error.message);
}
```

`importMermaid` parses and lays out the whole text before it touches the board, then inserts it
with `viewport.createElements` as one undo step. `at` centres the diagram on a world point; without
it the diagram is centred on the current view. The camera does not move. It also takes `select`
from `InsertElementsOptions`, and `fontSize`, the label size in px: 16 by default, from 4 to 200.
Any other value throws a `RangeError`. `ids` is empty when a gesture or transaction is open on the
board.

`parseMermaid(text, options)` returns the same result without a board:
`{ kind, skeletons, ignored, approximated }`. Pass `skeletons` to `buildElements` or
`viewport.createElements`.

## What is drawn: flowcharts

- Nodes become rectangles, diamonds or circles (ellipses with equal width and height) sized to
  their label. Labels longer than 244px wrap.
- Links become elbow arrows bound to their nodes: dashed for `-.->`, 4px wide for `==>`.
- A subgraph becomes a frame holding its nodes. A subgraph around another subgraph becomes a title
  text above its contents.
- Labels stay plain text. A `click` link to an http, https or mailto address becomes the link of
  its node's element.

## Flowchart syntax left out or drawn differently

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

## What is drawn: sequence diagrams

- Participants and actors become labelled rectangles in one row, in the order they are declared or
  first used, each with a vertical line below it to the last row. `as` gives a participant its
  label.
- Each message is a straight arrow between two lifelines, one row each, with its text on the line:
  dashed for the `--` forms. A message to itself is a curved arrow beside its lifeline, with its
  text next to it.
- `Note left of`, `right of` and `over` (one participant or two) become notes sized to their text.
- `loop`, `alt`/`else`, `opt`, `par`/`and`, `critical`/`option` and `break` become a rectangle
  around their rows with a title such as "loop: every minute"; `else`, `and` and `option` add a line
  and a title inside it. Blocks nest up to 8 deep.
- The whole diagram is one group, so it moves as one; it does not re-flow when edited.

`ignored` lists, each with its line: `activate`, `deactivate` and the `+`/`-` activation marks,
`autonumber`, `rect` (its rows are kept), `box` (its participants are kept), `title`, `accTitle`,
`accDescr`, `%%` comments, directives and front matter.

`approximated` lists what is drawn differently: actors (as rectangles), messages without an
arrowhead (`->`, `-->`), with a cross (`-x`, `--x`) or an open arrowhead (`-)`, `--)`), which are
drawn as arrows, two-headed messages (`<<->>`, `<<-->>`) drawn with one head, and messages from a
participant to itself.

`create`, `destroy`, `links`, `link`, `properties`, `details`, an unknown statement, a block
without its `end` or an extra `end`, and `else`, `and` or `option` outside their block throw
`MermaidError`.

## Limits

50,000 characters, 2,000 per line, 500 nodes and subgraphs together, 500 links, 500 characters per
label, 128 per id, subgraphs 8 deep, and 20,000 bend points in all for links that skip over rows of
nodes. A sequence diagram may have 500 participants, 500 rows of messages, notes, blocks and their
`else`, `and` or `option` together, and blocks 8 deep. Text past a limit throws `MermaidError`, as
does a diagram with no nodes or participants.
