import type { Viewport } from '@fieldnotes/core';
import { createButton } from './button';
import { createPieceBase } from './piece';
import { isMac, shortcutText } from './shortcut-text';
import type { PieceOptions, UiPiece } from './types';

/** Options for createZoomBar. */
export type ZoomBarOptions = PieceOptions;

/** Renders zoom out, the zoom percentage, zoom in, fit, undo and redo, all run through actions. */
export function createZoomBar(
  viewport: Viewport,
  options: ZoomBarOptions = {},
): UiPiece<ZoomBarOptions> {
  const base = createPieceBase(viewport, 'fieldnotes-ui-zoom-bar fieldnotes-ui-island', options);
  const root = base.element;
  const doc = root.ownerDocument;
  const { camera, history } = viewport;
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', base.strings.zoomBar);
  let destroyed = false;

  const actionButton = (id: string, step: boolean, withIcon = true) => {
    const action = viewport.actions.get(id);
    if (!action) return null;
    const label =
      typeof action.label === 'function'
        ? action.label({ viewport, store: viewport.store, selectedIds: viewport.getSelectedIds() })
        : action.label;
    const button = createButton(doc, { label, icon: withIcon ? action.icon : undefined });
    const binding = viewport.shortcuts.getBindings()[id]?.[0];
    if (binding !== undefined) {
      const keys = shortcutText(binding, isMac());
      button.setAttribute('aria-keyshortcuts', keys.aria);
      button.title = `${label} (${keys.hint})`;
    }
    if (step) button.classList.add('fieldnotes-ui-zoom-step');
    button.addEventListener('click', () => viewport.actions.run(id, { source: 'api' }));
    return { label, button };
  };

  const percent = actionButton('view.zoom-reset', true, false);
  const undo = actionButton('edit.undo', false);
  const redo = actionButton('edit.redo', false);
  root.append(
    ...[
      actionButton('view.zoom-out', true),
      percent,
      actionButton('view.zoom-in', true),
      actionButton('view.zoom-to-fit', false),
      undo,
      redo,
    ].flatMap((made) => (made ? [made.button] : [])),
  );

  const syncZoom = () => {
    if (!percent) return;
    const text = `${Math.round(camera.zoom * 100)}%`;
    percent.button.textContent = text;
    percent.button.setAttribute('aria-label', `${percent.label} (${text})`);
  };
  // Undo and redo stay enabled as actions; the history says whether there is a step to take.
  const syncHistory = () => {
    if (undo) undo.button.disabled = !history.canUndo;
    if (redo) redo.button.disabled = !history.canRedo;
  };
  syncZoom();
  syncHistory();
  base.onCleanup(camera.onChange(syncZoom));
  base.onCleanup(history.onChange(syncHistory));
  base.onCleanup(() => {
    destroyed = true;
  });

  return {
    element: root,
    update: (next) => {
      if (destroyed) return;
      base.setStrings(next?.strings);
      root.setAttribute('aria-label', base.strings.zoomBar);
    },
    destroy: base.destroy,
  };
}
