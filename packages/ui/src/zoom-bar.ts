import { formatString } from '@fieldnotes/core';
import type { Viewport } from '@fieldnotes/core';
import { canRunNow, createActionButton } from './button';
import { createPieceBase } from './piece';
import type { PieceOptions, UiPiece } from './types';

/** Options for createZoomBar. */
export type ZoomBarOptions = PieceOptions;

const ITEMS = [
  { id: 'view.zoom-out', step: true, icon: true },
  { id: 'view.zoom-reset', step: true, icon: false },
  { id: 'view.zoom-in', step: true, icon: true },
  { id: 'view.zoom-to-fit', step: false, icon: true },
  { id: 'edit.undo', step: false, icon: true },
  { id: 'edit.redo', step: false, icon: true },
] as const;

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

  const actionButton = (id: string, step: boolean, withIcon: boolean) => {
    const made = createActionButton(doc, viewport, id, { icon: withIcon, hint: false });
    if (!made) return null;
    if (step) made.button.classList.add('fieldnotes-ui-zoom-step');
    made.button.addEventListener('click', () => viewport.actions.run(id, { source: 'api' }));
    return made;
  };

  let made = new Map<string, NonNullable<ReturnType<typeof actionButton>>>();
  const syncZoom = () => {
    const percent = made.get('view.zoom-reset');
    if (!percent) return;
    const text = formatString(base.strings.zoomPercent, { percent: Math.round(camera.zoom * 100) });
    percent.button.textContent = text;
    percent.button.setAttribute('aria-label', `${percent.label} (${text})`);
  };
  const syncHistory = () => {
    for (const id of ['edit.undo', 'edit.redo']) {
      const button = made.get(id)?.button;
      if (button) button.disabled = !canRunNow(viewport, id);
    }
  };
  const render = () => {
    const focused = [...made].find(([, { button }]) => button === doc.activeElement)?.[0];
    made = new Map(
      ITEMS.flatMap(({ id, step, icon }) => {
        const entry = actionButton(id, step, icon);
        return entry ? [[id, entry] as const] : [];
      }),
    );
    root.replaceChildren(...[...made.values()].map(({ button }) => button));
    syncZoom();
    syncHistory();
    if (focused) made.get(focused)?.button.focus();
  };
  render();
  base.onCleanup(camera.onChange(syncZoom));
  base.onCleanup(history.onChange(syncHistory));
  base.onCleanup(viewport.onStringsChange(render));
  base.onCleanup(() => {
    destroyed = true;
  });

  return {
    element: root,
    update: (next) => {
      if (destroyed) return;
      base.setStrings(next?.strings);
      root.setAttribute('aria-label', base.strings.zoomBar);
      render();
    },
    destroy: base.destroy,
  };
}
