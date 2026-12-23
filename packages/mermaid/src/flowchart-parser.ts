import { normalizeLink } from '@fieldnotes/core';
import { MAX_DEPTH, MAX_EDGES, MAX_NODES } from './limits';
import {
  atStatementEnd,
  charAt,
  endStatement,
  fail,
  failComment,
  failAt,
  labelText,
  nextLine,
  readHeader,
  readId,
  readQuoted,
  readStatements,
  skipBraces,
  skipSpaces,
  skipToStatementEnd,
} from './scanner';
import type { Cursor } from './scanner';
import type {
  FlowDirection,
  FlowEdge,
  FlowGroup,
  FlowNode,
  FlowShape,
  Flowchart,
  MermaidApproximation,
  MermaidNotice,
} from './types';

type ShapeRow = readonly [open: string, close: string, shape: FlowShape];

interface Subgraph {
  id: string;
  title: string;
  line: number;
  column: number;
  mentions: Set<string>;
  nodeIds: string[];
  children: Subgraph[];
}

interface PendingEdge {
  from: NodeRef;
  to: NodeRef;
  line: number;
  label?: string;
  stroke: FlowEdge['stroke'];
  width: FlowEdge['width'];
}

interface Link {
  invisible: boolean;
  stroke: FlowEdge['stroke'];
  width: FlowEdge['width'];
  label?: string;
  note?: string;
}

interface State {
  nodes: Map<string, FlowNode>;
  defined: Map<string, [line: number, column: number]>;
  edges: PendingEdge[];
  subgraphs: Subgraph[];
  byId: Map<string, Subgraph>;
  stack: Subgraph[];
  assigned: Set<string>;
  clicks: Map<string, { link: string; line: number }>;
  ignored: MermaidNotice[];
  approximated: MermaidApproximation[];
}

const DIRECTIONS = new Map<string, FlowDirection>([
  ['TB', 'TB'],
  ['TD', 'TB'],
  ['BT', 'BT'],
  ['LR', 'LR'],
  ['RL', 'RL'],
]);
// Longest opener first, so "((" is not read as "(".
const SHAPES: readonly ShapeRow[] = [
  ['(((', ')))', 'double-circle'],
  ['((', '))', 'circle'],
  ['([', '])', 'stadium'],
  ['(', ')', 'round'],
  ['[[', ']]', 'subroutine'],
  ['[(', ')]', 'cylinder'],
  ['[/', '/]', 'lean-right'],
  ['[/', '\\]', 'trapezoid'],
  ['[\\', '\\]', 'lean-left'],
  ['[\\', '/]', 'trapezoid-alt'],
  ['[', ']', 'rect'],
  ['{{', '}}', 'hexagon'],
  ['{', '}', 'diamond'],
  ['>', ']', 'flag'],
];
const TITLE_BRACKET = [['[', ']']] as const;
const CLOSE_HINTS = new Map([
  ['-', '-->'],
  ['=', '==>'],
  ['.', '.->'],
]);
const ONE_HEAD = 'one-headed arrow';
const NODE_LIMIT = `The diagram has more than ${MAX_NODES} nodes and subgraphs; split it.`;
// Shapes core draws itself; the others are listed as approximated.
const DRAWN_AS_IS = new Set<FlowShape>(['rect', 'circle', 'diamond']);
const LINK_STARTS = ['&', '--', '-.', '==', '<-', '<=', '~~', 'o--', 'x--', 'o==', 'x=='];

