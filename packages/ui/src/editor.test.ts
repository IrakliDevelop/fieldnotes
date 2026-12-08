import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Viewport, createDefaultTools } from '@fieldnotes/core';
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

describe('mountEditor', () => {
  it('appends its root last in the container with three islands', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    expect(container.lastElementChild).toBe(editor.element);
    expect(editor.element.classList.contains('fieldnotes-ui-editor')).toBe(true);
    expect(islands(editor.element)).toHaveLength(3);
    expect(editor.toolbar?.element.parentElement).toBe(editor.element);
    expect(editor.zoomBar?.element.parentElement).toBe(editor.element);
    expect(editor.themeSwitch?.element.parentElement).toBe(editor.element);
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
    expect(islands(editor.element)).toHaveLength(3);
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
    expect(islands(editor.element)).toHaveLength(2);
    editor.update({ zoomBar: {} });
    expect(editor.zoomBar?.element.parentElement).toBe(editor.element);
    expect(islands(editor.element)).toHaveLength(3);
  });

  it('destroys a piece that becomes false on update', () => {
    const { viewport, container } = setup();
    const editor = mountEditor(viewport, container);
    const toolbar = editor.toolbar?.element;
    editor.update({ toolbar: false });
    expect(editor.toolbar).toBeNull();
    expect(toolbar?.isConnected).toBe(false);
    expect(islands(editor.element)).toHaveLength(2);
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
    const editor = mountEditor(viewport, container);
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
    const editor = mountEditor(viewport, container);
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
});
