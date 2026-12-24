import { describe, expect, it } from 'vitest';
import { MermaidError } from './errors';
import { parseSequence } from './sequence-parser';

const parse = (body: string) => parseSequence(`sequenceDiagram\n${body}`);
const ids = (body: string) => parse(body).participants.map((p) => p.id);

function rejection(text: string) {
  try {
    parseSequence(text);
  } catch (error) {
    if (!(error instanceof MermaidError)) throw error;
    return { message: error.message, line: error.line, column: error.column, found: error.found };
  }
  throw new Error(`accepted: ${text}`);
}

const NO_HEAD = { what: 'message without an arrowhead', drawnAs: 'arrow' };
const CROSS = { what: 'message with a cross end', drawnAs: 'arrow' };
const OPEN = { what: 'message with an open arrowhead', drawnAs: 'arrow' };
const TWO = { what: 'two-headed message', drawnAs: 'one-headed arrow' };
const message = (from: string, to: string, label: string, line: number, dashed = false) => ({
  kind: 'message',
  from,
  to,
  label,
  dashed,
  line,
});

describe('parseSequence messages', () => {
  it.each([
    ['->>', false, []],
    ['-->>', true, []],
    ['->', false, [NO_HEAD]],
    ['-->', true, [NO_HEAD]],
    ['-x', false, [CROSS]],
    ['--x', true, [CROSS]],
    ['-)', false, [OPEN]],
    ['--)', true, [OPEN]],
    ['<<->>', false, [TWO]],
    ['<<-->>', true, [TWO]],
  ])('reads %s from Bob to Alice, in either spacing', (arrow, dashed, approximated) => {
    for (const text of [`Bob${arrow}Alice: Hi there`, `  Bob ${arrow} Alice:Hi there  `]) {
      const seq = parse(text);
      expect(seq.participants).toEqual([
        { id: 'Bob', label: 'Bob' },
        { id: 'Alice', label: 'Alice' },
      ]);
      expect(seq.rows).toEqual([message('Bob', 'Alice', 'Hi there', 2, dashed)]);
      expect(seq.approximated).toEqual(approximated.map((a) => ({ line: 2, ...a })));
    }
  });

  it('keeps the participants in order of first use', () => {
    expect(ids('participant C\nA->>B: x\nB->>C: y\nNote over D: z\nE->>A: w')).toEqual([
      'C',
      'A',
      'B',
      'D',
      'E',
    ]);
  });

  it('reads hyphens and dots inside names, but not before x of a cross', () => {
    expect(parse('API-Gateway->>db.main: q').rows).toEqual([
      message('API-Gateway', 'db.main', 'q', 2),
    ]);
    expect(parse('A-xB: q\nA--xB: r').rows).toEqual([
      message('A', 'B', 'q', 2),
      message('A', 'B', 'r', 3, true),
    ]);
  });

  it('reads a message to itself', () => {
    const seq = parse('A->>A: think');
    expect(seq.participants.map((p) => p.id)).toEqual(['A']);
    expect(seq.rows).toEqual([message('A', 'A', 'think', 2)]);
  });

  it('decodes message text as labels and keeps text after the first colon', () => {
    expect(parse('A->>B: a<br>b: c #9829; #lt;b#gt;').rows).toEqual([
      message('A', 'B', 'a\nb: c ♥ <b>', 2),
    ]);
    expect(parse('A->>B:').rows).toEqual([message('A', 'B', '', 2)]);
    expect(parse('A->>B: one; B->>A: two').rows).toEqual([
      message('A', 'B', 'one', 2),
      message('B', 'A', 'two', 2),
    ]);
  });

  it('lists activation and autonumber as ignored', () => {
    const seq = parse(
      'autonumber\nA->>+B: hi\nactivate A\nB-->>-A: ok\ndeactivate A\nautonumber 10 5',
    );
    expect(seq.rows).toEqual([message('A', 'B', 'hi', 3), message('B', 'A', 'ok', 5, true)]);
    expect(seq.ignored).toEqual([
      { line: 2, what: 'autonumber' },
      { line: 3, what: 'activation' },
      { line: 4, what: 'activation' },
      { line: 5, what: 'activation' },
      { line: 6, what: 'activation' },
      { line: 7, what: 'autonumber' },
    ]);
  });
});