/** Reads `open` text `close` at the cursor for one of `rows`; a quoted text may hold any closer. */
function readBracketed<Row extends readonly [string, string, ...unknown[]]>(
  c: Cursor,
  st: State,
  open: string,
  rows: readonly Row[],
): { label: string; row: Row } {
  const closers = rows.map(([, close]) => close).join('" or "');
  const openAt = c.i;
  c.i += open.length;
  const textStart = c.i;
  skipSpaces(c);
  if (c.s[c.i] === '"') {
    const line = c.index + 1;
    const quoteAt = c.i;
    const raw = readQuoted(c);
    skipSpaces(c);
    const row = rows.find(([, close]) => c.s.startsWith(close, c.i));
    if (!row) fail(c, `Expected "${closers}" after the quoted text.`);
    c.i += row[1].length;
    return { label: labelText(st.approximated, raw, true, line, quoteAt + 2), row };
  }
  let best: { at: number; row: Row } | undefined;
  for (const row of rows) {
    const at = c.s.indexOf(row[1], textStart);
    if (at >= 0 && (!best || at < best.at)) best = { at, row };
  }
  if (!best) fail(c, `"${open}" is not closed; add "${closers}".`, open, openAt);
  const raw = c.s.slice(textStart, best.at).trim();
  const label = labelText(st.approximated, raw, false, c.index + 1, textStart + 1);
  c.i = best.at + best.row[1].length;
  return { label, row: best.row };
}

/** Parses a Mermaid flowchart; throws `MermaidError` for anything whose meaning it cannot keep. */
export function parseFlowchart(text: string): Flowchart {
  const header = readHeader(text);
  const c: Cursor = {
    lines: header.lines,
    index: header.index,
    s: header.lines[header.index] ?? '',
    i: header.start,
  };
  if (header.keyword === 'sequenceDiagram') {
    fail(c, 'Expected a flowchart, found a sequence diagram.', header.keyword);
  }
  c.i += header.keyword.length;
  if (header.keyword === 'flowchart-elk') {
    header.ignored.push({ line: c.index + 1, what: 'flowchart-elk renderer' });
  }
  const direction = readDirection(c);
  const st: State = {
    nodes: new Map(),
    defined: new Map(),
    edges: [],
    subgraphs: [],
    byId: new Map(),
    stack: [],
    assigned: new Set(),
    clicks: new Map(),
    ignored: header.ignored,
    approximated: [],
  };
  do readStatements(c, st.ignored, (c) => statement(c, st));
  while (nextLine(c));
  const chart = finish(st, direction);
  if (chart.nodes.length === 0) {
    const message = 'The diagram has no nodes; add one, such as A --> B.';
    failAt(header.index + 1, header.start + 1, message, header.keyword);
  }
  return chart;
}

function readDirection(c: Cursor): FlowDirection {
  skipSpaces(c);
  if (atStatementEnd(c)) return 'TB';
  const start = c.i;
  while (!atStatementEnd(c) && c.s[c.i] !== ' ' && c.s[c.i] !== '\t') c.i++;
  const word = c.s.slice(start, c.i);
  const direction = DIRECTIONS.get(word);
  if (!direction) fail(c, `Unknown direction "${word}"; use TB, TD, BT, LR or RL.`, word, start);
  endStatement(c);
  return direction;
}

function statement(c: Cursor, st: State): void {
  const line = c.index + 1;
  const start = c.i;
  const word = readId(c);
  const next = c.s[c.i];
  const spaced = next === undefined || next === ' ' || next === '\t' || next === ';';
  skipSpaces(c);
  // A keyword before a link or "&" names a node, so the link is kept.
  const linked = LINK_STARTS.some((prefix) => c.s.startsWith(prefix, c.i));
  if (word === 'subgraph' && linked) {
    fail(c, 'subgraph needs a name; it is a keyword and cannot be a node id.', word, start);
  }
  if (spaced && word === 'subgraph') return openSubgraph(c, st, start);
  if (spaced && !linked) {
    switch (word) {
      case 'end':
        if (atStatementEnd(c)) return closeSubgraph(c, st, start);
        if (c.s.startsWith('%%', c.i)) failComment(c);
        break;
      case 'click':
        return click(c, st);
      case 'style':
      case 'classDef':
      case 'class':
      case 'linkStyle':
      case 'title':
        st.ignored.push({ line, what: word });
        return skipToStatementEnd(c);
      case 'direction':
        if (!st.stack.length) {
          fail(c, 'Set the direction in the header, such as "flowchart LR".', word, start);
        }
        st.ignored.push({ line, what: 'direction in a subgraph' });
        return skipToStatementEnd(c);
    }
  }
  if ((word === 'accTitle' || word === 'accDescr') && c.s[c.i] === ':') {
    st.ignored.push({ line, what: word });
    c.i = c.s.length;
    return;
  }
  if (word === 'accDescr' && c.s[c.i] === '{') return skipBraces(c, st.ignored);
  c.i = start;
  nodeStatement(c, st);
}

