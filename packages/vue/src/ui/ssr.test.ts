import { describe, it, expect, vi } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import * as ui from '@fieldnotes/ui';
import type { Viewport } from '@fieldnotes/core';
import { ViewportKey } from '@fieldnotes/vue';
import { Toolbar } from './index';

vi.mock('@fieldnotes/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof ui>()),
}));

describe('server rendering', () => {
  it('renders an empty host div and creates no piece', async () => {
    const create = vi.spyOn(ui, 'createToolbar');
    const app = createSSRApp({ render: () => h(Toolbar) });
    // Never read on the server: pieces are created in onMounted only.
    app.provide(ViewportKey, {} as Viewport);
    expect(await renderToString(app)).toBe('<div></div>');
    expect(create).not.toHaveBeenCalled();
  });

  it('imports in Node with the eight components defined', async () => {
    const mod = await import('./index');
    expect(
      [
        mod.Toolbar,
        mod.ZoomBar,
        mod.ThemeSwitch,
        mod.Editor,
        mod.FormatPanel,
        mod.LayersPanel,
        mod.LibraryPanel,
        mod.ColorPicker,
      ].map((c) => typeof c),
    ).toEqual(Array<string>(8).fill('object'));
  });
});
