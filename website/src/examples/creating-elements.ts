import {
  LIBRARY_FILE_EXTENSION,
  LIBRARY_MIME_TYPE,
  convertExcalidrawLibrary,
  createLibraryItem,
  parseLibrary,
  serializeLibrary,
  type CanvasElement,
  type ElementSkeleton,
  type LibraryItem,
  type Viewport,
} from '@fieldnotes/core';

export async function stampTemplate(
  viewport: Viewport,
  template: readonly CanvasElement[],
): Promise<boolean> {
  // #region insert
  const ids = await viewport.insertElements(template, { at: { x: 0, y: 0 } });
  // [] when a gesture or viewport.transaction was open, or the viewport was destroyed.
  const inserted = ids.length > 0;
  // #endregion insert
  return inserted;
}

export async function addCard(viewport: Viewport): Promise<string[]> {
  // #region skeleton
  const ids = await viewport.createElements([
    { type: 'note', x: 0, y: 0, text: 'Ship the beta', group: 'card' },
    { type: 'text', x: 0, y: 116, text: 'Owner: Sam\nDue: Friday', fontSize: 14, group: 'card' },
    { type: 'shape', shape: 'ellipse', x: 220, y: 10, width: 80, height: 80, label: 'Done' },
  ]);
  // #endregion skeleton
  return ids;
}

export async function addFlowchart(viewport: Viewport): Promise<string[]> {
  // #region flowchart
  const flowchart: ElementSkeleton[] = [
    { type: 'shape', id: 'ask', x: 0, y: 0, width: 160, height: 60, label: 'Request' },
    {
      type: 'shape',
      id: 'check',
      shape: 'diamond',
      x: 0,
      y: 120,
      width: 160,
      height: 100,
      label: 'Approved?',
    },
    { type: 'shape', id: 'ship', x: 260, y: 140, width: 160, height: 60, label: 'Ship it' },
    { type: 'arrow', from: { id: 'ask' }, to: { id: 'check' } },
    { type: 'arrow', from: { id: 'check' }, to: { id: 'ship' }, label: 'yes' },
    { type: 'frame', x: 0, y: 0, title: 'Release', children: ['ask', 'check', 'ship'] },
  ];
  const ids = await viewport.createElements(flowchart, { at: { x: 0, y: 0 } });
  // #endregion flowchart
  return ids;
}

export function saveLibrary(viewport: Viewport, library: LibraryItem[]): File {
  // #region library
  const item = createLibraryItem(viewport, viewport.getSelectedIds(), 'Approval step');
  if (item) library.push(item);
  const file = new File([serializeLibrary(library)], `shapes${LIBRARY_FILE_EXTENSION}`, {
    type: LIBRARY_MIME_TYPE,
  });
  // #endregion library
  return file;
}

export async function openLibrary(viewport: Viewport, picked: File): Promise<string[]> {
  // #region library
  const items = parseLibrary(await picked.text(), viewport.elementRegistry);
  if (items === null) throw new Error(`${picked.name} is not a Field Notes library file`);
  const [first] = items;
  return first ? viewport.insertElements(first.elements, { at: { x: 0, y: 0 } }) : [];
  // #endregion library
}

export async function importExcalidraw(
  file: File,
): Promise<{ items: LibraryItem[]; note: string }> {
  // #region excalidraw
  const conversion = convertExcalidrawLibrary(await file.text());
  if (conversion === null) throw new Error(`${file.name} is not an Excalidraw library`);
  const left = Object.entries(conversion.skipped).map(([type, n]) => `${String(n)} ${type}`);
  const note = left.length > 0 ? `Left out: ${left.join(', ')}` : '';
  // #endregion excalidraw
  return { items: conversion.items, note };
}
