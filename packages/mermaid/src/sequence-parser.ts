import { MAX_DEPTH, MAX_EDGES, MAX_NODES } from './limits';
import {
  charAt,
  endStatement,
  fail,
  failAt,
  labelText,
  nextLine,
  readHeader,
  readId,
  readStatements,
  skipBraces,
  skipSpaces,
} from './scanner';
import type { Cursor } from './scanner';
import type {
  MermaidApproximation,
  MermaidNotice,
  NotePlacement,
  Sequence,
  SequenceParticipant,
  SequenceRow,
} from './types';

type ArrowRow = readonly [token: string, dashed: boolean, what?: string];

interface Open {
  word: string;
  keyword: string;
  line: number;
  column: number;
  drawn: boolean;
}

interface State {
  participants: Map<string, SequenceParticipant>;
  rows: SequenceRow[];
  count: number;
  stack: Open[];
  actors: Map<string, number>;
  ignored: MermaidNotice[];
  approximated: MermaidApproximation[];
}

const NO_HEAD = 'message without an arrowhead';
const CROSS = 'message with a cross end';
const OPEN_HEAD = 'message with an open arrowhead';
const TWO_HEADS = 'two-headed message';
// Longest first, so "-->>" is not read as "-->".
const ARROWS: readonly ArrowRow[] = [
  ['<<-->>', true, TWO_HEADS],
  ['<<->>', false, TWO_HEADS],
  ['-->>', true],
  ['->>', false],
  ['--x', true, CROSS],
  ['--)', true, OPEN_HEAD],
  ['-->', true, NO_HEAD],
  ['-x', false, CROSS],
  ['-)', false, OPEN_HEAD],
  ['->', false, NO_HEAD],
];
const SPACED = 'A participant name cannot contain spaces; write participant A as Alice Smith.';
const ARROW_CHARS = '-<>=|\\/)(';
const BLOCKS = new Set(['loop', 'alt', 'opt', 'par', 'critical', 'break']);
const SECTIONS = new Map([
  ['else', 'alt'],
  ['and', 'par'],
  ['option', 'critical'],
]);
// Statements whose meaning a static drawing cannot keep, with what to do instead.
const UNSUPPORTED = new Map([
  ['create', 'declare the participant at the top instead.'],
  ['destroy', 'remove the line.'],
  ['links', 'remove the line; participant menus cannot be drawn.'],
  ['link', 'remove the line; participant menus cannot be drawn.'],
  ['properties', 'remove the line.'],
  ['details', 'remove the line.'],
]);

/** Parses a Mermaid sequence diagram; throws `MermaidError` for anything whose meaning it cannot keep. */
export function parseSequence(text: string): Sequence {
  const header = readHeader(text);
  const c: Cursor = {
    lines: header.lines,
    index: header.index,
    s: header.lines[header.index] ?? '',
    i: header.start + header.keyword.length,
  };
  endStatement(c);
  const st: State = {
    participants: new Map(),
    rows: [],
    count: 0,
    stack: [],
    actors: new Map(),
    ignored: header.ignored,
    approximated: [],
  };
  do readStatements(c, st.ignored, (c) => statement(c, st));
  while (nextLine(c));
  const open = st.stack.at(-1);
  if (open) {
    const message = `"${open.word}" is not closed; add "end" after its last line.`;
    failAt(open.line, open.column, message, open.word);
  }
  if (!st.participants.size) {
    const message = 'The diagram has no participants or messages; add one, such as A->>B: Hello.';
    failAt(header.index + 1, header.start + 1, message, header.keyword);
  }
  for (const [id, line] of st.actors) {
    st.approximated.push({ line, what: `actor "${id}"`, drawnAs: 'rectangle' });
  }
  return {
    participants: [...st.participants.values()],
    rows: st.rows,
    ignored: st.ignored.sort((a, b) => a.line - b.line),
    approximated: st.approximated.sort((a, b) => a.line - b.line),
  };
}

