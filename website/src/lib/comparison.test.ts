import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOME_COLUMNS, HOME_OTHER_COLUMNS, isExternal, parseComparison } from './comparison';

type Overrides = Record<string, string | undefined>;

const doc = (
  tldraw: Overrides = {},
  fieldNotes: Overrides = {},
  row: Record<string, unknown> = {},
) => ({
  checkedOn: '2026-10-20',
  columns: ['Field Notes', 'tldraw', 'Excalidraw', 'Quickdraw'],
  rows: [
    {
      id: 'licence',
      label: 'Licence and cost',
      home: true,
      cells: {
        'Field Notes': { text: 'MIT.', href: '/docs/getting-started/', ...fieldNotes },
        tldraw: {
          text: 'Needs a licence key in production.',
          source: 'https://tldraw.dev/community/license',
          checkedOn: '2026-10-20',
          ...tldraw,
        },
      },
      ...row,
    },
  ],
});

describe('parseComparison', () => {
  it('accepts content/comparison.json with its rows in order', () => {
    const json: unknown = JSON.parse(
      readFileSync(new URL('../../content/comparison.json', import.meta.url), 'utf8'),
    );

    const comparison = parseComparison(json);

    expect(comparison.rows.map((row) => [row.id, row.cells['Field Notes'].href])).toEqual([
      ['licence', 'https://github.com/IrakliDevelop/fieldnotes/blob/master/LICENSE'],
      ['framework', '/docs/getting-started/'],
      ['sync', '/docs/multiplayer/'],
      ['read-filtering', '/docs/multiplayer/#send-each-person-only-what-they-may-see'],
      ['html', '/docs/html-elements/'],
      ['tabletop', '/docs/tabletop-maps/'],
      ['bundle', 'https://bundlephobia.com/package/@fieldnotes/core'],
      ['input', '/docs/tools-and-input/#mouse-touch-and-pen'],
      ['interface', '/docs/tools-and-input/#switch-tools-from-your-toolbar'],
      ['text', 'https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/core/README.md'],
      ['export', '/docs/export/'],
      ['frames', '/docs/tools-and-input/#frames'],
      ['layers', '/docs/layers/'],
      ['presentation', '/docs/tools-and-input/#presentation'],
      ['project', 'https://github.com/IrakliDevelop/fieldnotes'],
    ]);
    expect(comparison.rows.filter((row) => row.home).map((row) => row.id)).toEqual([
      'licence',
      'framework',
      'sync',
      'read-filtering',
      'html',
      'tabletop',
    ]);
    expect(comparison.columns).toEqual(['Field Notes', 'tldraw', 'Excalidraw', 'Quickdraw']);
  });

  it('throws on columns in the wrong order', () => {
    const json = { ...doc(), columns: ['Field Notes', 'tldraw', 'Quickdraw', 'Excalidraw'] };

    expect(() => parseComparison(json)).toThrow(
      'columns must be Field Notes, tldraw, Excalidraw, Quickdraw',
    );
  });

  it('keeps a sourced Quickdraw cell', () => {
    const quickdraw = {
      text: 'MIT.',
      source: 'https://github.com/quickdrawjs/quickdraw',
      checkedOn: '2026-12-07',
    };
    const json = doc(
      {},
      {},
      { cells: { 'Field Notes': { text: 'MIT.', href: '/docs/' }, Quickdraw: quickdraw } },
    );

    expect(parseComparison(json).rows[0]?.cells.Quickdraw).toEqual(quickdraw);
  });

  it.each([
    [{ source: undefined }, 'licence/Quickdraw: source must be an https URL'],
    [{ checkedOn: '7 December 2026' }, 'licence/Quickdraw: checkedOn must be YYYY-MM-DD'],
  ])('throws on a Quickdraw cell with %o', (override, message) => {
    const quickdraw = {
      text: 'MIT.',
      source: 'https://github.com/quickdrawjs/quickdraw',
      checkedOn: '2026-12-07',
      ...override,
    };
    const json = doc(
      {},
      {},
      { cells: { 'Field Notes': { text: 'MIT.', href: '/docs/' }, Quickdraw: quickdraw } },
    );

    expect(() => parseComparison(json)).toThrow(message);
  });

  it('leaves Quickdraw out of the home table columns', () => {
    expect(HOME_COLUMNS).toEqual(['Field Notes', 'tldraw', 'Excalidraw']);
    expect(HOME_OTHER_COLUMNS).toEqual(['tldraw', 'Excalidraw']);
  });

  it('keeps a sourced cell and allows an absent one', () => {
    const { cells } = parseComparison(doc()).rows[0] ?? {};

    expect(cells?.tldraw?.source).toBe('https://tldraw.dev/community/license');
    expect(cells?.Excalidraw).toBeUndefined();
  });

  it('throws on a cell without a source', () => {
    expect(() => parseComparison(doc({ source: undefined }))).toThrow(
      'licence/tldraw: source must be an https URL',
    );
  });

  it('throws on an http source', () => {
    expect(() => parseComparison(doc({ source: 'http://tldraw.dev/' }))).toThrow(
      'licence/tldraw: source must be an https URL',
    );
  });

  it('throws on a cell without an ISO checkedOn', () => {
    expect(() => parseComparison(doc({ checkedOn: '20 October 2026' }))).toThrow(
      'licence/tldraw: checkedOn must be YYYY-MM-DD',
    );
  });

  it.each(['✓', '✔', '✕', '✗', '✘'])('throws on the glyph %s in a cell', (glyph) => {
    expect(() => parseComparison(doc({ text: `${glyph} yes` }))).toThrow(
      'licence/tldraw: no check or cross glyphs',
    );
  });

  it('throws on a glyph in a Field Notes cell', () => {
    expect(() => parseComparison(doc({}, { text: 'MIT ✓' }))).toThrow(
      'licence/Field Notes: no check or cross glyphs',
    );
  });

  it('accepts the repository LICENSE as a Field Notes href', () => {
    const href = 'https://github.com/IrakliDevelop/fieldnotes/blob/master/LICENSE';

    expect(parseComparison(doc({}, { href })).rows[0]?.cells['Field Notes'].href).toBe(href);
  });

  it('keeps the home flag of a row', () => {
    expect(parseComparison(doc()).rows[0]?.home).toBe(true);
  });

  it('throws on a row without a boolean home flag', () => {
    expect(() => parseComparison(doc({}, {}, { home: undefined }))).toThrow(
      /licence: home must be true or false/,
    );
    expect(() => parseComparison(doc({}, {}, { home: 'yes' }))).toThrow(
      /home must be true or false/,
    );
  });

  it('accepts the roadmap, the repository and the Bundlephobia page as a Field Notes href', () => {
    for (const href of [
      '/roadmap/',
      'https://github.com/IrakliDevelop/fieldnotes',
      'https://github.com/IrakliDevelop/fieldnotes/blob/master/packages/core/README.md',
      'https://bundlephobia.com/package/@fieldnotes/core',
    ]) {
      expect(() => parseComparison(doc({}, { href }))).not.toThrow();
    }
  });

  it('throws on any other Field Notes href', () => {
    for (const href of [
      '/playground/',
      'https://example.com/',
      'https://github.com/tldraw/tldraw',
      'https://github.com/IrakliDevelop/fieldnotes-other',
      'docs/layers/',
      '',
    ]) {
      expect(() => parseComparison(doc({}, { href }))).toThrow(
        /href must be a docs page, \/roadmap\/, the repository or the Bundlephobia page/,
      );
    }
  });

  it('tells external hrefs from site paths', () => {
    expect(isExternal('https://github.com/IrakliDevelop/fieldnotes')).toBe(true);
    expect(isExternal('/docs/layers/')).toBe(false);
  });
});
