import type { ElementStore } from '../elements/element-store';
import type { HistoryRecorder } from '../history/history-recorder';
import { updateArrowsBoundToElements } from '../elements/arrow-binding';
import {
  getHierarchyClosure,
  getHierarchyMove,
  moveHierarchyByRoot,
  updateExternalBoundArrows,
} from '../elements/hierarchy-ops';
import { getElementBounds } from '../elements/element-bounds';
import { createId } from '../elements/create-id';
import { styleToPatch, getElementStyle, styleKeysOf } from '../elements/element-style';
import type { ElementStyle } from '../elements/element-style';
import type { CanvasElement, FlipAxis } from '../elements/types';
import type { Bounds } from '../core/types';
import { rotatedAABB } from '../core/geometry';
import { getBoundTextContainerId } from '../elements/bound-text';
import { flipElementPatch } from './selection-flip';
import { rotationPivot, rotateElementPatch, unionBounds } from './selection-rotate';
import type { RotateDirection } from './selection-rotate';
import type { ElementRegistry } from '../elements/element-registry';
import { FRAME_ELEMENT_TYPE } from '../elements/frame-element';

const STYLE_FIELDS = [
  'color',
  'fillColor',
  'strokeWidth',
  'opacity',
  'fontSize',
  'strokeStyle',
] as const;

export interface SelectionStyleDetails {
  common: ElementStyle;
  applicable: readonly (keyof ElementStyle)[];
  mixed: readonly (keyof ElementStyle)[];
}

export type AlignEdge = 'left' | 'center-x' | 'right' | 'top' | 'middle' | 'bottom';
export type DistributeAxis = 'horizontal' | 'vertical';

function sharedValue<T>(values: (T | undefined)[]): T | undefined {
  const present = values.filter((v): v is T => v !== undefined);
  if (present.length === 0) return undefined;
  const first = present[0];
  return present.every((v) => v === first) ? first : undefined;
}

export interface SelectionOpsDeps {
  store: ElementStore;
  recorder: HistoryRecorder;
  getSelectedIds: () => string[];
  requestRender: () => void;
  elementRegistry?: ElementRegistry;
}

export class SelectionOps {
  constructor(private readonly deps: SelectionOpsDeps) {}

  getStyle(): ElementStyle | null {
    const ids = this.deps.getSelectedIds();
    if (ids.length === 0) return null;
    const styles: ElementStyle[] = [];
    for (const id of ids) {
      const el = this.deps.store.getById(id);
      if (el) styles.push(getElementStyle(el));
    }
    if (styles.length === 0) return null;
    const result: ElementStyle = {};
    const color = sharedValue(styles.map((s) => s.color));
    if (color !== undefined) result.color = color;
    const fillColor = sharedValue(styles.map((s) => s.fillColor));
    if (fillColor !== undefined) result.fillColor = fillColor;
    const strokeWidth = sharedValue(styles.map((s) => s.strokeWidth));
    if (strokeWidth !== undefined) result.strokeWidth = strokeWidth;
    const opacity = sharedValue(styles.map((s) => s.opacity));
    if (opacity !== undefined) result.opacity = opacity;
    const fontSize = sharedValue(styles.map((s) => s.fontSize));
    if (fontSize !== undefined) result.fontSize = fontSize;
    const strokeStyle = sharedValue(styles.map((s) => s.strokeStyle));
    if (strokeStyle !== undefined) result.strokeStyle = strokeStyle;
    return result;
  }

  /**
   * Unlike `getStyle()` — which returns `{}` for a selection whose elements
   * have no applicable style fields (e.g. images) — this returns `null` when
   * no field is applicable, so callers can distinguish "nothing to show" from
   * "everything shared but empty".
   */
  getStyleDetails(): SelectionStyleDetails | null {
    const ids = this.deps.getSelectedIds();
    if (ids.length === 0) return null;
    const styles: ElementStyle[] = [];
    for (const id of ids) {
      const el = this.deps.store.getById(id);
      if (el) styles.push(getElementStyle(el));
    }
    if (styles.length === 0) return null;
    const common: ElementStyle = {};
    const applicable: (keyof ElementStyle)[] = [];
    const mixed: (keyof ElementStyle)[] = [];
    for (const field of STYLE_FIELDS) {
      const allValues = styles.map((s) => s[field]);
      // Filter out undefined values without requiring a type predicate
      const values: NonNullable<(typeof allValues)[0]>[] = [];
      for (const v of allValues) {
        if (v !== undefined) values.push(v);
      }
      if (values.length === 0) continue;
      applicable.push(field);
      const distinct = new Set(values);
      if (distinct.size > 1) {
        mixed.push(field);
      } else {
        (common as Record<string, unknown>)[field] = values[0];
      }
    }
    if (applicable.length === 0) return null;
    return { common, applicable, mixed };
  }

