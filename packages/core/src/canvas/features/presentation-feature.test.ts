/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Viewport } from '../viewport';
import type { ViewportOptions } from '../viewport';
import { presentationFeature } from './presentation-feature';
import { featureHostOf } from '../feature-host';
import { createFrame } from '../../elements/frame-element';
import { createNote } from '../../elements/element-factory';
import { SelectTool } from '../../tools/select-tool';
import { createDefaultTools } from '../../tools/default-tools';
import type * as PresentationModule from '../presentation';

const failStart = vi.hoisted(() => ({ value: false }));

vi.mock('../presentation', async (importOriginal) => {
  const actual = await importOriginal<typeof PresentationModule>();
  class PresentationMode extends actual.PresentationMode {
    constructor(deps: ConstructorParameters<typeof actual.PresentationMode>[0]) {
      if (failStart.value) throw new Error('presentation start failed');
      super(deps);
    }
  }
  return { ...actual, PresentationMode };
});

let container: HTMLDivElement;
const viewports: Viewport[] = [];

function createViewport(options?: ViewportOptions): Viewport {
  const viewport = new Viewport(container, options);
  viewports.push(viewport);
  return viewport;
}

function addFrames(viewport: Viewport): void {
  for (const [index, x] of [0, 1000].entries()) {
    viewport.store.add(
      createFrame({
        position: { x, y: 0 },
        size: { w: 400, h: 324 },
        layerId: viewport.layerManager.activeLayerId,
        index: `a${index}`,
      }),
    );
  }
}

const start = (viewport: Viewport) =>
  viewport.presentation.start({ fullscreen: false, animate: false });

const pressEscape = () =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));

