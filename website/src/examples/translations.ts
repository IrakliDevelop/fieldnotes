// #region table
import { Viewport, createDefaultTools, defaultFeatures } from '@fieldnotes/core';
import type { BoardStringsInput } from '@fieldnotes/core';
// #endregion table
// #region plugin
import type { ViewportPlugin } from '@fieldnotes/core';
// #endregion plugin
// #region editor
import { mountEditor } from '@fieldnotes/ui';
import type { MountedEditor } from '@fieldnotes/ui';
// #endregion editor

// #region table
export const french: BoardStringsInput = {
  actions: { 'edit.undo': 'Annuler', 'edit.redo': 'Rétablir', 'edit.delete': 'Supprimer' },
  tools: { select: 'Outil de sélection', pencil: 'Outil crayon', note: 'Outil note' },
  keys: { shift: 'Maj', escape: 'Échap', delete: 'Suppr', enter: 'Entrée' },
  a11y: { board: 'Tableau', selectionCleared: 'Sélection effacée', kinds: { note: 'Note' } },
  palette: { placeholder: 'Rechercher une action ou sur le tableau' },
  editor: { placeholder: 'Saisir…', fontSizes: { '14': 'Petit', '24': 'Grand' } },
  names: { frame: 'Cadre', layer: 'Calque {n}' },
};

export function frenchBoard(container: HTMLElement): Viewport {
  return new Viewport(container, {
    tools: createDefaultTools(),
    plugins: defaultFeatures(),
    strings: french,
  });
}
// #endregion table

// #region plural
const plural = new Intl.PluralRules('pl');
const words: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'element', few: 'elementy' };
const elements = (count: number): string =>
  `${String(count)} ${words[plural.select(count)] ?? 'elementów'}`;

export const polishCounts: BoardStringsInput = {
  a11y: {
    one: '1 element',
    many: ({ count }) => elements(count),
    selected: ({ count }) => `Zaznaczono: ${elements(count)}`,
    deleted: 'Usunięto: {elements}',
  },
};
// #endregion plural

export function languageMenu(
  viewport: Viewport,
  select: HTMLSelectElement,
  undo: HTMLButtonElement,
): () => void {
  // #region switch
  const tables: Record<string, BoardStringsInput | undefined> = { en: undefined, fr: french };
  select.addEventListener('change', () => viewport.setStrings(tables[select.value]));

  undo.textContent = viewport.actions.label('edit.undo');
  const stop = viewport.onStringsChange(() => {
    undo.textContent = viewport.actions.label('edit.undo');
  });
  // #endregion switch
  return stop;
}

// #region plugin
export const pinsPlugin: ViewportPlugin = {
  name: 'my-app:pins',
  configure(ctx) {
    ctx.registerAction({ id: 'pins.clear', label: 'Clear pins', perform: () => undefined });
  },
};

export function pinCount(viewport: Viewport, count: number): string {
  return viewport.string('my-app.pinCount', { count }, '{count} pins');
}

export const frenchExtras: BoardStringsInput = {
  actions: { 'pins.clear': 'Retirer les épingles' },
  tools: { measure: 'Outil de mesure' },
  extra: {
    'my-app.pinCount': ({ count }) => (count === 1 ? '1 épingle' : `${String(count)} épingles`),
    'vtt.distance': '{feet} pieds',
    'vtt.movementLeft': '{distance} · reste {left}',
  },
};
// #endregion plugin

export function frenchEditor(viewport: Viewport, container: HTMLElement): MountedEditor {
  // #region editor
  const editor = mountEditor(viewport, container, {
    boardStrings: french,
    strings: {
      layerAdd: 'Ajouter un calque',
      layerHide: ({ name }) => `Masquer ${name}`,
      zoomPercent: '{percent} %',
    },
  });
  // #endregion editor
  return editor;
}
