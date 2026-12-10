import { describe, expect, it } from 'vitest';
import { DEFAULT_UI_STRINGS } from './strings';

describe('DEFAULT_UI_STRINGS.libraryImported', () => {
  it.each([
    [1, 0, 'Imported 1 item'],
    [0, 0, 'Imported 0 items'],
    [3, 0, 'Imported 3 items'],
    [2, 1, 'Imported 2 items; 1 element skipped'],
    [1, 4, 'Imported 1 item; 4 elements skipped'],
  ])('count %i, skipped %i reads %s', (count, skipped, text) => {
    const entry = DEFAULT_UI_STRINGS.libraryImported;
    expect(typeof entry === 'function' ? entry({ count, skipped }) : entry).toBe(text);
  });
});
