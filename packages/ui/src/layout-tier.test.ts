import { describe, expect, it } from 'vitest';
import { layoutTier } from './layout-tier';

describe('layoutTier', () => {
  it.each([
    [901, true, 'wide'],
    [900, true, 'narrow'],
    [901, false, 'narrow'],
    [601, true, 'narrow'],
    [600, true, 'compact'],
    [320, false, 'compact'],
  ] as const)('layoutTier(%i, %s) is %s', (width, fine, tier) => {
    expect(layoutTier(width, fine)).toBe(tier);
  });
});
