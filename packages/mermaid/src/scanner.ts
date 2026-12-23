import { MermaidError } from './errors';
import { MAX_ID_LENGTH, MAX_LABEL_LENGTH, MAX_LINE_LENGTH, MAX_TEXT_LENGTH } from './limits';
import type { MermaidApproximation, MermaidNotice } from './types';

/** A position in the text: `s` is line `index` (0-based), `i` the offset in it. */
export interface Cursor {
  lines: string[];
  index: number;
  s: string;
  i: number;
}

/** Where the diagram keyword stands, after front matter, comments and directives. */
interface MermaidHeader {
  lines: string[];
  index: number;
  start: number;
  keyword: string;
  ignored: MermaidNotice[];
}

const DIAGRAMS = new Set(['graph', 'flowchart', 'flowchart-elk', 'sequenceDiagram']);
const ENTITIES = new Map([
  ['quot', '"'],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
]);
const ID_CHAR = /[\p{L}\p{M}\p{N}_]/u;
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

/** The whole character at `i`, so a report never holds half a surrogate pair. */
export function charAt(s: string, i: number): string {
  const code = s.codePointAt(i);
  if (code === undefined) return '';
  const previous = code >= 0xdc00 && code <= 0xdfff ? s.codePointAt(i - 1) : undefined;
  return String.fromCodePoint(previous !== undefined && previous > 0xffff ? previous : code);
}

/** Throws a `MermaidError` at a 1-based line and column. */
export function failAt(line: number, column: number, message: string, found: string): never {
  throw new MermaidError(message, line, column, found);
}

/** Throws a `MermaidError` on the cursor's line, at its offset unless `at` is given. */
export function fail(c: Cursor, message: string, found = charAt(c.s, c.i), at = c.i): never {
  return failAt(c.index + 1, at + 1, message, found);
}

export function skipSpaces(c: Cursor): void {
  while (c.s[c.i] === ' ' || c.s[c.i] === '\t') c.i++;
}

export function atStatementEnd(c: Cursor): boolean {
  return c.i >= c.s.length || c.s[c.i] === ';';
}

/** Moves to the next `;` or line end outside quotes. */
export function skipToStatementEnd(c: Cursor): void {
  while (!atStatementEnd(c)) {
    if (c.s[c.i] === '"') readQuoted(c);
    else c.i++;
  }
}

export function nextLine(c: Cursor): boolean {
  if (c.index + 1 >= c.lines.length) return false;
  c.index++;
  c.s = c.lines[c.index] ?? '';
  c.i = 0;
  return true;
}

export function failComment(c: Cursor): never {
  return fail(c, 'A comment needs its own line; move "%%" and what follows to a new line.', '%%');
}

/** Checks that the statement ended, at `;` or the line end. */
export function endStatement(c: Cursor): void {
  skipSpaces(c);
  if (atStatementEnd(c)) return;
  if (c.s.startsWith('%%', c.i)) failComment(c);
  const found = charAt(c.s, c.i);
  fail(c, `Unexpected "${found}"; put each statement on its own line or end it with ";".`, found);
}

function skipDirective(c: Cursor, ignored: MermaidNotice[]): void {
  const line = c.index + 1;
  const open = c.i;
  ignored.push({ line, what: 'directive' });
  let from = open + 3;
  while (!c.s.includes('}%%', from)) {
    if (!nextLine(c)) {
      failAt(line, open + 1, 'The directive is not closed; end it with "}%%".', '%%{');
    }
    from = 0;
  }
  c.i = c.s.length;
}

/** Reads the statements of the rest of the line, skipping comments and directives. */
export function readStatements(
  c: Cursor,
  ignored: MermaidNotice[],
  statement: (c: Cursor) => void,
): void {
  for (;;) {
    skipSpaces(c);
    if (c.i >= c.s.length) return;
    if (c.s[c.i] === ';') {
      c.i++;
    } else if (c.s.startsWith('%%{', c.i)) {
      skipDirective(c, ignored);
    } else if (c.s.startsWith('%%', c.i)) {
      ignored.push({ line: c.index + 1, what: 'comment' });
      c.i = c.s.length;
    } else {
      statement(c);
      endStatement(c);
    }
  }
}

/**
 * Skips and lists `accTitle: …`, `accDescr: …` and `accDescr { … }` (over several lines if need
 * be) after `word`; false when none starts there.
 */
