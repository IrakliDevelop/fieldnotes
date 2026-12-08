// @vitest-environment node
import { it, expect } from 'vitest';

it('imports in Node with the four components defined', async () => {
  const mod = await import('./index');
  expect([mod.Toolbar, mod.ZoomBar, mod.ThemeSwitch, mod.Editor].map((c) => typeof c)).toEqual([
    'function',
    'function',
    'function',
    'function',
  ]);
});
