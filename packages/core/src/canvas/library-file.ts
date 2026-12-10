import type { CanvasElement } from '../elements/types';
import type { ElementRegistry } from '../elements/element-registry';
import type { Viewport } from './viewport';
import { getDefaultElementRegistry } from '../elements/default-registry';
import { CANVAS_STATE_VERSION } from '../core/state-serializer';
import { dropDanglingReferences } from '../elements/element-hierarchy';
import { getHierarchyClosure } from '../elements/hierarchy-ops';
import { getElementsBoundingBox } from '../elements/bounds';
import { createId } from '../elements/create-id';
import { isAllowedImageSrc, isAllowedLink } from '../elements/link';
import { decodeElements, withoutHostFields } from './clipboard-codec';
import { offsetElement } from './insert-clones';

/** Envelope `type` of a Field Notes library file. */
export const FIELDNOTES_LIBRARY_TYPE = 'fieldnotes/library';
/** File extension for Field Notes library files. */
export const LIBRARY_FILE_EXTENSION = '.fieldnoteslib';
/** MIME type for Field Notes library files. */
export const LIBRARY_MIME_TYPE = 'application/vnd.fieldnotes.library+json';

const MAX_LIBRARY_CHARS = 16 * 1024 * 1024;
const MAX_ITEMS = 1000;
const MAX_ITEM_ELEMENTS = 2000;
const MAX_COORDINATE = 1e9;
/** Longest item name a library file keeps. */
export const MAX_NAME_LENGTH = 200;

/** A reusable set of elements in a library. */
export interface LibraryItem {
  id: string;
  name?: string;
  elements: CanvasElement[];
}

/** The JSON document of a library file. */
export interface LibraryFile {
  type: typeof FIELDNOTES_LIBRARY_TYPE;
  version: 1;
  stateVersion: number;
  items: LibraryItem[];
}

/** Parses an untrusted library file (text or parsed JSON), cleaning or skipping bad items; `null` when the file is invalid. */
export function parseLibrary(
  input: unknown,
  registry: ElementRegistry = getDefaultElementRegistry(),
): LibraryItem[] | null {
  if (typeof input === 'string' && input.length > MAX_LIBRARY_CHARS) return null;
  let data: unknown;
  try {
    // Cloned so cleaning never mutates the caller's value.
    data = typeof input === 'string' ? JSON.parse(input) : structuredClone(input);
  } catch {
    return null;
  }
  if (!isRecord(data) || data['type'] !== FIELDNOTES_LIBRARY_TYPE || data['version'] !== 1) {
    return null;
  }
  const stateVersion = data['stateVersion'];
  const items = data['items'];
  if (
    typeof stateVersion !== 'number' ||
    !Number.isInteger(stateVersion) ||
    stateVersion < 1 ||
    stateVersion > CANVAS_STATE_VERSION ||
    !Array.isArray(items) ||
    items.length > MAX_ITEMS ||
    items.some(
      (item) =>
        isRecord(item) &&
        Array.isArray(item['elements']) &&
        item['elements'].length > MAX_ITEM_ELEMENTS,
    )
  ) {
    return null;
  }
  const seen = new Set<string>();
  const result: LibraryItem[] = [];
  for (const raw of items) {
    const item = parseItem(raw, stateVersion, registry);
    if (!item) continue;
    if (seen.has(item.id)) item.id = createId('library');
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

function parseItem(
  raw: unknown,
  stateVersion: number,
  registry: ElementRegistry,
): LibraryItem | null {
  if (!isRecord(raw)) return null;
  const { id, name, elements: rawElements } = raw;
  if (typeof id !== 'string' || id === '' || !Array.isArray(rawElements)) return null;
  const decoded = decodeElements(
    rawElements.filter((el) => !(isRecord(el) && el['type'] === 'html')),
    stateVersion,
    registry,
  );
  if (!decoded || !decoded.every(withinBounds)) return null;
  const elements = decoded.filter((el) => el.type !== 'image' || isAllowedImageSrc(el.src));
  // Also catches references to extensions parseElements removed after its own pass.
  dropDanglingReferences(elements);
  for (const el of elements) {
    delete el.editor;
    if (el.link !== undefined && (typeof el.link !== 'string' || !isAllowedLink(el.link))) {
      delete el.link;
    }
  }
  if (elements.length === 0) return null;
  // Insertion adds in array order, so each parent must come before its children.
  const byId = new Map(elements.map((el) => [el.id, el]));
  const placed = new Set<string>();
  const ordered: CanvasElement[] = [];
  for (const el of elements) {
    const chain: CanvasElement[] = [];
    let current: CanvasElement | undefined = el;
    while (current && !placed.has(current.id)) {
      if (chain.includes(current)) return null;
      chain.push(current);
      current = current.parentId === undefined ? undefined : byId.get(current.parentId);
    }
    for (const link of chain.reverse()) {
      placed.add(link.id);
      ordered.push(link);
    }
  }
  return typeof name === 'string'
    ? { id, name: name.slice(0, MAX_NAME_LENGTH), elements: ordered }
    : { id, elements: ordered };
}

/** Whether every coordinate, size and bend of `el` is within the library file's bounds. */
export function withinBounds(el: CanvasElement): boolean {
  const values = [el.position.x, el.position.y];
  if ('size' in el && el.size) values.push(el.size.w, el.size.h);
  if (el.type === 'arrow') {
    values.push(el.from.x, el.from.y, el.to.x, el.to.y, el.bend);
    for (const segment of el.fixedSegments ?? []) values.push(segment.value);
  }
  if (el.type === 'stroke') for (const point of el.points) values.push(point.x, point.y);
  return values.every((value) => Math.abs(value) <= MAX_COORDINATE);
}

/** Serializes items as a library file, without html elements or host fields. */
export function serializeLibrary(items: readonly LibraryItem[]): string {
  const file: LibraryFile = {
    type: FIELDNOTES_LIBRARY_TYPE,
    version: 1,
    stateVersion: CANVAS_STATE_VERSION,
    items: items.map((item) => ({ ...item, elements: stripped(item.elements) })),
  };
  return JSON.stringify(file);
}

function stripped(elements: readonly CanvasElement[]): CanvasElement[] {
  return elements.filter((el) => el.type !== 'html').map(withoutHostFields);
}

/** A library item from `ids` (default: the selection) and their descendants, moved so its box starts at (0, 0); `null` when nothing remains. */
export function createLibraryItem(
  viewport: Viewport,
  ids: readonly string[] = viewport.getSelectedIds(),
  name?: string,
): LibraryItem | null {
  const closure = getHierarchyClosure(ids, viewport.store).elements;
  const elements = stripped(closure);
  dropDanglingReferences(elements);
  const box = getElementsBoundingBox(elements, viewport.elementRegistry);
  if (!box) return null;
  for (const el of elements) offsetElement(el, { x: -box.x, y: -box.y });
  const trimmed = name?.trim();
  return trimmed
    ? { id: createId('library'), name: trimmed, elements }
    : { id: createId('library'), elements };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