export function skipAccessibility(c: Cursor, word: string, ignored: MermaidNotice[]): boolean {
  if ((word === 'accTitle' || word === 'accDescr') && c.s[c.i] === ':') {
    ignored.push({ line: c.index + 1, what: word });
    c.i = c.s.length;
    return true;
  }
  if (word !== 'accDescr' || c.s[c.i] !== '{') return false;
  const open = c.i;
  const openLine = c.index;
  ignored.push({ line: openLine + 1, what: 'accDescr' });
  let close = c.s.indexOf('}', open);
  while (close < 0) {
    if (!nextLine(c)) {
      failAt(openLine + 1, open + 1, '"accDescr {" is not closed; end it with "}".', '{');
    }
    close = c.s.indexOf('}');
  }
  c.i = close + 1;
  return true;
}

function idCharLength(s: string, i: number): number {
  const code = s.codePointAt(i);
  if (code === undefined) return 0;
  const char = String.fromCodePoint(code);
  return ID_CHAR.test(char) ? char.length : 0;
}

/** Reads letters and digits of any script, `_`, and `-` or `.` between them. */
export function readId(c: Cursor): string {
  const start = c.i;
  for (;;) {
    const length = idCharLength(c.s, c.i);
    const joiner = c.s[c.i] === '-' || c.s[c.i] === '.';
    if (length) c.i += length;
    else if (joiner && c.i > start && idCharLength(c.s, c.i + 1)) c.i++;
    else return c.s.slice(start, c.i);
    if (c.i - start > MAX_ID_LENGTH) {
      const message = `An id is longer than ${MAX_ID_LENGTH} characters; shorten it.`;
      fail(c, message, c.s.slice(start, c.i), start);
    }
  }
}

/** Reads a quoted text, which may span lines; each continuation line is trimmed. */
export function readQuoted(c: Cursor): string {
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

/** Turns raw label text into plain text, listing what it drew differently in `approximated`. */
export function labelText(
  approximated: MermaidApproximation[],
  raw: string,
  quoted: boolean,
  line: number,
  column: number,
): string {
  if (raw.length > MAX_LABEL_LENGTH) {
    failAt(line, column, `A label is longer than ${MAX_LABEL_LENGTH} characters; shorten it.`, raw);
  }
  let text = raw;
  if (quoted && text.length >= 2 && text.startsWith('`') && text.endsWith('`')) {
    text = text.slice(1, -1);
    approximated.push({ line, what: 'markdown label', drawnAs: 'plain text' });
  }
  // Tags go before entities, so an encoded "#lt;b#gt;" stays text.
  const stripped = stripFormatTags(text);
  if (stripped !== text)
    approximated.push({ line, what: 'formatting tags', drawnAs: 'plain text' });
  return decodeLabel(stripped);
}

/** A cursor just after the diagram keyword. */
export function afterHeader(header: MermaidHeader): Cursor {
  const { lines, index, start, keyword } = header;
  return { lines, index, s: lines[index] ?? '', i: start + keyword.length };
}

/** Reads the diagram keyword after checking the size limits and skipping what may precede it. */
export function readHeader(text: string): MermaidHeader {
  if (text.length > MAX_TEXT_LENGTH) {
    const message = `The text has ${text.length} characters; the limit is ${MAX_TEXT_LENGTH}. Split the diagram.`;
    failAt(1, 1, message, '');
  }
  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  lines.forEach((line, index) => {
    if (line.length <= MAX_LINE_LENGTH) return;
    const message = `Line ${index + 1} is longer than ${MAX_LINE_LENGTH} characters; split it.`;
    failAt(index + 1, MAX_LINE_LENGTH + 1, message, charAt(line, MAX_LINE_LENGTH));
  });
  const ignored: MermaidNotice[] = [];
  const c: Cursor = { lines, index: 0, s: lines[0] ?? '', i: 0 };
  let more = true;
  if (c.s.trim() === '---') {
    do {
      if (!nextLine(c)) {
        failAt(1, 1, 'The front matter is not closed; end it with a line "---".', '---');
      }
    } while (c.s.trim() !== '---');
    ignored.push({ line: 1, what: 'front matter' });
    more = nextLine(c);
  }
  for (; more; more = nextLine(c)) {
    const start = c.s.search(/\S/);
    if (start < 0) continue;
    c.i = start;
    if (c.s.startsWith('%%{', start)) {
      skipDirective(c, ignored);
      continue;
    }
    if (c.s.startsWith('%%', start)) {
      ignored.push({ line: c.index + 1, what: 'comment' });
      continue;
    }
    while (c.i < c.s.length && !/[\s;]/.test(c.s.charAt(c.i))) c.i++;
    const keyword = c.s.slice(start, c.i);
    if (!DIAGRAMS.has(keyword)) {
      const message = `Only flowchart and sequence diagrams can be imported, found "${keyword}"`;
      fail(c, message, keyword, start);
    }
    return { lines, index: c.index, start, keyword, ignored };
  }
  return failAt(
    1,
    1,
    'The text has no diagram; start it with "flowchart TD" or "sequenceDiagram".',
    '',
  );
}