  /** Keys any selected element's type can take, even when unset (a default arrow's strokeStyle). */
  getStyleSupport(): readonly (keyof ElementStyle)[] {
    const keys = new Set<keyof ElementStyle>();
    for (const id of this.deps.getSelectedIds()) {
      const el = this.deps.store.getById(id);
      if (el) for (const key of styleKeysOf(el)) keys.add(key);
    }
    return STYLE_FIELDS.filter((field) => keys.has(field));
  }

  canAlign(): boolean {
    return this.selectedBoundedRoots().length >= 2;
  }

  canDistribute(): boolean {
    return this.selectedBoundedRoots().length >= 3;
  }

  applyStyle(style: ElementStyle): void {
    const ids = this.deps.getSelectedIds();
    if (ids.length === 0) return;
    this.deps.recorder.run(() => {
      for (const id of ids) {
        const el = this.deps.store.getById(id);
        if (!el) continue;
        const patch = styleToPatch(el, style);
        if (Object.keys(patch).length > 0) {
          this.deps.store.update(id, patch);
        }
      }
    });
  }

  group(): void {
    const ids = this.deps.getSelectedIds();
    if (ids.length < 2) return;
    const groupId = createId('group');
    this.deps.recorder.run(() => {
      for (const id of ids) {
        if (this.deps.store.getById(id)) this.deps.store.update(id, { groupId });
      }
    });
  }

  ungroup(): void {
    const ids = this.deps.getSelectedIds();
    if (ids.length === 0) return;
    this.deps.recorder.run(() => {
      for (const id of ids) {
        const el = this.deps.store.getById(id);
        if (el && el.groupId !== undefined) this.deps.store.update(id, { groupId: undefined });
      }
    });
  }

  toggleLock(): void {
    const ids = this.deps.getSelectedIds();
    if (ids.length === 0) return;
    const anyUnlocked = ids.some((id) => {
      const el = this.deps.store.getById(id);
      return el ? !el.locked : false;
    });
    this.deps.recorder.run(() => {
      for (const id of ids) {
        const el = this.deps.store.getById(id);
        if (el && el.locked !== anyUnlocked) this.deps.store.update(id, { locked: anyUnlocked });
      }
    });
  }

  align(edge: AlignEdge): void {
    const move = getHierarchyMove(this.deps.getSelectedIds(), this.deps.store);
    const bounded = this.boundedRoots(move.roots);
    if (bounded.length < 2) return;
    const B = unionBounds(bounded.map((e) => e.bounds));
    this.deps.recorder.run(() => {
      const deltas = new Map<string, { x: number; y: number }>();
      for (const { id, bounds: b } of bounded) {
        let dx = 0;
        let dy = 0;
        switch (edge) {
          case 'left':
            dx = B.x - b.x;
            break;
          case 'right':
            dx = B.x + B.w - (b.x + b.w);
            break;
          case 'center-x':
            dx = B.x + B.w / 2 - (b.x + b.w / 2);
            break;
          case 'top':
            dy = B.y - b.y;
            break;
          case 'bottom':
            dy = B.y + B.h - (b.y + b.h);
            break;
          case 'middle':
            dy = B.y + B.h / 2 - (b.y + b.h / 2);
            break;
        }
        if (dx === 0 && dy === 0) continue;
        deltas.set(id, { x: dx, y: dy });
      }
      moveHierarchyByRoot(move, deltas, this.deps.store);
      updateExternalBoundArrows(this.movedElements(move, deltas), this.deps.store);
    });
    this.deps.requestRender();
  }

  distribute(axis: DistributeAxis): void {
    const move = getHierarchyMove(this.deps.getSelectedIds(), this.deps.store);
    const bounded = this.boundedRoots(move.roots);
    if (bounded.length < 3) return;
    const center = (b: Bounds) => (axis === 'horizontal' ? b.x + b.w / 2 : b.y + b.h / 2);
    const sorted = [...bounded].sort((p, q) => center(p.bounds) - center(q.bounds));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    if (!first || !last) return;
    const c0 = center(first.bounds);
    const cN = center(last.bounds);
    const n = sorted.length;
    this.deps.recorder.run(() => {
      const deltas = new Map<string, { x: number; y: number }>();
      for (let i = 1; i < n - 1; i++) {
        const item = sorted[i];
        if (!item) continue;
        const target = c0 + (i * (cN - c0)) / (n - 1);
        const delta = target - center(item.bounds);
        if (delta === 0) continue;
        const [dx, dy] = axis === 'horizontal' ? [delta, 0] : [0, delta];
        deltas.set(item.id, { x: dx, y: dy });
      }
      moveHierarchyByRoot(move, deltas, this.deps.store);
      updateExternalBoundArrows(this.movedElements(move, deltas), this.deps.store);
    });
    this.deps.requestRender();
  }

