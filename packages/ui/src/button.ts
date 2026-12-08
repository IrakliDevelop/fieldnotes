import type { ActionDefinition, Viewport } from '@fieldnotes/core';
import { createIcon } from './icons';
import { isMac, shortcutText } from './shortcut-text';

export function createButton(
  doc: Document,
  face: { label: string; icon?: string; hint?: string },
): HTMLButtonElement {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'fieldnotes-ui-button';
  button.setAttribute('aria-label', face.label);
  button.title = face.label;
  const icon = face.icon === undefined ? null : createIcon(face.icon, doc);
  if (icon) {
    button.append(icon);
  } else {
    const label = doc.createElement('span');
    label.className = 'fieldnotes-ui-button-label';
    label.textContent = face.label;
    button.append(label);
  }
  if (face.hint !== undefined) {
    const key = doc.createElement('span');
    key.className = 'fieldnotes-ui-key';
    key.textContent = face.hint;
    button.append(key);
  }
  return button;
}

/** Internal. Undo and redo stay enabled as actions; the history says whether there is a step to take. */
export function canRunNow(viewport: Viewport, id: string): boolean {
  if (id === 'edit.undo') return viewport.history.canUndo;
  if (id === 'edit.redo') return viewport.history.canRedo;
  return viewport.actions.isEnabled(id);
}

/** Internal. A button labelled from the action, with its first shortcut in the title and `aria-keyshortcuts`. */
export function createActionButton(
  doc: Document,
  viewport: Viewport,
  id: string,
  face: { icon: boolean; hint: boolean },
): { action: ActionDefinition; label: string; button: HTMLButtonElement } | null {
  const action = viewport.actions.get(id);
  if (!action) return null;
  const label =
    typeof action.label === 'function'
      ? action.label({ viewport, store: viewport.store, selectedIds: viewport.getSelectedIds() })
      : action.label;
  const binding = viewport.shortcuts.getBindings()[id]?.[0];
  const keys = binding === undefined ? undefined : shortcutText(binding, isMac());
  const button = createButton(doc, {
    label,
    icon: face.icon ? action.icon : undefined,
    hint: face.hint ? keys?.hint : undefined,
  });
  if (keys) {
    button.setAttribute('aria-keyshortcuts', keys.aria);
    button.title = `${label} (${keys.hint})`;
  }
  return { action, label, button };
}
