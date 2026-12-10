import type { CanvasElement } from '../elements/types';
import type { ElementRegistry } from '../elements/element-registry';
import type { Point } from '../core/types';
import { createId } from '../elements/create-id';
import { ElementStore, replayWithoutDerivation } from '../elements/element-store';
import { elementLink, parseElementLink } from '../elements/link';
import { dropDanglingReferences } from '../elements/element-hierarchy';
import { generateNKeysBetween } from '../core/fractional-index';
import { CANVAS_STATE_VERSION, parseElements } from '../core/state-serializer';

export interface CloneTarget {
  readonly store: ElementStore;
  /** Extension adapters for `cloneRemap` and envelope checks. */
  readonly registry?: ElementRegistry;
  /** Every clone lands here when set. */
  readonly layerId?: string;
  /** Runs the store mutation as one undo step. */
  run(mutate: () => void): void;
}

/** Moves an element in place: position, arrow ends and fixed segments; drops the cached control point. */
export function offsetElement(element: CanvasElement, offset: Point): void {
  element.position = { x: element.position.x + offset.x, y: element.position.y + offset.y };
  if (element.type !== 'arrow') return;
  element.from = { x: element.from.x + offset.x, y: element.from.y + offset.y };
  element.to = { x: element.to.x + offset.x, y: element.to.y + offset.y };
  if (element.fixedSegments) {
    element.fixedSegments = element.fixedSegments.map((segment) => ({
      axis: segment.axis,
      value: segment.value + (segment.axis === 'x' ? offset.x : offset.y),
    }));
  }
  delete element.cachedControlPoint;
}

/** Validated copies for `insertClones`: host fields and outside references dropped; throws when invalid. */
export function prepareTemplate(
  elements: readonly CanvasElement[],
  registry: ElementRegistry,
): CanvasElement[] {
  const copies = elements.map((el) => structuredClone(el));
  const ids = new Set(copies.map((el) => el.id));
  const keys = generateNKeysBetween(null, null, copies.length);
  dropDanglingReferences(copies);
  copies.forEach((copy, i) => {
    // ownerId and audience belong to the source board's host, not this one.
    for (const key of ['editor', 'ownerId', 'audience']) Reflect.deleteProperty(copy, key);
    const linkTarget = copy.link ? parseElementLink(copy.link) : null;
    if (linkTarget !== null && !ids.has(linkTarget)) delete copy.link;
    // Provisional keys so the validator accepts the set; insertClones resets both.
    copy.index = keys[i] ?? '';
    copy.version = 1;
  });
  return parseElements(copies, CANVAS_STATE_VERSION, registry);
}

/** Adds copies with new ids, remapped parents, bound text, bindings, groups and element links, moved by `offset`; returns the root ids. Throws before mutating when the copies are invalid. */
export function insertClones(
  source: readonly CanvasElement[],
  offset: Point,
  target: CloneTarget,
): string[] {
  const idMap = new Map<string, string>();
  for (const el of source) {
    idMap.set(el.id, createId(el.type));
  }

  const groupIdMap = new Map<string, string>();
  for (const el of source) {
    if (el.groupId && !groupIdMap.has(el.groupId)) groupIdMap.set(el.groupId, createId('group'));
  }

  const clones: CanvasElement[] = [];
  for (const el of source) {
    const clone = structuredClone(el);
    const newId = idMap.get(el.id);
    if (!newId) continue;
    clone.id = newId;
    const linkTarget = clone.link ? parseElementLink(clone.link) : null;
    const newTarget = linkTarget ? idMap.get(linkTarget) : undefined;
    if (newTarget) clone.link = elementLink(newTarget);
    // A clone is a new element: placed on top by the store, starting its own history.
    clone.index = '';
    clone.version = 1;
    delete clone.editor;
    if (clone.parentId) {
      const parentId = idMap.get(clone.parentId);
      if (parentId) clone.parentId = parentId;
      else delete clone.parentId;
    }
    if (clone.type === 'text' && clone.containerId) {
      const containerId = idMap.get(clone.containerId);
      if (containerId) clone.containerId = containerId;
      else delete clone.containerId;
    }
    if (clone.groupId) clone.groupId = groupIdMap.get(clone.groupId) ?? clone.groupId;
    offsetElement(clone, offset);

    if (clone.type === 'arrow') {
      const arrow = clone;
      if (arrow.fromBinding) {
        const newTarget = idMap.get(arrow.fromBinding.elementId);
        if (newTarget) {
          arrow.fromBinding = { elementId: newTarget };
        } else {
          delete arrow.fromBinding;
        }
      }
      if (arrow.toBinding) {
        const newTarget = idMap.get(arrow.toBinding.elementId);
        if (newTarget) {
          arrow.toBinding = { elementId: newTarget };
        } else {
          delete arrow.toBinding;
        }
      }
    }

    if (target.layerId) {
      clone.layerId = target.layerId;
    }

    let added: CanvasElement = clone;
    if (clone.type === 'extension') {
      const adapter = target.registry?.getAdapter(clone.extensionType);
      if (adapter) {
        const remapped = adapter.cloneRemap?.(structuredClone(clone), new Map(idMap));
        const prepared = {
          ...clone,
          data: remapped ? structuredClone(remapped.data) : clone.data,
        };
        if (!adapter.validateEnvelope(structuredClone(prepared))) {
          throw new Error(`Invalid cloned extension data for "${clone.extensionType}"`);
        }
        added = prepared;
      }
    }
    clones.push(added);
  }

  const cloneIds = new Set<string>();
  for (const clone of clones) {
    if (target.store.getById(clone.id) || cloneIds.has(clone.id)) {
      throw new Error(`Clone id collision "${clone.id}"`);
    }
    cloneIds.add(clone.id);
  }
  const preflight = new ElementStore(target.store.elementRegistry);
  for (const element of target.store.getAll()) preflight.add(element);
  for (const clone of clones) preflight.add(clone);

  target.run(() => {
    replayWithoutDerivation(target.store, () => {
      for (const clone of clones) target.store.add(clone);
    });
  });
  return clones
    .filter((clone) => clone.parentId === undefined || !cloneIds.has(clone.parentId))
    .map((clone) => clone.id);
}