  rotateSelection(direction: RotateDirection): void {
    const eligible = this.boundedSelection().filter(
      ({ el }) =>
        this.isMovable(el) && !(el.type === 'extension' && el.extensionType === FRAME_ELEMENT_TYPE),
    );
    if (eligible.length === 0) return;
    const delta = direction === 'cw' ? Math.PI / 2 : -Math.PI / 2;
    const pivot = rotationPivot(eligible);
    this.deps.recorder.run(() => {
      const moved: string[] = [];
      for (const { id, el, bounds } of eligible) {
        this.deps.store.update(
          id,
          rotateElementPatch(el, bounds, pivot, delta, this.deps.elementRegistry),
        );
        moved.push(id);
      }
      updateArrowsBoundToElements(moved, this.deps.store);
    });
    this.deps.requestRender();
  }

  canFlip(): boolean {
    return this.flipRoots().length > 0;
  }

  flip(axis: FlipAxis): void {
    const { store, elementRegistry } = this.deps;
    const rootIds = new Set(this.flipRoots().map((el) => el.id));
    const items = getHierarchyClosure([...rootIds], store).elements.flatMap((el) => {
      const bounds = getElementBounds(el, elementRegistry);
      return bounds ? [{ id: el.id, el, bounds }] : [];
    });
    const rootItems = items.filter(({ id }) => rootIds.has(id));
    if (rootItems.length === 0) return;
    const u = unionBounds(rootItems.map(({ el, bounds }) => rotatedAABB(bounds, el.rotation ?? 0)));
    const line = axis === 'horizontal' ? u.x + u.w / 2 : u.y + u.h / 2;
    this.deps.recorder.run(() => {
      for (const { id, el, bounds } of items) {
        const containerId = getBoundTextContainerId(el);
        if (containerId === undefined) {
          store.update(id, flipElementPatch(el, bounds, axis, line, elementRegistry));
          continue;
        }
        // A label moves by its container's centre shift instead of mirroring, so it stays centred and readable.
        const container = items.find((item) => item.id === containerId);
        if (!container) continue;
        const { position } = flipElementPatch(el, container.bounds, axis, line);
        store.update(id, { position });
      }
      updateArrowsBoundToElements(
        items.map(({ id }) => id),
        store,
      );
    });
    this.deps.requestRender();
  }

  private flipRoots(): CanvasElement[] {
    return getHierarchyClosure(this.deps.getSelectedIds(), this.deps.store).roots.filter(
      (el) => !el.locked,
    );
  }

  private boundedSelection(): { id: string; el: CanvasElement; bounds: Bounds }[] {
    const out: { id: string; el: CanvasElement; bounds: Bounds }[] = [];
    for (const id of this.deps.getSelectedIds()) {
      const el = this.deps.store.getById(id);
      if (!el) continue;
      const bounds = getElementBounds(el, this.deps.elementRegistry);
      if (bounds) out.push({ id, el, bounds });
    }
    return out;
  }

  private selectedBoundedRoots(): { id: string; bounds: Bounds }[] {
    return this.boundedRoots(getHierarchyMove(this.deps.getSelectedIds(), this.deps.store).roots);
  }

  private boundedRoots(roots: readonly CanvasElement[]): { id: string; bounds: Bounds }[] {
    const out: { id: string; bounds: Bounds }[] = [];
    for (const el of roots) {
      const bounds = getElementBounds(el, this.deps.elementRegistry);
      if (bounds) out.push({ id: el.id, bounds });
    }
    return out;
  }

  private movedElements(
    move: ReturnType<typeof getHierarchyMove>,
    deltas: ReadonlyMap<string, { x: number; y: number }>,
  ): string[] {
    return move.elements.flatMap((element) => {
      const rootId = move.rootIds.get(element.id);
      return rootId && deltas.has(rootId) ? [element.id] : [];
    });
  }

  private isMovable(el: CanvasElement): boolean {
    if (el.locked) return false;
    if (el.type === 'arrow' && (el.fromBinding ?? el.toBinding)) return false;
    return true;
  }
}
