import { normalizeLink } from '@fieldnotes/core';
import { MermaidError } from './errors';
import {
  MAX_DEPTH,
  MAX_EDGES,
  MAX_ID_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_LINE_LENGTH,
  MAX_NODES,
  MAX_TEXT_LENGTH,
} from './limits';
import type {
  FlowDirection,
  FlowEdge,
  FlowGroup,
  FlowNode,
  FlowShape,
  FlowTitle,
  Flowchart,
  MermaidApproximation,
  MermaidNotice,
} from './types';

interface Cursor {
  lines: string[];
  index: number;
  s: string;
  i: number;
}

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

/** Where the diagram keyword stands, after front matter, comments and directives. */
export interface MermaidHeader {
  lines: string[];
  index: number;
  start: number;
  keyword: string;
  ignored: MermaidNotice[];
}

const DIAGRAMS = new Set(['graph', 'flowchart', 'flowchart-elk', 'sequenceDiagram']);
const DIRECTIONS = new Map<string, FlowDirection>([
  ['TB', 'TB'],
  ['TD', 'TB'],
  ['BT', 'BT'],
  ['LR', 'LR'],
  ['RL', 'RL'],
]);
// Longest opener first, so "((" is not read as "(".
const SHAPES: [string, Map<string, FlowShape>][] = [
  ['(((', new Map([[')))', 'double-circle']])],
  ['((', new Map([['))', 'circle']])],
  ['([', new Map([['])', 'stadium']])],
  ['(', new Map([[')', 'round']])],
  ['[[', new Map([[']]', 'subroutine']])],
  ['[(', new Map([[')]', 'cylinder']])],
  [
    '[/',
    new Map<string, FlowShape>([
      ['/]', 'lean-right'],
      ['\\]', 'trapezoid'],
    ]),
  ],
  [
    '[\\',
    new Map<string, FlowShape>([
      ['\\]', 'lean-left'],
      ['/]', 'trapezoid-alt'],
    ]),
  ],
  ['[', new Map([[']', 'rect']])],
  ['{{', new Map([['}}', 'hexagon']])],
  ['{', new Map([['}', 'diamond']])],
  ['>', new Map([[']', 'flag']])],
];
const TITLE_BRACKET = new Map([[']', true]]);
const ENTITIES = new Map([
  ['quot', '"'],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
]);
const CLOSE_HINTS = new Map([
  ['-', '-->'],
  ['=', '==>'],
  ['.', '.->'],
]);
const ID_CHAR = /[\p{L}\p{M}\p{N}_]/u;
const ONE_HEAD = 'one-headed arrow';
const FORMAT_TAGS = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'small',
  'big',
  'sub',
  'sup',
  'code',
  'span',
  'font',
  'center',
  'p',
  'div',
]);
const LINK_STARTS = ['&', '--', '-.', '==', '<-', '<=', '~~', 'o--', 'x--', 'o==', 'x=='];

/** The whole character at `i`, so a report never holds half a surrogate pair. */
function charAt(s: string, i: number): string {
  const code = s.codePointAt(i);
  if (code === undefined) return '';
  const previous = code >= 0xdc00 && code <= 0xdfff ? s.codePointAt(i - 1) : undefined;
  return String.fromCodePoint(previous !== undefined && previous > 0xffff ? previous : code);
}

function failAt(line: number, column: number, message: string, found: string): never {
  throw new MermaidError(message, line, column, found);
}

function fail(c: Cursor, message: string, found = charAt(c.s, c.i), at = c.i): never {
  return failAt(c.index + 1, at + 1, message, found);
}

function skipSpaces(c: Cursor): void {
  while (c.s[c.i] === ' ' || c.s[c.i] === '\t') c.i++;
}

function atStatementEnd(c: Cursor): boolean {
  return c.i >= c.s.length || c.s[c.i] === ';';
}

function skipToStatementEnd(c: Cursor): void {
  while (!atStatementEnd(c)) {
    if (c.s[c.i] === '"') readQuoted(c);
    else c.i++;
  }
}

function nextLine(c: Cursor): boolean {
  if (c.index + 1 >= c.lines.length) return false;
  c.index++;
  c.s = c.lines[c.index] ?? '';
  c.i = 0;
  return true;
}

function idCharLength(s: string, i: number): number {
  const code = s.codePointAt(i);
  if (code === undefined) return 0;
  const char = String.fromCodePoint(code);
  return ID_CHAR.test(char) ? char.length : 0;
}

