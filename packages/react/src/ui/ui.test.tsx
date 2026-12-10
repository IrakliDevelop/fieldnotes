import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import * as ui from '@fieldnotes/ui';
import { SelectTool } from '@fieldnotes/core';
import type { LibraryItem, Viewport } from '@fieldnotes/core';
import type { LibraryPanelOptions, ToolbarOptions, UiPiece } from '@fieldnotes/ui';
import { FieldNotesCanvas } from '../field-notes-canvas';
import { trackSubscriptions } from '../../../ui/src/test-utils/track-subscriptions';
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
const itemNames = (container: HTMLElement) =>
  [...container.querySelectorAll('.fieldnotes-ui-library-item')].map((button) =>
    button.getAttribute('aria-label'),
  );

type Wrap = <O>(viewport: Viewport, piece: UiPiece<O>) => UiPiece<O>;

function makeContext(): CanvasRenderingContext2D {
  const state: Record<string, unknown> = {};
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      return vi.fn();
    },
    set(target, prop, value) {
      target[prop as string] = value;
      return true;
    },
  };
  return new Proxy(state, handler) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeContext());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('@fieldnotes/react/ui', () => {
  it('creates twice and destroys each piece exactly once under StrictMode', () => {
    let tracker: ReturnType<typeof trackSubscriptions> | undefined;
    const destroys: number[] = [];
    vi.spyOn(ui, 'createToolbar').mockImplementation((viewport, options) => {
      // Not in onReady: under StrictMode its reused listener spies also count the live viewport's own.
      tracker ??= trackSubscriptions(viewport);
      const piece = actual.createToolbar(viewport, options);
      const index = destroys.push(0) - 1;
      const destroy = piece.destroy.bind(piece);
      return {
        ...piece,
        element: piece.element,
        destroy: () => {
          destroys[index] = (destroys[index] ?? 0) + 1;
          destroy();
        },
      };
    });
    const { container, unmount } = render(
      <StrictMode>
        <FieldNotesCanvas tools={[new SelectTool()]}>
          <Toolbar />
        </FieldNotesCanvas>
      </StrictMode>,
    );
    expect(container.querySelectorAll('.fieldnotes-ui-toolbar')).toHaveLength(1);
    unmount();
    expect(destroys).toEqual([1, 1]);
    expect(tracker?.open()).toBe(0);
    expect(tracker?.listeners()).toBe(0);
  });

  it('a new options object updates the piece once without recreating it', () => {
    const updates: (ToolbarOptions | undefined)[] = [];
    const create = vi.spyOn(ui, 'createToolbar').mockImplementation((viewport, options) => {
      const piece = actual.createToolbar(viewport, options);
      return { ...piece, element: piece.element, update: (next) => updates.push(next) };
    });
    const first: ToolbarOptions = { strings: {} };
    const { rerender } = render(
      <FieldNotesCanvas tools={[new SelectTool()]}>
        <Toolbar options={first} />
      </FieldNotesCanvas>,
    );
    const next: ToolbarOptions = { strings: {} };
    rerender(
      <FieldNotesCanvas tools={[new SelectTool()]}>
        <Toolbar options={next} />
      </FieldNotesCanvas>,
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toBe(next);
  });

  it('Editor mounts its root directly under the canvas div and unmount removes it', () => {
    const { container, unmount } = render(
      <FieldNotesCanvas data-testid="canvas">
        <Editor />
      </FieldNotesCanvas>,
    );
    const canvas = container.querySelector('[data-testid="canvas"]');
    const root = container.querySelector('.fieldnotes-ui-editor');
    expect(root?.parentElement).toBe(canvas);
    expect(canvas?.querySelector('.fieldnotes-ui-format-panel')).not.toBeNull();
    expect(canvas?.querySelector('.fieldnotes-ui-layers-panel')).not.toBeNull();
    unmount();
    expect(root?.isConnected).toBe(false);
  });

  it('Editor forwards boardStrings to the viewport', () => {
    const onReady = vi.fn<(viewport: Viewport) => void>();
    render(
      <FieldNotesCanvas onReady={onReady}>
        <Editor options={{ boardStrings: { actions: { 'edit.undo': 'X' } } }} />
      </FieldNotesCanvas>,
    );
    expect(onReady.mock.calls[0]?.[0].getStrings().actions['edit.undo']).toBe('X');
  });

  it.each([
    ['ZoomBar', ZoomBar, '.fieldnotes-ui-zoom-bar'],
    ['ThemeSwitch', ThemeSwitch, '.fieldnotes-ui-theme-switch'],
    ['FormatPanel', FormatPanel, '.fieldnotes-ui-format-panel'],
    ['LayersPanel', LayersPanel, '.fieldnotes-ui-layers-panel'],
  ] as const)('%s mounts one root inside a host with the className', (_, Piece, selector) => {
    const { container } = render(
      <FieldNotesCanvas>
        <Piece className="host" />
      </FieldNotesCanvas>,
    );
    const roots = container.querySelectorAll(selector);
    expect(roots).toHaveLength(1);
    expect(roots[0]?.parentElement?.className).toBe('host');
  });

  const panels = [
    [
      'FormatPanel',
      FormatPanel,
      '.fieldnotes-ui-format-panel',
      (wrap: Wrap) =>
        vi
          .spyOn(ui, 'createFormatPanel')
          .mockImplementation((viewport, options) =>
            wrap(viewport, actual.createFormatPanel(viewport, options)),
          ),
    ],
    [
      'LayersPanel',
      LayersPanel,
      '.fieldnotes-ui-layers-panel',
      (wrap: Wrap) =>
        vi
          .spyOn(ui, 'createLayersPanel')
          .mockImplementation((viewport, options) =>
            wrap(viewport, actual.createLayersPanel(viewport, options)),
          ),
    ],
  ] as const;

  it.each(panels)(
    '%s is created twice and destroyed once each under StrictMode',
    (_, Piece, selector, spy) => {
      let tracker: ReturnType<typeof trackSubscriptions> | undefined;
      const destroys: number[] = [];
      spy((viewport, piece) => {
        tracker ??= trackSubscriptions(viewport);
        const index = destroys.push(0) - 1;
        const destroy = piece.destroy.bind(piece);
        return {
          ...piece,
          element: piece.element,
          destroy: () => {
            destroys[index] = (destroys[index] ?? 0) + 1;
            destroy();
          },
        };
      });
      const { container, unmount } = render(
        <StrictMode>
          <FieldNotesCanvas tools={[new SelectTool()]}>
            <Piece />
          </FieldNotesCanvas>
        </StrictMode>,
      );
      expect(container.querySelectorAll(selector)).toHaveLength(1);
      unmount();
      expect(destroys).toEqual([1, 1]);
      expect(tracker?.open()).toBe(0);
    },
  );

  it.each(panels)(
    'a new %s options object updates the piece once without recreating it',
    (_, Piece, _selector, spy) => {
      const updates: unknown[] = [];
      const create = spy((_viewport, piece) => ({
        ...piece,
        element: piece.element,
        update: (next) => updates.push(next),
      }));
      const { rerender } = render(
        <FieldNotesCanvas tools={[new SelectTool()]}>
          <Piece options={{ strings: {} }} />
        </FieldNotesCanvas>,
      );
      const next = { strings: {} };
      rerender(
        <FieldNotesCanvas tools={[new SelectTool()]}>
          <Piece options={next} />
        </FieldNotesCanvas>,
      );
      expect(create).toHaveBeenCalledTimes(1);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toBe(next);
    },
  );

  it('LibraryPanel shows its items, follows new options and unmount destroys it once', () => {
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
    const { container, rerender, unmount } = render(
      <FieldNotesCanvas>
        <LibraryPanel options={{ items: [item('Box')], onItemsChange }} className="host" />
      </FieldNotesCanvas>,
    );
    const root = container.querySelector('.fieldnotes-ui-library-panel');
    expect(root?.parentElement?.className).toBe('host');
    expect(itemNames(container)).toEqual(['Box']);
    const next: LibraryPanelOptions = { items: [item('Box'), item('Star')], onItemsChange };
    rerender(
      <FieldNotesCanvas>
        <LibraryPanel options={next} className="host" />
      </FieldNotesCanvas>,
    );
    expect(container.querySelector('.fieldnotes-ui-library-panel')).toBe(root);
    expect(itemNames(container)).toEqual(['Box', 'Star']);
    unmount();
    expect(root?.isConnected).toBe(false);
    expect(destroys).toBe(1);
  });

  it('Editor with options.library shows the library toggle and panel', () => {
    const { container } = render(
      <FieldNotesCanvas>
        <Editor options={{ library: { items: [item('Box')], onItemsChange: vi.fn() } }} />
      </FieldNotesCanvas>,
    );
    expect(container.querySelector('.fieldnotes-ui-toggle-library')).not.toBeNull();
    expect(itemNames(container)).toEqual(['Box']);
  });

  it('mounts a colour picker without a canvas and destroys it once', () => {
    const destroys: number[] = [];
    vi.spyOn(ui, 'createColorPicker').mockImplementation((options) => {
      const piece = actual.createColorPicker(options);
      const index = destroys.push(0) - 1;
      const destroy = piece.destroy.bind(piece);
      return {
        ...piece,
        element: piece.element,
        destroy: () => {
          destroys[index] = (destroys[index] ?? 0) + 1;
          destroy();
        },
      };
    });
    const options = { label: 'Fill', onChange: () => undefined };
    const { container, unmount } = render(
      <StrictMode>
        <ColorPicker options={options} />
      </StrictMode>,
    );
    expect(container.querySelectorAll('.fieldnotes-ui-color-picker')).toHaveLength(1);
    unmount();
    expect(destroys).toEqual([1, 1]);
  });

  it('a new ColorPicker options object updates the picker once without recreating it', () => {
    const updates: unknown[] = [];
    const create = vi.spyOn(ui, 'createColorPicker').mockImplementation((options) => {
      const piece = actual.createColorPicker(options);
      return { ...piece, element: piece.element, update: (next) => updates.push(next) };
    });
    const onChange = () => undefined;
    const { rerender } = render(<ColorPicker options={{ label: 'Fill', onChange }} />);
    const next = { label: 'Stroke', onChange };
    rerender(<ColorPicker options={next} />);
    expect(create).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toBe(next);
  });

  it('throws outside <FieldNotesCanvas>', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Toolbar />)).toThrow('useViewport must be used inside <FieldNotesCanvas>');
  });
});
