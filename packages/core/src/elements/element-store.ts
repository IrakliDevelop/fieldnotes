import { EventBus, isExternalChange } from '../core/event-bus';
import { generateKeyBetween } from '../core/fractional-index';
import type { Bounds, Point } from '../core/types';
import { Quadtree } from '../core/quadtree';
import {
  boundsIntersect,
  getArrowEndBounds,
  getElementBounds,
  getElementVisualBounds,
  transferStrokeBounds,
} from './element-bounds';
import { getArrowControlPoint } from './arrow-geometry';
import { findBoundArrows, updateBoundArrow } from './arrow-binding';
import { getBoundTextBox, isBoundTextContainer, layoutBoundText } from './bound-text';
import { sanitizeNoteHtml } from './note-sanitizer';
import { isAllowedLink } from './link';
import { computeStrokeSegments, transferStrokeRenderData } from './stroke-cache';
import { MAX_IMAGE_ALT_LENGTH } from './types';
import type { CanvasElement, ElementType } from './types';
import { getRegistryToken, type ElementRegistry } from './element-registry';
import { getDefaultElementRegistry } from './default-registry';
import { invalidateElbowRoutes, transferElbowRoute } from './elbow-cache';
import {
  compareElementOrder,
  ElementHierarchy,
  validateAddedElement,
  validateHierarchy,
  validateRemovedElement,
} from './element-hierarchy';

export const BOUND_TEXT_GEOMETRY_KEYS: Record<'shape' | 'arrow' | 'extension', readonly string[]> =
  {
    shape: ['position', 'size', 'rotation', 'shape'],
    arrow: ['from', 'to', 'bend', 'fromBinding', 'toBinding', 'routing', 'fixedSegments'],
    extension: ['position', 'size', 'data'],
  };

function sanitizeRichText(element: CanvasElement): CanvasElement {
  if (element.type !== 'note' && element.type !== 'text') return element;
  const text = sanitizeNoteHtml(element.text);
  return text === element.text ? element : { ...element, text };
}

function sanitizeLink(element: CanvasElement): CanvasElement {
  const link = (element as { link?: unknown }).link;
  if (link === undefined || (typeof link === 'string' && isAllowedLink(link))) return element;
  const copy = { ...element };
  delete copy.link;
  return copy;
}

function sanitizeAlt(element: CanvasElement): CanvasElement {
  if (element.type !== 'image' || !('alt' in element)) return element;
  const alt: unknown = element.alt;
  if (typeof alt === 'string' && alt.length <= MAX_IMAGE_ALT_LENGTH) return element;
  const copy = { ...element };
  if (typeof alt === 'string') copy.alt = alt.slice(0, MAX_IMAGE_ALT_LENGTH);
  else delete copy.alt;
  return copy;
}

// Elements entering the store hold current data, so saves and sync never migrate them again.
function stampDataVersion(element: CanvasElement, registry: ElementRegistry): CanvasElement {
  if (element.type !== 'extension' || element.dataVersion !== undefined) return element;
  const dataVersion = registry.getAdapter(element.extensionType)?.dataVersion;
  return dataVersion === undefined ? element : { ...element, dataVersion };
}

function validateExtensionEnvelope(element: CanvasElement, registry: ElementRegistry): void {
  if (element.type !== 'extension') return;
  const adapter = registry.getAdapter(element.extensionType);
  const envelope = {
    ...element,
    position: { ...element.position },
    data: { ...element.data },
  };
  if (adapter && !adapter.validateEnvelope(envelope)) {
    throw new Error(
      `Invalid extension envelope "${element.id}" of type "${element.extensionType}"`,
    );
  }
}

function sameDerivedValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameDerivedValue(v, b[i]))
    );
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  return (
    aKeys.length === Object.keys(bRecord).length &&
    aKeys.every((key) => sameDerivedValue(aRecord[key], bRecord[key]))
  );
}

function sameBounds(a: Bounds | null, b: Bounds | null): boolean {
  return (
    a === b ||
    (a !== null && b !== null && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)
  );
}

function sameEffectiveClip(a: Bounds | null | undefined, b: Bounds | null | undefined): boolean {
  return a === undefined || b === undefined ? a === b : sameBounds(a, b);
}

export interface ElementUpdateEvent {
  previous: CanvasElement;
  current: CanvasElement;
}

export interface ElementChangeMeta {
  /**
   * Identifies what caused the change. `undefined` or `'local'` = a local change (recorded to undo
   * history and observed as local). Any other value (e.g. `'remote'`) marks an externally-applied
   * change: it is NOT recorded to undo history, and is tagged so observers can avoid re-broadcasting it.
   * `'host'` is reserved for host-owned elements driven by the embedding application; like `'remote'`
   * it is external, so it neither creates an undo step nor is re-broadcast.
   */
  origin?: string;
}