function readId(c: Cursor): string {
  const start = c.i;
  for (;;) {
    const length = idCharLength(c.s, c.i);
    const joiner = c.s[c.i] === '-' || c.s[c.i] === '.';
    if (length) c.i += length;
    else if (joiner && c.i > start && idCharLength(c.s, c.i + 1)) c.i++;
    else return c.s.slice(start, c.i);
    if (c.i - start > MAX_ID_LENGTH) {
      fail(
        c,
        `An id is longer than ${MAX_ID_LENGTH} characters; shorten it.`,
        c.s.slice(start, c.i),
        start,
      );
    }
  }
}

/** Reads a quoted text, which may span lines; each continuation line is trimmed. */
function readQuoted(c: Cursor): string {
  const line = c.index + 1;
  const open = c.i;
  let close = c.s.indexOf('"', open + 1);
  let text = c.s.slice(open + 1, close < 0 ? c.s.length : close);
  while (close < 0) {
    if (!nextLine(c)) failAt(line, open + 1, 'The quote is not closed; add a closing ".', '"');
    close = c.s.indexOf('"');
    text += `\n${c.s.slice(0, close < 0 ? c.s.length : close).trim()}`;
  }
  c.i = close + 1;
  return text;
}

function breakLength(raw: string, i: number): number {
  const tag = raw.slice(i, i + 6).toLowerCase();
  if (tag.startsWith('<br>')) return 4;
  if (tag.startsWith('<br/>')) return 5;
  return tag === '<br />' ? 6 : 0;
}

function entity(name: string): string | undefined {
  const named = ENTITIES.get(name);
  if (named !== undefined || !/^\d{1,7}$/.test(name)) return named;
  const code = Number(name);
  const printable = code >= 0x20 && code !== 0x7f && code <= 0x10ffff;
  return printable && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : undefined;
}

function formatTagEnd(raw: string, open: number): number {
  let i = open + 1;
  if (raw[i] === '/') i++;
  const nameStart = i;
  while (/[a-z]/i.test(raw.charAt(i))) i++;
  if (!FORMAT_TAGS.has(raw.slice(nameStart, i).toLowerCase())) return 0;
  if (!/[\s/>]/.test(raw.charAt(i))) return 0;
  const close = raw.indexOf('>', i);
  return close < 0 ? 0 : close + 1;
}

function stripFormatTags(raw: string): string {
  let out = '';
  let i = 0;
  for (let open = raw.indexOf('<'); open >= 0; open = raw.indexOf('<', open + 1)) {
    const end = formatTagEnd(raw, open);
    if (!end) continue;
    out += raw.slice(i, open);
    i = end;
    open = end - 1;
  }
  return out + raw.slice(i);
}

function decodeLabel(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length;) {
    const char = raw[i] ?? '';
    const br = char === '<' ? breakLength(raw, i) : 0;
    if (br) {
      out += '\n';
      i += br;
      continue;
    }
    if (char === '\\' && raw[i + 1] === 'n') {
      out += '\n';
      i += 2;
      continue;
    }
    if (char === '#') {
      const end = raw.slice(i + 1, i + 10).indexOf(';');
      const decoded = end < 0 ? undefined : entity(raw.slice(i + 1, i + 1 + end));
      if (decoded !== undefined) {
        out += decoded;
        i += end + 2;
        continue;
      }
    }
    out += char;
    i++;
  }
  return out;
}

function labelText(st: State, raw: string, quoted: boolean, line: number, column: number): string {
  if (raw.length > MAX_LABEL_LENGTH) {
    failAt(line, column, `A label is longer than ${MAX_LABEL_LENGTH} characters; shorten it.`, raw);
  }
  let text = raw;
  if (quoted && text.length >= 2 && text.startsWith('`') && text.endsWith('`')) {
    text = text.slice(1, -1);
    st.approximated.push({ line, what: 'markdown label', drawnAs: 'plain text' });
  }
  // Tags go before entities, so an encoded "#lt;b#gt;" stays text.
  const stripped = stripFormatTags(text);
  if (stripped !== text)
    st.approximated.push({ line, what: 'formatting tags', drawnAs: 'plain text' });
  return decodeLabel(stripped);
}

