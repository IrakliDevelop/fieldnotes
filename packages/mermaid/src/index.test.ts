import { expect, it } from 'vitest';
import * as mermaid from './index';

it('exports only parseMermaid, importMermaid and MermaidError at runtime', () => {
  expect(Object.keys(mermaid).sort()).toEqual(['MermaidError', 'importMermaid', 'parseMermaid']);
});