beforeEach(() => {
  container = document.createElement('div');
  Object.defineProperties(container, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  document.body.appendChild(container);
});

afterEach(() => {
  failStart.value = false;
  for (const viewport of viewports.splice(0)) viewport.destroy();
  container.remove();
  vi.useRealTimers();
});

describe('presentationFeature', () => {
  it('without the feature, start throws and getState is one stable inactive state', () => {
    const viewport = createViewport();
    addFrames(viewport);
    expect(() => start(viewport)).toThrow(
      'Viewport: presentation needs `presentationFeature()` in `plugins`',
    );
    const state = viewport.presentation.getState();
    expect(state).toEqual({ active: false, index: -1, count: 0, fullscreen: false });
    expect(viewport.presentation.getState()).toBe(state);
  });

  it('with the feature, start presents a scene with two frames', () => {
    const viewport = createViewport({ plugins: [presentationFeature()] });
    addFrames(viewport);
    expect(start(viewport)).toBe(true);
    expect(viewport.presentation.getState()).toEqual({
      active: true,
      index: 0,
      count: 2,
      fullscreen: false,
    });
  });

  it('Escape does not end the presentation while the context menu is open', () => {
    const viewport = createViewport({
      plugins: [presentationFeature()],
      tools: [new SelectTool()],
    });
    addFrames(viewport);
    const note = createNote({
      position: { x: 0, y: 0 },
      layerId: viewport.layerManager.activeLayerId,
    });
    viewport.store.add(note);
    expect(start(viewport)).toBe(true);
    viewport.toolManager.getTool<SelectTool>('select')?.setSelection([note.id]);
    viewport.openContextMenu({ x: 10, y: 10 });
    expect(document.querySelector('.fieldnotes-context-menu')).not.toBeNull();
    pressEscape();
    expect(viewport.presentation.getState().active).toBe(true);
  });

  it('starting and exiting a presentation each notify action state once', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const viewport = createViewport({ plugins: [presentationFeature()] });
    addFrames(viewport);
    const listener = vi.fn();
    viewport.actions.onStateChange(listener);
    vi.advanceTimersToNextFrame();
    listener.mockClear();

    expect(start(viewport)).toBe(true);
    vi.advanceTimersToNextFrame();
    expect(listener).toHaveBeenCalledTimes(1);
    viewport.presentation.exit();
    vi.advanceTimersToNextFrame();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('a tracked overlay that reports open keeps Escape from ending the presentation', () => {
    const viewport = createViewport({ plugins: [presentationFeature()] });
    addFrames(viewport);
    expect(start(viewport)).toBe(true);
    const untrack = featureHostOf(viewport).trackOverlay(() => true);
    pressEscape();
    expect(viewport.presentation.getState().active).toBe(true);
    untrack();
    pressEscape();
    expect(viewport.presentation.getState().active).toBe(false);
  });

  it('one feature object serves two viewports independently', () => {
    const feature = presentationFeature();
    const first = createViewport({ plugins: [feature] });
    const second = createViewport({ plugins: [feature] });
    addFrames(first);
    addFrames(second);
    expect(first.runAction('presentation.start')).toBe(true);
    expect(first.presentation.getState().active).toBe(true);
    expect(second.presentation.getState().active).toBe(false);
    first.destroy();
    expect(second.runAction('presentation.start')).toBe(true);
    expect(second.presentation.getState().active).toBe(true);
  });

  it('destroy ends a running presentation and detaches it from the viewport', () => {
    const viewport = createViewport({ plugins: [presentationFeature()] });
    addFrames(viewport);
    expect(start(viewport)).toBe(true);
    const running = viewport.presentation;
    viewport.destroy();
    expect(running.getState().active).toBe(false);
    expect(() => start(viewport)).toThrow('presentationFeature()');
    expect(container.children).toHaveLength(0);
  });

  it('a start failure makes the constructor throw and leaves the viewport destroyed', () => {
    failStart.value = true;
    expect(() => new Viewport(container, { plugins: [presentationFeature()] })).toThrow(
      'presentation start failed',
    );
    expect(container.children).toHaveLength(0);
  });

  it('registers presentation actions after the built-ins and before link and edit-text', () => {
    const viewport = createViewport({
      plugins: [presentationFeature()],
      tools: [new SelectTool()],
    });
    const note = createNote({
      position: { x: 0, y: 0 },
      layerId: viewport.layerManager.activeLayerId,
    });
    viewport.store.add(note);
    viewport.toolManager.getTool<SelectTool>('select')?.setSelection([note.id]);
    const ids = viewport.actions.list().map((action) => action.id);
    const firstPresentation = ids.indexOf('presentation.start');
    expect(ids.slice(firstPresentation)).toEqual([
      'presentation.start',
      'presentation.exit',
      'presentation.next',
      'presentation.previous',
      'link.set',
      'link.remove',
      'link.open',
      'selection.edit-text',
      'arrange.align-left',
      'arrange.align-center',
      'arrange.align-right',
      'arrange.align-top',
      'arrange.align-middle',
      'arrange.align-bottom',
      'arrange.distribute-horizontal',
      'arrange.distribute-vertical',
      'arrange.flip-horizontal',
      'arrange.flip-vertical',
      'tool.select',
    ]);
    expect(
      ids.slice(0, firstPresentation).some((id) => /^(link|selection\.edit|tool)/.test(id)),
    ).toBe(false);
  });
});

describe('presentation announcements', () => {
  function spokenViewport(): { viewport: Viewport; said: string[]; regionTexts: string[] } {
    vi.useFakeTimers();
    const viewport = createViewport({
      plugins: [presentationFeature()],
      tools: createDefaultTools(),
    });
    const said: string[] = [];
    vi.spyOn(viewport, 'announce').mockImplementation((message) => {
      said.push(message);
    });
    const regionTexts: string[] = [];
    const region = container.querySelector('[role="status"]');
    if (!region) throw new Error('status region not found');
    new MutationObserver(() => regionTexts.push(region.textContent ?? '')).observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return { viewport, said, regionTexts };
  }

  it('speaks each frame slide with its title and never the tool presentation switches to', async () => {
    const { viewport, said, regionTexts } = spokenViewport();
    for (const [index, title] of ['Intro', 'Plan'].entries()) {
      viewport.store.add(
        createFrame({
          position: { x: index * 1000, y: 0 },
          size: { w: 400, h: 324 },
          layerId: viewport.layerManager.activeLayerId,
          index: `a${index}`,
          title,
        }),
      );
    }
    expect(start(viewport)).toBe(true);
    expect(viewport.toolManager.activeTool?.name).toBe('hand');
    expect(said).toEqual(['Slide 1 of 2: Intro']);
    viewport.presentation.next();
    expect(said).toEqual(['Slide 1 of 2: Intro', 'Slide 2 of 2: Plan']);
    viewport.presentation.exit();
    expect(viewport.toolManager.activeTool?.name).toBe('select');
    vi.advanceTimersByTime(1000);
    await Promise.resolve();
    expect(said).toHaveLength(2);
    expect(regionTexts.join(' ')).not.toMatch(/tool/);
  });

  it('speaks a slide without a frame by its number', () => {
    const { viewport, said } = spokenViewport();
    viewport.presentation.start({
      fullscreen: false,
      animate: false,
      slides: [{ view: { x: 0, y: 0, w: 400, h: 300 } }],
    });
    expect(said).toEqual(['Slide 1 of 1']);
  });
});

describe('presentation announcements for blank titles', () => {
  it('speaks a frame with a blank title by its number', () => {
    vi.useFakeTimers();
    const viewport = createViewport({ plugins: [presentationFeature()] });
    const said: string[] = [];
    vi.spyOn(viewport, 'announce').mockImplementation((message) => {
      said.push(message);
    });
    viewport.store.add(
      createFrame({
        position: { x: 0, y: 0 },
        size: { w: 400, h: 324 },
        layerId: viewport.layerManager.activeLayerId,
        title: '   ',
      }),
    );
    expect(start(viewport)).toBe(true);
    expect(said).toEqual(['Slide 1 of 1']);
  });
});

describe('presentation announcements from the strings table', () => {
  it('speaks a slide entry function with index and count', () => {
    vi.useFakeTimers();
    const viewport = createViewport({
      plugins: [presentationFeature()],
      strings: { a11y: { slide: ({ index, count }) => `${String(index)}/${String(count)}` } },
    });
    const said: string[] = [];
    vi.spyOn(viewport, 'announce').mockImplementation((message) => {
      said.push(message);
    });
    viewport.presentation.start({
      fullscreen: false,
      animate: false,
      slides: [
        { view: { x: 0, y: 0, w: 400, h: 300 } },
        { view: { x: 500, y: 0, w: 400, h: 300 } },
      ],
    });
    expect(said).toEqual(['1/2']);
  });
});