function statement(c: Cursor, st: State): void {
  const line = c.index + 1;
  const start = c.i;
  let word = readId(c);
  // As in Mermaid, a name stops before "-x", so A-xB is a cross message.
  const cross = word.indexOf('-x');
  if (cross > 0) {
    word = word.slice(0, cross);
    c.i = start + cross;
  }
  skipSpaces(c);
  const arrow = word ? arrowAt(c) : undefined;
  if (arrow) return message(c, st, word, start, arrow);
  if ((word === 'accTitle' || word === 'accDescr') && c.s[c.i] === ':') {
    st.ignored.push({ line, what: word });
    c.i = c.s.length;
    return;
  }
  if (word === 'accDescr' && c.s[c.i] === '{') return skipBraces(c, st.ignored);
  const keyword = word.toLowerCase();
  const ignore = (what: string) => {
    st.ignored.push({ line, what });
    c.i = textEnd(c);
  };
  switch (keyword) {
    case 'participant':
    case 'actor':
      return declare(c, st, keyword === 'actor');
    case 'note':
      return note(c, st, word, start);
    case 'rect':
    case 'box':
      open(c, st, { word, keyword, line, column: start + 1, drawn: false });
      return ignore(keyword);
    case 'end': {
      const block = st.stack.pop();
      if (!block) fail(c, '"end" has no block to close; remove it.', word, start);
      if (block.drawn) st.rows.push({ kind: 'end', line });
      if (!c.s.startsWith('%%', c.i)) return;
      st.ignored.push({ line, what: 'comment' });
      c.i = c.s.length;
      return;
    }
    case 'activate':
    case 'deactivate':
      return ignore('activation');
    case 'autonumber':
    case 'title':
      return ignore(keyword);
  }
  if (BLOCKS.has(keyword)) {
    count(c, st, start, word);
    open(c, st, { word, keyword, line, column: start + 1, drawn: true });
    st.rows.push({ kind: 'block', keyword, text: readText(c, st), line });
    return;
  }
  const owner = SECTIONS.get(keyword);
  if (owner !== undefined) {
    if (st.stack.at(-1)?.keyword !== owner) {
      fail(c, `"${word}" belongs inside "${owner}"; check the "end" lines above it.`, word, start);
    }
    count(c, st, start, word);
    st.rows.push({ kind: 'section', keyword, text: readText(c, st), line });
    return;
  }
  const unsupported = UNSUPPORTED.get(keyword);
  if (unsupported !== undefined) fail(c, `"${word}" is not supported; ${unsupported}`, word, start);
  if (word) failSpaced(c, start, (c) => arrowAt(c) !== undefined);
  const next = c.s.charAt(c.i);
  if (word && next && ARROW_CHARS.includes(next)) {
    let end = c.i;
    while (end < c.s.length && ARROW_CHARS.includes(c.s.charAt(end))) end++;
    const found = c.s.slice(c.i, end);
    const hint = `Unknown arrow "${found}"; use ->>, -->>, ->, -->, -x, --x, -), --), <<->> or <<-->>.`;
    fail(c, hint, found);
  }
  const found = word || charAt(c.s, start);
  const hint = `Unknown statement "${found}"; write a message such as A->>B: Hello, a participant, a note or a block.`;
  fail(c, hint, found, start);
}

function arrowAt(c: Cursor): ArrowRow | undefined {
  return ARROWS.find(([token]) => c.s.startsWith(token, c.i));
}

/** After a name and its spaces: fails if more words follow and `then` holds after them. */
function failSpaced(c: Cursor, start: number, then: (c: Cursor) => boolean): void {
  const at = c.i;
  let end = at;
  for (let word = readId(c); word && word !== 'as'; word = readId(c)) {
    end = c.i;
    skipSpaces(c);
  }
  c.i = end;
  skipSpaces(c);
  if (end > at && then(c)) fail(c, SPACED, c.s.slice(start, end), start);
  c.i = at;
}

function open(c: Cursor, st: State, block: Open): void {
  if (st.stack.length >= MAX_DEPTH) {
    const message = `Blocks nest more than ${MAX_DEPTH} deep; flatten the outer ones.`;
    fail(c, message, block.word, block.column - 1);
  }
  st.stack.push(block);
}

