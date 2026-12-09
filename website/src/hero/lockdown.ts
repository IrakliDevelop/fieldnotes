import type { Viewport } from '@fieldnotes/core';

// The edit shortcuts could remove or clone an adopted node; select.cycle would let Tab and Enter select hero nodes.
const LOCKED = [
  'edit.delete',
  'edit.cut',
  'edit.copy',
  'edit.paste',
  'edit.duplicate',
  'select.cycle',
  'select.cycle-reverse',
];

/** Disables every shortcut that could detach or clone an adopted hero node, and keyboard selection. */
export function lockdown(viewport: Viewport): void {
  for (const id of LOCKED) viewport.shortcuts.disable(id);
}
