import { describe, expect, it } from 'vitest';
import { MermaidError } from './errors';
import { parseFlowchart } from './flowchart-parser';

const parse = (body: string) => parseFlowchart(`flowchart TD\n${body}`);

function rejection(text: string) {
  try {
    parseFlowchart(text);
  } catch (error) {
    if (!(error instanceof MermaidError)) throw error;
    return { message: error.message, line: error.line, column: error.column, found: error.found };
  }
  throw new Error(`accepted: ${text}`);
}

const NO_HEAD = { what: 'link without an arrowhead', drawnAs: 'one-headed arrow' };
const TWO_HEADS = { what: 'two-headed link', drawnAs: 'one-headed arrow' };
const CIRCLE = { what: 'link with a circle end', drawnAs: 'one-headed arrow' };
const CROSS = { what: 'link with a cross end', drawnAs: 'one-headed arrow' };
const node = (id: string) => ({ kind: 'node', id });
const group = (id: string) => ({ kind: 'group', id });

describe('parseFlowchart headers', () => {
  it.each([
    ['graph TD\nA', 'TB'],
    ['graph TB\nA', 'TB'],
    ['flowchart BT\nA', 'BT'],
    ['flowchart LR\nA', 'LR'],
    ['graph RL\nA', 'RL'],
    ['flowchart\nA', 'TB'],
    ['graph TD;\nA', 'TB'],
    ['\n\n  flowchart LR\r\nA\r\n', 'LR'],
  ])('reads the direction of %j', (text, direction) => {
    const chart = parseFlowchart(text);
    expect(chart.direction).toBe(direction);
    expect(chart.nodes).toEqual([{ id: 'A', label: 'A', shape: 'rect' }]);
  });

  it('reads statements after "graph TD;" on the header line', () => {
    const chart = parseFlowchart('graph TD; A-->B');
    expect(chart.edges.map((e) => [e.from.id, e.to.id, e.line])).toEqual([['A', 'B', 1]]);
  });

  it.each([
    ['---\ntitle: x\n---\nflowchart LR\nA', [{ line: 1, what: 'front matter' }]],
    [
      '%% hi\n%%{init: {"theme":"dark"}}%%\ngraph LR\nA',
      [
        { line: 1, what: 'comment' },
        { line: 2, what: 'directive' },
      ],
    ],
    ['%%{init: {\n"theme": "dark"}}%%\ngraph LR\nA', [{ line: 1, what: 'directive' }]],
  ])('lists what comes before the header of %j as ignored', (text, ignored) => {
    const chart = parseFlowchart(text);
    expect(chart.direction).toBe('LR');
    expect(chart.ignored).toEqual(ignored);
  });
});