/** Where the text of a statement ends: at `;` or the line end, but not at the `;` of `#9829;`. */
function textEnd(c: Cursor): number {
  for (let at = c.s.indexOf(';', c.i); at >= 0; at = c.s.indexOf(';', at + 1)) {
    if (!/#[a-z\d]{1,8}$/i.test(c.s.slice(Math.max(c.i, at - 9), at))) return at;
  }
  return c.s.length;
}

/** Reads the rest of the statement as label text. */
function readText(c: Cursor, st: State): string {
  skipSpaces(c);
  const from = c.i;
  c.i = textEnd(c);
  const raw = c.s.slice(from, c.i).trimEnd();
  return labelText(st.approximated, raw, false, c.index + 1, from + 1);
}

function readName(c: Cursor, example: string): [id: string, column: number] {
  const at = c.i;
  const id = readId(c);
  if (!id) fail(c, `Expected a participant name, such as ${example}.`);
  return [id, at + 1];
}

/** Adds a participant the first time it is named; later uses keep its place. */
function use(c: Cursor, st: State, id: string, column: number): SequenceParticipant {
  const found = st.participants.get(id);
  if (found) return found;
  if (st.participants.size >= MAX_NODES) {
    const message = `The diagram has more than ${MAX_NODES} participants; split it.`;
    failAt(c.index + 1, column, message, id);
  }
  const participant = { id, label: id, actor: false };
  st.participants.set(id, participant);
  return participant;
}

/** Counts a message, note, block or section against the limit. */
function count(c: Cursor, st: State, start: number, found: string): void {
  if (st.count++ < MAX_EDGES) return;
  fail(
    c,
    `The diagram has more than ${MAX_EDGES} messages, notes and blocks; split it.`,
    found,
    start,
  );
}

function declare(c: Cursor, st: State, actor: boolean): void {
  const line = c.index + 1;
  skipSpaces(c);
  const [id, column] = readName(c, actor ? 'actor A' : 'participant A');
  const participant = use(c, st, id, column);
  participant.actor = actor;
  if (actor) st.actors.set(id, line);
  else st.actors.delete(id);
  skipSpaces(c);
  failSpaced(c, column - 1, () => true);
  const asAt = c.i;
  if (readId(c) !== 'as') {
    c.i = asAt;
    return;
  }
  skipSpaces(c);
  if (c.i >= textEnd(c)) {
    fail(c, 'Name the alias after "as", such as "participant A as Alice".', 'as', asAt);
  }
  participant.label = readText(c, st);
}

function message(c: Cursor, st: State, from: string, start: number, arrow: ArrowRow): void {
  const line = c.index + 1;
  const [token, dashed, what] = arrow;
  count(c, st, start, from);
  c.i += token.length;
  if (c.s[c.i] === '+' || c.s[c.i] === '-') {
    st.ignored.push({ line, what: 'activation' });
    c.i++;
  }
  skipSpaces(c);
  const [to, toColumn] = readName(c, 'A->>B: Hello');
  skipSpaces(c);
  failSpaced(c, toColumn - 1, (c) => c.s[c.i] === ':');
  if (c.s[c.i] !== ':') fail(c, 'A message needs ":" and its text, such as A->>B: Hello.');
  c.i++;
  const label = readText(c, st);
  use(c, st, from, start + 1);
  use(c, st, to, toColumn);
  st.rows.push({ kind: 'message', from, to, label, dashed, line });
  if (what !== undefined) {
    const drawnAs = what === TWO_HEADS ? 'one-headed arrow' : 'arrow';
    st.approximated.push({ line, what, drawnAs });
  }
}

function note(c: Cursor, st: State, word: string, start: number): void {
  const line = c.index + 1;
  skipSpaces(c);
  const placeAt = c.i;
  const side = readId(c).toLowerCase();
  let placement: NotePlacement = 'over';
  if (side === 'left' || side === 'right') {
    skipSpaces(c);
    if (readId(c).toLowerCase() === 'of') placement = side === 'left' ? 'left of' : 'right of';
    else c.i = placeAt;
  }
  if (side !== 'over' && placement === 'over') {
    fail(
      c,
      'Expected "left of", "right of" or "over" after "Note".',
      charAt(c.s, placeAt),
      placeAt,
    );
  }
  count(c, st, start, word);
  skipSpaces(c);
  const names = [readName(c, 'Note over A: Hello')];
  skipSpaces(c);
  if (placement === 'over' && c.s[c.i] === ',') {
    c.i++;
    skipSpaces(c);
    names.push(readName(c, 'Note over A,B: Hello'));
    skipSpaces(c);
  }
  if (c.s[c.i] !== ':') fail(c, 'A note needs ":" and its text, such as Note over A: Hello.');
  c.i++;
  const text = readText(c, st);
  const ids = [...new Set(names.map(([id, column]) => use(c, st, id, column).id))];
  st.rows.push({ kind: 'note', placement, ids, text, line });
}
