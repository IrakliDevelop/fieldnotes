import { createIcon } from './icons';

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