interface ElementStoreEvents {
  add: CanvasElement;
  remove: CanvasElement;
  update: ElementUpdateEvent;
  clear: null;
  /** Atomic replacement completed; inspect the store for its final contents. */
  batch: null;
}

const replayingStores = new WeakSet<ElementStore>();

/** Runs command replay without bound-text derivation for this store. */
export function replayWithoutDerivation<T>(store: ElementStore, run: () => T): T {
  if (replayingStores.has(store)) return run();
  replayingStores.add(store);
  try {
    return run();
  } finally {
    replayingStores.delete(store);
  }
}

export class ElementStore {
  private elements = new Map<string, CanvasElement>();
  private bus = new EventBus<ElementStoreEvents>();
  private layerOrderMap = new Map<string, number>();
  private spatialIndex = new Quadtree({ x: -100000, y: -100000, w: 200000, h: 200000 });
  private hierarchy: ElementHierarchy | null = null;
  private sceneCache: CanvasElement[] | null = null;
  private _versions = new Map<string, number>();
  private registry: ElementRegistry;
  private registryToken: string;
  private hierarchyKnownValid = true;

  constructor(elementRegistry: ElementRegistry = getDefaultElementRegistry()) {
    this.registry = elementRegistry;
    this.registryToken = getRegistryToken(elementRegistry);
  }

  /** The registry that resolves bounds for this store's elements. */
  get elementRegistry(): ElementRegistry {
    return this.registry;
  }

  setElementRegistry(elementRegistry: ElementRegistry): void {
    if (elementRegistry === this.registry) return;
    this.registry = elementRegistry;
    this.registryToken = getRegistryToken(elementRegistry);
    this.hierarchyKnownValid = false;
    this.resetHierarchy();
    this.spatialIndex.clear();
    for (const element of this.elements.values()) {
      const bounds = this.indexBounds(element);
      if (bounds) this.spatialIndex.insert(element.id, bounds);
    }
    invalidateElbowRoutes(this, { projectionChanged: true });
  }

  get count(): number {
    return this.elements.size;
  }

  /** DOM refresh counter; not element.version. */
  getVersion(id: string): number {
    return this._versions.get(id) ?? -1;
  }

  setLayerOrder(order: Map<string, number>): void {
    this.layerOrderMap = new Map(order);
    this.resetHierarchy();
  }

  getAll(): CanvasElement[] {
    const hierarchy = this.getHierarchy();
    this.sceneCache ??= [...hierarchy.scene];
    return this.sceneCache;
  }

  private getHierarchy(): ElementHierarchy {
    this.refreshRegistry();
    if (!this.hierarchy) {
      this.hierarchy = new ElementHierarchy(this.elements, this.registry, this.layerOrderMap);
      this.hierarchyKnownValid = this.hierarchy.scene.length === this.elements.size;
    }
    return this.hierarchy;
  }

  getEffectiveClip(id: string): Bounds | null | undefined {
    const clip = this.getHierarchy().getEffectiveClip(id);
    return clip ? { ...clip } : clip;
  }

  private strict(meta: ElementChangeMeta | undefined): boolean {
    return meta?.origin !== 'remote';
  }

  private validateCandidate(candidate: Map<string, CanvasElement>, meta?: ElementChangeMeta): void {
    if (this.strict(meta)) validateHierarchy(candidate, this.registry);
  }

  private resetHierarchy(): void {
    this.hierarchy = null;
    this.sceneCache = null;
  }

  private refreshRegistry(): void {
    const token = getRegistryToken(this.registry);
    if (token === this.registryToken) return;
    this.registryToken = token;
    this.hierarchyKnownValid = false;
    this.resetHierarchy();
    this.spatialIndex.clear();
    for (const element of this.elements.values()) {
      const bounds = this.indexBounds(element);
      if (bounds) this.spatialIndex.insert(element.id, bounds);
    }
    invalidateElbowRoutes(this, { projectionChanged: true });
  }

  private topIndex(layerId: string): string | null {
    let top: string | null = null;
    for (const el of this.elements.values()) {
      if (el.layerId === layerId && (top === null || el.index > top)) top = el.index;
    }
    return top;
  }

  getById(id: string): CanvasElement | undefined {
    return this.elements.get(id);
  }

  getElementsByType<T extends ElementType>(type: T): Extract<CanvasElement, { type: T }>[] {
    return this.getAll().filter(
      (el): el is Extract<CanvasElement, { type: T }> => el.type === type,
    );
  }

