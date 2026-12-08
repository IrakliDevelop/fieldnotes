// @vitest-environment node
import { it, expect } from 'vitest';

it('imports in Node with the seven components defined', async () => {
  const mod = await import('./index');
  expect(
    [
      mod.Toolbar,
      mod.ZoomBar,
      mod.ThemeSwitch,
      mod.Editor,
      mod.FormatPanel,
      mod.LayersPanel,
      mod.ColorPicker,
    ].map((c) => typeof c),
  ).toEqual(Array<string>(7).fill('function'));
});
