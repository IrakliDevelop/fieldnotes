import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Viewport, buildElements, createDefaultTools } from '@fieldnotes/core';
import type { LibraryItem } from '@fieldnotes/core';
import { mountEditor } from './editor';
import { trackSubscriptions } from './test-utils/track-subscriptions';

class FakeResizeObserver implements ResizeObserver {
  readonly targets: Element[] = [];
  readonly disconnect = vi.fn();
  constructor(readonly callback: ResizeObserverCallback) {
    observers.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  readonly unobserve = vi.fn();
}

let observers: FakeResizeObserver[];
let fine: boolean;
const viewports: Viewport[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  observers = [];
  fine = true;
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

/** A viewport on `container`; the fakes are installed after it so they see only the editor. */
const setup = (container = document.createElement('div'), parent: Node = document.body) => {
  parent.appendChild(container);
  const viewport = new Viewport(container, { tools: createDefaultTools() });
  viewports.push(viewport);
  let width = 1000;
  Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => width });
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: media === '(pointer: fine)' && fine,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  return {
    viewport,
    container,
    setWidth: (next: number) => {
      width = next;
    },
  };
};
const islands = (root: HTMLElement) => root.querySelectorAll(':scope > .fieldnotes-ui-island');
const resize = () => {
  for (const observer of observers) observer.callback([], observer);
};
const toggle = (container: HTMLElement, which: 'format' | 'layers' | 'library') =>
  container.querySelector<HTMLButtonElement>(`.fieldnotes-ui-toggle-${which}`);
const press = (button: HTMLElement | null, detail: number) =>
  button?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
const openLayers = (container: HTMLElement) => press(toggle(container, 'layers'), 1);
const escape = (target: HTMLElement | null | undefined) =>
  target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