  getChildren(id: string): readonly CanvasElement[] {
    return [...this.getHierarchy().getChildren(id)];
  }

  getDescendants(id: string): readonly CanvasElement[] {
    return [...this.getHierarchy().getDescendants(id)];
  }

  private indexBounds(element: CanvasElement): Bounds | null {
    const bounds = getElementBounds(element, this.registry);
    if (!bounds) return null;
    const visualBounds = getElementVisualBounds(element, this.registry);
    if (!visualBounds) return bounds;
    const x = Math.min(bounds.x, visualBounds.x);
    const y = Math.min(bounds.y, visualBounds.y);
    const right = Math.max(bounds.x + bounds.w, visualBounds.x + visualBounds.w);
    const bottom = Math.max(bounds.y + bounds.h, visualBounds.y + visualBounds.h);
    return {
      x,
      y,
      w: right - x,
      h: bottom - y,
    };
  }

  add(element: CanvasElement, meta?: ElementChangeMeta): void {
    this.refreshRegistry();
    element = stampDataVersion(sanitizeAlt(sanitizeLink(sanitizeRichText(element))), this.registry);
    if (element.type === 'arrow') element = { ...element };
    validateExtensionEnvelope(element, this.registry);
    if (element.index === '') {
      element = { ...element, index: generateKeyBetween(this.topIndex(element.layerId), null) };
    }
    const prepared: { existing: CanvasElement; updated: CanvasElement }[] = [];
    const overlay = new Map<string, CanvasElement>();
    const getCandidate = (id: string): CanvasElement | undefined =>
      overlay.get(id) ?? this.elements.get(id);
    if (
      !replayingStores.has(this) &&
      !isExternalChange(meta) &&
      element.type === 'text' &&
      element.containerId &&
      element.parentId === element.containerId
    ) {
      const container = this.elements.get(element.containerId);
      if (container && isBoundTextContainer(container, this.registry)) {
        const first = [...this.getChildren(container.id), element]
          .filter(
            (child): child is Extract<CanvasElement, { type: 'text' }> =>
              child.type === 'text' &&
              child.parentId === container.id &&
              child.containerId === container.id,
          )
          .sort(compareElementOrder)[0];
        if (first?.id === element.id) {
          const result = layoutBoundText(container, element, {
            registry: this.registry,
            resolveBounds: (id) => {
              const candidate = id === element.id ? element : getCandidate(id);
              return candidate ? getArrowEndBounds(candidate, this.registry) : null;
            },
            remeasure: false,
          });
          if (result.text) {
            const boundContainer =
              result.container && container.type !== 'arrow'
                ? Object.assign({}, container, result.container)
                : container;
            const box = getBoundTextBox(boundContainer, this.registry, (id) => {
              const candidate = id === element.id ? element : getCandidate(id);
              return candidate ? getArrowEndBounds(candidate, this.registry) : null;
            });
            const laidOutSize = result.text.size ?? element.size;
            const size = laidOutSize;
            const position =
              boundContainer.type === 'arrow'
                ? (result.text.position ?? element.position)
                : {
                    x: box.x + (box.w - size.w) / 2,
                    y: box.y + (box.h - size.h) / 2,
                  };
            element = { ...element, ...result.text, size, position };
          }
          if (
            result.container &&
            !Object.entries(result.container).every(([key, value]) =>
              sameDerivedValue(container[key as keyof CanvasElement], value),
            )
          ) {
            const containerUpdate = {
              existing: container,
              updated: this.prepareUpdate(container, result.container, meta),
            };
            validateExtensionEnvelope(containerUpdate.updated, this.registry);
            prepared.push(containerUpdate);
            overlay.set(containerUpdate.updated.id, containerUpdate.updated);
          }
        }
      }
    }
    overlay.set(element.id, element);
    const grown = prepared[0];
    if (grown) {
      this.prepareBoundArrowUpdates(prepared, overlay, getCandidate, grown.updated.id, meta);
    }
    if (this.strict(meta) && this.hierarchyKnownValid && !this.elements.has(element.id)) {
      validateAddedElement(element, this.elements, this.registry);
    } else {
      const candidate = new Map(this.elements);
      candidate.set(element.id, element);
      for (const item of prepared) candidate.set(item.updated.id, item.updated);
      this.validateCandidate(candidate, meta);
    }
    const existing = this.elements.get(element.id);
    const previousBounds = existing ? this.indexBounds(existing) : undefined;
    this.resetHierarchy();
    this._versions.set(element.id, 0);
    this.elements.set(element.id, element);
    for (const item of prepared) this.installUpdate(item.existing, item.updated);
    this.hierarchyKnownValid = this.strict(meta);
    const bounds = this.indexBounds(element);
    if (bounds) this.spatialIndex.insert(element.id, bounds);
    const projectionChanged =
      element.parentId !== undefined ||
      existing?.parentId !== undefined ||
      [...this.elements.values()].some((child) => child.parentId === element.id);
    invalidateElbowRoutes(this, {
      previous: existing,
      current: element,
      previousBounds,
      currentBounds: bounds,
      projectionChanged,
    });
    this.bus.emit('add', element, meta);
    for (const item of prepared)
      this.bus.emit('update', { previous: item.existing, current: item.updated }, meta);
  }