describe('parseFlowchart nodes', () => {
  it.each([
    ['A', 'rect', 'A'],
    ['A[Text]', 'rect', 'Text'],
    ['A(Text)', 'round', 'Text'],
    ['A([Text])', 'stadium', 'Text'],
    ['A[[Text]]', 'subroutine', 'Text'],
    ['A[(Text)]', 'cylinder', 'Text'],
    ['A((Text))', 'circle', 'Text'],
    ['A(((Text)))', 'double-circle', 'Text'],
    ['A{Text}', 'diamond', 'Text'],
    ['A{{Text}}', 'hexagon', 'Text'],
    ['A[/Text/]', 'lean-right', 'Text'],
    ['A[\\Text\\]', 'lean-left', 'Text'],
    ['A[/Text\\]', 'trapezoid', 'Text'],
    ['A[\\Text/]', 'trapezoid-alt', 'Text'],
    ['A>Text]', 'flag', 'Text'],
    ['A[ padded ]', 'rect', 'padded'],
    ['A["a [b] (c)"]', 'rect', 'a [b] (c)'],
    ['A( "{x}" )', 'round', '{x}'],
    ['A["a;b"]', 'rect', 'a;b'],
    ['A[a;b]', 'rect', 'a;b'],
    ['A[Tom & Jerry]', 'rect', 'Tom & Jerry'],
    ['A["100%% done"]', 'rect', '100%% done'],
  ])('reads %j', (text, shape, label) => {
    expect(parse(text).nodes).toEqual([{ id: 'A', label, shape }]);
  });

  it.each([
    ['A[a<br>b]', 'a\nb'],
    ['A[a<br/>b]', 'a\nb'],
    ['A[a<BR />b]', 'a\nb'],
    ['A[a\\nb]', 'a\nb'],
    ['A["#quot;q#quot; #amp; #lt;b#gt;"]', '"q" & <b>'],
    ['A[#35;1 #9829;]', '#1 ♥'],
    ['A[#unknown; #0; #;]', '#unknown; #0; #;'],
    ['A[#lt;b#gt;x]', '<b>x'],
    ['A[&lt;b&gt;]', '&lt;b&gt;'],
    ['A[a < b]', 'a < b'],
    ['A[<bogus>x</bogus>]', '<bogus>x</bogus>'],
    ['A[<img src=x onerror=alert(1)>]', '<img src=x onerror=alert(1)>'],
  ])('decodes the label of %j as plain text', (text, label) => {
    expect(parse(text).nodes[0]?.label).toBe(label);
  });

  it('keeps a markdown label without its backticks and lists it', () => {
    const chart = parse('A["`**bold** text`"]');
    expect(chart.nodes[0]?.label).toBe('**bold** text');
    expect(chart.approximated).toEqual([
      { line: 2, what: 'markdown label', drawnAs: 'plain text' },
    ]);
  });

  it.each([
    ['A --> B\nA[Start]', 'Start', 'rect'],
    ['A[One]\nA(Two)', 'Two', 'round'],
    ['A[One]\nA', 'One', 'rect'],
    ['A[One]\nA --> B', 'One', 'rect'],
  ])('lets the latest labelled definition win in %j', (text, label, shape) => {
    expect(parse(text).nodes[0]).toEqual({ id: 'A', label, shape });
  });

  it.each([
    ['A(x)', 2, 'round', 'rectangle'],
    ['A([x])', 2, 'stadium', 'rectangle'],
    ['A[[x]]', 2, 'subroutine', 'rectangle'],
    ['A[(x)]', 2, 'cylinder', 'rectangle'],
    ['A{{x}}', 2, 'hexagon', 'rectangle'],
    ['A[/x/]', 2, 'lean-right', 'rectangle'],
    ['A[\\x\\]', 2, 'lean-left', 'rectangle'],
    ['A[/x\\]', 2, 'trapezoid', 'rectangle'],
    ['A[\\x/]', 2, 'trapezoid-alt', 'rectangle'],
    ['A>x]', 2, 'flag', 'rectangle'],
    ['A(((x)))', 2, 'double-circle', 'ellipse'],
    ['A[x]\nB --> C\nA(y)', 4, 'round', 'rectangle'],
    ['A(x)\nA --> B\nA', 2, 'round', 'rectangle'],
  ])('lists the shape of %j once, at the winning definition', (text, line, shape, drawnAs) => {
    expect(parse(text).approximated).toEqual([{ line, what: `${shape} node "A"`, drawnAs }]);
  });

  it.each(['A', 'A[x]', 'A((x))', 'A{x}', 'A(x)\nA[y]', 'A(x)\nA((y))'])(
    'lists nothing for %j, whose last shape core draws',
    (text) => {
      expect(parse(text).approximated).toEqual([]);
    },
  );

  it.each([
    ['__proto__ --> constructor', ['__proto__', 'constructor']],
    ['ñandú --> данные --> 数据', ['ñandú', 'данные', '数据']],
    ['a-b.c --> d_e', ['a-b.c', 'd_e']],
    ['End --> endpoint', ['End', 'endpoint']],
    ['A-x-->B', ['A-x', 'B']],
    ['hasOwnProperty & toString', ['hasOwnProperty', 'toString']],
  ])('reads the ids of %j', (text, ids) => {
    expect(parse(text).nodes.map((n) => n.id)).toEqual(ids);
  });

  it('keeps __proto__ and constructor labels as plain data', () => {
    const chart = parse('__proto__[x] --> constructor[y]');
    expect(chart.nodes).toEqual([
      { id: '__proto__', label: 'x', shape: 'rect' },
      { id: 'constructor', label: 'y', shape: 'rect' },
    ]);
  });
});

