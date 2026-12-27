import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRoadmap } from './roadmap';

const valid = `# Roadmap

## Built

- Sticky notes
- Layers

## Next

- Starter templates

## Not built yet

- Command palette
`;

describe('parseRoadmap', () => {
  it('reads the three sections as flat lists', () => {
    expect(parseRoadmap(valid)).toEqual({
      built: ['Sticky notes', 'Layers'],
      next: ['Starter templates'],
      notBuilt: ['Command palette'],
    });
  });

  it('throws naming a missing section', () => {
    expect(() => parseRoadmap(valid.replace('## Next\n\n- Starter templates\n', ''))).toThrow(
      'roadmap.md: missing section "Next"',
    );
  });

  it('throws on a nested bullet', () => {
    expect(() => parseRoadmap(valid.replace('- Layers', '- Layers\n  - Locking'))).toThrow(
      'roadmap.md: nested bullet "  - Locking"',
    );
  });

  it('throws on an unknown or repeated section', () => {
    expect(() => parseRoadmap(`${valid}\n## Later\n\n- Dark theme\n`)).toThrow(
      'roadmap.md: unexpected section "Later"',
    );
    expect(() => parseRoadmap(`${valid}\n## Next\n\n- Dark theme\n`)).toThrow(
      'roadmap.md: unexpected section "Next"',
    );
  });

  it('throws on text that is not a bullet', () => {
    expect(() => parseRoadmap(valid.replace('- Layers', 'Layers'))).toThrow(
      'roadmap.md: expected a "- " bullet, found "Layers"',
    );
  });

  it('appends the frame structure cache to Built and keeps the remaining sections current', () => {
    const roadmap = parseRoadmap(
      readFileSync(new URL('../../content/roadmap.md', import.meta.url), 'utf8'),
    );

    expect(roadmap.built).toContain(
      'Parent and child elements with nested rectangular clipping across canvas, DOM, minimap, PNG and SVG export',
    );
    expect(roadmap.built).toContain(
      'A nightly Chromium performance gate that measures 24 scenarios on a 10,011-element board against checked-in budgets, with the numbers on the performance page',
    );
    const camera = roadmap.built.indexOf(
      'Camera constraints applied to camera mutations and animations',
    );
    const frames = roadmap.built.indexOf('Frames that group and clip elements');
    const shortcuts = roadmap.built.indexOf(
      'Shortcuts help on the ? key, generated from the current bindings',
    );
    expect(camera).toBeGreaterThanOrEqual(0);
    expect(frames).toBeGreaterThanOrEqual(0);
    expect(shortcuts).toBeGreaterThanOrEqual(0);
    expect(camera).toBeLessThan(frames);
    expect(frames).toBeLessThan(shortcuts);
    expect(roadmap.built.slice(-4)).toEqual([
      'Undo in shared boards applies a whole step or nothing, and boards saved on a missing layer open again',
      'Saved libraries survive a newer version, damaged data and two open tabs',
      "Fog edits can be undone, loading a board updates everyone's fog, teleported tokens and frames take their arrows and contents along, and dragging a frame counts movement for the tokens inside",
      'Import of Mermaid flowcharts and sequence diagrams as editable shapes and arrows',
    ]);
    expect(roadmap.built.at(-5)).toBe(
      'A library panel in @fieldnotes/ui: drag or tap saved items onto the board, add the selection as an item, and import Field Notes and Excalidraw libraries',
    );
    expect(roadmap.built.at(-6)).toBe(
      'Translations: strings tables for the board and the editor interface that switch language while the board is open, and a board and editor interface that lay out right to left',
    );
    expect(roadmap.built.at(-7)).toBe(
      'Keyboard navigation of the board, announcements for screen readers, reduced motion, focus rings and image alt text',
    );
    expect(roadmap.built.at(-8)).toBe(
      'Lasso selection, flipping the selection, setting the selection from code in every binding, a plain wheel that pans (Ctrl or ⌘ and the wheel zooms), and boards that stay sharp when the pixel density changes',
    );
    expect(roadmap.built.at(-9)).toBe(
      'A ready-made editor interface in @fieldnotes/ui: toolbar, zoom bar, theme switch, format panel and layers panel, with components for React, Vue, Svelte and Angular',
    );
    expect(roadmap.built.at(-10)).toBe(
      'Sync server limits for connections that stop reading and for elements per room, plus events, a health check, a deployment guide and a Dockerfile',
    );
    expect(roadmap.built.at(-11)).toBe(
      'A render loop that skips the pass over every element when nothing was added, removed or reordered, and hides off-screen sticky notes, text and HTML elements once instead of every frame',
    );
    expect(roadmap.built.at(-12)).toBe(
      'Light, dark and system board themes with colour tokens, element colours adapted on the dark board, and exports that follow them',
    );
    expect(roadmap.built.at(-13)).toBe(
      'PDF export with one page per frame or one for the board, keeping element links, and SVG export with selectable text and embedded fonts',
    );
    expect(roadmap.built.at(-14)).toBe(
      'PNG and SVG exports that reopen as the board they came from',
    );
    expect(roadmap.built.at(-15)).toBe(
      'Links on elements that open from a badge or with ⌘/Ctrl+click',
    );
    const elbow = roadmap.built.indexOf('Elbow arrows that route around shapes');
    expect(elbow).toBeGreaterThanOrEqual(0);
    expect(elbow).toBeLessThan(roadmap.built.length - 16);
    expect(roadmap.built).toContain('React bindings: a canvas component and hooks');
    expect(roadmap.built.indexOf('React bindings: a canvas component and hooks')).toBeLessThan(
      roadmap.built.indexOf(
        'Vue and Svelte bindings: a canvas component and helpers with the React hook names',
      ),
    );
    expect(roadmap.built).toHaveLength(new Set(roadmap.built).size);
    expect(roadmap.next).toEqual([
      "I'm fixing what a bug audit in December left: joining large rooms over slow connections, keyboard control inside a shadow root, and smaller bugs in tools, exports and panels.",
    ]);
    expect(roadmap.notBuilt).toEqual([
      'Animated effects for tabletop tokens, starting with a teleport effect',
    ]);
    for (const section of [roadmap.built, roadmap.next, roadmap.notBuilt]) {
      expect(section).not.toContain(
        "I'm making starter templates on StackBlitz and CodeSandbox for a vanilla board and a React board.",
      );
    }
  });
});