  update(id: string, partial: Partial<CanvasElement>, meta?: ElementChangeMeta): void {
    this.refreshRegistry();
    const existing = this.elements.get(id);
    if (!existing) return;
    const prepared = [{ existing, updated: this.prepareUpdate(existing, partial, meta), partial }];
    this.deriveBoundText(prepared, meta);
    for (const item of prepared) validateExtensionEnvelope(item.updated, this.registry);
    const structural = prepared.some((item) => this.isStructural(item.existing, item.updated));
    const validated = this.strict(meta) && (structural || !this.hierarchyKnownValid);
    if (validated) {
      const candidate = new Map(this.elements);
      for (const item of prepared) candidate.set(item.updated.id, item.updated);
      this.validateCandidate(candidate, meta);
    }
    for (const item of prepared) this.installUpdate(item.existing, item.updated);
    if (validated) this.hierarchyKnownValid = true;
    else if (structural) this.hierarchyKnownValid = false;
    for (const item of prepared)
      this.bus.emit('update', { previous: item.existing, current: item.updated }, meta);
  }

  /** Applies several element patches atomically. */
  updateMany(
    updates: readonly { id: string; partial: Partial<CanvasElement> }[],
    meta?: ElementChangeMeta,
  ): void {
    this.refreshRegistry();
    const ids = new Set<string>();
    for (const update of updates) {
      if (ids.has(update.id)) throw new Error(`Duplicate update id "${update.id}"`);
      ids.add(update.id);
    }
    const prepared: {
      existing: CanvasElement;
      updated: CanvasElement;
      partial: Partial<CanvasElement>;
    }[] = [];
    for (const update of updates) {
      const existing = this.elements.get(update.id);
      if (!existing) continue;
      const updated = this.prepareUpdate(existing, update.partial, meta);
      validateExtensionEnvelope(updated, this.registry);
      prepared.push({ existing, updated, partial: update.partial });
    }
    if (prepared.length === 0) return;
    this.deriveBoundText(prepared, meta);
    for (const item of prepared) validateExtensionEnvelope(item.updated, this.registry);
    const structural = prepared.some(({ existing, updated }) =>
      this.isStructural(existing, updated),
    );
    const validated = this.strict(meta) && (structural || !this.hierarchyKnownValid);
    if (validated) {
      const candidate = new Map(this.elements);
      for (const { updated } of prepared) candidate.set(updated.id, updated);
      this.validateCandidate(candidate, meta);
    }
    for (const item of prepared) this.installUpdate(item.existing, item.updated, structural);
    if (structural) this.resetHierarchy();
    if (structural) this.getHierarchy();
    if (validated) this.hierarchyKnownValid = true;
    for (const item of prepared)
      this.bus.emit('update', { previous: item.existing, current: item.updated }, meta);
  }

  private prepareUpdate(
    existing: CanvasElement,
    partial: Partial<CanvasElement>,
    meta?: ElementChangeMeta,
  ): CanvasElement {
    // Shallow spread preserves the points array identity when `partial` omits points.
    const updated = {
      ...existing,
      ...partial,
      id: existing.id,
      type: existing.type,
    } as CanvasElement;

    // Local edits (including undo/redo) always move forward; remote ones carry the accepted version.
    if (!isExternalChange(meta)) {
      updated.version = existing.version + 1;
      delete updated.editor;
    } else if (!('version' in partial)) {
      updated.version = existing.version;
      if (existing.editor === undefined) delete updated.editor;
      else updated.editor = existing.editor;
    } else if (partial.editor === undefined) {
      delete updated.editor;
    }

    if (updated.type === 'stroke' && existing.type === 'stroke') {
      transferStrokeRenderData(existing, updated);
      transferStrokeBounds(existing, updated);
    }

    if (updated.type === 'arrow') {
      const arrow = updated;
      arrow.cachedControlPoint = getArrowControlPoint(arrow.from, arrow.to, arrow.bend);
    }

    if ((updated.type === 'note' || updated.type === 'text') && 'text' in partial) {
      updated.text = sanitizeNoteHtml(updated.text);
    }

    if ('link' in partial && (typeof updated.link !== 'string' || !isAllowedLink(updated.link))) {
      delete updated.link;
    }

    const sanitized = 'alt' in partial ? sanitizeAlt(updated) : updated;
    return stampDataVersion(sanitized, this.registry);
  }