/** Reads `open` text `close` at the cursor, where a quoted text may hold any closer. */
function readBracketed<T>(
  c: Cursor,
  st: State,
  open: string,
  closers: Map<string, T>,
): { label: string; value: T } {
  const openAt = c.i;
  c.i += open.length;
  const textStart = c.i;
  skipSpaces(c);
  if (c.s[c.i] === '"') {
    const line = c.index + 1;
    const quoteAt = c.i;
    const raw = readQuoted(c);
    skipSpaces(c);
    for (const [close, value] of closers) {
      if (!c.s.startsWith(close, c.i)) continue;
      c.i += close.length;
      return { label: labelText(st, raw, true, line, quoteAt + 2), value };
    }
    fail(c, `Expected "${[...closers.keys()].join('" or "')}" after the quoted text.`);
  }
  let best: { at: number; close: string; value: T } | undefined;
  for (const [close, value] of closers) {
    const at = c.s.indexOf(close, textStart);
    if (at >= 0 && (!best || at < best.at)) best = { at, close, value };
  }
  if (!best)
    fail(c, `"${open}" is not closed; add "${[...closers.keys()].join('" or "')}".`, open, openAt);
  const raw = c.s.slice(textStart, best.at).trim();
  const label = labelText(st, raw, false, c.index + 1, textStart + 1);
  c.i = best.at + best.close.length;
  return { label, value: best.value };
}

