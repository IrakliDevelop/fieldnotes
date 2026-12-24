import { getElementsBoundingBox } from '@fieldnotes/core';
import type { Viewport } from '@fieldnotes/core';
import { MermaidError, importMermaid } from '@fieldnotes/mermaid';

const BUSY = 'Nothing was imported. Finish what you are doing on the board and try again.';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function button(label: string, type: 'button' | 'submit'): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = type;
  el.className = 'dialog-button';
  el.textContent = label;
  return el;
}

/** Opens the Import Mermaid dialog; focus goes back to `returnFocus` when it closes. */
export function openMermaidDialog(
  viewport: Viewport,
  toast: (message: string) => void,
  returnFocus: HTMLElement | null,
): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'mermaid-dialog';
  dialog.setAttribute('aria-labelledby', 'mermaid-dialog-title');
  const form = document.createElement('form');
  const title = document.createElement('h2');
  title.id = 'mermaid-dialog-title';
  title.textContent = 'Import Mermaid';
  const label = document.createElement('label');
  label.htmlFor = 'mermaid-dialog-text';
  label.textContent = 'Mermaid text';
  const text = document.createElement('textarea');
  text.id = 'mermaid-dialog-text';
  text.rows = 12;
  text.spellcheck = false;
  text.placeholder = 'flowchart TD\n  A[Start] --> B{Ready?}';
  const error = document.createElement('p');
  error.id = 'mermaid-dialog-error';
  error.className = 'mermaid-error';
  error.setAttribute('role', 'alert');
  const cancel = button('Cancel', 'button');
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  actions.append(cancel, button('Import', 'submit'));
  form.append(title, label, text, error, actions);
  dialog.append(form);
  document.body.append(dialog);

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    dialog.remove();
    returnFocus?.focus();
  });
  const clearError = (): void => {
    error.textContent = '';
    text.removeAttribute('aria-invalid');
    text.removeAttribute('aria-describedby');
  };
  // Set on the next frame, so a repeated message is a new change that screen readers announce.
  // A busy board is not a fault in the text, so only parse errors mark it invalid.
  const showError = (message: string, invalid = true): void => {
    if (invalid) text.setAttribute('aria-invalid', 'true');
    text.setAttribute('aria-describedby', error.id);
    requestAnimationFrame(() => {
      error.textContent = message;
    });
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearError();
    void importMermaid(viewport, text.value).then(
      ({ ids, ignored, approximated }) => {
        if (ids.length === 0) {
          showError(BUSY, false);
          return;
        }
        const { store } = viewport;
        const inserted = ids.flatMap((id) => {
          const root = store.getById(id);
          return root ? [root, ...store.getDescendants(id)] : [];
        });
        const box = getElementsBoundingBox(inserted, viewport.elementRegistry);
        const { w, h } = viewport.getCanvasSize();
        if (box) viewport.camera.fitToContent(box, w, h);
        dialog.close();
        const lines = new Set(ignored.map((notice) => notice.line)).size;
        const notes = [
          ...(lines ? [`${count(lines, 'line', 'lines')} ignored`] : []),
          ...(approximated.length
            ? [`${count(approximated.length, 'part', 'parts')} drawn differently`]
            : []),
        ];
        toast(notes.length ? `Diagram imported. ${notes.join(', ')}.` : 'Diagram imported');
      },
      (cause: unknown) => {
        showError(
          cause instanceof MermaidError
            ? `Line ${cause.line}, column ${cause.column}: ${cause.message}`
            : `The diagram could not be drawn: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      },
    );
  });
  dialog.showModal();
  text.focus();
}