describe('parseSequence participants', () => {
  it('reads aliases, actors and a later alias for a participant already used', () => {
    const seq = parse(
      'participant A as Alice<br>Smith\nactor U as User\nparticipant B\nA->>C: x\nparticipant C as Carol',
    );
    expect(seq.participants).toEqual([
      { id: 'A', label: 'Alice\nSmith' },
      { id: 'U', label: 'User' },
      { id: 'B', label: 'B' },
      { id: 'C', label: 'Carol' },
    ]);
    expect(seq.approximated).toEqual([{ line: 3, what: 'actor "U"', drawnAs: 'rectangle' }]);
  });

  it('keeps participants declared in a box and lists the box', () => {
    const seq = parse('box Aqua Team\nparticipant A\nactor B\nend\nA->>B: x');
    expect(seq.participants.map((p) => p.id)).toEqual(['A', 'B']);
    expect(seq.rows).toEqual([message('A', 'B', 'x', 6)]);
    expect(seq.ignored).toEqual([{ line: 2, what: 'box' }]);
  });

  it('keeps names that are not plain object keys', () => {
    expect(ids('__proto__->>constructor: x')).toEqual(['__proto__', 'constructor']);
  });
});

describe('parseSequence notes', () => {
  it.each([
    ['Note left of A: t', 'left of', ['A']],
    ['Note right of A: t', 'right of', ['A']],
    ['Note over A: t', 'over', ['A']],
    ['note over A,B: t', 'over', ['A', 'B']],
    ['Note over B , A : t', 'over', ['B', 'A']],
    ['Note over A,A: t', 'over', ['A']],
  ])('reads %j', (text, placement, noteIds) => {
    const seq = parse(text);
    expect(seq.rows).toEqual([{ kind: 'note', placement, ids: noteIds, text: 't', line: 2 }]);
    expect(seq.participants.map((p) => p.id)).toEqual([...new Set(noteIds)]);
  });
});

describe('parseSequence blocks', () => {
  it('reads each block, its sections and nesting', () => {
    const seq = parse(
      [
        'loop every minute',
        'alt ok',
        'A->>B: x',
        'else not ok',
        'opt',
        'par one',
        'and two',
        'end',
        'end',
        'end',
        'end',
        'critical c',
        'option o',
        'end',
        'break stop',
        'end',
      ].join('\n'),
    );
    expect(seq.rows.map((r) => ('keyword' in r ? [r.kind, r.keyword, r.text] : [r.kind]))).toEqual([
      ['block', 'loop', 'every minute'],
      ['block', 'alt', 'ok'],
      ['message'],
      ['section', 'else', 'not ok'],
      ['block', 'opt', ''],
      ['block', 'par', 'one'],
      ['section', 'and', 'two'],
      ['end'],
      ['end'],
      ['end'],
      ['end'],
      ['block', 'critical', 'c'],
      ['section', 'option', 'o'],
      ['end'],
      ['block', 'break', 'stop'],
      ['end'],
    ]);
  });

  it('drops a rect but keeps its content inside the block around it', () => {
    const seq = parse('loop L\nrect rgb(0, 0, 255)\nA->>B: x\nend\nend');
    expect(seq.rows).toEqual([
      { kind: 'block', keyword: 'loop', text: 'L', line: 2 },
      message('A', 'B', 'x', 4),
      { kind: 'end', line: 6 },
    ]);
    expect(seq.ignored).toEqual([{ line: 3, what: 'rect' }]);
  });

  it('accepts blocks nested 8 deep', () => {
    const seq = parse(`${'loop\n'.repeat(8)}A->>B: x\n${'end\n'.repeat(8)}`);
    expect(seq.rows.filter((r) => r.kind === 'block')).toHaveLength(8);
  });

  it('lists comments, title and accessibility text as ignored', () => {
    const seq = parse('%% c\ntitle Hi\naccTitle: t\naccDescr: d\nA->>B: x %% not a comment');
    expect(seq.rows).toEqual([message('A', 'B', 'x %% not a comment', 6)]);
    expect(seq.ignored).toEqual([
      { line: 2, what: 'comment' },
      { line: 3, what: 'title' },
      { line: 4, what: 'accTitle' },
      { line: 5, what: 'accDescr' },
    ]);
  });
});