/** Reads the diagram keyword after checking the size limits and skipping what may precede it. */
export function readHeader(text: string): MermaidHeader {
  if (text.length > MAX_TEXT_LENGTH) {
    throw new MermaidError(
      `The text has ${text.length} characters; the limit is ${MAX_TEXT_LENGTH}. Split the diagram.`,
      1,
      1,
      '',
    );
  }
  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  lines.forEach((line, index) => {
    if (line.length <= MAX_LINE_LENGTH) return;
    const message = `Line ${index + 1} is longer than ${MAX_LINE_LENGTH} characters; split it.`;
    failAt(index + 1, MAX_LINE_LENGTH + 1, message, charAt(line, MAX_LINE_LENGTH));
  });
  const ignored: MermaidNotice[] = [];
  let index = 0;
  if (lines[0]?.trim() === '---') {
    index = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    if (index < 0) {
      throw new MermaidError(
        'The front matter is not closed; end it with a line "---".',
        1,
        1,
        '---',
      );
    }
    ignored.push({ line: 1, what: 'front matter' });
    index++;
  }
  for (; index < lines.length; index++) {
    const line = lines[index] ?? '';
    const start = line.search(/\S/);
    if (start < 0) continue;
    if (line.startsWith('%%{', start)) {
      const open = index;
      ignored.push({ line: open + 1, what: 'directive' });
      while (!lines[index]?.includes('}%%')) {
        if (++index >= lines.length) {
          throw new MermaidError(
            'The directive is not closed; end it with "}%%".',
            open + 1,
            start + 1,
            '%%{',
          );
        }
      }
      continue;
    }
    if (line.startsWith('%%', start)) {
      ignored.push({ line: index + 1, what: 'comment' });
      continue;
    }
    let end = start;
    while (end < line.length && !/[\s;]/.test(line.charAt(end))) end++;
    const keyword = line.slice(start, end);
    if (!DIAGRAMS.has(keyword)) {
      throw new MermaidError(
        `Only flowchart and sequence diagrams can be imported, found "${keyword}"`,
        index + 1,
        start + 1,
        keyword,
      );
    }
    return { lines, index, start, keyword, ignored };
  }
  throw new MermaidError(
    'The text has no diagram; start it with "flowchart TD" or "sequenceDiagram".',
    1,
    1,
    '',
  );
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
  do readStatements(c, st);
  while (nextLine(c));
  return finish(st, direction);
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

function endStatement(c: Cursor): void {
  skipSpaces(c);
  if (!atStatementEnd(c)) {
    if (c.s.startsWith('%%', c.i)) failComment(c);
    const found = charAt(c.s, c.i);
    fail(c, `Unexpected "${found}"; put each statement on its own line or end it with ";".`, found);
  }
}

function failComment(c: Cursor): never {
  return fail(c, 'A comment needs its own line; move "%%" and what follows to a new line.', '%%');
}

function skipDirective(c: Cursor, st: State): void {
  const line = c.index + 1;
  const open = c.i;
  st.ignored.push({ line, what: 'directive' });
  let from = open + 3;
  while (!c.s.includes('}%%', from)) {
    if (!nextLine(c))
      failAt(line, open + 1, 'The directive is not closed; end it with "}%%".', '%%{');
    from = 0;
  }
  c.i = c.s.length;
}

function readStatements(c: Cursor, st: State): void {
  for (;;) {
    skipSpaces(c);
    if (c.i >= c.s.length) return;
    if (c.s[c.i] === ';') {
      c.i++;
      continue;
    }
    statement(c, st);
    endStatement(c);
  }
}

function statement(c: Cursor, st: State): void {
  const line = c.index + 1;
  if (c.s.startsWith('%%{', c.i)) return skipDirective(c, st);
  if (c.s.startsWith('%%', c.i)) {
    st.ignored.push({ line, what: 'comment' });
    c.i = c.s.length;
    return;
  }
  const start = c.i;
  const word = readId(c);
  const next = c.s[c.i];
  const spaced = next === undefined || next === ' ' || next === '\t' || next === ';';
  skipSpaces(c);
  if (spaced && word === 'subgraph') return openSubgraph(c, st, start);
  // A keyword before a link or "&" names a node, so the link is kept.
  const linked = LINK_STARTS.some((prefix) => c.s.startsWith(prefix, c.i));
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
  if (word === 'accDescr' && c.s[c.i] === '{') return skipBraces(c, st);
  c.i = start;
  nodeStatement(c, st);
}

function skipBraces(c: Cursor, st: State): void {
  const open = c.i;
  const openLine = c.index;
  st.ignored.push({ line: openLine + 1, what: 'accDescr' });
  let close = c.s.indexOf('}', open);
  while (close < 0) {
    if (!nextLine(c))
      failAt(openLine + 1, open + 1, '"accDescr {" is not closed; end it with "}".', '{');
    close = c.s.indexOf('}');
  }
  c.i = close + 1;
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
  const line = c.index + 1;
  const titleStart = c.i;
  let id: string | undefined;
  let title: string;
  if (c.s[c.i] === '"') {
    title = labelText(st, readQuoted(c), true, line, titleStart + 2);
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
      title = labelText(st, c.s.slice(titleStart, c.i).trim(), false, line, titleStart + 1);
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
  const opener = SHAPES.find(([open]) => c.s.startsWith(open, c.i));
  const shaped = opener && readBracketed(c, st, opener[0], opener[1]);
  let node = st.nodes.get(id);
  if (!node) {
    if (st.nodes.size >= MAX_NODES) {
      failAt(line, start + 1, `The diagram has more than ${MAX_NODES} nodes; split it.`, id);
    }
    node = { id, label: id, shape: 'rect' };
    st.nodes.set(id, node);
  }
  if (shaped) {
    node.label = shaped.label;
    node.shape = shaped.value;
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
      ? labelText(st, s.slice(textStart, close).trim(), false, line, textStart + 1)
      : labelText(st, quoted, true, line, quoteAt + 2);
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
  return labelText(st, raw, quoted, line, textStart + 1) || undefined;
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
  const groupEnd = ({ id, line, column }: NodeRef): Subgraph | undefined => {
    const sub = st.byId.get(id);
    if (!sub?.children.length) return sub;
    const message = `Subgraph "${sub.title}" holds other subgraphs, so a link cannot end on it; link to a node or subgraph inside it.`;
    return failAt(line, column, message, id);
  };
  const edges = st.edges.map((e): FlowEdge => {
    const fromSub = groupEnd(e.from);
    const toSub = groupEnd(e.to);
    for (const [sub, end, other] of [
      [fromSub, e.from, e.to],
      [toSub, e.to, e.from],
    ] as const) {
      if (!sub) continue;
      if (sub.nodeIds.includes(other.id)) {
        const message = `A link cannot join subgraph "${sub.title}" to a node inside it; link two nodes instead.`;
        failAt(end.line, end.column, message, sub.id);
      }
      st.approximated.push({
        line: e.line,
        what: `link to subgraph "${sub.title}"`,
        drawnAs: 'arrow to the frame edge; it does not follow the frame',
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
  const isNode = (id: string) => !st.byId.has(id);
  const allNodeIds = (sub: Subgraph): string[] => [
    ...sub.nodeIds,
    ...sub.children.flatMap(allNodeIds),
  ];
  const groups: FlowGroup[] = [];
  const titles: FlowTitle[] = [];
  for (const sub of st.subgraphs) {
    if (!sub.children.length) {
      groups.push({ id: sub.id, title: sub.title, nodeIds: sub.nodeIds.filter(isNode) });
      continue;
    }
    titles.push({ text: sub.title, nodeIds: allNodeIds(sub).filter(isNode) });
    st.approximated.push({
      line: sub.line,
      what: `subgraph "${sub.title}" around another subgraph`,
      drawnAs: 'a title above its nodes',
    });
  }
  return {
    direction,
    nodes: [...st.nodes.values()].filter((node) => isNode(node.id)),
    edges,
    groups,
    titles,
    ignored: st.ignored.sort((a, b) => a.line - b.line),
    approximated: st.approximated.sort((a, b) => a.line - b.line),
  };
}
