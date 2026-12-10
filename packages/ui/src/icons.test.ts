import { describe, expect, it } from 'vitest';
import { createIcon, registerIcons } from './icons';

describe('icons', () => {
  it('createIcon returns null for an unknown id', () => {
    expect(createIcon('nope', document)).toBeNull();
  });

  it('createIcon ignores inherited object keys', () => {
    expect(createIcon('toString', document)).toBeNull();
    registerIcons({ own: 'M0 0h1' });
    expect(createIcon('constructor', document)).toBeNull();
  });

  it('names the glyph on the svg so a stylesheet can mirror it', () => {
    expect(createIcon('undo', document)?.getAttribute('data-icon')).toBe('undo');
  });

  it('builds a lifted glyph under core action ids', () => {
    expect(createIcon('zoom-to-fit', document)?.querySelector('path')?.getAttribute('d')).toBe(
      'M8 3H5a2 2 0 0 0-2 2v3 M21 8V5a2 2 0 0 0-2-2h-3 M3 16v3a2 2 0 0 0 2 2h3 M16 21h3a2 2 0 0 0 2-2v-3',
    );
  });

  it('registerIcons adds a glyph for the given document only', () => {
    registerIcons({ nope: 'M0 0h1' });
    const svg = createIcon('nope', document);
    expect(svg?.tagName).toBe('svg');
    expect(svg?.querySelector('path')?.getAttribute('d')).toBe('M0 0h1');
    expect(createIcon('nope', document.implementation.createHTMLDocument())).toBeNull();
  });

  it.each([
    'palette',
    'layers',
    'plus',
    'trash',
    'delete',
    'eye',
    'eye-off',
    'lock',
    'unlock',
    'chevron-up',
    'chevron-down',
    'measure',
    'template',
    'fog',
    'grip',
    'lasso',
    'flip-horizontal',
    'flip-vertical',
    'diamond',
  ])('builds the %s glyph', (id) => {
    expect(createIcon(id)?.tagName).toBe('svg');
  });

  it('registerIcons replaces a built-in glyph', () => {
    const other = document.implementation.createHTMLDocument();
    registerIcons({ pencil: 'M1 1h2' }, other);
    expect(createIcon('pencil', other)?.querySelector('path')?.getAttribute('d')).toBe('M1 1h2');
  });
});