describe('parseSequence rejections', () => {
  it.each([
    ['create participant A', 2, 1, 'create'],
    ['A->>B: x\ndestroy B', 3, 1, 'destroy'],
    ['links A: {"x": "https://e.com"}', 2, 1, 'links'],
    ['link A: x @ https://e.com', 2, 1, 'link'],
    ['properties A: {}', 2, 1, 'properties'],
    ['A->>B: x\n  hello there', 3, 3, 'hello'],
    ['A=>B: x', 2, 2, '=>'],
    ['A-|\\B: x', 2, 2, '-|\\'],
    ['A->>B', 2, 6, ''],
    ['A->>B x', 2, 7, 'x'],
    ['A->>: x', 2, 5, ':'],
    ['loop x\nA->>B: y', 2, 1, 'loop'],
    ['loop\nalt', 3, 1, 'alt'],
    ['A->>B: y\nend', 3, 1, 'end'],
    ['else x', 2, 1, 'else'],
    ['loop\nelse x\nend', 3, 1, 'else'],
    ['alt\nloop\nelse\nend\nend', 4, 1, 'else'],
    ['and x', 2, 1, 'and'],
    ['alt\nand x\nend', 3, 1, 'and'],
    ['option x', 2, 1, 'option'],
    ['participant', 2, 12, ''],
    ['participant A as', 2, 15, 'as'],
    ['participant John Doe', 2, 13, 'John Doe'],
    ['actor John Q Doe as J', 2, 7, 'John Q Doe'],
    ['Alice Smith->>Bob: hi', 2, 1, 'Alice Smith'],
    ['A->>Bob Smith: hi', 2, 5, 'Bob Smith'],
    ['Note A: t', 2, 6, 'A'],
    ['Note over : t', 2, 11, ':'],
    ['Note over A', 2, 12, ''],
    ['Note left of A,B: t', 2, 15, ','],
    ['sequenceDiagram', 2, 1, 'sequenceDiagram'],
    [`${'loop\n'.repeat(9)}${'end\n'.repeat(9)}`, 10, 1, 'loop'],
  ])('rejects %j at its line and column', (body, line, column, found) => {
    expect(rejection(`sequenceDiagram\n${body}`)).toMatchObject({ line, column, found });
  });

  it.each([
    ['create participant A', 'create'],
    ['A->>B: x\ndestroy B', 'destroy'],
    ['links A: {}', 'links'],
    ['hello', 'Unknown statement "hello"'],
    ['foo bar', 'Unknown statement "foo"'],
    [
      'Alice Smith->>Bob: hi',
      'A participant name cannot contain spaces; write participant A as Alice Smith.',
    ],
    ['A=>B: x', 'Unknown arrow "=>"; use ->>, -->>, ->, -->, -x, --x, -), --), <<->> or <<-->>.'],
    ['A->>B', 'A message needs ":" and its text, such as A->>B: Hello.'],
    ['loop x', '"loop" is not closed; add "end" after its last line.'],
    ['end', '"end" has no block to close; remove it.'],
    ['else', '"else" belongs inside "alt"'],
    ['and', '"and" belongs inside "par"'],
    ['option', '"option" belongs inside "critical"'],
    ['', 'The diagram has no participants or messages; add one, such as A->>B: Hello.'],
  ])('says what to do for %j', (body, part) => {
    expect(rejection(`sequenceDiagram\n${body}`).message).toContain(part);
  });

  it('refuses a diagram with only comments, at the header', () => {
    expect(rejection('%% a\n  sequenceDiagram\n%% b\nautonumber')).toMatchObject({
      line: 2,
      column: 3,
      found: 'sequenceDiagram',
    });
  });
});

