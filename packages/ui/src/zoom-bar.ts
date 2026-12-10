import { formatString } from '@fieldnotes/core';
import type { Viewport } from '@fieldnotes/core';
import { canRunNow, createActionButton } from './button';
import { createPieceBase } from './piece';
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
    const made = createActionButton(doc, viewport, id, { icon: withIcon, hint: false });
    if (!made) return null;
    if (step) made.button.classList.add('fieldnotes-ui-zoom-step');
    made.button.addEventListener('click', () => viewport.actions.run(id, { source: 'api' }));
    return made;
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
    const text = formatString(base.strings.zoomPercent, { percent: Math.round(camera.zoom * 100) });
    percent.button.textContent = text;
    percent.button.setAttribute('aria-label', `${percent.label} (${text})`);
  };
  const syncHistory = () => {
    if (undo) undo.button.disabled = !canRunNow(viewport, 'edit.undo');
    if (redo) redo.button.disabled = !canRunNow(viewport, 'edit.redo');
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