describe('parseFlowchart links', () => {
  it.each([
    ['A-->B', 'solid', 'normal', undefined, []],
    ['A --- B', 'solid', 'normal', undefined, [NO_HEAD]],
    ['A-.->B', 'dashed', 'normal', undefined, []],
    ['A-.-B', 'dashed', 'normal', undefined, [NO_HEAD]],
    ['A==>B', 'solid', 'thick', undefined, []],
    ['A===B', 'solid', 'thick', undefined, [NO_HEAD]],
    ['A<-->B', 'solid', 'normal', undefined, [TWO_HEADS]],
    ['A--oB', 'solid', 'normal', undefined, [CIRCLE]],
    ['A--xB', 'solid', 'normal', undefined, [CROSS]],
    ['A o--o B', 'solid', 'normal', undefined, [CIRCLE]],
    ['A x--x B', 'solid', 'normal', undefined, [CROSS]],
    ['A<==>B', 'solid', 'thick', undefined, [TWO_HEADS]],
    ['A---->B', 'solid', 'normal', undefined, []],
    ['A-...->B', 'dashed', 'normal', undefined, []],
    ['A=====>B', 'solid', 'thick', undefined, []],
    ['A-->|text|B', 'solid', 'normal', 'text', []],
    ['A --> |text| B', 'solid', 'normal', 'text', []],
    ['A---|text|B', 'solid', 'normal', 'text', [NO_HEAD]],
    ['A-->|"quoted | text"|B', 'solid', 'normal', 'quoted | text', []],
    ['A-->|a<br>b|B', 'solid', 'normal', 'a\nb', []],
    ['A-- text -->B', 'solid', 'normal', 'text', []],
    ['A-- text ---B', 'solid', 'normal', 'text', [NO_HEAD]],
    ['A-- a - b -->B', 'solid', 'normal', 'a - b', []],
    ['A-. text .->B', 'dashed', 'normal', 'text', []],
    ['A-. text .-B', 'dashed', 'normal', 'text', [NO_HEAD]],
    ['A== text ==>B', 'solid', 'thick', 'text', []],
    ['A== text ===B', 'solid', 'thick', 'text', [NO_HEAD]],
    ['A<-- text -->B', 'solid', 'normal', 'text', [TWO_HEADS]],
    ['A-- "a --> b" -->B', 'solid', 'normal', 'a --> b', []],
  ])('reads %j', (text, stroke, width, label, notes) => {
    const chart = parse(text);
    expect(chart.nodes.map((n) => n.id)).toEqual(['A', 'B']);
    expect(chart.edges).toEqual([
      {
        from: node('A'),
        to: node('B'),
        ...(label === undefined ? {} : { label }),
        stroke,
        width,
        line: 2,
      },
    ]);
    expect(chart.approximated).toEqual(notes.map((n) => ({ line: 2, ...n })));
  });

  it.each([
    ['A---oB', 'B', [CIRCLE]],
    ['A--- oB', 'oB', [NO_HEAD]],
  ])('reads the link ends of %j greedily', (text, to, notes) => {
    const chart = parse(text);
    expect(chart.edges.map((e) => e.to.id)).toEqual([to]);
    expect(chart.approximated).toEqual(notes.map((n) => ({ line: 2, ...n })));
  });

  it('lists ~~~ as ignored but keeps its nodes', () => {
    const chart = parse('A ~~~ B');
    expect(chart.nodes.map((n) => n.id)).toEqual(['A', 'B']);
    expect(chart.edges).toEqual([]);
    expect(chart.ignored).toEqual([{ line: 2, what: 'invisible link ~~~' }]);
  });

  it.each([
    [
      'A --> B --> C',
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    ],
    [
      'A & B --> C & D',
      [
        ['A', 'C'],
        ['A', 'D'],
        ['B', 'C'],
        ['B', 'D'],
      ],
    ],
    [
      'A & B --> C --> D',
      [
        ['A', 'C'],
        ['B', 'C'],
        ['C', 'D'],
      ],
    ],
    ['A & B', []],
    ['A --> A', [['A', 'A']]],
    [
      'A --> B; B --> C',
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    ],
  ])('reads the chain %j', (text, pairs) => {
    expect(parse(text).edges.map((e) => [e.from.id, e.to.id])).toEqual(pairs);
  });
});