  private prepareBoundArrowUpdates(
    prepared: { existing: CanvasElement; updated: CanvasElement }[],
    overlay: Map<string, CanvasElement>,
    getCandidate: (id: string) => CanvasElement | undefined,
    containerId: string,
    meta?: ElementChangeMeta,
  ): void {
    for (const arrow of findBoundArrows(containerId, this)) {
      const current = getCandidate(arrow.id);
      if (!current || current.type !== 'arrow') continue;
      const arrowPatch = updateBoundArrow(current, getCandidate);
      if (!arrowPatch) continue;
      const updated = this.prepareUpdate(current, arrowPatch, meta);
      if (updated.type !== 'arrow') continue;
      prepared.push({ existing: arrow, updated });
      overlay.set(updated.id, updated);
      const label = this.getChildren(updated.id).find(
        (child): child is Extract<CanvasElement, { type: 'text' }> =>
          child.type === 'text' &&
          child.parentId === updated.id &&
          child.containerId === updated.id,
      );
      if (!label) continue;
      const result = layoutBoundText(updated, label, {
        registry: this.registry,
        resolveBounds: (id) => {
          const target = getCandidate(id);
          return target ? getArrowEndBounds(target, this.registry) : null;
        },
        remeasure: false,
      });
      if (!result.text) continue;
      const laidOut = this.prepareUpdate(label, result.text, meta);
      prepared.push({ existing: label, updated: laidOut });
      overlay.set(laidOut.id, laidOut);
    }
  }

