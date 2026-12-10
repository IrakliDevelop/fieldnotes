import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import * as ui from '@fieldnotes/ui';
import type { LibraryItem } from '@fieldnotes/core';
import type {
  ColorPickerOptions,
  EditorOptions,
  LibraryPanelOptions,
  ToolbarOptions,
} from '@fieldnotes/ui';
import { countOpenListeners } from '../test-fixtures/count-listeners.js';
import CanvasUi from '../test-fixtures/CanvasUi.svelte';
import { ColorPicker, Toolbar } from './index.js';

vi.mock('@fieldnotes/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof ui>()),
}));

const actual = await vi.importActual<typeof ui>('@fieldnotes/ui');

const item = (name: string): LibraryItem => ({ id: name, name, elements: [] });
const itemNames = (root: Element) =>
  [...root.querySelectorAll('.fieldnotes-ui-library-item')].map((button) =>
    button.getAttribute('aria-label'),
  );

function makeContext(): CanvasRenderingContext2D {
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(target, prop) {
      if (typeof prop === 'string' && prop in target) return target[prop];
      return vi.fn();
    },
    set(target, prop, value) {
      if (typeof prop === 'string') target[prop] = value;
      return true;
    },
  };
  return new Proxy({}, handler) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeContext());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('@fieldnotes/svelte/ui', () => {
  it('mounts one toolbar under the canvas and destroys it exactly once', () => {
    let destroys = 0;
    const open = countOpenListeners();
    vi.spyOn(ui, 'createToolbar').mockImplementation((viewport, options) => {
      const piece = actual.createToolbar(viewport, options);
      const destroy = piece.destroy.bind(piece);
      return {
        ...piece,
        element: piece.element,
        destroy: () => {
          destroys++;
          destroy();
        },
      };
    });
    const { container, unmount } = render(CanvasUi, { props: { pieces: ['toolbar'] } });
    flushSync();
    expect(container.querySelectorAll('.fieldnotes-ui-toolbar')).toHaveLength(1);
    unmount();
    expect(destroys).toBe(1);
    expect(open()).toBe(0);
  });

  it.each([
    ['zoomBar', '.fieldnotes-ui-zoom-bar'],
    ['themeSwitch', '.fieldnotes-ui-theme-switch'],
    ['formatPanel', '.fieldnotes-ui-format-panel'],
    ['layersPanel', '.fieldnotes-ui-layers-panel'],
  ] as const)('%s mounts one root inside a host with the class', (piece, selector) => {
    const { container } = render(CanvasUi, { props: { pieces: [piece] } });
    flushSync();
    const roots = container.querySelectorAll(selector);
    expect(roots).toHaveLength(1);
    expect(roots[0]?.parentElement?.className).toBe('host');
  });

  it('a new options object updates the piece once without recreating it', async () => {
    const updates: (ToolbarOptions | undefined)[] = [];
    const create = vi.spyOn(ui, 'createToolbar').mockImplementation((viewport, options) => {
      const piece = actual.createToolbar(viewport, options);
      return { ...piece, element: piece.element, update: (next) => updates.push(next) };
    });
    const { rerender } = render(CanvasUi, {
      props: { pieces: ['toolbar'], options: { strings: {} } },
    });
    flushSync();
    const next: ToolbarOptions = { strings: {} };
    await rerender({ pieces: ['toolbar'], options: next });
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toBe(next);
  });

  it('LibraryPanel shows its items, follows new options and is destroyed once on unmount', async () => {
    let destroys = 0;
    const create = vi.spyOn(ui, 'createLibraryPanel').mockImplementation((viewport, options) => {
      const piece = actual.createLibraryPanel(viewport, options);
      const destroy = piece.destroy.bind(piece);
      return {
        ...piece,
        element: piece.element,
        destroy: () => {
          destroys++;
          destroy();
        },
      };
    });
    const onItemsChange = vi.fn();
    const { container, rerender, unmount } = render(CanvasUi, {
      props: { pieces: ['libraryPanel'], library: { items: [item('Box')], onItemsChange } },
    });
    flushSync();
    const root = container.querySelector('.fieldnotes-ui-library-panel');
    expect(root?.parentElement?.className).toBe('host');
    expect(itemNames(container)).toEqual(['Box']);
    const next: LibraryPanelOptions = { items: [item('Box'), item('Star')], onItemsChange };
    await rerender({ pieces: ['libraryPanel'], library: next });
    expect(create).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.fieldnotes-ui-library-panel')).toBe(root);
    expect(itemNames(container)).toEqual(['Box', 'Star']);
    unmount();
    expect(destroys).toBe(1);
  });

  it('Editor with options.library shows the library toggle and panel', () => {
    const { container } = render(CanvasUi, {
      props: {
        pieces: ['editor'],
        editor: { library: { items: [item('Box')], onItemsChange: vi.fn() } },
      },
    });
    flushSync();
    expect(container.querySelector('.fieldnotes-ui-toggle-library')).not.toBeNull();
    expect(itemNames(container)).toEqual(['Box']);
  });

  it('Editor mounts its root directly under the canvas root and unmount removes it', () => {
    const { container, unmount } = render(CanvasUi, { props: { pieces: ['editor'] } });
    flushSync();
    const root = container.querySelector('.fieldnotes-ui-editor');
    expect(root?.parentElement).toBe(container.firstElementChild);
    unmount();
    expect(root?.isConnected).toBe(false);
  });

  it('Editor updates once on a new options object and is destroyed once on unmount', async () => {
    let destroys = 0;
    const updates: (EditorOptions | undefined)[] = [];
    const create = vi
      .spyOn(ui, 'mountEditor')
      .mockImplementation((viewport, container, options) => {
        const editor = actual.mountEditor(viewport, container, options);
        return {
          ...editor,
          element: editor.element,
          update: (next) => updates.push(next),
          destroy: () => {
            destroys++;
            editor.destroy();
          },
        };
      });
    const { rerender, unmount } = render(CanvasUi, {
      props: { pieces: ['editor'], editor: { zoomBar: false } },
    });
    flushSync();
    const next: EditorOptions = { zoomBar: false };
    await rerender({ pieces: ['editor'], editor: next });
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toBe(next);
    unmount();
    expect(destroys).toBe(1);
  });

  it('mounts a colour picker without a canvas, updates it and destroys it once', async () => {
    let destroys = 0;
    const updates: (ColorPickerOptions | undefined)[] = [];
    const create = vi.spyOn(ui, 'createColorPicker').mockImplementation((options) => {
      const piece = actual.createColorPicker(options);
      return {
        ...piece,
        element: piece.element,
        update: (next) => updates.push(next),
        destroy: () => {
          destroys++;
          piece.destroy();
        },
      };
    });
    const onChange = () => undefined;
    const { container, rerender, unmount } = render(ColorPicker, {
      props: { options: { label: 'Fill', onChange } },
    });
    flushSync();
    expect(container.querySelectorAll('.fieldnotes-ui-color-picker')).toHaveLength(1);
    const next: ColorPickerOptions = { label: 'Stroke', onChange };
    await rerender({ options: next });
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([next]);
    unmount();
    expect(destroys).toBe(1);
  });

  it('throws outside <FieldNotesCanvas>', () => {
    expect(() => render(Toolbar)).toThrow('useViewport must be used inside <FieldNotesCanvas>');
  });
});
