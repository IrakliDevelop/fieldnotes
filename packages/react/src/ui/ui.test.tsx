import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import * as ui from '@fieldnotes/ui';
import { SelectTool } from '@fieldnotes/core';
import type { ToolbarOptions } from '@fieldnotes/ui';
import { FieldNotesCanvas } from '../field-notes-canvas';
import { trackSubscriptions } from '../../../ui/src/test-utils/track-subscriptions';
import { Editor, ThemeSwitch, Toolbar, ZoomBar } from './index';

vi.mock('@fieldnotes/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof ui>()),
}));

const actual = await vi.importActual<typeof ui>('@fieldnotes/ui');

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
    const create = vi.spyOn(ui, 'createToolbar').mockImplementation((viewport, options) => {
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
    expect(create).toHaveBeenCalledTimes(destroys.length);
    expect(destroys.every((count) => count === 1)).toBe(true);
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
    expect(updates).toEqual([next]);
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
    unmount();
    expect(root?.isConnected).toBe(false);
  });

  it.each([
    ['ZoomBar', ZoomBar, '.fieldnotes-ui-zoom-bar'],
    ['ThemeSwitch', ThemeSwitch, '.fieldnotes-ui-theme-switch'],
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

  it('throws outside <FieldNotesCanvas>', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Toolbar />)).toThrow('useViewport must be used inside <FieldNotesCanvas>');
  });
});