  private deriveBoundText(
    prepared: {
      existing: CanvasElement;
      updated: CanvasElement;
      partial: Partial<CanvasElement>;
    }[],
    meta: ElementChangeMeta | undefined,
  ): void {
    if (replayingStores.has(this) || isExternalChange(meta)) return;
    const geometry = new Set<string>();
    const textIds = new Set<string>();
    for (const item of prepared) {
      const { partial, updated } = item;
      if (
        (updated.type === 'shape' || updated.type === 'arrow' || updated.type === 'extension') &&
        BOUND_TEXT_GEOMETRY_KEYS[updated.type].some((key) => key in partial)
      )
        geometry.add(updated.id);
      if (
        updated.type === 'text' &&
        ['text', 'fontSize', 'wrap', 'size', 'position', 'rotation'].some((key) => key in partial)
      )
        textIds.add(updated.id);
    }
    if (geometry.size === 0 && textIds.size === 0) return;
    const primary = new Map(prepared.map((item) => [item.updated.id, item]));
    const candidate = new Map(prepared.map((item) => [item.updated.id, item.updated]));
    const getCandidate = (id: string): CanvasElement | undefined =>
      candidate.get(id) ?? this.elements.get(id);
    const preparedText = new Map<string, Extract<CanvasElement, { type: 'text' }>[]>();
    for (const { updated } of prepared) {
      if (updated.type !== 'text' || !updated.parentId || updated.parentId !== updated.containerId)
        continue;
      const texts = preparedText.get(updated.parentId);
      if (texts) texts.push(updated);
      else preparedText.set(updated.parentId, [updated]);
    }
    const finalTexts = new Map<string, Extract<CanvasElement, { type: 'text' }>[]>();
    const firstText = (container: CanvasElement) => {
      if (!isBoundTextContainer(container, this.registry)) return undefined;
      let texts = finalTexts.get(container.id);
      if (!texts) {
        const byId = new Map<string, Extract<CanvasElement, { type: 'text' }>>();
        for (const child of this.getChildren(container.id)) {
          const current = getCandidate(child.id);
          if (
            current?.type === 'text' &&
            current.parentId === container.id &&
            current.containerId === container.id
          )
            byId.set(current.id, current);
        }
        for (const child of preparedText.get(container.id) ?? []) {
          const current = getCandidate(child.id);
          if (
            current?.type === 'text' &&
            current.parentId === container.id &&
            current.containerId === container.id
          )
            byId.set(current.id, current);
        }
        texts = [...byId.values()].sort(compareElementOrder);
        finalTexts.set(container.id, texts);
      }
      const first = texts[0];
      const current = first && getCandidate(first.id);
      return current?.type === 'text' &&
        current.parentId === container.id &&
        current.containerId === container.id
        ? current
        : undefined;
    };
    let hasBoundPair = false;
    for (const id of geometry) {
      const container = getCandidate(id);
      if (!container || !isBoundTextContainer(container, this.registry)) continue;
      if (firstText(container)) {
        hasBoundPair = true;
        break;
      }
    }
    if (!hasBoundPair) {
      for (const id of textIds) {
        const text = getCandidate(id);
        if (text?.type !== 'text' || !text.containerId || text.parentId !== text.containerId)
          continue;
        const container = getCandidate(text.containerId);
        if (!container || !isBoundTextContainer(container, this.registry)) continue;
        if (firstText(container)?.id === text.id) {
          hasBoundPair = true;
          break;
        }
      }
    }
    if (!hasBoundPair) return;
    const patch = (id: string, partial: Partial<CanvasElement>) => {
      const current = getCandidate(id);
      if (
        !current ||
        Object.entries(partial).every(([key, value]) =>
          sameDerivedValue(current[key as keyof CanvasElement], value),
        )
      )
        return false;
      const item = primary.get(id);
      if (item) {
        item.partial = { ...item.partial, ...partial };
        item.updated = this.prepareUpdate(item.existing, item.partial, meta);
        candidate.set(id, item.updated);
        return true;
      }
      const existing = this.elements.get(id);
      if (!existing) return false;
      const derived = this.prepareUpdate(existing, partial, meta);
      const next = { existing, updated: derived, partial };
      prepared.push(next);
      primary.set(id, next);
      candidate.set(id, derived);
      return true;
    };
    const grown = new Set<string>();
    const layout = (
      container: CanvasElement,
      text: Extract<CanvasElement, { type: 'text' }>,
      remeasure: boolean,
    ) => {
      if (!isBoundTextContainer(container, this.registry)) return;
      if (primary.has(container.id) && primary.has(text.id)) return;
      const result = layoutBoundText(container, text, {
        registry: this.registry,
        resolveBounds: (id) => {
          const element = getCandidate(id);
          return element ? getArrowEndBounds(element, this.registry) : null;
        },
        remeasure,
      });
      if (result.container) {
        if (patch(container.id, result.container)) grown.add(container.id);
      }
      if (result.text) {
        patch(text.id, result.text);
      }
    };
    for (const id of geometry) {
      const container = getCandidate(id);
      const previous = this.elements.get(id);
      if (!container || !previous || !isBoundTextContainer(container, this.registry)) continue;
      const text = firstText(container);
      if (!text) continue;
      if (!isBoundTextContainer(previous, this.registry)) {
        layout(container, text, true);
        continue;
      }
      const oldWidth = getBoundTextBox(previous, this.registry, (target) => {
        const element = this.elements.get(target);
        return element ? getArrowEndBounds(element, this.registry) : null;
      }).w;
      const nextWidth = getBoundTextBox(container, this.registry, (target) => {
        const element = getCandidate(target);
        return element ? getArrowEndBounds(element, this.registry) : null;
      }).w;
      layout(container, text, Math.abs(oldWidth - nextWidth) > 1e-6);
    }
    for (const id of textIds) {
      const text = getCandidate(id);
      if (text?.type !== 'text' || !text.containerId || text.parentId !== text.containerId)
        continue;
      const container = getCandidate(text.containerId);
      if (!container || firstText(container)?.id !== text.id) continue;
      const partial = primary.get(id)?.partial;
      const remeasure =
        partial !== undefined &&
        !('size' in partial) &&
        ('text' in partial || 'fontSize' in partial || 'wrap' in partial);
      layout(container, text, remeasure);
    }
    for (const id of grown) {
      const container = getCandidate(id);
      if (!container || container.type === 'arrow') continue;
      for (const arrow of findBoundArrows(id, this)) {
        if (primary.has(arrow.id)) continue;
        const current = getCandidate(arrow.id);
        if (!current || current.type !== 'arrow') continue;
        const arrowPatch = updateBoundArrow(current, getCandidate);
        if (!arrowPatch) continue;
        patch(arrow.id, arrowPatch);
        const updatedArrow = getCandidate(arrow.id) ?? current;
        const label = firstText(updatedArrow);
        if (label) layout(updatedArrow, label, false);
      }
    }
  }

  private isStructural(existing: CanvasElement, updated: CanvasElement): boolean {
    return (
      existing.parentId !== updated.parentId ||
      existing.layerId !== updated.layerId ||
      existing.index !== updated.index ||
      (existing.type === 'extension' &&
        updated.type === 'extension' &&
        existing.extensionType !== updated.extensionType)
    );
  }