describe('mountEditor', () => {
  it('appends its root last in the container with four islands', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    expect(container.lastElementChild).toBe(editor.element);
    expect(editor.element.classList.contains('fieldnotes-ui-editor')).toBe(true);
    expect(islands(editor.element)).toHaveLength(4);
    expect(editor.toolbar?.element.parentElement).toBe(editor.element);
    expect(editor.zoomBar?.element.parentElement).toBe(editor.element);
    expect(editor.formatPanel?.element.parentElement).toBe(editor.element);
    expect(editor.layersPanel?.element.parentElement).toBe(editor.element);
    const corner = editor.element.querySelector(':scope > .fieldnotes-ui-corner');
    expect(editor.themeSwitch?.element.parentElement).toBe(corner);
    expect(
      corner?.firstElementChild?.matches('.fieldnotes-ui-panel-toggles.fieldnotes-ui-island'),
    ).toBe(true);
  });

  it('makes a static container relative and leaves an absolute one alone', () => {
    const first = setup();
    mountEditor(first.viewport, first.container);
    expect(first.container.style.position).toBe('relative');
    const absolute = document.createElement('div');
    absolute.style.position = 'absolute';
    const second = setup(absolute);
    mountEditor(second.viewport, second.container);
    expect(second.container.style.position).toBe('absolute');
  });

  it('restores the inline position it replaced on destroy', () => {
    const container = document.createElement('div');
    container.style.position = 'static';
    const { viewport } = setup(container);
    const editor = mountEditor(viewport, container);
    expect(container.style.position).toBe('relative');
    editor.destroy();
    expect(container.style.position).toBe('static');
  });

  it('injects into the document of a container inside an iframe', () => {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    const frameDocument = iframe.contentDocument;
    if (!frameDocument) throw new Error('iframe has no document');
    const { viewport, container } = setup(frameDocument.createElement('div'), frameDocument.body);
    const editor = mountEditor(viewport, container, { toolbar: { strings: {} } });
    expect(editor.element.ownerDocument).toBe(frameDocument);
    expect(islands(editor.element)).toHaveLength(4);
    for (const island of islands(editor.element)) expect(island.ownerDocument).toBe(frameDocument);
    expect(frameDocument.head.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
    expect(document.head.querySelector('style[data-fieldnotes-ui]')).toBeNull();
  });

  it('sets the layout tier from the container width and follows a resize', () => {
    const { viewport, container, setWidth } = setup();
    const editor = mountEditor(viewport, container);
    expect(observers.map((o) => o.targets)).toEqual([[container]]);
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('wide');
    setWidth(640);
    resize();
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('narrow');
    setWidth(500);
    resize();
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('compact');
  });

  it('reads a coarse pointer as narrow at a wide width', () => {
    fine = false;
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('narrow');
  });

  it('follows a pointer type change and stops listening on destroy', () => {
    const { viewport, container } = setup();
    const query = {
      matches: true,
      listener: undefined as unknown,
      addEventListener: (type: string, listener: unknown) => {
        if (type === 'change') query.listener = listener;
      },
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('matchMedia', () => query);
    const editor = mountEditor(viewport, container);
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('wide');
    query.matches = false;
    if (typeof query.listener !== 'function') throw new Error('no change listener');
    query.listener();
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('narrow');
    editor.destroy();
    expect(query.removeEventListener).toHaveBeenCalledWith('change', query.listener);
  });

  it('leaves out a piece set to false and creates it on update', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container, { zoomBar: false });
    expect(editor.zoomBar).toBeNull();
    expect(islands(editor.element)).toHaveLength(3);
    editor.update({ zoomBar: {} });
    expect(editor.zoomBar?.element.parentElement).toBe(editor.element);
    expect(islands(editor.element)).toHaveLength(4);
  });

  it('destroys a piece that becomes false on update', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    const toolbar = editor.toolbar?.element;
    editor.update({ toolbar: false });
    expect(editor.toolbar).toBeNull();
    expect(toolbar?.isConnected).toBe(false);
    expect(islands(editor.element)).toHaveLength(3);
  });

  it('passes its strings down unless the piece sets its own', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container, {
      strings: { toolbar: 'Outils', zoomBar: 'Zoom' },
      zoomBar: { strings: { zoomBar: 'Vue' } },
    });
    const strip = () =>
      editor.element.querySelector('[role="toolbar"]')?.getAttribute('aria-label');
    expect(strip()).toBe('Outils');
    expect(editor.zoomBar?.element.getAttribute('aria-label')).toBe('Vue');
    editor.update({ strings: { toolbar: 'Werkzeuge' } });
    expect(strip()).toBe('Werkzeuge');
  });

  it('injects one style element for the whole editor', () => {
    const { viewport, container } = setup();
    mountEditor(viewport, container);
    expect(document.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
  });

  it('injects nothing when injectStyles is false', () => {
    const { viewport, container } = setup();
    mountEditor(viewport, container, { injectStyles: false });
    expect(document.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(0);
  });

  it('injects into the shadow root that holds the container', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const { viewport, container } = setup(document.createElement('div'), shadow);
    mountEditor(viewport, container);
    expect(shadow.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
    expect(document.head.querySelector('style[data-fieldnotes-ui]')).toBeNull();
  });

  it('keeps its shadow root for a piece whose styleRoot is undefined', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const { viewport, container } = setup(document.createElement('div'), shadow);
    mountEditor(viewport, container, { toolbar: { styleRoot: undefined } });
    expect(shadow.querySelectorAll('style[data-fieldnotes-ui]')).toHaveLength(1);
    expect(document.head.querySelector('style[data-fieldnotes-ui]')).toBeNull();
  });

  it('cleans up everything on a double destroy', () => {
    const { viewport, container } = setup();
    const tracker = trackSubscriptions(viewport);
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    openLayers(container);
    expect(editor.formatPanel?.element.hidden).toBe(false);
    editor.destroy();
    editor.destroy();
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.fieldnotes-ui')).toBeNull();
    editor.update({ zoomBar: {} });
    expect(container.querySelector('.fieldnotes-ui')).toBeNull();
  });

  it('removes its root when the viewport is destroyed first', () => {
    const { viewport, container } = setup();
    const tracker = trackSubscriptions(viewport);
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    openLayers(container);
    viewport.destroy();
    expect(container.querySelector('.fieldnotes-ui')).toBeNull();
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(tracker.open()).toBe(0);
    editor.destroy();
  });

  it('sets no observer where ResizeObserver is undefined', () => {
    const { viewport, container } = setup();
    vi.stubGlobal('ResizeObserver', undefined);
    const editor = mountEditor(viewport, container);
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('wide');
    expect(() => editor.destroy()).not.toThrow();
  });

  it('shows panels as sheets on a narrow container, one at a time, and Escape returns focus', () => {
    const { viewport, container, setWidth } = setup();
    setWidth(640);
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    const format = toggle(container, 'format');
    const layers = toggle(container, 'layers');
    expect(editor.formatPanel?.element.hidden).toBe(true);
    format?.click();
    expect(editor.formatPanel?.element.hidden).toBe(false);
    expect(format?.getAttribute('aria-expanded')).toBe('true');
    expect(editor.element.getAttribute('data-fieldnotes-ui-sheet')).toBe('format');
    layers?.click();
    expect(editor.formatPanel?.element.hidden).toBe(true);
    expect(editor.layersPanel?.element.hidden).toBe(false);
    escape(editor.layersPanel?.element);
    expect(editor.layersPanel?.element.hidden).toBe(true);
    expect(document.activeElement).toBe(layers);
    expect(editor.element.hasAttribute('data-fieldnotes-ui-sheet')).toBe(false);
    setWidth(1000);
    resize();
    expect(editor.formatPanel?.element.hidden).toBe(false);
    expect(format?.hidden).toBe(true);
  });

  it('points each toggle at its panel with ids unique across two editors', () => {
    const ids = [setup(), setup()].flatMap(({ viewport, container }) => {
      const editor = mountEditor(viewport, container);
      const format = editor.formatPanel?.element.id;
      const layers = editor.layersPanel?.element.id;
      expect(format).toBeTruthy();
      expect(layers).toBeTruthy();
      expect(toggle(container, 'format')?.getAttribute('aria-controls')).toBe(format);
      expect(toggle(container, 'layers')?.getAttribute('aria-controls')).toBe(layers);
      return [format, layers];
    });
    expect(new Set(ids).size).toBe(4);
  });

  it('labels the toggles and starts them collapsed', () => {
    const { viewport, container } = setup();
    mountEditor(viewport, container);
    expect(toggle(container, 'format')?.getAttribute('aria-label')).toBe('Format');
    expect(toggle(container, 'format')?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle(container, 'layers')?.getAttribute('aria-label')).toBe('Layers');
    expect(toggle(container, 'layers')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the format panel on a wide container only while the tool has a style', () => {
    const { viewport, container } = setup();
    viewport.setTool('hand');
    const editor = mountEditor(viewport, container);
    expect(editor.formatPanel?.element.hidden).toBe(true);
    viewport.setTool('pencil');
    expect(editor.formatPanel?.element.hidden).toBe(false);
  });

  it('opens and closes the layers panel from its toggle on a wide container', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    expect(editor.layersPanel?.element.hidden).toBe(true);
    openLayers(container);
    expect(editor.layersPanel?.element.hidden).toBe(false);
    openLayers(container);
    expect(editor.layersPanel?.element.hidden).toBe(true);
  });

  it('closes the open layers panel with Escape on a wide container', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    openLayers(container);
    escape(toggle(container, 'layers'));
    expect(editor.layersPanel?.element.hidden).toBe(true);
  });

  it('disables the format toggle on a narrow container without a style and closes its sheet', () => {
    const { viewport, container, setWidth } = setup();
    setWidth(640);
    viewport.setTool('hand');
    const editor = mountEditor(viewport, container);
    const format = toggle(container, 'format');
    expect(format?.disabled).toBe(true);
    viewport.setTool('pencil');
    expect(format?.disabled).toBe(false);
    format?.click();
    expect(editor.formatPanel?.element.hidden).toBe(false);
    viewport.setTool('hand');
    expect(editor.formatPanel?.element.hidden).toBe(true);
    expect(format?.getAttribute('aria-expanded')).toBe('false');
    viewport.setTool('pencil');
    expect(editor.formatPanel?.element.hidden).toBe(true);
  });

  it('closes an open format sheet when the container turns wide', () => {
    const { viewport, container, setWidth } = setup();
    setWidth(640);
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    toggle(container, 'format')?.click();
    setWidth(1000);
    resize();
    expect(editor.element.hasAttribute('data-fieldnotes-ui-sheet')).toBe(false);
    setWidth(640);
    resize();
    expect(editor.formatPanel?.element.hidden).toBe(true);
  });

  it('moves focus into a panel only for a keyboard click', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    const layers = toggle(container, 'layers');
    layers?.focus();
    press(layers, 1);
    expect(editor.layersPanel?.element.contains(document.activeElement)).toBe(false);
    press(layers, 1);
    layers?.focus();
    press(layers, 0);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Add layer');
  });

  it('cancels a rename with Escape and leaves the sheet open', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    openLayers(container);
    const name = editor.layersPanel?.element.querySelector<HTMLButtonElement>(
      '.fieldnotes-ui-layer-name',
    );
    name?.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    const input = editor.layersPanel?.element.querySelector<HTMLInputElement>(
      '.fieldnotes-ui-layer-name-input',
    );
    if (!input) throw new Error('no rename input');
    input.value = 'Renamed';
    escape(input);
    expect(input.isConnected).toBe(false);
    expect(viewport.layerManager.getLayers().map((layer) => layer.name)).not.toContain('Renamed');
    expect(editor.layersPanel?.element.hidden).toBe(false);
  });

  it('keeps the Escape that closes a sheet from reaching the window', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    openLayers(container);
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    editor.layersPanel?.element.dispatchEvent(event);
    window.removeEventListener('keydown', heard);
    expect(event.defaultPrevented).toBe(true);
    expect(heard).not.toHaveBeenCalled();
  });

  it('leaves out the format toggle with the format panel', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container, { formatPanel: false });
    expect(editor.formatPanel).toBeNull();
    expect(toggle(container, 'format')).toBeNull();
    expect(toggle(container, 'layers')).not.toBeNull();
  });

  it('leaves out the toggles island without either panel', () => {
    const { viewport, container } = setup();
    mountEditor(viewport, container, { formatPanel: false, layersPanel: false });
    expect(container.querySelector('.fieldnotes-ui-panel-toggles')).toBeNull();
  });

  it('creates the layers panel and its toggle on update', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container, { layersPanel: false });
    expect(toggle(container, 'layers')).toBeNull();
    editor.update({ layersPanel: {} });
    expect(editor.layersPanel?.element.parentElement).toBe(editor.element);
    expect(editor.layersPanel?.element.hidden).toBe(true);
    expect(toggle(container, 'layers')).not.toBeNull();
  });

  it('still calls the host onContentChange and passes the sections on', () => {
    const { viewport, container } = setup();
    viewport.setTool('hand');
    const onContentChange = vi.fn();
    const element = document.createElement('div');
    element.textContent = 'Host section';
    const editor = mountEditor(viewport, container, {
      formatPanel: {
        onContentChange,
        sections: [{ id: 'host', when: () => true, render: () => element }],
      },
    });
    expect(onContentChange).toHaveBeenLastCalledWith(true);
    expect(element.parentElement).toBe(editor.formatPanel?.element);
    expect(editor.formatPanel?.element.hidden).toBe(false);
  });

  it('labels the layers toggle and panel from its strings', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container, { strings: { layersPanel: 'Calques' } });
    expect(toggle(container, 'layers')?.getAttribute('aria-label')).toBe('Calques');
    expect(editor.layersPanel?.element.getAttribute('aria-label')).toBe('Calques');
  });

  it('mounts where the media query has no addEventListener', () => {
    const { viewport, container } = setup();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const editor = mountEditor(viewport, container);
    expect(editor.element.getAttribute('data-fieldnotes-ui-layout')).toBe('wide');
    editor.destroy();
  });

  it('hides the toggles island on a wide container when no toggle shows', () => {
    const { viewport, container, setWidth } = setup();
    mountEditor(viewport, container, { layersPanel: false });
    const island = container.querySelector<HTMLElement>('.fieldnotes-ui-panel-toggles');
    expect(island?.hidden).toBe(true);
    setWidth(640);
    resize();
    expect(island?.hidden).toBe(false);
  });

  it('skips hidden controls when a keyboard click opens a panel', () => {
    const { viewport, container, setWidth } = setup();
    setWidth(640);
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    const panel = editor.formatPanel?.element;
    const first = panel?.querySelector<HTMLElement>('button, input');
    const wrapper = first?.parentElement;
    if (!first || !wrapper) throw new Error('no control');
    wrapper.hidden = true;
    press(toggle(container, 'format'), 0);
    expect(document.activeElement).not.toBe(first);
    expect(panel?.contains(document.activeElement)).toBe(true);
  });

  it('moves focus to the toggle when the panel holding it hides', () => {
    const { viewport, container, setWidth } = setup();
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    editor.formatPanel?.element.querySelector<HTMLElement>('button')?.focus();
    setWidth(640);
    resize();
    expect(editor.formatPanel?.element.hidden).toBe(true);
    expect(document.activeElement).toBe(toggle(container, 'format'));
  });

  it('moves focus to the board when a sheet closes under a disabled toggle', () => {
    const { viewport, container, setWidth } = setup();
    setWidth(640);
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    press(toggle(container, 'format'), 0);
    expect(editor.formatPanel?.element.contains(document.activeElement)).toBe(true);
    viewport.setTool('hand');
    expect(document.activeElement).toBe(viewport.domLayer.parentElement);
  });

  it('moves focus to the board when the panel holding it hides without a visible toggle', () => {
    const { viewport, container } = setup();
    viewport.setTool('pencil');
    const editor = mountEditor(viewport, container);
    editor.formatPanel?.element.querySelector<HTMLElement>('button')?.focus();
    expect(editor.formatPanel?.element.contains(document.activeElement)).toBe(true);
    viewport.setTool('hand');
    expect(document.activeElement).toBe(viewport.domLayer.parentElement);
  });

  it('boardStrings', () => {
    const { viewport, container } = setup();
    const boardStrings = { actions: { 'edit.undo': 'Rückgängig' } };
    const editor = mountEditor(viewport, container, { boardStrings });
    const undoLabel = () =>
      editor.zoomBar?.element.querySelectorAll('button')[4]?.getAttribute('aria-label');
    expect(viewport.getStrings().actions['edit.undo']).toBe('Rückgängig');
    expect(undoLabel()).toBe('Rückgängig');
    const setStrings = vi.spyOn(viewport, 'setStrings');
    editor.update({ boardStrings });
    expect(setStrings).not.toHaveBeenCalled();
    editor.update({});
    expect(setStrings).toHaveBeenCalledOnce();
    expect(setStrings).toHaveBeenCalledWith(undefined);
    expect(undoLabel()).toBe('Undo');
  });

  it('boardStrings left out keeps the viewport table', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const viewport = new Viewport(container, {
      tools: createDefaultTools(),
      strings: { names: { frame: 'R' } },
    });
    viewports.push(viewport);
    const setStrings = vi.spyOn(viewport, 'setStrings');
    const editor = mountEditor(viewport, container);
    editor.update({});
    expect(setStrings).not.toHaveBeenCalled();
    expect(viewport.getStrings().names.frame).toBe('R');
  });

  describe('library', () => {
    const box: LibraryItem = {
      id: 'box',
      name: 'Box',
      elements: buildElements([{ type: 'shape', x: 0, y: 0, width: 30, height: 30 }]),
    };
    const library = (extra: { onDragStart?: () => void; onDragEnd?: () => void } = {}) => ({
      items: [box],
      onItemsChange: vi.fn(),
      ...extra,
    });
    const panelOf = (container: HTMLElement) =>
      container.querySelector<HTMLElement>('.fieldnotes-ui-library-panel');
    const pointer = (target: Element, type: string, clientX: number) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          isPrimary: true,
          button: 0,
          pointerType: 'mouse',
          clientX,
          clientY: 300,
        }),
      );
    const itemButton = (container: HTMLElement) => {
      const button = panelOf(container)?.querySelector<HTMLButtonElement>(
        '.fieldnotes-ui-library-item',
      );
      if (!button) throw new Error('no library item');
      button.setPointerCapture = vi.fn();
      return button;
    };
    const startDrag = (button: HTMLElement) => {
      pointer(button, 'pointerdown', 300);
      pointer(button, 'pointermove', 320);
    };

    it('adds no library toggle or panel without library', () => {
      const { viewport, container } = setup();
      const editor = mountEditor(viewport, container);
      const toggles = container.querySelector('.fieldnotes-ui-panel-toggles');
      expect([...(toggles?.children ?? [])].map((child) => child.classList[1])).toEqual([
        'fieldnotes-ui-toggle-format',
        'fieldnotes-ui-toggle-layers',
      ]);
      expect(container.querySelector('.fieldnotes-ui-library-panel')).toBeNull();
      expect(editor.libraryPanel).toBeNull();
    });

    it('opens the library panel from a third toggle, closing layers, and Escape returns focus', () => {
      const { viewport, container } = setup();
      const editor = mountEditor(viewport, container, { library: library() });
      const libraryToggle = toggle(container, 'library');
      expect(libraryToggle?.previousElementSibling).toBe(toggle(container, 'layers'));
      expect(libraryToggle?.getAttribute('aria-label')).toBe('Library');
      expect(libraryToggle?.getAttribute('aria-controls')).toBe(editor.libraryPanel?.element.id);
      expect(editor.libraryPanel?.element.parentElement).toBe(editor.element);
      expect(editor.libraryPanel?.element.hidden).toBe(true);
      openLayers(container);
      press(libraryToggle ?? null, 1);
      expect(editor.layersPanel?.element.hidden).toBe(true);
      expect(editor.libraryPanel?.element.hidden).toBe(false);
      expect(libraryToggle?.getAttribute('aria-expanded')).toBe('true');
      escape(editor.libraryPanel?.element);
      expect(editor.libraryPanel?.element.hidden).toBe(true);
      expect(libraryToggle?.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(libraryToggle);
    });

    it('adds and removes the library panel on update', () => {
      const { viewport, container } = setup();
      const editor = mountEditor(viewport, container);
      editor.update({ library: library() });
      const panel = editor.libraryPanel?.element;
      expect(panel?.parentElement).toBe(editor.element);
      expect(toggle(container, 'library')).not.toBeNull();
      press(toggle(container, 'library'), 1);
      editor.update({});
      expect(editor.libraryPanel).toBeNull();
      expect(panel?.isConnected).toBe(false);
      expect(toggle(container, 'library')).toBeNull();
      expect(editor.element.hasAttribute('data-fieldnotes-ui-sheet')).toBe(false);
    });

    it('below wide, hides the sheet only visually while dragging and closes it after', () => {
      const { viewport, container, setWidth } = setup();
      setWidth(640);
      const onDragStart = vi.fn();
      const onDragEnd = vi.fn();
      const editor = mountEditor(viewport, container, {
        library: library({ onDragStart, onDragEnd }),
      });
      press(toggle(container, 'library'), 1);
      const button = itemButton(container);
      button.focus();
      startDrag(button);
      expect(onDragStart).toHaveBeenCalledTimes(1);
      expect(editor.element.hasAttribute('data-fieldnotes-ui-dragging')).toBe(true);
      expect(editor.libraryPanel?.element.hidden).toBe(false);
      expect(getComputedStyle(button).visibility).toBe('hidden');
      expect(document.activeElement).toBe(button);
      pointer(button, 'pointercancel', 320);
      expect(onDragEnd).toHaveBeenCalledTimes(1);
      expect(editor.element.hasAttribute('data-fieldnotes-ui-dragging')).toBe(false);
      expect(editor.libraryPanel?.element.hidden).toBe(true);
      expect(toggle(container, 'library')?.getAttribute('aria-expanded')).toBe('false');
    });

    it('keeps the library panel open and visible through a drag on a wide container', () => {
      const { viewport, container } = setup();
      const onDragEnd = vi.fn();
      const editor = mountEditor(viewport, container, { library: library({ onDragEnd }) });
      press(toggle(container, 'library'), 1);
      const button = itemButton(container);
      startDrag(button);
      expect(editor.element.hasAttribute('data-fieldnotes-ui-dragging')).toBe(true);
      expect(getComputedStyle(button).visibility).toBe('visible');
      pointer(button, 'pointercancel', 320);
      expect(onDragEnd).toHaveBeenCalledTimes(1);
      expect(editor.libraryPanel?.element.hidden).toBe(false);
      expect(toggle(container, 'library')?.getAttribute('aria-expanded')).toBe('true');
    });

    it('ends a drag once when destroyed mid-drag', () => {
      const { viewport, container } = setup();
      const onDragEnd = vi.fn();
      const editor = mountEditor(viewport, container, { library: library({ onDragEnd }) });
      press(toggle(container, 'library'), 1);
      startDrag(itemButton(container));
      const root = editor.element;
      editor.destroy();
      expect(onDragEnd).toHaveBeenCalledTimes(1);
      expect(root.hasAttribute('data-fieldnotes-ui-dragging')).toBe(false);
    });
  });
});
