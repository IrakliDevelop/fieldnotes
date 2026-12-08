/** Internal. A labelled group whose body holds one control; `setMixed` marks a mixed selection. */
export function createField(
  doc: Document,
  label: string,
): {
  element: HTMLDivElement;
  caption: HTMLSpanElement;
  body: HTMLDivElement;
  setMixed(mixed: boolean, text: string): void;
} {
  const element = doc.createElement('div');
  element.className = 'fieldnotes-ui-field';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', label);
  const caption = doc.createElement('span');
  caption.className = 'fieldnotes-ui-field-label';
  caption.textContent = label;
  const body = doc.createElement('div');
  body.className = 'fieldnotes-ui-field-body';
  element.append(caption, body);
  let marker: HTMLSpanElement | null = null;
  return {
    element,
    caption,
    body,
    setMixed(mixed, text) {
      marker?.remove();
      marker = null;
      element.toggleAttribute('data-mixed', mixed);
      if (!mixed) return;
      marker = doc.createElement('span');
      marker.className = 'fieldnotes-ui-mixed';
      marker.textContent = text;
      caption.after(marker);
    },
  };
}

/** Internal. A range input that commits on `change` only, so one drag is one undo step. */
export function createSlider(
  doc: Document,
  o: { label: string; min: number; max: number; step: number; onCommit(value: number): void },
): { element: HTMLInputElement; show(value: number | undefined): void } {
  const element = doc.createElement('input');
  element.type = 'range';
  element.className = 'fieldnotes-ui-slider';
  element.setAttribute('aria-label', o.label);
  element.min = String(o.min);
  element.max = String(o.max);
  element.step = String(o.step);
  // A sync never moves the thumb under the finger; a press without movement fires no `change`.
  let pressed = false;
  const release = (): void => {
    pressed = false;
  };
  element.addEventListener('pointerdown', () => {
    pressed = true;
  });
  element.addEventListener('pointerup', release);
  element.addEventListener('pointercancel', release);
  element.addEventListener('change', () => {
    release();
    o.onCommit(element.valueAsNumber);
  });
  return {
    element,
    show(value) {
      if (pressed || value === undefined) return;
      element.value = String(value);
    },
  };
}

/** Internal. A number input that commits a finite, clamped value on `change`, else restores the shown one. */
export function createNumberField(
  doc: Document,
  o: {
    label: string;
    min: number;
    max: number;
    placeholder: string;
    onCommit(value: number): void;
  },
): { element: HTMLInputElement; show(value: number | undefined): void } {
  const element = doc.createElement('input');
  element.type = 'number';
  element.className = 'fieldnotes-ui-number';
  element.setAttribute('aria-label', o.label);
  element.min = String(o.min);
  element.max = String(o.max);
  element.placeholder = o.placeholder;
  let shown = '';
  element.addEventListener('change', () => {
    const value = Number.parseFloat(element.value);
    if (!Number.isFinite(value)) {
      element.value = shown;
      return;
    }
    const clamped = Math.min(o.max, Math.max(o.min, value));
    shown = String(clamped);
    element.value = shown;
    o.onCommit(clamped);
  });
  return {
    element,
    show(value) {
      shown = value === undefined ? '' : String(value);
      // A sync while the user types must not wipe the draft.
      if (doc.activeElement !== element) element.value = shown;
    },
  };
}

/** Internal. A row of pressable buttons, one per choice. */
export function createChoices<T>(
  doc: Document,
  choices: readonly { label: string; value: T; text?: string }[],
  onPick: (value: T) => void,
): { element: HTMLDivElement; show(value: T | undefined): void } {
  const element = doc.createElement('div');
  element.className = 'fieldnotes-ui-choices';
  const buttons = choices.map((choice) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'fieldnotes-ui-button';
    button.setAttribute('aria-label', choice.label);
    button.setAttribute('aria-pressed', 'false');
    button.textContent = choice.text ?? choice.label;
    button.addEventListener('click', () => onPick(choice.value));
    element.append(button);
    return { button, value: choice.value };
  });
  return {
    element,
    show(value) {
      for (const { button, value: own } of buttons) {
        button.setAttribute('aria-pressed', String(value !== undefined && own === value));
      }
    },
  };
}
