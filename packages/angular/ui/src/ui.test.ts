import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, NgZone, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as ui from '@fieldnotes/ui';
import { SelectTool } from '@fieldnotes/core';
import type { LibraryItem } from '@fieldnotes/core';
import type {
  ColorPickerOptions,
  EditorOptions,
  LibraryPanelOptions,
  ToolbarOptions,
  UiPiece,
} from '@fieldnotes/ui';
import { FieldNotesCanvas } from '@fieldnotes/angular';
import { countOpenListeners } from '../../src/test-utils/count-listeners';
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

const item = (name: string): LibraryItem => ({ id: name, name, elements: [] });
const itemNames = (root: Element) =>
  [...root.querySelectorAll('.fieldnotes-ui-library-item')].map((button) =>
    button.getAttribute('aria-label'),
  );
const onItemsChange = () => undefined;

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

/** Wraps a piece so `update` records its argument and `destroy` counts calls. */
function spied<O, P extends UiPiece<O>>(
  piece: P,
  updates: (O | undefined)[],
  destroys: { count: number },
): P {
  return {
    ...piece,
    element: piece.element,
    update: (next?: O) => updates.push(next),
    destroy: () => {
      destroys.count++;
      piece.destroy();
    },
  };
}

@Component({
  imports: [FieldNotesCanvas, Toolbar],
  template: '<fn-canvas [tools]="tools"><fn-toolbar /></fn-canvas>',
})
class Host {
  readonly tools = [new SelectTool()];
}

@Component({
  imports: [FieldNotesCanvas, ZoomBar, ThemeSwitch, FormatPanel, LayersPanel],
  template: `<fn-canvas [tools]="tools">
    @switch (piece()) {
      @case ('zoomBar') {
        <fn-zoom-bar class="host" />
      }
      @case ('themeSwitch') {
        <fn-theme-switch class="host" />
      }
      @case ('formatPanel') {
        <fn-format-panel class="host" />
      }
      @case ('layersPanel') {
        <fn-layers-panel class="host" />
      }
    }
  </fn-canvas>`,
})
class PiecesHost {
  readonly tools = [new SelectTool()];
  readonly piece = signal('');
}

@Component({
  imports: [FieldNotesCanvas, Toolbar],
  template: '<fn-canvas>@if (shown()) {<fn-toolbar [options]="options()" />}</fn-canvas>',
})
class OptionsHost {
  readonly shown = signal(true);
  readonly options = signal<ToolbarOptions>({ strings: {} });
}

@Component({
  imports: [FieldNotesCanvas, Editor],
  template: '<fn-canvas>@if (shown()) {<fn-editor [options]="options()" />}</fn-canvas>',
})
class EditorHost {
  readonly shown = signal(true);
  readonly options = signal<EditorOptions>({ zoomBar: false });
}

@Component({
  imports: [FieldNotesCanvas, LibraryPanel],
  template:
    '<fn-canvas>@if (shown()) {<fn-library-panel class="host" [options]="options()" />}</fn-canvas>',
})
class LibraryHost {
  readonly shown = signal(true);
  readonly options = signal<LibraryPanelOptions>({ items: [item('Box')], onItemsChange });
}

const onChange = () => undefined;

@Component({
  imports: [ColorPicker],
  template: '@if (shown()) {<fn-color-picker [options]="options()" />}',
})
class PickerHost {
  readonly shown = signal(true);
  readonly options = signal<ColorPickerOptions>({ label: 'Fill', onChange });
}