describe('parseFlowchart subgraphs', () => {
  it.each([
    ['subgraph one\nA --> B\nend', { id: 'one', title: 'one', framed: true, nodeIds: ['A', 'B'] }],
    [
      'subgraph s1 [My title]\nA\nend',
      { id: 's1', title: 'My title', framed: true, nodeIds: ['A'] },
    ],
    [
      'subgraph s1["My [title]"]\nA\nend',
      { id: 's1', title: 'My [title]', framed: true, nodeIds: ['A'] },
    ],
    ['subgraph s; A; end; B', { id: 's', title: 's', framed: true, nodeIds: ['A'] }],
    ['subgraph s\nend\nB', { id: 's', title: 's', framed: true, nodeIds: [] }],
  ])('reads %j', (text, expected) => {
    expect(parse(text).groups).toEqual([expected]);
  });

  it.each([
    ['subgraph "Quoted title"\nA\nend', 'Quoted title'],
    ['subgraph My big title\nA\nend', 'My big title'],
  ])('gives %j an id that no node can have', (text, title) => {
    const chart = parse(text);
    expect(chart.groups).toEqual([{ id: expect.any(String), title, framed: true, nodeIds: ['A'] }]);
    expect(chart.groups[0]?.id).not.toMatch(/^[\p{L}\p{N}_.-]+$/u);
  });

  it('puts a node in the first subgraph that closes around it', () => {
    const chart = parse('subgraph a\nX\nend\nsubgraph b\nX --> Y\nend');
    expect(chart.groups).toEqual([
      { id: 'a', title: 'a', framed: true, nodeIds: ['X'] },
      { id: 'b', title: 'b', framed: true, nodeIds: ['Y'] },
    ]);
  });

  it('keeps an outer subgraph as an unframed group with its direct nodes and its children', () => {
    const chart = parse('subgraph outer\nA\nsubgraph inner\nB\nend\nend\nC');
    expect(chart.groups).toEqual([
      { id: 'outer', title: 'outer', framed: false, nodeIds: ['A'] },
      { id: 'inner', title: 'inner', parentId: 'outer', framed: true, nodeIds: ['B'] },
    ]);
    expect(chart).not.toHaveProperty('titles');
    expect(chart.approximated).toEqual([
      {
        line: 2,
        what: 'subgraph "outer" around another subgraph',
        drawnAs: 'a title above its nodes',
      },
    ]);
    expect(chart.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C']);
  });

  it.each([
    ['subgraph S [Box]\nA\nend\nB --> S', ['A', 'B'], 5],
    ['B --> S\nsubgraph S [Box]\nA\nend', ['B', 'A'], 2],
  ])('links to a subgraph id as a group end in %j', (text, ids, line) => {
    const chart = parse(text);
    expect(chart.nodes.map((n) => n.id)).toEqual(ids);
    expect(chart.groups).toEqual([{ id: 'S', title: 'Box', framed: true, nodeIds: ['A'] }]);
    expect(chart.edges).toEqual([
      { from: node('B'), to: group('S'), stroke: 'solid', width: 'normal', line },
    ]);
    expect(chart.approximated).toEqual([
      {
        line,
        what: 'link to subgraph "Box"',
        drawnAs: 'arrow to the frame edge; it does not follow the frame',
      },
    ]);
  });
});

describe('parseFlowchart click', () => {
  it.each([
    ['A\nclick A "https://example.com"', 'https://example.com', []],
    ['click A "example.com"\nA[x]', 'https://example.com', []],
    [
      'A\nclick A href "https://example.com" "tip" _blank',
      'https://example.com',
      [{ line: 3, what: 'click tooltip or target' }],
    ],
    [
      'A\nclick A "javascript:alert(1)"',
      undefined,
      [{ line: 3, what: 'click link that is not http, https or mailto' }],
    ],
    ['A\nclick A callback', undefined, [{ line: 3, what: 'click callback' }]],
    ['A\nclick A call cb()', undefined, [{ line: 3, what: 'click callback' }]],
    [
      'A\nclick Z "https://example.com"',
      undefined,
      [{ line: 3, what: 'click on an unknown node' }],
    ],
  ])('reads %j', (text, link, ignored) => {
    const chart = parse(text);
    expect(chart.nodes.find((n) => n.id === 'A')?.link).toBe(link);
    expect(chart.ignored).toEqual(ignored);
  });
});

describe('parseFlowchart ignored statements', () => {
  it.each([
    ['A\nstyle A fill:#f9f,stroke:#333', 3, 'style'],
    ['A\nclassDef warn fill:#f00;', 3, 'classDef'],
    ['A\nclass A warn', 3, 'class'],
    ['A:::warn', 2, ':::'],
    ['A\nlinkStyle 0 stroke:#f00', 3, 'linkStyle'],
    ['A\naccTitle: Hi', 3, 'accTitle'],
    ['A\naccDescr: Hi', 3, 'accDescr'],
    ['accDescr {\nmany; lines\n}\nA', 2, 'accDescr'],
    ['A\ntitle Hello', 3, 'title'],
    ['subgraph s\ndirection LR\nA\nend', 3, 'direction in a subgraph'],
    ['A\n%% comment', 3, 'comment'],
  ])('lists %j', (text, line, what) => {
    const chart = parse(text);
    expect(chart.nodes.map((n) => n.id)).toEqual(['A']);
    expect(chart.ignored).toEqual([{ line, what }]);
  });

  it('keeps the link after a ::: class', () => {
    expect(parse('A:::warn --> B').edges.map((e) => e.to.id)).toEqual(['B']);
  });
});

describe('parseFlowchart rejections', () => {
  it.each([
    ['', 1, 1, ''],
    ['  \n\n', 1, 1, ''],
    ['%% only a comment', 1, 1, ''],
    ['pie\n"a": 1', 1, 1, 'pie'],
    ['  pie', 1, 3, 'pie'],
    ['sequenceDiagram\nA->>B: hi', 1, 1, 'sequenceDiagram'],
    ['flowchart XY', 1, 11, 'XY'],
    ['flowchart\nA[abc', 2, 2, '['],
    ['flowchart\nA((abc)', 2, 2, '(('],
    ['flowchart\nA["abc]', 2, 3, '"'],
    ['flowchart\nA("x" y)', 2, 7, 'y'],
    ['flowchart\nsubgraph s\nA', 2, 1, 'subgraph'],
    ['flowchart\nA\nend', 3, 1, 'end'],
    ['flowchart\nA --> end', 2, 7, 'end'],
    ['flowchart\nend --> A', 2, 1, 'end'],
    ['flowchart\n"A" --> B', 2, 1, '"'],
    ['flowchart\nA@{ shape: rect }', 2, 2, '@'],
    ['flowchart\nA -> B', 2, 3, '->'],
    ['flowchart\nA <--- B', 2, 3, '<---'],
    ['flowchart\nA ~~ B', 2, 3, '~~'],
    ['flowchart\nA -- text B', 2, 3, '--'],
    ['flowchart\nA -->|text B', 2, 6, '|'],
    ['flowchart\nA -->', 2, 6, ''],
    ['flowchart\n? A', 2, 1, '?'],
    ['flowchart\nA B', 2, 3, 'B'],
    ['flowchart\ndirection LR', 2, 1, 'direction'],
    ['flowchart\nsubgraph S\nA\nend\nS --> A', 5, 1, 'S'],
    ['flowchart\nsubgraph S\nA\nend\nA --> S', 5, 7, 'S'],
    ['flowchart\nsubgraph O\nsubgraph I\nA\nend\nend\nO --> A', 7, 1, 'O'],
    ['flowchart\nsubgraph O\nsubgraph I\nA\nend\nend\nA --> O', 7, 7, 'O'],
    ['flowchart\nsubgraph O\nsubgraph I\nA\nend\nend\nI --> O', 7, 7, 'O'],
    ['flowchart\nsubgraph O\nsubgraph I\nA\nend\nend\nO --> I', 7, 1, 'O'],
    ['flowchart\nsubgraph S\nA\nend\nS --> S', 5, 1, 'S'],
    ['flowchart\nS[x]\nsubgraph S\nA\nend', 2, 1, 'S'],
    ['flowchart\nsubgraph s\nend\nsubgraph s\nend', 4, 10, 's'],
    ['flowchart\nsubgraph', 2, 1, 'subgraph'],
    ['flowchart\naccDescr {\nnever closed', 2, 10, '{'],
    ['---\ntitle: x\nflowchart', 1, 1, '---'],
    ['%%{init: {}\nflowchart', 1, 1, '%%{'],
    ['flowchart\nclick A href x', 2, 14, 'x'],
    ['flowchart\nclick', 2, 6, ''],
    ['flowchart TD', 1, 1, 'flowchart'],
    ['%% c\n  graph LR\nsubgraph S\nend', 2, 3, 'graph'],
    ['flowchart\nsubgraph S\nend\nsubgraph T\nend\nS --> T', 1, 1, 'flowchart'],
    ['flowchart\nstyle A fill:#f00', 1, 1, 'flowchart'],
    ['flowchart\nsubgraph --> B', 2, 1, 'subgraph'],
    ['flowchart\nsubgraph-->B', 2, 1, 'subgraph'],
    ['flowchart\nA --> B\nsubgraph & C', 3, 1, 'subgraph'],
  ])('rejects %j at line %i, column %i', (text, line, column, found) => {
    expect(rejection(text)).toMatchObject({ line, column, found });
  });

  it.each([
    ['', 'flowchart'],
    ['pie', 'Only flowchart and sequence diagrams can be imported, found "pie"'],
    ['flowchart\nA --> end', 'End'],
    ['flowchart\nA -> B', '-->'],
    ['flowchart\nsubgraph s\nA', 'end'],
    ['flowchart TD', 'The diagram has no nodes; add one, such as A --> B.'],
    ['flowchart\nsubgraph --> B', 'subgraph needs a name; it is a keyword and cannot be a node id'],
  ])('says what to do for %j', (text, part) => {
    expect(rejection(text).message).toContain(part);
  });
});

const nested = (depth: number) =>
  Array.from({ length: depth }, (_, i) => `subgraph s${i}\n`).join('');

describe('parseFlowchart limits', () => {
  it.each([
    ['text', `flowchart\n${'A\n'.repeat(25_000)}`, 1, 1],
    ['line', `flowchart\n${'A'.repeat(2_001)}`, 2, 2_001],
    ['id', `flowchart\n${'A'.repeat(129)}`, 2, 1],
    ['label', `flowchart\nA[${'x'.repeat(501)}]`, 2, 3],
    ['link label', `flowchart\nA-->|${'x'.repeat(501)}|B`, 2, 6],
    [
      'node count',
      `flowchart\n${Array.from({ length: 501 }, (_, i) => `N${i}`).join('\n')}`,
      502,
      1,
    ],
    ['edge count', `flowchart\n${'A --> B\n'.repeat(501)}`, 502, 3],
    [
      'node and subgraph count',
      `flowchart\n${Array.from({ length: 499 }, (_, i) => `N${i}`).join('\n')}\nsubgraph a\nN0\nend\nsubgraph b\nN1\nend`,
      504,
      1,
    ],
    ['depth', `flowchart\n${nested(9)}A\n${'end\n'.repeat(9)}`, 10, 1],
  ])('rejects a diagram over the %s limit', (_, text, line, column) => {
    expect(rejection(text)).toMatchObject({ line, column });
  });

  it('accepts exactly the limits', () => {
    const nodes = Array.from({ length: 500 }, (_, i) => `N${i}`).join('\n');
    expect(parseFlowchart(`flowchart\n${nodes}`).nodes).toHaveLength(500);
    expect(parse(`A[${'x'.repeat(500)}]`).nodes[0]?.label).toHaveLength(500);
    expect(parse('A'.repeat(128)).nodes[0]?.id).toHaveLength(128);
    expect(parse('A --> B\n'.repeat(500)).edges).toHaveLength(500);
    const nodes499 = Array.from({ length: 499 }, (_, i) => `N${i}`).join('\n');
    expect(parseFlowchart(`flowchart\n${nodes499}\nsubgraph a\nN0\nend`).groups).toHaveLength(1);
    const groups = parse(`${nested(8)}A\n${'end\n'.repeat(8)}`).groups;
    expect(groups).toHaveLength(8);
    expect(groups.at(-1)).toEqual({
      id: 's7',
      title: 's7',
      parentId: 's6',
      framed: true,
      nodeIds: ['A'],
    });
  });

  it('notices an & product over the edge limit before building it', () => {
    const side = Array.from({ length: 240 }, () => 'A').join(' & ');
    const text = `flowchart\n${`${side} --> ${side.replaceAll('A', 'B')}\n`.repeat(25)}`;
    const start = performance.now();
    expect(rejection(text)).toMatchObject({ line: 2, column: side.length + 2, found: '-->' });
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each(['[', '-', '"', '&', ' '])('finishes 50,000 characters of %j under 500 ms', (char) => {
    for (const prefix of ['', 'A', 'A--> B', 'A["']) {
      const line = prefix + char.repeat(1_999 - prefix.length);
      const lines = Array.from({ length: 24 }, () => line).join('\n');
      for (const text of [`flowchart\n${lines}`, `flowchart\n${char.repeat(49_000)}`]) {
        const start = performance.now();
        try {
          parseFlowchart(text);
        } catch (error) {
          expect(error).toBeInstanceOf(MermaidError);
        }
        expect(performance.now() - start).toBeLessThan(500);
      }
    }
  });
});

const HALF_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const TAGS = { what: 'formatting tags', drawnAs: 'plain text' };

describe('parseFlowchart statements next to quotes, keywords and comments', () => {
  it.each([
    ['A\nclassDef warn content:"a;b"', 'classDef'],
    ['A\nstyle A font-family:"x;y"', 'style'],
    ['A\nclick A callback "tip;more"', 'click callback'],
    ['A\nclick A "https://example.com" "tip;more"', 'click tooltip or target'],
  ])('reads a ";" inside quotes as text in %j', (text, what) => {
    const chart = parse(text);
    expect(chart.nodes.map((n) => n.id)).toEqual(['A']);
    expect(chart.ignored).toEqual([{ line: 3, what }]);
  });

  it('reads a ";" inside quotes as text in a subgraph title', () => {
    expect(parse('subgraph a "b;c"\nA\nend').groups[0]?.title).toBe('a "b;c"');
  });

  it.each([
    ['title --> B', [['title', 'B']]],
    ['style --> B', [['style', 'B']]],
    ['classDef --> B', [['classDef', 'B']]],
    ['linkStyle -.-> B', [['linkStyle', 'B']]],
    ['click ==> B', [['click', 'B']]],
    ['direction --> B', [['direction', 'B']]],
    [
      'class & B --> C',
      [
        ['class', 'C'],
        ['B', 'C'],
      ],
    ],
    ['subgraph s\ntitle --> B\nend', [['title', 'B']]],
  ])('reads a keyword before a link or & as a node in %j', (text, pairs) => {
    const chart = parse(text);
    expect(chart.edges.map((e) => [e.from.id, e.to.id])).toEqual(pairs);
    expect(chart.ignored).toEqual([]);
  });

  it.each([
    ['A["first\n   second "]', 'first\nsecond', 2],
    ['A["a\n  b\n  c"] --> B', 'a\nb\nc', 4],
  ])('joins the lines of the quoted text in %j', (text, label, edgeLine) => {
    const chart = parse(text);
    expect(chart.nodes[0]?.label).toBe(label);
    expect(chart.edges.every((e) => e.line === edgeLine)).toBe(true);
  });

  it.each([
    ['A -->|"a\n  b"| B', 'a\nb'],
    ['A -- "a\n b" --> B', 'a\nb'],
  ])('joins the lines of the quoted link text in %j', (text, label) => {
    expect(parse(text).edges).toEqual([
      { from: node('A'), to: node('B'), label, stroke: 'solid', width: 'normal', line: 2 },
    ]);
  });

  it('joins the lines of a quoted subgraph title', () => {
    expect(parse('subgraph "a\n b"\nA\nend').groups[0]?.title).toBe('a\nb');
  });

  it.each([
    ['flowchart\nX\nA["abc\nB\nC', 3, 3, '"'],
    ['flowchart\nsubgraph S\nA\nend\nS["x\ny"]', 5, 1, 'S'],
    ['flowchart\nsubgraph S\nA\nend\nS["x\ny"] --> A', 5, 1, 'S'],
    ['flowchart\nA["x\ny"] -> B', 3, 5, '->'],
  ])('reports %j at the line where the item starts', (text, line, column, found) => {
    expect(rejection(text)).toMatchObject({ line, column, found });
  });

  it.each(['A["', 'A -- "', 'A -->|"', 'click A "', 'classDef a "'])(
    'finishes 2,000 lines that each open a quote with %j under 500 ms',
    (opener) => {
      const text = `flowchart\n${`${opener}x\n`.repeat(2_000)}`;
      const start = performance.now();
      try {
        parseFlowchart(text);
      } catch (error) {
        expect(error).toBeInstanceOf(MermaidError);
      }
      expect(performance.now() - start).toBeLessThan(500);
    },
  );

  it.each([
    ['A[<b>bold</b> and <i class="x">it</i>]', 'bold and it'],
    ['A[<span style="color:red">x</span>]', 'x'],
    ['A[<B>x</B><EM>y</EM>]', 'xy'],
    ['A[<strong>a</strong><u>b</u><s>c</s><small>d</small><big>e</big>]', 'abcde'],
    ['A[<sub>a</sub><sup>b</sup><code>c</code><font color=red>d</font>]', 'abcd'],
    ['A[<center><p><div>x</div></p></center>]', 'x'],
    ['A["<b>#lt;b#gt;</b>"]', '<b>'],
  ])('removes formatting tags from %j and lists them once', (text, label) => {
    const chart = parse(text);
    expect(chart.nodes[0]?.label).toBe(label);
    expect(chart.approximated).toEqual([{ line: 2, ...TAGS }]);
  });

  it.each([
    'A[a <img src=x onerror=alert(1)> b]',
    'A["&lt;b&gt;"]',
    'A["#lt;b#gt;x"]',
    'A[a < b]',
    'A[<bogus>x</bogus>]',
  ])('keeps %j as text without listing it', (text) => {
    expect(parse(text).approximated).toEqual([]);
  });

  it('removes formatting tags from a link label', () => {
    const chart = parse('A -->|<b>x</b>| B');
    expect(chart.edges[0]?.label).toBe('x');
    expect(chart.approximated).toEqual([{ line: 2, ...TAGS }]);
  });

  it.each([
    ['flowchart\nA 😀', 2, 3],
    [`flowchart\nA${'😀'.repeat(1_000)}`, 2, 2_001],
    ['flowchart\nA -->|y| 😀', 2, 10],
    ['flowchart\nA -- 😀 B', 2, 3],
  ])('never splits a surrogate pair in what case %# reports', (text, line, column) => {
    const error = rejection(text);
    expect(error).toMatchObject({ line, column });
    expect(error.found).not.toMatch(HALF_SURROGATE);
    expect(error.message).not.toMatch(HALF_SURROGATE);
  });

  it.each([
    ['flowchart\nsubgraph s\nA\nend %% done', 4, 5],
    ['flowchart\nA --> B %% note', 2, 9],
  ])('says a comment needs its own line in %j', (text, line, column) => {
    const error = rejection(text);
    expect(error).toMatchObject({ line, column, found: '%%' });
    expect(error.message).toContain('own line');
  });

  it('skips a directive over several lines after the header', () => {
    const chart = parse('A\n%%{init: {\n"theme": "dark"}}%%\nB');
    expect(chart.nodes.map((n) => n.id)).toEqual(['A', 'B']);
    expect(chart.ignored).toEqual([{ line: 3, what: 'directive' }]);
  });

  it('rejects an unclosed directive after the header at its start', () => {
    expect(rejection('flowchart\nA\n  %%{init: {\nB')).toMatchObject({
      line: 3,
      column: 3,
      found: '%%{',
    });
  });

  it('accepts flowchart-elk and lists the renderer as ignored', () => {
    const chart = parseFlowchart('flowchart-elk LR\nA');
    expect(chart.direction).toBe('LR');
    expect(chart.ignored).toEqual([{ line: 1, what: 'flowchart-elk renderer' }]);
  });

  it('rejects an edge id', () => {
    expect(rejection('flowchart\nA e1@--> B')).toEqual({
      message: 'Edge ids are not supported; remove e1@',
      line: 2,
      column: 3,
      found: 'e1@',
    });
  });

  it('accepts a link to an outer subgraph as a group end and lists it', () => {
    const chart = parseFlowchart('flowchart\nsubgraph O\nsubgraph I\nA\nend\nend\nB --> O');
    expect(chart.edges).toEqual([
      { from: node('B'), to: group('O'), stroke: 'solid', width: 'normal', line: 7 },
    ]);
    expect(chart.approximated).toContainEqual({
      line: 7,
      what: 'link to subgraph "O"',
      drawnAs: 'arrow to the edge of its area; it does not follow',
    });
  });

  it.each([
    ['flowchart\nsubgraph O\nsubgraph I\nA\nend\nend\nA --> O', 'something inside it'],
    ['flowchart\nsubgraph S\nA\nend\nS --> S', 'itself'],
  ])('says why %j cannot link', (text, why) => {
    expect(rejection(text).message).toContain(why);
  });
});
