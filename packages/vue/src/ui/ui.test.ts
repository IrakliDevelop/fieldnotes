import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { createApp, h, nextTick, shallowRef } from 'vue';
import * as ui from '@fieldnotes/ui';
import { SelectTool } from '@fieldnotes/core';
import type { LibraryItem } from '@fieldnotes/core';
import type {
  ColorPickerOptions,
  EditorOptions,
  LibraryPanelOptions,
  ToolbarOptions,
} from '@fieldnotes/ui';
import { FieldNotesCanvas } from '../field-notes-canvas';
import { countOpenListeners } from '../test-utils/count-listeners';
import {
  ColorPicker,
  Editor,
  FormatPanel,
  LayersPanel,
  LibraryPanel,
  ThemeSwitch,
  Toolbar,
  ZoomBar,
} from './index';

vi.mock('@fieldnotes/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof ui>()),
}));

const actual = await vi.importActual<typeof ui>('@fieldnotes/ui');

enableAutoUnmount(afterEach);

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

describe('@fieldnotes/vue/ui', () => {
  it('mounts one toolbar under the canvas and destroys it exactly once', async () => {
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
    const wrapper = mount(FieldNotesCanvas, {
      props: { tools: [new SelectTool()] },
      slots: { default: () => h(Toolbar) },
      attachTo: document.body,
    });
    await flushPromises();
    expect(wrapper.element.querySelectorAll('.fieldnotes-ui-toolbar')).toHaveLength(1);
    wrapper.unmount();
    expect(destroys).toBe(1);
    expect(open()).toBe(0);
  });

  it.each([
    ['ZoomBar', ZoomBar, '.fieldnotes-ui-zoom-bar'],
    ['ThemeSwitch', ThemeSwitch, '.fieldnotes-ui-theme-switch'],
    ['FormatPanel', FormatPanel, '.fieldnotes-ui-format-panel'],
    ['LayersPanel', LayersPanel, '.fieldnotes-ui-layers-panel'],
  ] as const)('%s mounts one root inside a host with the class', async (_, Piece, selector) => {
    const wrapper = mount(FieldNotesCanvas, {
      props: { tools: [new SelectTool()] },
      slots: { default: () => h(Piece, { class: 'host' }) },
    });
    await flushPromises();
    const roots = wrapper.element.querySelectorAll(selector);
    expect(roots).toHaveLength(1);
    expect(roots[0]?.parentElement?.className).toBe('host');
  });

  it('a new options object updates the piece once without recreating it', async () => {
    const updates: (ToolbarOptions | undefined)[] = [];
    const create = vi.spyOn(ui, 'createToolbar').mockImplementation((viewport, options) => {
      const piece = actual.createToolbar(viewport, options);
      return { ...piece, element: piece.element, update: (next) => updates.push(next) };
    });
    const options = shallowRef<ToolbarOptions>({ strings: {} });
    mount(() => h(FieldNotesCanvas, null, () => h(Toolbar, { options: options.value })));
    await flushPromises();
    const next: ToolbarOptions = { strings: {} };
    options.value = next;
    await nextTick();
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([next]);
    expect(updates[0]).toBe(next);
  });

  it('Editor mounts its root directly under the canvas root and unmount removes it', async () => {
    const wrapper = mount(FieldNotesCanvas, { slots: { default: () => h(Editor) } });
    await flushPromises();
    const root = wrapper.element.querySelector('.fieldnotes-ui-editor');
    expect(root?.parentElement).toBe(wrapper.element);
    wrapper.unmount();
    expect(root?.isConnected).toBe(false);
  });

  it('a new Editor options object updates the editor once without recreating it', async () => {
    const updates: (EditorOptions | undefined)[] = [];
    const create = vi
      .spyOn(ui, 'mountEditor')
      .mockImplementation((viewport, container, options) => {
        const editor = actual.mountEditor(viewport, container, options);
        return { ...editor, update: (next) => updates.push(next) };
      });
    const options = shallowRef<EditorOptions>({ zoomBar: false });
    mount(() => h(FieldNotesCanvas, null, () => h(Editor, { options: options.value })));
    await flushPromises();
    const next: EditorOptions = { zoomBar: false };
    options.value = next;
    await nextTick();
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toBe(next);
  });

  it('LibraryPanel shows its items, follows new options and unmount destroys it once', async () => {
    const onItemsChange = vi.fn();
    let destroys = 0;
    vi.spyOn(ui, 'createLibraryPanel').mockImplementation((viewport, options) => {
      const piece = actual.createLibraryPanel(viewport, options);
      const destroy = piece.destroy.bind(piece);
      return {
        ...piece,
        destroy: () => {
          destroys++;
          destroy();
        },
      };
    });
    const options = shallowRef<LibraryPanelOptions>({ items: [item('Box')], onItemsChange });
    const wrapper = mount(() =>
      h(FieldNotesCanvas, null, () => h(LibraryPanel, { options: options.value, class: 'host' })),
    );
    await flushPromises();
    const root = wrapper.element.querySelector('.fieldnotes-ui-library-panel');
    expect(root?.parentElement?.className).toBe('host');
    expect(itemNames(wrapper.element)).toEqual(['Box']);
    options.value = { items: [item('Box'), item('Star')], onItemsChange };
    await nextTick();
    expect(wrapper.element.querySelector('.fieldnotes-ui-library-panel')).toBe(root);
    expect(itemNames(wrapper.element)).toEqual(['Box', 'Star']);
    wrapper.unmount();
    expect(root?.isConnected).toBe(false);
    expect(destroys).toBe(1);
  });

  it('Editor with options.library shows the library toggle and panel', async () => {
    const options: EditorOptions = { library: { items: [item('Box')], onItemsChange: vi.fn() } };
    const wrapper = mount(FieldNotesCanvas, {
      slots: { default: () => h(Editor, { options }) },
    });
    await flushPromises();
    expect(wrapper.element.querySelector('.fieldnotes-ui-toggle-library')).not.toBeNull();
    expect(itemNames(wrapper.element)).toEqual(['Box']);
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
    const options = shallowRef<ColorPickerOptions>({ label: 'Fill', onChange });
    const wrapper = mount(() => h(ColorPicker, { options: options.value }));
    await nextTick();
    expect(wrapper.element.querySelectorAll('.fieldnotes-ui-color-picker')).toHaveLength(1);
    const next: ColorPickerOptions = { label: 'Stroke', onChange };
    options.value = next;
    await nextTick();
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([next]);
    wrapper.unmount();
    expect(destroys).toBe(1);
  });

  it('throws outside <FieldNotesCanvas>', () => {
    const errorHandler = vi.fn();
    const app = createApp({ render: () => h(Toolbar) });
    app.config.errorHandler = errorHandler;
    app.mount(document.createElement('div'));
    expect(errorHandler.mock.calls[0]?.[0]).toEqual(
      new Error('useViewport must be used inside <FieldNotesCanvas>'),
    );
  });
});