describe('@fieldnotes/angular/ui', () => {
  it('mounts one toolbar under fn-canvas and destroys it exactly once', async () => {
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
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect(
      fixture.nativeElement.querySelectorAll('fn-toolbar .fieldnotes-ui-toolbar'),
    ).toHaveLength(1);
    fixture.destroy();
    expect(destroys).toBe(1);
    expect(open()).toBe(0);
  });

  it.each([
    ['zoomBar', 'fn-zoom-bar', '.fieldnotes-ui-zoom-bar'],
    ['themeSwitch', 'fn-theme-switch', '.fieldnotes-ui-theme-switch'],
    ['formatPanel', 'fn-format-panel', '.fieldnotes-ui-format-panel'],
    ['layersPanel', 'fn-layers-panel', '.fieldnotes-ui-layers-panel'],
  ])('%s mounts one root inside its host element', async (piece, tag, selector) => {
    const fixture = TestBed.createComponent(PiecesHost);
    fixture.componentInstance.piece.set(piece);
    await fixture.whenStable();
    const roots = fixture.nativeElement.querySelectorAll(selector);
    expect(roots).toHaveLength(1);
    expect(roots[0]?.parentElement?.tagName).toBe(tag.toUpperCase());
    expect(roots[0]?.parentElement?.className).toBe('host');
  });

  it('a new options object updates the piece once without recreating it', async () => {
    const updates: (ToolbarOptions | undefined)[] = [];
    const destroys = { count: 0 };
    const create = vi
      .spyOn(ui, 'createToolbar')
      .mockImplementation((viewport, options) =>
        spied(actual.createToolbar(viewport, options), updates, destroys),
      );
    const fixture = TestBed.createComponent(OptionsHost);
    await fixture.whenStable();
    const next: ToolbarOptions = { strings: {} };
    fixture.componentInstance.options.set(next);
    await fixture.whenStable();
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toBe(next);
  });

  it('a piece added after the viewport is ready is not updated with its creation options', async () => {
    const updates: (ToolbarOptions | undefined)[] = [];
    const destroys = { count: 0 };
    const create = vi
      .spyOn(ui, 'createToolbar')
      .mockImplementation((viewport, options) =>
        spied(actual.createToolbar(viewport, options), updates, destroys),
      );
    const fixture = TestBed.createComponent(OptionsHost);
    fixture.componentInstance.shown.set(false);
    await fixture.whenStable();
    fixture.componentInstance.shown.set(true);
    await fixture.whenStable();
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([]);
  });

  it('<fn-editor /> puts the editor root directly under fn-canvas, updates it and destroys it once', async () => {
    const updates: (EditorOptions | undefined)[] = [];
    const destroys = { count: 0 };
    const create = vi
      .spyOn(ui, 'mountEditor')
      .mockImplementation((viewport, container, options) =>
        spied(actual.mountEditor(viewport, container, options), updates, destroys),
      );
    const fixture = TestBed.createComponent(EditorHost);
    await fixture.whenStable();
    const canvas = fixture.nativeElement.querySelector('fn-canvas');
    const root = fixture.nativeElement.querySelector('.fieldnotes-ui-editor');
    expect(root?.parentElement).toBe(canvas);
    const next: EditorOptions = { zoomBar: false };
    fixture.componentInstance.options.set(next);
    await fixture.whenStable();
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([next]);
    fixture.componentInstance.shown.set(false);
    await fixture.whenStable();
    expect(destroys.count).toBe(1);
    expect(root?.isConnected).toBe(false);
  });

  it('<fn-library-panel> shows its items, follows new options and is destroyed once', async () => {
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
    const fixture = TestBed.createComponent(LibraryHost);
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const root = element.querySelector('.fieldnotes-ui-library-panel');
    expect(root?.parentElement?.className).toBe('host');
    expect(itemNames(element)).toEqual(['Box']);
    fixture.componentInstance.options.set({ items: [item('Box'), item('Star')], onItemsChange });
    await fixture.whenStable();
    expect(create).toHaveBeenCalledTimes(1);
    expect(element.querySelector('.fieldnotes-ui-library-panel')).toBe(root);
    expect(itemNames(element)).toEqual(['Box', 'Star']);
    fixture.componentInstance.shown.set(false);
    await fixture.whenStable();
    expect(destroys).toBe(1);
  });

  it('<fn-editor> with options.library shows the library toggle and panel', async () => {
    const fixture = TestBed.createComponent(EditorHost);
    fixture.componentInstance.options.set({ library: { items: [item('Box')], onItemsChange } });
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.fieldnotes-ui-toggle-library')).not.toBeNull();
    expect(itemNames(element)).toEqual(['Box']);
  });

  it('mounts a colour picker without a canvas, updates it and destroys it once', async () => {
    const updates: (ColorPickerOptions | undefined)[] = [];
    const destroys = { count: 0 };
    const create = vi
      .spyOn(ui, 'createColorPicker')
      .mockImplementation((options) => spied(actual.createColorPicker(options), updates, destroys));
    const fixture = TestBed.createComponent(PickerHost);
    await fixture.whenStable();
    expect(
      fixture.nativeElement.querySelectorAll('fn-color-picker > .fieldnotes-ui-color-picker'),
    ).toHaveLength(1);
    const next: ColorPickerOptions = { label: 'Stroke', onChange };
    fixture.componentInstance.options.set(next);
    await fixture.whenStable();
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([next]);
    fixture.componentInstance.shown.set(false);
    await fixture.whenStable();
    expect(destroys.count).toBe(1);
  });

  it.runIf('Zone' in globalThis)('creates the piece outside the Angular zone', async () => {
    const inZone: boolean[] = [];
    vi.spyOn(ui, 'createToolbar').mockImplementation((viewport, options) => {
      inZone.push(NgZone.isInAngularZone());
      return actual.createToolbar(viewport, options);
    });
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect(inZone).toEqual([false]);
  });

  it('fn-toolbar outside fn-canvas throws', () => {
    expect(() => TestBed.createComponent(Toolbar)).toThrow(
      'injectViewport must be used inside <fn-canvas>',
    );
  });
});