function openSubgraph(c: Cursor, st: State, start: number): void {
  if (st.stack.length >= MAX_DEPTH) {
    fail(
      c,
      `Subgraphs nest more than ${MAX_DEPTH} deep; flatten the outer ones.`,
      'subgraph',
      start,
    );
  }
  if (st.nodes.size + st.subgraphs.length >= MAX_NODES) {
    fail(c, NODE_LIMIT, 'subgraph', start);
  }
  const line = c.index + 1;
  const titleStart = c.i;
  let id: string | undefined;
  let title: string;
  if (c.s[c.i] === '"') {
    title = labelText(st.approximated, readQuoted(c), true, line, titleStart + 2);
  } else {
    const word = readId(c);
    skipSpaces(c);
    if (word && c.s[c.i] === '[') {
      id = word;
      title = readBracketed(c, st, '[', TITLE_BRACKET).label;
    } else if (word && atStatementEnd(c)) {
      id = word;
      title = word;
    } else {
      c.i = titleStart;
      skipToStatementEnd(c);
      if (c.index + 1 !== line) {
        const message = 'A title with a quote that spans lines needs quotes around all of it.';
        failAt(line, titleStart + 1, message, charAt(c.lines[line - 1] ?? '', titleStart));
      }
      title = labelText(
        st.approximated,
        c.s.slice(titleStart, c.i).trim(),
        false,
        line,
        titleStart + 1,
      );
    }
  }
  if (!title) fail(c, 'Name the subgraph, such as "subgraph Payments".', 'subgraph', start);
  if (id !== undefined && st.byId.has(id)) {
    fail(c, `Subgraph "${id}" is declared twice; give each subgraph its own id.`, id, titleStart);
  }
  const sub: Subgraph = {
    // ":" never occurs in an id, so a generated id cannot meet a node or subgraph id.
    id: id ?? `subgraph:${st.subgraphs.length + 1}`,
    title,
    line,
    column: start + 1,
    mentions: new Set(),
    nodeIds: [],
    children: [],
  };
  st.stack.at(-1)?.children.push(sub);
  st.stack.push(sub);
  st.subgraphs.push(sub);
  if (id !== undefined) st.byId.set(id, sub);
}

function closeSubgraph(c: Cursor, st: State, start: number): void {
  const sub = st.stack.pop();
  if (!sub) fail(c, '"end" has no subgraph to close; remove it.', 'end', start);
  // As in Mermaid, a node belongs to the first subgraph that closes around it.
  for (const id of sub.mentions) {
    if (st.assigned.has(id)) continue;
    st.assigned.add(id);
    sub.nodeIds.push(id);
  }
}

function click(c: Cursor, st: State): void {
  const line = c.index + 1;
  const id = readId(c);
  if (!id) fail(c, 'Name the node after "click", such as click A "https://example.com".');
  skipSpaces(c);
  const wordStart = c.i;
  const href = readId(c) === 'href';
  if (href) skipSpaces(c);
  else c.i = wordStart;
  if (c.s[c.i] !== '"') {
    if (href) fail(c, 'Put the link in quotes, such as click A href "https://example.com".');
    st.ignored.push({ line, what: 'click callback' });
    return skipToStatementEnd(c);
  }
  const link = normalizeLink(readQuoted(c));
  if (link === null)
    st.ignored.push({ line, what: 'click link that is not http, https or mailto' });
  else st.clicks.set(id, { link, line });
  skipSpaces(c);
  if (atStatementEnd(c)) return;
  st.ignored.push({ line, what: 'click tooltip or target' });
  skipToStatementEnd(c);
}

interface NodeRef {
  id: string;
  line: number;
  column: number;
}