  private installUpdate(
    existing: CanvasElement,
    updated: CanvasElement,
    deferStructuralReset = false,
  ): void {
    const previousClips = new Map<string, Bounds | null | undefined>();
    if (existing.type === 'extension' && !deferStructuralReset) {
      for (const child of this.getDescendants(existing.id)) {
        previousClips.set(child.id, this.getEffectiveClip(child.id));
      }
    }
    this._versions.set(existing.id, (this._versions.get(existing.id) ?? 0) + 1);
    this.elements.set(existing.id, updated);
    const structural = this.isStructural(existing, updated);
    if (!deferStructuralReset && structural) {
      this.resetHierarchy();
    } else if (!deferStructuralReset) {
      const rank = this.hierarchy?.replace(existing, updated);
      if (rank !== undefined && this.sceneCache) this.sceneCache[rank] = updated;
    }

    const oldBounds = this.indexBounds(existing);
    const newBounds = this.indexBounds(updated);
    if (newBounds) {
      this.spatialIndex.update(existing.id, newBounds);
    } else {
      this.spatialIndex.remove(existing.id);
    }
    const reusedRoute =
      existing.type === 'arrow' &&
      updated.type === 'arrow' &&
      transferElbowRoute(this, existing, updated);
    const eligibilityChanged =
      existing.type === 'shape' && updated.type === 'shape' && existing.shape !== updated.shape;
    let clipChanged = false;
    if (previousClips.size > 0) {
      for (const [id, clip] of previousClips) {
        if (!sameEffectiveClip(clip, this.getEffectiveClip(id))) {
          clipChanged = true;
          break;
        }
      }
    }
    if (
      (!reusedRoute || structural || clipChanged) &&
      (!sameBounds(oldBounds, newBounds) || eligibilityChanged || structural || clipChanged)
    ) {
      invalidateElbowRoutes(this, {
        previous: existing,
        current: updated,
        previousBounds: oldBounds,
        currentBounds: newBounds,
        projectionChanged: structural || clipChanged,
      });
    }
  }

  remove(id: string, meta?: ElementChangeMeta): void {
    this.refreshRegistry();
    const element = this.elements.get(id);
    if (!element) return;
    const childrenChecked = this.strict(meta) && this.hierarchyKnownValid;
    if (childrenChecked) {
      validateRemovedElement(id, this.elements);
    } else {
      const candidate = new Map(this.elements);
      candidate.delete(id);
      this.validateCandidate(candidate, meta);
    }
    this.resetHierarchy();
    this._versions.delete(id);

    this.elements.delete(id);
    this.hierarchyKnownValid = this.strict(meta);
    this.spatialIndex.remove(id);
    const projectionChanged =
      element.parentId !== undefined ||
      (!childrenChecked &&
        [...this.elements.values()].some((child) => child.parentId === element.id));
    invalidateElbowRoutes(this, {
      previous: element,
      previousBounds: this.indexBounds(element),
      projectionChanged,
    });
    this.bus.emit('remove', element, meta);
  }

  clear(meta?: ElementChangeMeta): void {
    this.refreshRegistry();
    this.resetHierarchy();
    this._versions.clear();
    this.elements.clear();
    this.hierarchyKnownValid = true;
    this.spatialIndex.clear();
    invalidateElbowRoutes(this, { projectionChanged: true });
    this.bus.emit('clear', null, meta);
  }

  /** @internal A listener-free copy for rehearsing a history step; its spatial index stays empty. */
  fork(): ElementStore {
    this.refreshRegistry();
    const fork = new ElementStore(this.registry);
    fork.elements = new Map(this.elements);
    fork.hierarchyKnownValid = this.hierarchyKnownValid;
    return fork;
  }

  snapshot(): CanvasElement[] {
    return this.getAll().map((el) => ({ ...el }));
  }

