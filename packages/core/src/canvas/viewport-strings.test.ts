/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Viewport } from './viewport';
import type { ViewportOptions } from './viewport';
import type { BoardStrings } from './board-strings';
import { DEFAULT_BOARD_STRINGS } from './board-strings';
import { defaultFeatures } from './features/default-feature';
import { featureHostOf } from './feature-host';
import { createDefaultTools } from '../tools/default-tools';
import { LaserTool } from '../tools/laser-tool';
import { PingTool } from '../tools/ping-tool';
import { ImageTool } from '../tools/image-tool';
import { PencilTool } from '../tools/pencil-tool';
import { HandTool } from '../tools/hand-tool';
import { createNote, createShape } from '../elements/element-factory';
import { installRecordingContexts } from '../test-helpers/recording-contexts';

let container: HTMLDivElement;
const viewports: Viewport[] = [];

function createViewport(options?: ViewportOptions): Viewport {
  const viewport = new Viewport(container, { tools: createDefaultTools(), ...options });
  viewports.push(viewport);
  return viewport;
}

function wrapperOf(): HTMLElement {
  const wrapper = container.firstElementChild;
  if (!(wrapper instanceof HTMLElement)) throw new Error('viewport wrapper not found');
  return wrapper;
}

function addShape(viewport: Viewport): string {
  const shape = createShape({ position: { x: 100, y: 100 }, size: { w: 40, h: 30 } });
  viewport.store.add(shape);
  return shape.id;
}

function sizeCanvas(): void {
  const canvas = container.querySelector('canvas');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('canvas not found');
  Object.defineProperty(canvas, 'clientWidth', { value: 800, configurable: true });
  Object.defineProperty(canvas, 'clientHeight', { value: 600, configurable: true });
}

/** Registers an extension type whose render records what the context carried. */
function recordingType(viewport: Viewport, seen: string[]): void {
  viewport.elementRegistry.register({
    type: 'test:strings',
    legacyTypes: [],
    decodeLegacy: () => {
      throw new Error('legacy');
    },
    validateData: () => true,
    unwrap: ({ data: _data, extensionType: _extensionType, ...base }) => base,
    wrap: ({ type: _type, ...base }) => ({
      ...base,
      type: 'extension',
      extensionType: 'test:strings',
      data: {},
    }),
    bounds: (element) => ({ x: element.position.x, y: element.position.y, w: 20, h: 20 }),
    render: (_ctx, _element, _all, _bounds, context) => {
      seen.push(`${String(context?.strings?.extra['acme.x'])}:${String(context?.theme.base)}`);
    },
  });
  viewport.store.add({
    id: 'strings-probe',
    type: 'extension',
    extensionType: 'test:strings',
    position: { x: 0, y: 0 },
    index: 'a0',
    version: 1,
    locked: false,
    layerId: '',
    data: {},
  });
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

beforeEach(() => {
  container = document.createElement('div');
  Object.defineProperties(container, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
    getBoundingClientRect: {
      value: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }),
    },
  });
  document.body.appendChild(container);
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  container.remove();
  vi.useRealTimers();
});

