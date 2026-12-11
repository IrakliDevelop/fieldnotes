import { describe, it, expect, vi } from 'vitest';
import { getAllContexts } from 'svelte';
import { render } from 'svelte/server';
import { Viewport } from '@fieldnotes/core';
import * as ui from '@fieldnotes/ui';
import HelperHost from '../test-fixtures/HelperHost.svelte';
import { Toolbar } from './index.js';

vi.mock('@fieldnotes/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof ui>()),
}));

// Never read on the server: pieces are created in effects only.
const viewport: Viewport = Object.create(Viewport.prototype);

function viewportContext() {
  let context = new Map<unknown, unknown>();
  // Server output renders lazily: reading `body` runs the component.
  void render(HelperHost, { props: { viewport, run: () => (context = getAllContexts()) } }).body;
  return context;
}

describe('@fieldnotes/svelte/ui server rendering', () => {
  it('renders an empty host div and creates no piece', () => {
    const create = vi.spyOn(ui, 'createToolbar');
    const html = render(Toolbar, { context: viewportContext() }).body;
    expect(html.replace(/<!--[^>]*-->/g, '')).toBe('<div></div>');
    expect(create).not.toHaveBeenCalled();
  });

  it('the index exports eight components', async () => {
    const mod = await import('./index.js');
    expect(Object.keys(mod).sort()).toEqual([
      'ColorPicker',
      'Editor',
      'FormatPanel',
      'LayersPanel',
      'LibraryPanel',
      'ThemeSwitch',
      'Toolbar',
      'ZoomBar',
    ]);
  });
});
