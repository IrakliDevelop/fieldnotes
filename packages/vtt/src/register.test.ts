import { describe, expect, it, vi } from 'vitest';
import { ElementRegistry, registerLegacyStateMigrator } from '@fieldnotes/core';
import type * as Core from '@fieldnotes/core';
import { registerVttElementTypes } from './register';
import { fogLegacyMigrator } from './fog/fog-legacy-migrator';

vi.mock('@fieldnotes/core', async (importOriginal) => ({
  ...(await importOriginal<typeof Core>()),
  registerLegacyStateMigrator: vi.fn(),
}));

describe('registerVttElementTypes', () => {
  it('registers the fog migrator once however many registries it fills', () => {
    const first = new ElementRegistry();
    registerVttElementTypes(first);
    registerVttElementTypes(new ElementRegistry());
    expect(first.getAdapter('vtt:grid')).toBeDefined();
    expect(vi.mocked(registerLegacyStateMigrator).mock.calls).toEqual([[fogLegacyMigrator]]);
  });

  it('throws on a second call on one registry rather than replacing its types', () => {
    const registry = new ElementRegistry();
    registerVttElementTypes(registry);
    expect(() => registerVttElementTypes(registry)).toThrow('already registered');
  });
});