function nodeStatement(c: Cursor, st: State): void {
  let left = nodeList(c, st);
  for (;;) {
    skipSpaces(c);
    const line = c.index + 1;
    const s = c.s;
    const at = c.i;
    const edgeId = readId(c);
    if (edgeId && c.s[c.i] === '@') {
      fail(c, `Edge ids are not supported; remove ${edgeId}@`, `${edgeId}@`, at);
    }
    c.i = at;
    const link = readLink(c, st);
    if (!link) return;
    const linkText = s.slice(at, c.index + 1 === line ? c.i : s.length);
    skipSpaces(c);
    if (atStatementEnd(c)) fail(c, 'Expected a node after the link; add one, such as A --> B.');
    const right = nodeList(c, st);
    if (link.invisible) st.ignored.push({ line, what: 'invisible link ~~~' });
    else addEdges(st, left, right, link, line, at, linkText);
    left = right;
  }
}

function addEdges(
  st: State,
  left: NodeRef[],
  right: NodeRef[],
  link: Link,
  line: number,
  at: number,
  linkText: string,
): void {
  if (st.edges.length + left.length * right.length > MAX_EDGES) {
    failAt(line, at + 1, `The diagram has more than ${MAX_EDGES} links; split it.`, linkText);
  }
  for (const from of left) {
    for (const to of right) {
      const { stroke, width, label } = link;
      st.edges.push({ from, to, line, label, stroke, width });
      if (link.note) st.approximated.push({ line, what: link.note, drawnAs: ONE_HEAD });
    }
  }
}

function nodeList(c: Cursor, st: State): NodeRef[] {
  const refs = [readNode(c, st)];
  for (;;) {
    skipSpaces(c);
    if (c.s[c.i] !== '&') return refs;
    c.i++;
    skipSpaces(c);
    refs.push(readNode(c, st));
  }
}

function readNode(c: Cursor, st: State): NodeRef {
  const line = c.index + 1;
  const start = c.i;
  if (c.s[c.i] === '"') {
    fail(c, 'A node id cannot be quoted; put the text in brackets, such as A["text"].');
  }
  const id = readId(c);
  if (!id) fail(c, `Expected a node id such as A or A[text], found "${charAt(c.s, c.i)}".`);
  if (id === 'end') {
    fail(
      c,
      '"end" closes a subgraph and cannot be a node id; write it in another case, such as End.',
      id,
      start,
    );
  }
  if (c.s[c.i] === '@') {
    fail(
      c,
      'The id@{ ... } shape syntax is not supported; use brackets, such as A[text] or A(text).',
    );
  }
  const opener = SHAPES.find(([open]) => c.s.startsWith(open, c.i))?.[0];
  const rows = SHAPES.filter(([open]) => open === opener);
  const shaped = opener === undefined ? undefined : readBracketed(c, st, opener, rows);
  let node = st.nodes.get(id);
  if (!node) {
    if (st.nodes.size + st.subgraphs.length >= MAX_NODES) failAt(line, start + 1, NODE_LIMIT, id);
    node = { id, label: id, shape: 'rect' };
    st.nodes.set(id, node);
  }
  if (shaped) {
    node.label = shaped.label;
    node.shape = shaped.row[2];
    st.defined.set(id, [line, start + 1]);
  }
  if (c.s.startsWith(':::', c.i)) {
    c.i += 3;
    readId(c);
    st.ignored.push({ line: c.index + 1, what: ':::' });
  }
  st.stack.at(-1)?.mentions.add(id);
  return { id, line, column: start + 1 };
}

function isHead(char: string | undefined): boolean {
  return char === '>' || char === 'o' || char === 'x';
}

function headNote(start: string, end: string): string | undefined {
  if (!end) return 'link without an arrowhead';
  if (end === 'o') return 'link with a circle end';
  if (end === 'x') return 'link with a cross end';
  return start ? 'two-headed link' : undefined;
}

