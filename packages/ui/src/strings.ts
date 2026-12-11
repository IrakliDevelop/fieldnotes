import type { StringEntry } from '@fieldnotes/core';

/** Labels the ui pieces show or announce. */
export interface UiStrings {
  toolbar: string;
  zoomBar: string;
  themeSwitch: string;
  themeLight: string;
  themeDark: string;
  themeSystem: string;
  formatPanel: string;
  layersPanel: string;
  styleColor: string;
  styleFill: string;
  styleStrokeWidth: string;
  styleOpacity: string;
  styleFontSize: string;
  styleStrokeStyle: string;
  strokeSolid: string;
  strokeDashed: string;
  strokeDotted: string;
  mixed: string;
  colorNone: string;
  colorMore: string;
  colorHex: string;
  arrange: string;
  eraser: string;
  eraserSize: string;
  eraserPartial: string;
  eraserStroke: string;
  arrowRouting: string;
  routingBezier: string;
  routingElbow: string;
  textAlign: string;
  alignLeft: string;
  alignCenter: string;
  alignRight: string;
  noteSize: string;
  sizeSmall: string;
  sizeMedium: string;
  sizeLarge: string;
  imageAlt: string;
  layerList: string;
  layerAdd: string;
  layerName: string;
  layerNew: StringEntry<{ n: number }>;
  layerHide: StringEntry<{ name: string }>;
  layerShow: StringEntry<{ name: string }>;
  layerLock: StringEntry<{ name: string }>;
  layerUnlock: StringEntry<{ name: string }>;
  layerOpacity: StringEntry<{ name: string }>;
  layerMoveUp: StringEntry<{ name: string }>;
  layerMoveDown: StringEntry<{ name: string }>;
  layerDelete: StringEntry<{ name: string }>;
  layerDrag: StringEntry<{ name: string }>;
  selectRectangle: string;
  selectLasso: string;
  shapeRectangle: string;
  shapeEllipse: string;
  shapeDiamond: string;
  shapeLine: string;
  zoomPercent: StringEntry<{ percent: number }>;
  libraryPanel: string;
  libraryItems: string;
  libraryItem: StringEntry<{ n: number }>;
  libraryAdd: string;
  libraryImport: string;
  libraryExport: string;
  libraryRemove: StringEntry<{ name: string }>;
  libraryEmpty: string;
  libraryInserted: StringEntry<{ name: string }>;
  libraryAdded: StringEntry<{ name: string }>;
  libraryRemoved: StringEntry<{ name: string }>;
  libraryImported: StringEntry<{ count: number; skipped: number }>;
  libraryImportFailed: string;
  libraryImportLimited: StringEntry<{ count: number; left: number }>;
  libraryFull: string;
  libraryItemTooLarge: string;
}

/** The English labels used when a host passes no `strings`. */
export const DEFAULT_UI_STRINGS: UiStrings = {
  toolbar: 'Tools',
  zoomBar: 'Zoom and history',
  themeSwitch: 'Theme',
  themeLight: 'Light theme',
  themeDark: 'Dark theme',
  themeSystem: 'System theme',
  formatPanel: 'Format',
  layersPanel: 'Layers',
  styleColor: 'Stroke',
  styleFill: 'Fill',
  styleStrokeWidth: 'Width',
  styleOpacity: 'Opacity',
  styleFontSize: 'Font size',
  styleStrokeStyle: 'Line',
  strokeSolid: 'Solid',
  strokeDashed: 'Dashed',
  strokeDotted: 'Dotted',
  mixed: 'Mixed',
  colorNone: 'None',
  colorMore: 'More colours',
  colorHex: 'Hex colour',
  arrange: 'Arrange',
  eraser: 'Eraser',
  eraserSize: 'Size',
  eraserPartial: 'Partial',
  eraserStroke: 'Whole stroke',
  arrowRouting: 'Routing',
  routingBezier: 'Curved',
  routingElbow: 'Elbow',
  textAlign: 'Alignment',
  alignLeft: 'Left',
  alignCenter: 'Centre',
  alignRight: 'Right',
  noteSize: 'Note size',
  sizeSmall: 'Small',
  sizeMedium: 'Medium',
  sizeLarge: 'Large',
  imageAlt: 'Alt text',
  layerList: 'Layer list',
  layerAdd: 'Add layer',
  layerName: 'Layer name',
  layerNew: 'Layer {n}',
  layerHide: 'Hide {name}',
  layerShow: 'Show {name}',
  layerLock: 'Lock {name}',
  layerUnlock: 'Unlock {name}',
  layerOpacity: '{name} opacity',
  layerMoveUp: 'Move {name} up',
  layerMoveDown: 'Move {name} down',
  layerDelete: 'Delete {name}',
  layerDrag: 'Reorder {name}',
  selectRectangle: 'Rectangle selection',
  selectLasso: 'Lasso selection',
  shapeRectangle: 'Rectangle',
  shapeEllipse: 'Ellipse',
  shapeDiamond: 'Diamond',
  shapeLine: 'Line',
  zoomPercent: '{percent}%',
  libraryPanel: 'Library',
  libraryItems: 'Library items',
  libraryItem: 'Item {n}',
  libraryAdd: 'Add selection',
  libraryImport: 'Import',
  libraryExport: 'Export',
  libraryRemove: 'Remove {name}',
  libraryEmpty: 'Select something and add it here, or import a library file.',
  libraryInserted: 'Inserted {name}',
  libraryAdded: 'Added {name} to the library',
  libraryRemoved: 'Removed {name}',
  libraryImported: ({ count, skipped }) => {
    const items = count === 1 ? 'Imported 1 item' : `Imported ${count} items`;
    if (skipped === 0) return items;
    return skipped === 1 ? `${items}; 1 element skipped` : `${items}; ${skipped} elements skipped`;
  },
  libraryImportFailed: 'This file is not a library Field Notes can read.',
  libraryImportLimited: ({ count, left }) => {
    const items = count === 1 ? 'Imported 1 item' : `Imported ${count} items`;
    const out = left === 1 ? '1 item' : `${left} items`;
    return `${items}; ${out} left out because the library is full`;
  },
  libraryFull: 'The library is full.',
  libraryItemTooLarge: 'The selection is too large to add to the library.',
};
