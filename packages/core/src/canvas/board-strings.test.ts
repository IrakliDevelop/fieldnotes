import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_A11Y_STRINGS } from './a11y-strings';
import {
  BoardStringsSource,
  DEFAULT_BOARD_STRINGS,
  formatString,
  legacyStrings,
  resolveBoardStrings,
} from './board-strings';
import type { BoardStringsInput } from './board-strings';
import { DEFAULT_PALETTE_STRINGS } from './palette-strings';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveBoardStrings', () => {
  it('falls back per key from a partial table', () => {
    const s = resolveBoardStrings({
      actions: { 'edit.delete': 'Supprimer' },
      a11y: { kinds: { note: 'Nota' } },
      palette: { groups: { zoo: 'Zoo' }, types: { 'zoo:cat': 'Cat' } },
    });
    expect(s.actions['edit.delete']).toBe('Supprimer');
    expect(s.actions['edit.undo']).toBe('Undo');
    expect(s.a11y.kinds.note).toBe('Nota');
    expect(s.a11y.kinds.rectangle).toBe('Rectangle');
    expect([s.palette.groups.zoo, s.palette.groups.edit]).toEqual(['Zoo', 'Edit']);
    expect([s.palette.types['zoo:cat'], s.palette.types.note]).toEqual(['Cat', 'Note']);
  });

  it('puts input over fallback over the defaults (precedence)', () => {
    const s = resolveBoardStrings(
      { a11y: { hint: 'H' } },
      { a11y: { hint: 'old', selectionCleared: 'Vide' }, editor: { placeholder: 'Tapez' } },
    );
    expect([s.a11y.hint, s.a11y.selectionCleared, s.editor.placeholder, s.a11y.undone]).toEqual([
      'H',
      'Vide',
      'Tapez',
      'Undone',
    ]);
  });

  it('skips undefined values (undefined skipped)', () => {
    expect(
      resolveBoardStrings({ a11y: { hint: undefined } }, { a11y: { hint: 'old' } }).a11y.hint,
    ).toBe('old');
  });

  it('keeps unknown actions, tools and extra keys from both layers', () => {
    const s = resolveBoardStrings(
      { extra: { 'acme.a': 'A' }, tools: { highlighter: 'Surligneur' } },
      { extra: { 'acme.b': 'B' } },
    );
    expect([s.extra['acme.a'], s.extra['acme.b'], s.tools.highlighter, s.tools.pencil]).toEqual([
      'A',
      'B',
      'Surligneur',
      'Pencil tool',
    ]);
  });

  it('accepts JSON-only and function tables without casts', () => {
    const fromJson = {
      actions: { 'edit.copy': 'Copier' },
      a11y: { selected: '{count} sélectionnés' },
      extra: { 'vtt.distance': '{feet} pi' },
    } satisfies BoardStringsInput;
    const withFunctions = {
      a11y: {
        selected: ({ count }) => `${String(count)} sélectionnés`,
        deleted: ({ elements, count }) => `${elements} (${String(count)})`,
      },
      names: { layer: ({ n }) => `Calque ${String(n)}` },
      extra: { 'vtt.distance': ({ feet }) => `${String(feet)} pi` },
    } satisfies BoardStringsInput;
    expect(resolveBoardStrings(fromJson).extra['vtt.distance']).toBe('{feet} pi');
    expect(formatString(resolveBoardStrings(withFunctions).names.layer, { n: 2 })).toBe('Calque 2');
  });
});

describe('formatString', () => {
  it('formatString fills, leaves unknown slots and calls functions', () => {
    expect(formatString('{count} items', { count: 3 })).toBe('3 items');
    expect(formatString('{missing}', {})).toBe('{missing}');
    expect(formatString(({ count }: { count: number }) => `n=${String(count)}`, { count: 2 })).toBe(
      'n=2',
    );
  });

  it('formatString reports a throwing function and returns an empty string', () => {
    const reportSpy = vi.fn();
    vi.stubGlobal('reportError', reportSpy);
    const error = new Error('boom');
    expect(
      formatString(() => {
        throw error;
      }, {}),
    ).toBe('');
    expect(reportSpy.mock.calls).toEqual([[error]]);
  });
});

describe('legacyStrings', () => {
  it('legacyStrings maps the old options', () => {
    expect(
      legacyStrings({
        placeholder: 'Écrire',
        a11y: { strings: { hint: 'Aide' } },
        fontSizePresets: [
          { label: 'Petit', size: 14 },
          { label: 'Énorme', size: 40 },
        ],
      }),
    ).toEqual({
      a11y: { hint: 'Aide' },
      editor: { placeholder: 'Écrire', fontSizes: { '14': 'Petit', '40': 'Énorme' } },
    });
    expect(legacyStrings({})).toEqual({});
  });
});

describe('DEFAULT_BOARD_STRINGS', () => {
  it("the defaults are today's English", () => {
    expect(DEFAULT_BOARD_STRINGS.a11y).toBe(DEFAULT_A11Y_STRINGS);
    expect(DEFAULT_BOARD_STRINGS.palette).toBe(DEFAULT_PALETTE_STRINGS);
    expect(Object.keys(DEFAULT_BOARD_STRINGS.actions)).toHaveLength(53);
    expect(Object.keys(DEFAULT_BOARD_STRINGS.tools)).toHaveLength(12);
    expect(Object.keys(DEFAULT_BOARD_STRINGS.keys)).toHaveLength(14);
    expect(Object.keys(DEFAULT_BOARD_STRINGS.help)).toHaveLength(11);
    expect(DEFAULT_BOARD_STRINGS.a11y.description).toBe('{kind}: {text}');
    expect(DEFAULT_BOARD_STRINGS.names).toEqual({ frame: 'Frame', layer: 'Layer {n}' });
  });
});

describe('BoardStringsSource', () => {
  it('set replaces the host table and notifies once with the resolved table', () => {
    const source = new BoardStringsSource({ names: { frame: 'A' } });
    const seen: string[] = [];
    source.onChange((s) => seen.push(s.names.frame));
    source.set({ minimap: { expand: 'Ouvrir' } });
    expect(seen).toEqual(['Frame']);
    expect(source.get().minimap.expand).toBe('Ouvrir');
    expect(source.input()).toEqual({ minimap: { expand: 'Ouvrir' } });
  });

  it('addFallback sits under the host table, fires nothing and is removable', () => {
    const source = new BoardStringsSource({ palette: { close: 'Fermer' } });
    const listener = vi.fn();
    source.onChange(listener);
    const remove = source.addFallback({ palette: { close: 'old', helpTitle: 'Raccourcis' } });
    expect([source.get().palette.close, source.get().palette.helpTitle]).toEqual([
      'Fermer',
      'Raccourcis',
    ]);
    remove();
    expect(source.get().palette.helpTitle).toBe('Keyboard shortcuts');
    expect(listener).not.toHaveBeenCalled();
  });

  it('get returns the same object until the next change', () => {
    const source = new BoardStringsSource();
    expect(source.get()).toBe(source.get());
  });
});