describe('viewport strings', () => {
  it('getStrings resolves the option', () => {
    const viewport = createViewport({ strings: { names: { frame: 'Rahmen' } } });
    expect(viewport.getStrings().names.frame).toBe('Rahmen');
    expect(viewport.getStrings().names.layer).toBe('Layer {n}');
  });

  it('old options under the table', () => {
    const viewport = createViewport({
      a11y: { strings: { hint: 'old', undone: 'Annulé' } },
      placeholder: 'Écrire',
      strings: { a11y: { hint: 'new' } },
    });
    const strings = viewport.getStrings();
    expect(strings.a11y.hint).toBe('new');
    expect(strings.a11y.undone).toBe('Annulé');
    expect(strings.editor.placeholder).toBe('Écrire');
  });

  it('switch replaces the table, fires once and leaves state and history alone', () => {
    const viewport = createViewport({ strings: { names: { frame: 'A' } } });
    const id = viewport.transaction(() => addShape(viewport));
    viewport.setSelection([id]);
    const json = viewport.exportJSON();
    const flags = [viewport.history.canUndo, viewport.history.canRedo];
    const calls: BoardStrings[] = [];
    viewport.onStringsChange((strings) => calls.push(strings));
    viewport.setStrings({ names: { layer: 'Capa {n}' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.names.layer).toBe('Capa {n}');
    expect(viewport.exportJSON()).toBe(json);
    expect([viewport.history.canUndo, viewport.history.canRedo]).toEqual(flags);
    expect(viewport.getStrings().names.frame).toBe('Frame');
  });

  it('switch closes the context menu and link prompt', () => {
    const viewport = createViewport();
    const wrapper = wrapperOf();
    viewport.setSelection([addShape(viewport)]);
    wrapper.focus();
    viewport.openContextMenu({ x: 10, y: 10 }, { focus: true });
    const menus = document.querySelectorAll('.fieldnotes-context-menu');
    expect(menus).toHaveLength(1);
    expect(menus[0]?.contains(document.activeElement)).toBe(true);
    viewport.setStrings({});
    expect(document.querySelectorAll('.fieldnotes-context-menu')).toHaveLength(0);
    expect(document.activeElement).toBe(wrapper);

    wrapper.focus();
    viewport.runAction('link.set');
    const dialogs = document.querySelectorAll('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.contains(document.activeElement)).toBe(true);
    viewport.setStrings({});
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(document.activeElement).toBe(wrapper);
  });

  it('announcements read the table at message time', () => {
    vi.useFakeTimers();
    const viewport = createViewport();
    viewport.setSelection([addShape(viewport)]);
    vi.advanceTimersByTime(150);
    viewport.setStrings({ a11y: { selectionCleared: 'Vide' } });
    const wrapper = wrapperOf();
    wrapper.focus();
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    vi.advanceTimersByTime(150);
    expect(viewport.getSelectedIds()).toEqual([]);
    expect(wrapper.querySelector('[role="status"]')?.textContent).toBe('Vide');
  });

  it('renderer keeps theme and strings', async () => {
    const contexts = installRecordingContexts();
    try {
      const viewport = createViewport();
      sizeCanvas();
      const seen: string[] = [];
      recordingType(viewport, seen);
      viewport.setStrings({ extra: { 'acme.x': '1' } });
      viewport.setTheme('dark');
      await nextFrame();
      expect(seen.at(-1)).toBe('1:dark');
      viewport.setStrings({ extra: { 'acme.x': '2' } });
      await nextFrame();
      expect(seen.at(-1)).toBe('2:dark');
    } finally {
      contexts.restore();
    }
  });

  it('listeners released', () => {
    const listener = vi.fn();
    const viewport = createViewport({
      plugins: [
        {
          name: 'test:strings-listener',
          start: ({ viewport: vp, addDisposer }) => {
            addDisposer(vp.onStringsChange(listener));
            return undefined;
          },
        },
      ],
    });
    const direct = vi.fn();
    viewport.onStringsChange(direct);
    const source = featureHostOf(viewport).strings;
    viewport.destroy();
    source.set({});
    expect(listener).not.toHaveBeenCalled();
    expect(direct).not.toHaveBeenCalled();
  });

  it('string reads extra', () => {
    const viewport = createViewport({
      strings: {
        extra: { 'acme.hi': 'Hi {name}', 'acme.n': ({ n }) => `#${String(n)}` },
      },
    });
    expect(viewport.string('acme.hi', { name: 'Ann' })).toBe('Hi Ann');
    expect(viewport.string('acme.n', { n: 2 })).toBe('#2');
    expect(viewport.string('acme.none', { n: 1 }, 'n={n}')).toBe('n=1');
    expect(viewport.string('acme.none')).toBe('acme.none');
  });

  it('tools and renderers see the table', async () => {
    const contexts = installRecordingContexts();
    try {
      const viewport = createViewport({ strings: { extra: { 'acme.x': '1' } } });
      sizeCanvas();
      viewport.setStrings({ extra: { 'acme.x': '1' }, names: { frame: 'Rahmen' } });
      expect(viewport.toolContext.getStrings?.().names.frame).toBe('Rahmen');
      const seen: string[] = [];
      recordingType(viewport, seen);
      await nextFrame();
      expect(seen.at(-1)).toBe('1:light');
      viewport.setStrings({ extra: { 'acme.x': '2' } });
      expect(viewport.toolContext.getStrings?.().names.frame).toBe('Frame');
      await nextFrame();
      expect(seen.at(-1)).toBe('2:light');
    } finally {
      contexts.restore();
    }
  });

  it('every built-in action has an entry', () => {
    const viewport = createViewport({
      tools: [...createDefaultTools(), new LaserTool(), new PingTool(), new ImageTool()],
      plugins: defaultFeatures(),
    });
    const keys = Object.keys(DEFAULT_BOARD_STRINGS.actions);
    const ids = viewport.actions.list().map((def) => def.id);
    for (const id of ids.filter((id) => !id.startsWith('tool.'))) {
      expect(
        keys.some((k) => k === id || k.startsWith(`${id}:`)),
        id,
      ).toBe(true);
    }
    for (const key of keys) {
      expect(ids, key).toContain(key.split(':')[0]);
    }
  });

  it('every built-in tool has an entry', () => {
    const tools = [...createDefaultTools(), new LaserTool(), new PingTool(), new ImageTool()];
    const viewport = createViewport({ tools, plugins: defaultFeatures() });
    const names = viewport.actions
      .list()
      .filter((def) => def.id.startsWith('tool.'))
      .map((def) => def.id.slice('tool.'.length));
    expect(names).toHaveLength(12);
    for (const name of names) expect(name in DEFAULT_BOARD_STRINGS.tools, name).toBe(true);
    for (const tool of tools) {
      expect(tool.label, tool.name).toBe(DEFAULT_BOARD_STRINGS.tools[tool.name]);
    }
  });

  it('tool names', () => {
    const viewport = createViewport({
      strings: { tools: { pencil: 'Bleistift' } },
      tools: [
        new PencilTool(),
        new PencilTool({ name: 'highlighter', label: 'Highlighter' }),
        new HandTool(),
      ],
    });
    expect(viewport.actions.label('tool.pencil')).toBe('Bleistift');
    expect(viewport.actions.label('tool.highlighter')).toBe('Highlighter');
    expect(viewport.actions.label('tool.hand')).toBe('Hand tool');
    expect(viewport.actions.get('tool.pencil')?.label).toBe('Pencil tool');

    viewport.setStrings({ tools: { highlighter: 'Surligneur' } });
    expect(viewport.actions.label('tool.highlighter')).toBe('Surligneur');
    expect(viewport.actions.label('tool.pencil')).toBe('Pencil tool');
  });

  it('name lookups ignore properties every object inherits', () => {
    const viewport = createViewport({ strings: { tools: { pencil: 'Bleistift' } } });
    viewport.actions.register({ id: 'tool.constructor', label: 'Builder', perform: vi.fn() });
    expect(viewport.actions.label('tool.constructor')).toBe('Builder');
    expect(viewport.string('toString')).toBe('toString');
  });

  it('actions read the table', () => {
    const viewport = createViewport({ plugins: defaultFeatures() });
    viewport.setStrings({
      actions: { 'edit.copy': 'Copier', 'arrange.toggle-lock:lock': 'Verrouiller' },
    });
    viewport.setSelection([addShape(viewport)]);
    expect(viewport.actions.label('edit.copy')).toBe('Copier');
    expect(viewport.actions.label('arrange.toggle-lock')).toBe('Verrouiller');
    expect(viewport.actions.label('edit.cut')).toBe('Cut');
    expect(viewport.actions.label('nope')).toBe('');

    viewport.openContextMenu({ x: 10, y: 10 });
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((n) => n.textContent);
    expect(items).toContain('Copier');

    viewport.palette.open('cop');
    const rows = [...container.querySelectorAll('.fieldnotes-palette-option span:first-child')];
    expect(rows.map((n) => n.textContent)).toContain('Copier');
    viewport.palette.close();

    viewport.shortcutsHelp.open();
    const helpRows = [...container.querySelectorAll('.fieldnotes-help-row span')];
    expect(helpRows.map((n) => n.textContent)).toContain('Copier');
  });

  it('placeholder', async () => {
    const placeholderWhileEditing = async (options: ViewportOptions) => {
      const viewport = createViewport(options);
      sizeCanvas();
      const note = createNote({
        position: { x: 10, y: 10 },
        size: { w: 100, h: 50 },
        layerId: viewport.layerManager.activeLayerId,
      });
      viewport.store.add(note);
      viewport.setSelection([note.id]);
      viewport.runAction('selection.edit-text');
      await nextFrame();
      return container
        .querySelector(`[data-element-id="${note.id}"]`)
        ?.getAttribute('data-fn-placeholder');
    };
    const contexts = installRecordingContexts();
    try {
      expect(
        await placeholderWhileEditing({
          placeholder: 'Écrire',
          strings: { editor: { placeholder: 'Schreiben' } },
        }),
      ).toBe('Schreiben');
      expect(await placeholderWhileEditing({ placeholder: 'Écrire' })).toBe('Écrire');
    } finally {
      contexts.restore();
    }
  });

  it('after destroy setStrings is inert', () => {
    const viewport = createViewport();
    const listener = vi.fn();
    viewport.onStringsChange(listener);
    viewport.destroy();
    expect(() => viewport.setStrings({})).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});