  loadSnapshot(elements: CanvasElement[], meta?: ElementChangeMeta): void {
    this.refreshRegistry();
    const tops = new Map<string, string>();
    for (const el of elements) {
      const top = tops.get(el.layerId);
      if (el.index !== '' && (top === undefined || el.index > top)) tops.set(el.layerId, el.index);
    }
    const sanitizedElements = elements.map((el) => {
      let element = stampDataVersion(
        sanitizeAlt(sanitizeLink(sanitizeRichText(el))),
        this.registry,
      );
      if (element.type === 'arrow') element = { ...element };
      validateExtensionEnvelope(element, this.registry);
      if (element.index !== '') return element;
      const index = generateKeyBetween(tops.get(element.layerId) ?? null, null);
      tops.set(element.layerId, index);
      return { ...element, index };
    });
    const candidate = new Map(sanitizedElements.map((element) => [element.id, element]));
    this.validateCandidate(candidate, meta);
    this.resetHierarchy();
    this._versions.clear();
    this.elements.clear();
    this.spatialIndex.clear();
    for (const el of sanitizedElements) {
      this.elements.set(el.id, el);
      this._versions.set(el.id, 0);
      const bounds = this.indexBounds(el);
      if (bounds) this.spatialIndex.insert(el.id, bounds);
      if (el.type === 'stroke') {
        computeStrokeSegments(el);
      }
      if (el.type === 'arrow' && el.bend !== 0 && !el.cachedControlPoint) {
        el.cachedControlPoint = getArrowControlPoint(el.from, el.to, el.bend);
      }
    }
    this.hierarchyKnownValid = this.strict(meta);
    invalidateElbowRoutes(this, { projectionChanged: true });
    this.bus.emit('clear', null, meta);
    for (const el of sanitizedElements) {
      this.bus.emit('add', el, meta);
    }
  }

  bringToFront(id: string): void {
    const siblings = this.layerSiblings(id);
    const top = siblings.at(-1);
    if (!top || top.id === id) return;
    this.reorder(id, top.index, null);
  }

  sendToBack(id: string): void {
    const bottom = this.layerSiblings(id)[0];
    if (!bottom || bottom.id === id) return;
    this.reorder(id, null, bottom.index);
  }

  bringForward(id: string): void {
    const siblings = this.layerSiblings(id);
    const next = siblings[siblings.findIndex((e) => e.id === id) + 1];
    if (!next) return;
    const upper = siblings.find((e) => e.index > next.index);
    this.reorder(id, next.index, upper?.index ?? null);
  }

  sendBackward(id: string): void {
    const siblings = this.layerSiblings(id);
    const prev = siblings[siblings.findIndex((e) => e.id === id) - 1];
    if (!prev) return;
    const lower = siblings.filter((e) => e.index < prev.index).at(-1);
    this.reorder(id, lower?.index ?? null, prev.index);
  }

  // Sorted elements sharing the layer of `id`; empty when `id` is unknown.
  private layerSiblings(id: string): CanvasElement[] {
    const el = this.elements.get(id);
    return el
      ? this.getAll().filter((e) => e.layerId === el.layerId && e.parentId === el.parentId)
      : [];
  }

  private reorder(id: string, below: string | null, above: string | null): void {
    let index: string;
    try {
      index = generateKeyBetween(below, above);
    } catch {
      return; // no key fits (128-character limit): leave the order unchanged
    }
    this.update(id, { index });
  }

  queryRect(rect: Bounds): CanvasElement[] {
    const ids = this.spatialIndex.query(rect);
    const elements: CanvasElement[] = [];
    for (const id of ids) {
      const el = this.elements.get(id);
      if (!el || this.getHierarchy().rank(id) === undefined) continue;
      const clip = this.getEffectiveClip(id);
      if (clip === undefined) continue;
      if (clip) {
        const bounds = getElementVisualBounds(el, this.registry);
        if (bounds) {
          const left = Math.max(bounds.x, clip.x);
          const top = Math.max(bounds.y, clip.y);
          const right = Math.min(bounds.x + bounds.w, clip.x + clip.w);
          const bottom = Math.min(bounds.y + bounds.h, clip.y + clip.h);
          if (left >= right || top >= bottom) continue;
          if (!boundsIntersect(rect, { x: left, y: top, w: right - left, h: bottom - top }))
            continue;
        } else if (!boundsIntersect(rect, clip)) {
          continue;
        }
      }
      elements.push(el);
    }
    return elements.sort(
      (a, b) => (this.getHierarchy().rank(a.id) ?? 0) - (this.getHierarchy().rank(b.id) ?? 0),
    );
  }

  queryPoint(point: Point): CanvasElement[] {
    return this.queryRect({ x: point.x, y: point.y, w: 0, h: 0 });
  }

  on<K extends keyof ElementStoreEvents>(
    event: K,
    listener: (data: ElementStoreEvents[K], meta: ElementChangeMeta) => void,
  ): () => void {
    return this.bus.on(event, listener);
  }

  onChange(listener: () => void): () => void {
    const unsubs = [
      this.bus.on('add', listener),
      this.bus.on('remove', listener),
      this.bus.on('update', listener),
      this.bus.on('clear', listener),
      this.bus.on('batch', listener),
    ];
    return () => unsubs.forEach((fn) => fn());
  }

  suspendNotifications(): { resume(): void; discard(): void } {
    return this.bus.suspendNotifications(() => ({ event: 'batch', data: null }));
  }
}