describe('parseSequence limits', () => {
  it('says a long line is too long without repeating its number', () => {
    expect(rejection(`sequenceDiagram\n${'A'.repeat(2_001)}`)).toMatchObject({
      message: 'The line is longer than 2000 characters; split it.',
      line: 2,
      column: 2_001,
    });
  });

  it('names what the row limit counts', () => {
    expect(rejection(`sequenceDiagram\n${'A->>B: x\n'.repeat(501)}`).message).toBe(
      'The diagram has more than 500 messages, notes, blocks and block sections (else, and, option) together; split it.',
    );
  });

  const people = (n: number) => Array.from({ length: n }, (_, i) => `participant P${i}`).join('\n');

  it.each([
    ['participant count', people(501), 502, 13],
    ['message count', 'A->>B: x\n'.repeat(501), 502, 1],
    ['message and note count', 'A->>B: x\nNote over A: n\n'.repeat(251), 502, 1],
    ['block count', 'loop\nend\n'.repeat(501), 1_002, 1],
    ['section count', `alt\n${'else\n'.repeat(500)}end`, 502, 1],
    ['label', `A->>B: ${'x'.repeat(501)}`, 2, 8],
    ['alias', `participant A as ${'x'.repeat(501)}`, 2, 18],
    ['id', `${'A'.repeat(129)}->>B: x`, 2, 1],
  ])('rejects a diagram over the %s limit', (_, body, line, column) => {
    expect(rejection(`sequenceDiagram\n${body}`)).toMatchObject({ line, column });
  });

  it('accepts exactly the limits', () => {
    expect(parse(people(500)).participants).toHaveLength(500);
    expect(parse('A->>B: x\n'.repeat(500)).rows).toHaveLength(500);
    expect(parse(`A->>B: x\n${'loop\nend\n'.repeat(499)}`).rows).toHaveLength(999);
    expect(parse(`A->>B: ${'x'.repeat(500)}`).rows).toEqual([
      message('A', 'B', 'x'.repeat(500), 2),
    ]);
  });

  it.each(['-', '<', ':', ' ', 'A'])('finishes 50,000 characters of %j under 500 ms', (char) => {
    for (const prefix of ['', 'A', 'A->>B: ', 'Note over ', 'loop ']) {
      const line = prefix + char.repeat(1_999 - prefix.length);
      const lines = Array.from({ length: 24 }, () => line).join('\n');
      const start = performance.now();
      try {
        parseSequence(`sequenceDiagram\n${lines}`);
      } catch (error) {
        if (!(error instanceof MermaidError)) throw error;
      }
      expect(performance.now() - start).toBeLessThan(500);
    }
  });

  const long = (line: string) => Array.from({ length: 24 }, () => line).join('\n');
  it.each([
    ['an unclosed accDescr', `accDescr {\n${long('x'.repeat(1_999))}`],
    ['an unclosed directive', `%%{\n${long('x'.repeat(1_999))}`],
    ['messages', long('A->>B:x;'.repeat(249))],
    ['notes', long('Note over A:x;'.repeat(142))],
    ['blocks', long('loop;end;'.repeat(222))],
    ['open blocks', long('loop;'.repeat(399))],
    ['sections', `alt\n${long('else;'.repeat(399))}`],
    ['spaced names', long('A '.repeat(999))],
  ])('finishes a whole text of %s under 500 ms', (_, body) => {
    const start = performance.now();
    try {
      parseSequence(`sequenceDiagram\n${body}`);
    } catch (error) {
      if (!(error instanceof MermaidError)) throw error;
    }
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('parseSequence comments and actors', () => {
  it('lists a comment after "end" as ignored', () => {
    const seq = parse('loop\nA->>B: x\nend %% done');
    expect(seq.rows.at(-1)).toEqual({ kind: 'end', line: 4 });
    expect(seq.ignored).toEqual([{ line: 4, what: 'comment' }]);
  });

  it('lists an actor only when its last declaration is an actor', () => {
    expect(parse('actor A\nparticipant A\nA->>B: x').approximated).toEqual([]);
    expect(parse('participant A\nactor A as Ann\nA->>B: x').approximated).toEqual([
      { line: 3, what: 'actor "A"', drawnAs: 'rectangle' },
    ]);
  });
});