/** Reads a link at the cursor, or returns `undefined` when none starts there. */
function readLink(c: Cursor, st: State): Link | undefined {
  const s = c.s;
  const line = c.index + 1;
  const at = c.i;
  let i = at;
  const unknown = (): never => {
    let end = at;
    while (end < s.length && '-=.<>~'.includes(s.charAt(end))) end++;
    const found = s.slice(at, end);
    return failAt(line, at + 1, `Unknown link "${found}"; use -->, ---, -.->, ==> or ~~~.`, found);
  };
  let start = '';
  const marker = s[i] === 'o' || s[i] === 'x';
  if (s[i] === '<' || (marker && (s[i + 1] === '-' || s[i + 1] === '='))) start = s.charAt(i++);
  if (!start && s[i] === '~') {
    while (s[i] === '~') i++;
    if (i - at < 3) unknown();
    c.i = i;
    return { invisible: true, stroke: 'solid', width: 'normal' };
  }
  const char = s.charAt(i);
  if (char !== '-' && char !== '=') return start ? unknown() : undefined;
  let stroke: FlowEdge['stroke'] = 'solid';
  let textKind: string | undefined;
  if (char === '-' && s[i + 1] === '.') {
    stroke = 'dashed';
    let j = i + 1;
    while (s[j] === '.') j++;
    if (s[j] === '-') i = j + 1;
    else if (j === i + 2) {
      i = j;
      textKind = '.';
    } else unknown();
  } else {
    let j = i;
    while (s[j] === char) j++;
    if (j - i < 2) unknown();
    if (j - i === 2 && !isHead(s[j])) textKind = char;
    i = j;
  }
  let end = '';
  let label: string | undefined;
  if (textKind) {
    c.i = i;
    [end, label] = readLinkText(c, st, line, at, textKind);
    i = c.i;
  } else {
    if (isHead(s[i])) end = s.charAt(i++);
    let k = i;
    while (s[k] === ' ' || s[k] === '\t') k++;
    if (s[k] === '|') {
      c.i = k;
      label = readPipe(c, st);
      i = c.i;
    }
  }
  if (start && start !== (end === '>' ? '<' : end)) unknown();
  c.i = i;
  const width = char === '=' ? 'thick' : 'normal';
  return { invisible: false, stroke, width, label, note: headNote(start, end) };
}

/** Reads `text -->` after `--`, `==` or `-.`; returns the end head and the text. */
function readLinkText(
  c: Cursor,
  st: State,
  line: number,
  at: number,
  kind: string,
): [string, string | undefined] {
  const textStart = c.i;
  const opener = c.s.slice(at, textStart);
  skipSpaces(c);
  const quoteAt = c.i;
  const quoted = c.s[c.i] === '"' ? readQuoted(c) : undefined;
  const s = c.s;
  const from = c.i;
  let close = -1;
  let after = -1;
  if (kind === '.') {
    const j = s.indexOf('.-', from);
    if (j >= 0) {
      close = j;
      while (close > from && s[close - 1] === '.') close--;
      after = j + 2;
    }
  } else {
    const pair = kind + kind;
    for (let j = s.indexOf(pair, from); j >= 0; j = s.indexOf(pair, j)) {
      let m = j;
      while (s[m] === kind) m++;
      if (isHead(s[m]) || m - j >= 3) {
        close = j;
        after = m;
        break;
      }
      j = m;
    }
  }
  if (close < 0) {
    const message = `The link text has no end; close it with "${CLOSE_HINTS.get(kind)}".`;
    failAt(line, at + 1, message, opener);
  }
  if (quoted !== undefined && s.slice(from, close).trim()) {
    fail(c, 'Unexpected text after the quoted link text.', charAt(s, from), from);
  }
  const end = isHead(s[after]) ? s.charAt(after++) : '';
  c.i = after;
  const label =
    quoted === undefined
      ? labelText(st.approximated, s.slice(textStart, close).trim(), false, line, textStart + 1)
      : labelText(st.approximated, quoted, true, line, quoteAt + 2);
  return [end, label || undefined];
}

