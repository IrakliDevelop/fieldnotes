import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planTags } from './tag-release.mjs';

const packages = [
  { name: '@fieldnotes/core', version: '1.2.3' },
  { name: '@fieldnotes/vtt', version: '0.21.0' },
  { name: 'fieldnotes-demo', version: '0.0.0', private: true },
];

test('planTags names each public package as <name>@<version> and skips private ones', () => {
  assert.deepEqual(planTags(packages, new Set()), [
    '@fieldnotes/core@1.2.3',
    '@fieldnotes/vtt@0.21.0',
  ]);
});

test('planTags skips tags that already exist', () => {
  assert.deepEqual(planTags(packages, new Set(['@fieldnotes/core@1.2.3'])), [
    '@fieldnotes/vtt@0.21.0',
  ]);
});

test('planTags returns nothing when every tag exists', () => {
  const existing = new Set(['@fieldnotes/core@1.2.3', '@fieldnotes/vtt@0.21.0']);
  assert.deepEqual(planTags(packages, existing), []);
});
