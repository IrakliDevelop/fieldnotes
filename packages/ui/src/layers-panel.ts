import type { Layer, Viewport } from '@fieldnotes/core';
import { createButton } from './button';
import { createSlider } from './controls';
import { moveLayer } from './layer-order';
import { createPieceBase } from './piece';
import { fill } from './strings';
import type { PieceOptions, UiPiece } from './types';

/** Options for createLayersPanel. */
export type LayersPanelOptions = PieceOptions;

interface Drag {
  pointerId: number;
  id: string;
  /** Insertion point in the top-first list, or null while over the start. */
  to: number | null;
}

/** Lists the layers top first and adds, renames, deletes, reorders, hides, locks and fades them. */
export function createLayersPanel(
  viewport: Viewport,
  options: LayersPanelOptions = {},
): UiPiece<LayersPanelOptions> {
  const base = createPieceBase(
    viewport,
    'fieldnotes-ui-layers-panel fieldnotes-ui-panel fieldnotes-ui-island',
    options,
  );
  const { layerManager } = viewport;
  const root = base.element;
  const doc = root.ownerDocument;
  root.setAttribute('role', 'region');
  const header = doc.createElement('div');
  header.className = 'fieldnotes-ui-layers-header';
  const title = doc.createElement('span');
  const add = createButton(doc, { label: '', icon: 'plus' });
  add.addEventListener('click', () => {
    const used = new Set(layerManager.getLayers().map((layer) => layer.name));
    let n = 1;
    while (used.has(fill(base.strings.layerNew, { n }))) n++;
    viewport.transaction(() => {
      const layer = layerManager.createLayer(fill(base.strings.layerNew, { n }));
      layerManager.setActiveLayer(layer.id);
    });
  });
  header.append(title, add);
  const list = doc.createElement('ul');
  list.className = 'fieldnotes-ui-layers-list';
  root.append(header, list);

  let destroyed = false;
  let editing = false;
  let drag: Drag | null = null;
  let stale = false;
  let rows = new Map<string, { row: HTMLLIElement; controls: HTMLElement[] }>();

  // A button the render replaced cannot keep focus for the piece base to hand on.
  const press = (button: HTMLButtonElement, run: () => void) => {
    button.addEventListener('click', (event) => {
      run();
      if (event.detail > 0 && !button.isConnected) base.focusBoard();
    });
  };

  const editName = (label: HTMLButtonElement, layer: Layer) => {
    const input = doc.createElement('input');
    input.className = 'fieldnotes-ui-layer-name-input';
    input.setAttribute('aria-label', base.strings.layerName);
    input.value = layer.name;
    editing = true;
    const finish = (commit: boolean) => {
      if (!editing) return;
      editing = false;
      const name = input.value.trim();
      if (commit && name && name !== layer.name) layerManager.renameLayer(layer.id, name);
      else render();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      // Keep core's window shortcuts (deselect) from also handling the key.
      event.stopPropagation();
      finish(event.key === 'Enter');
    });
    input.addEventListener('blur', () => finish(true));
    label.replaceWith(input);
    input.focus();
    input.select();
  };

  const clearDrop = () => {
    for (const { row } of rows.values()) delete row.dataset.drop;
  };
  const endDrag = (commit: boolean) => {
    if (!drag) return;
    const { id, to } = drag;
    drag = null;
    doc.removeEventListener('keydown', escapeDrag, true);
    clearDrop();
    const order = [...rows.keys()];
    const from = order.indexOf(id);
    // `to` counts the moving row itself, so a place below it shifts up by one.
    const place = to === null ? from : to > from ? to - 1 : to;
    if (commit && place !== from) moveLayer(viewport, id, order.length - 1 - place);
    else if (stale) render();
  };
  const escapeDrag = (event: KeyboardEvent) => {
    if (event.key === 'Escape') endDrag(false);
  };

  const grip = (button: HTMLButtonElement, id: string) => {
    button.addEventListener('pointerdown', (event) => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      button.setPointerCapture(event.pointerId);
      drag = { pointerId: event.pointerId, id, to: null };
      doc.addEventListener('keydown', escapeDrag, true);
    });
    button.addEventListener('pointermove', (event) => {
      if (event.pointerId !== drag?.pointerId) return;
      const entries = [...rows.values()];
      const index = entries.findIndex(
        ({ row }) => event.clientY < row.getBoundingClientRect().bottom,
      );
      const over = index === -1 ? entries.length - 1 : index;
      const target = entries[over];
      if (!target) return;
      const box = target.row.getBoundingClientRect();
      const before = event.clientY < box.top + box.height / 2;
      clearDrop();
      target.row.dataset.drop = before ? 'before' : 'after';
      drag.to = before ? over : over + 1;
    });
    button.addEventListener('pointerup', (event) => {
      if (event.pointerId === drag?.pointerId) endDrag(true);
    });
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === drag?.pointerId) endDrag(false);
    };
    button.addEventListener('pointercancel', cancel);
    button.addEventListener('lostpointercapture', cancel);
  };

  const createRow = (layer: Layer, index: number, count: number) => {
    const { strings } = base;
    const { id, name } = layer;
    const row = doc.createElement('li');
    row.className = 'fieldnotes-ui-layer-row';
    row.dataset.layerId = id;
    row.setAttribute('aria-current', String(id === layerManager.activeLayerId));
    // Bottom-first index, the order moveLayer takes.
    const at = count - 1 - index;

    const handle = createButton(doc, { label: fill(strings.layerDrag, { name }), icon: 'grip' });
    handle.classList.add('fieldnotes-ui-layer-grip');
    grip(handle, id);

    const label = doc.createElement('button');
    label.type = 'button';
    label.className = 'fieldnotes-ui-layer-name';
    label.textContent = name;
    label.addEventListener('click', (event) => {
      if (event.detail === 2) {
        editName(label, layer);
        return;
      }
      if (id === layerManager.activeLayerId) return;
      layerManager.setActiveLayer(id);
      if (event.detail > 0) base.focusBoard();
    });
    label.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'F2') {
        // Enter would otherwise also click (activate) the layer.
        event.preventDefault();
        editName(label, layer);
        return;
      }
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      const to = event.key === 'ArrowUp' ? at + 1 : at - 1;
      if (to >= 0 && to < count) moveLayer(viewport, id, to);
    });

    const visible = createButton(doc, {
      label: fill(layer.visible ? strings.layerHide : strings.layerShow, { name }),
      icon: layer.visible ? 'eye' : 'eye-off',
    });
    press(visible, () => layerManager.setLayerVisible(id, !layer.visible));
    const lock = createButton(doc, {
      label: fill(layer.locked ? strings.layerUnlock : strings.layerLock, { name }),
      icon: layer.locked ? 'lock' : 'unlock',
    });
    press(lock, () => layerManager.setLayerLocked(id, !layer.locked));
    const opacity = createSlider(doc, {
      label: fill(strings.layerOpacity, { name }),
      min: 0,
      max: 100,
      step: 5,
      onCommit: (value) => layerManager.setLayerOpacity(id, value / 100),
    });
    opacity.show(Math.round(layer.opacity * 100));
    const up = createButton(doc, {
      label: fill(strings.layerMoveUp, { name }),
      icon: 'chevron-up',
    });
    up.disabled = index === 0;
    press(up, () => moveLayer(viewport, id, at + 1));
    const down = createButton(doc, {
      label: fill(strings.layerMoveDown, { name }),
      icon: 'chevron-down',
    });
    down.disabled = index === count - 1;
    press(down, () => moveLayer(viewport, id, at - 1));
    const remove = createButton(doc, { label: fill(strings.layerDelete, { name }), icon: 'trash' });
    remove.disabled = count === 1;
    press(remove, () => viewport.removeLayer(id));

    const controls = [handle, label, visible, lock, opacity.element, up, down, remove];
    row.append(...controls);
    return { row, controls };
  };

  const render = () => {
    if (editing || drag) {
      stale = true;
      return;
    }
    stale = false;
    const { strings } = base;
    root.setAttribute('aria-label', strings.layersPanel);
    title.textContent = strings.layersPanel;
    add.setAttribute('aria-label', strings.layerAdd);
    add.title = strings.layerAdd;
    // Remember the focused control by layer and position, to focus its replacement.
    const focused = doc.activeElement;
    const kept = [...rows].find(([, { row }]) => focused && row.contains(focused));
    const slot = kept && focused ? [...kept[1].row.children].indexOf(focused) : -1;
    const layers = layerManager.getLayers().reverse();
    rows = new Map(
      layers.map((layer, index) => [layer.id, createRow(layer, index, layers.length)]),
    );
    list.replaceChildren(...[...rows.values()].map(({ row }) => row));
    if (kept) rows.get(kept[0])?.controls[slot]?.focus();
  };

  base.onCleanup(layerManager.on('change', render));
  base.onCleanup(() => {
    destroyed = true;
    stale = false;
    endDrag(false);
  });
  render();

  return {
    element: root,
    update: (next) => {
      if (destroyed) return;
      base.setStrings(next?.strings);
      render();
    },
    destroy: base.destroy,
  };
}