function readPipe(c: Cursor, st: State): string | undefined {
  const line = c.index + 1;
  const open = c.i;
  c.i++;
  skipSpaces(c);
  const textStart = c.i;
  let raw: string;
  const quoted = c.s[c.i] === '"';
  if (quoted) {
    raw = readQuoted(c);
    skipSpaces(c);
    if (c.s[c.i] !== '|') fail(c, 'Expected "|" after the quoted link text.');
  } else {
    const close = c.s.indexOf('|', c.i);
    if (close < 0) fail(c, 'The link text is not closed; add "|".', '|', open);
    raw = c.s.slice(c.i, close).trim();
    c.i = close;
  }
  c.i++;
  return labelText(st.approximated, raw, quoted, line, textStart + 1) || undefined;
}

function finish(st: State, direction: FlowDirection): Flowchart {
  const open = st.stack.at(-1);
  if (open) {
    const message = `Subgraph "${open.title}" is not closed; add "end" after its last line.`;
    failAt(open.line, open.column, message, 'subgraph');
  }
  for (const [id, [line, column]] of st.defined) {
    if (st.byId.has(id)) {
      failAt(line, column, `"${id}" is both a node and a subgraph; rename one of them.`, id);
    }
  }
  const isNode = (id: string) => !st.byId.has(id);
  const holds = (sub: Subgraph, id: string): boolean =>
    sub.id === id ||
    (isNode(id) && sub.nodeIds.includes(id)) ||
    sub.children.some((child) => holds(child, id));
  const edges = st.edges.map((e): FlowEdge => {
    const fromSub = st.byId.get(e.from.id);
    const toSub = st.byId.get(e.to.id);
    for (const [sub, end, other] of [
      [fromSub, e.from, e.to],
      [toSub, e.to, e.from],
    ] as const) {
      if (!sub) continue;
      if (holds(sub, other.id)) {
        const what = other.id === sub.id ? 'itself' : 'something inside it';
        const message = `A link cannot join subgraph "${sub.title}" to ${what}; link two nodes instead.`;
        failAt(end.line, end.column, message, sub.id);
      }
      st.approximated.push({
        line: e.line,
        what: `link to subgraph "${sub.title}"`,
        drawnAs: sub.children.length
          ? 'arrow to the edge of its area; it does not follow'
          : 'arrow to the frame edge; it does not follow the frame',
      });
    }
    return {
      from: { kind: fromSub ? 'group' : 'node', id: e.from.id },
      to: { kind: toSub ? 'group' : 'node', id: e.to.id },
      ...(e.label === undefined ? {} : { label: e.label }),
      stroke: e.stroke,
      width: e.width,
      line: e.line,
    };
  });
  for (const [id, { link, line }] of st.clicks) {
    const node = st.byId.has(id) ? undefined : st.nodes.get(id);
    if (node) node.link = link;
    else st.ignored.push({ line, what: 'click on an unknown node' });
  }
  const parentOf = new Map<string, string>();
  for (const sub of st.subgraphs) for (const child of sub.children) parentOf.set(child.id, sub.id);
  const groups = st.subgraphs.map((sub): FlowGroup => {
    const parentId = parentOf.get(sub.id);
    return {
      id: sub.id,
      title: sub.title,
      ...(parentId === undefined ? {} : { parentId }),
      framed: !sub.children.length,
      nodeIds: sub.nodeIds.filter(isNode),
    };
  });
  for (const sub of st.subgraphs) {
    if (!sub.children.length) continue;
    st.approximated.push({
      line: sub.line,
      what: `subgraph "${sub.title}" around another subgraph`,
      drawnAs: 'a title above its nodes',
    });
  }
  const nodes = [...st.nodes.values()].filter((node) => isNode(node.id));
  for (const node of nodes) {
    const defined = st.defined.get(node.id);
    if (!defined || DRAWN_AS_IS.has(node.shape)) continue;
    const drawnAs = node.shape === 'double-circle' ? 'ellipse' : 'rectangle';
    st.approximated.push({ line: defined[0], what: `${node.shape} node "${node.id}"`, drawnAs });
  }
  return {
    direction,
    nodes,
    edges,
    groups,
    ignored: st.ignored.sort((a, b) => a.line - b.line),
    approximated: st.approximated.sort((a, b) => a.line - b.line),
  };
}
