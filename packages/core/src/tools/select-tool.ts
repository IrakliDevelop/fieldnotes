import type { Bounds, Point } from '../core/types';
import { normalizeConstraintStep } from '../core/constraint-service';
import type { Tool, ToolContext, PointerState } from './types';
import type { SelectDragInfo, SelectDragObserver } from './select-drag';
import { normalizeAngle } from '../core/geometry';
import type { CanvasElement } from '../elements/types';
import { findBoundArrows, updateArrowsBoundToElements } from '../elements/arrow-binding';
import { getBoundText, getBoundTextMinHeight, isBoundTextContainer } from '../elements/bound-text';
import { getElementBounds } from '../elements/element-bounds';
import { hasSize } from '../elements/element-size';
import { expandToGroups } from '../elements/group';
import { getElementsBoundingBox } from '../elements/bounds';
import { lineFromEndpoints } from '../elements/shape-geometry';
import {
  captureHierarchyOrigins,
  getHierarchyMove,
  moveHierarchyByRoot,
  restoreHierarchyOrigins,
  updateExternalBoundArrows,
  type HierarchyOrigins,
} from '../elements/hierarchy-ops';
import {
  type ArrowHandle,
  hitTestArrowHandles,
  applyArrowHandleDrag,
  getArrowHandleCursor,
  getArrowHandleDragTarget,
  captureArrowHandleDrag,
  restoreArrowHandleDrag,
  type ArrowHandleDrag,
  renderArrowHoverHandle,
} from './arrow-handles';
import { computeSnapGuides } from '../elements/snap-guides';
import type { SnapGuide } from '../elements/snap-guides';
import {
  hitTest,
  hitTestResizeHandle,
  hitTestRotateHandle,
  hitTestLineHandles,
  hitTestExtensionHandle,
  hitTestLinkBadge,
  findElementsInRect,
  findElementsInLasso,
  LINK_BADGE_HIT_RADIUS,
} from './select-hit';
import type { HandlePosition, OverlayLayout } from './select-overlay';
import {
  HANDLE_CURSORS,
  drawLinkBadge,
  getOverlayLayout,
  linkBadgeCenter,
  renderMarquee,
  renderLasso,
  renderSelectionBoxes,
  renderGuideLines,
} from './select-overlay';
import { DEFAULT_THEME } from '../canvas/theme';
import { computeResize, computeRotatedResize } from './select-resize';
import { DEFAULT_TOOL_NAMES } from '../canvas/board-strings';

const SNAP_PX = 6;
const ROTATE_SNAP = Math.PI / 12; // 15°
const LASSO_STEP_PX = 4;
const LASSO_MAX_POINTS = 1024;
// Never cleared on restore: identity, and the keys every local update rewrites.
const RESTORE_KEEP: ReadonlySet<string> = new Set(['id', 'type', 'version', 'editor']);

export interface SelectToolOptions {
  /** Shape of a plain drag on empty space; Alt+drag gives the other. Default `'rect'`. */
  marquee?: 'rect' | 'lasso';
}

function badgeCandidates(selected: readonly string[], hovered: string | null): readonly string[] {
  return hovered === null ? selected : [...selected, hovered];
}

type Mode =
  | { type: 'idle' }
  | { type: 'dragging' }
  | {
      type: 'marquee';
      start: Point;
      shape: 'rect' | 'lasso';
      path: Point[];
      before: string[];
      additive: boolean;
    }
  // `origin` holds the target, its bound text and its bound arrows as they were at pointer down.
  | { type: 'resizing'; elementId: string; handle: HandlePosition; origin: Origin[] }
  | {
      type: 'extension-handle';
      elementId: string;
      handleId: string;
      cursor: string;
      origin: Origin[];
    }
  | { type: 'arrow-handle'; elementId: string; handle: ArrowHandle; drag: ArrowHandleDrag | null }
  | { type: 'line-handle'; elementId: string; fixed: Point; origin: Origin[] }
  // `start` is in screen px.
  | { type: 'link'; elementId: string; start: Point }
  | {
      type: 'rotating';
      elementId: string;
      center: Point;
      startPointerAngle: number;
      startRotation: number;
      origin: Origin[];
    }
  // Escape restored the drag; input is ignored until the pointer lifts.
  | { type: 'cancelled' };

interface LiveDrag {
  ids: string[];
  origins: Map<string, Point>;
  allOrigins: HierarchyOrigins;
  pointerType: PointerState['pointerType'];
}

// `update` replaces the stored object, so `live` still stored means the gesture never wrote it.
interface Origin {
  live: CanvasElement;
  saved: CanvasElement;
}

type DragHook = 'onDragStart' | 'onDragMove' | 'onDragEnd' | 'onDragCancel';

export class SelectTool implements Tool {
  readonly name = 'select';
  readonly label = DEFAULT_TOOL_NAMES.select;
  readonly icon = 'select';
  private _selectedIds: string[] = [];
  private selectionListeners = new Set<() => void>();
  private mode: Mode = { type: 'idle' };
  private lastWorld: Point = { x: 0, y: 0 };
  private currentWorld: Point = { x: 0, y: 0 };
  private ctx: ToolContext | null = null;
  private pendingSingleSelectId: string | null = null;
  private hasDragged = false;
  private activeGuides: SnapGuide[] = [];
  private dragSnapTargets: Bounds[] | null = null;
  private dragVisibleRect: Bounds | null = null;
  private resizeAspectRatio = 0;
  private hoveredId: string | null = null;
  private drag: LiveDrag | null = null;
  private dragObservers = new Set<SelectDragObserver>();
  private marquee: 'rect' | 'lasso';
  private optionListeners = new Set<() => void>();

  constructor(options: SelectToolOptions = {}) {
    this.marquee = options.marquee ?? 'rect';
  }

  getOptions(): { marquee: 'rect' | 'lasso' } {
    return { marquee: this.marquee };
  }

  setOptions(options: SelectToolOptions): void {
    if (options.marquee === undefined || options.marquee === this.marquee) return;
    this.marquee = options.marquee;
    for (const listener of this.optionListeners) listener();
  }

  onOptionsChange(listener: () => void): () => void {
    this.optionListeners.add(listener);
    return () => {
      this.optionListeners.delete(listener);
    };
  }

  setMarquee(shape: 'rect' | 'lasso'): void {
    this.setOptions({ marquee: shape });
  }

  get selectedIds(): string[] {
    return this._selectedIds;
  }

  onSelectionChange(listener: () => void): () => void {
    this.selectionListeners.add(listener);
    return () => {
      this.selectionListeners.delete(listener);
    };
  }

  private setSelectedIds(ids: string[]): void {
    const prev = this._selectedIds;
    if (prev.length === ids.length && prev.every((id, i) => id === ids[i])) return;
    this._selectedIds = ids;
    for (const listener of this.selectionListeners) listener();
  }

  /** Observes select drags of unlocked elements; returns the unsubscribe function. */
  addDragObserver(observer: SelectDragObserver): () => void {
    this.dragObservers.add(observer);
    return () => {
      this.dragObservers.delete(observer);
    };
  }

  setSelection(ids: string[]): void {
    this.setSelectedIds(ids);
    this.ctx?.requestRender();
  }

  selectAtPoint(world: Point, ctx: ToolContext): void {
    const hit = hitTest(world, ctx);
    if (!hit) {
      this.setSelectedIds([]);
      return;
    }
    if (this._selectedIds.includes(hit.id)) return;
    this.setSelectedIds(expandToGroups([hit.id], ctx.store.getAll()));
  }

  get isMarqueeActive(): boolean {
    return this.mode.type === 'marquee';
  }

  onActivate(ctx: ToolContext): void {
    this.ctx = ctx;
  }

  onDeactivate(ctx: ToolContext): void {
    // A shortcut can switch tools mid-drag; observers still need the end.
    this.emitDrag('onDragEnd', ctx);
    this.drag = null;
    this.setSelectedIds([]);
    this.mode = { type: 'idle' };
    this.hoveredId = null;
    this.activeGuides = [];
    this.dragSnapTargets = null;
    this.dragVisibleRect = null;
    ctx.setCursor?.('default');
  }

  private snap(point: Point, ctx: ToolContext): Point {
    const cs = ctx.constraintService;
    return cs?.isActive ? cs.constrainPoint(point) : point;
  }

  private deriveSnapContext(ctx: ToolContext): { enabled: boolean; size?: number; mode?: string } {
    const cs = ctx.constraintService;
    if (!cs?.isActive) return { enabled: false };
    const info = cs.getConstraintInfo();
    return { enabled: true, size: normalizeConstraintStep(info?.snapStep), mode: info?.type };
  }

  onPointerDown(state: PointerState, ctx: ToolContext): void {
    this.ctx = ctx;
    const hovered = this.hoveredId;
    this.setHovered(null, ctx);
    this.dragSnapTargets = null;
    this.dragVisibleRect = null;
    const world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    this.lastWorld = this.snap(world, ctx);
    this.currentWorld = world;

    const arrowHit = hitTestArrowHandles(world, this._selectedIds, ctx);
    if (arrowHit) {
      this.mode = {
        type: 'arrow-handle',
        elementId: arrowHit.elementId,
        handle: arrowHit.handle,
        drag: captureArrowHandleDrag(arrowHit.handle, arrowHit.elementId, ctx),
      };
      ctx.requestRender();
      return;
    }

    const lineHit = hitTestLineHandles(world, ctx, this._selectedIds);
    if (lineHit) {
      this.mode = {
        type: 'line-handle',
        elementId: lineHit.elementId,
        fixed: lineHit.fixed,
        origin: this.captureOrigin(lineHit.elementId, ctx),
      };
      ctx.requestRender();
      return;
    }

    const extensionHandle = hitTestExtensionHandle(world, ctx, this._selectedIds, state.shiftKey);
    if (extensionHandle) {
      this.mode = {
        type: 'extension-handle',
        ...extensionHandle,
        origin: this.captureOrigin(extensionHandle.elementId, ctx),
      };
      ctx.requestRender();
      return;
    }

    const rotateHit = hitTestRotateHandle(world, ctx, this._selectedIds);
    if (rotateHit) {
      const el = ctx.store.getById(rotateHit.elementId);
      const layout = el ? this.getOverlayLayout(el, ctx.camera.zoom) : null;
      if (el && layout) {
        this.mode = {
          type: 'rotating',
          elementId: rotateHit.elementId,
          center: layout.center,
          startPointerAngle: Math.atan2(world.y - layout.center.y, world.x - layout.center.x),
          startRotation: el.rotation ?? 0,
          origin: this.captureOrigin(el.id, ctx),
        };
        ctx.requestRender();
        return;
      }
    }

    const resizeHit = hitTestResizeHandle(world, ctx, this._selectedIds);
    if (resizeHit) {
      const el = ctx.store.getById(resizeHit.elementId);
      if (el && hasSize(el)) {
        this.resizeAspectRatio = el.size.h > 0 ? el.size.w / el.size.h : 0;
        this.mode = {
          type: 'resizing',
          elementId: resizeHit.elementId,
          handle: resizeHit.handle,
          origin: this.captureOrigin(el.id, ctx),
        };
        ctx.requestRender();
        return;
      }
    }

    const linkId = hitTestLinkBadge(world, ctx, badgeCandidates(this._selectedIds, hovered));
    if (linkId !== null) {
      this.mode = { type: 'link', elementId: linkId, start: { x: state.x, y: state.y } };
      return;
    }

    this.pendingSingleSelectId = null;
    this.hasDragged = false;
    const hit = hitTest(world, ctx);
    if (hit) {
      const all = ctx.store.getAll();
      const alreadySelected = this._selectedIds.includes(hit.id);
      if (state.shiftKey) {
        if (alreadySelected) {
          const grp = new Set(expandToGroups([hit.id], all));
          this.setSelectedIds(this._selectedIds.filter((id) => !grp.has(id)));
          this.mode = { type: 'idle' };
        } else {
          this.setSelectedIds(expandToGroups([...this._selectedIds, hit.id], all));
          this.mode = hit.locked ? { type: 'idle' } : { type: 'dragging' };
        }
      } else {
        if (!alreadySelected) {
          this.setSelectedIds(expandToGroups([hit.id], all));
        } else if (this._selectedIds.length > 1) {
          this.pendingSingleSelectId = hit.id;
        }
        this.mode = hit.locked ? { type: 'idle' } : { type: 'dragging' };
      }
    } else {
      // Captured before the clear: a Shift marquee adds to it and a cancel restores it.
      const before = this._selectedIds;
      if (!state.shiftKey) this.setSelectedIds([]);
      this.mode = {
        type: 'marquee',
        start: world,
        shape: (this.marquee === 'lasso') !== (state.altKey === true) ? 'lasso' : 'rect',
        path: [world],
        before,
        additive: state.shiftKey,
      };
    }

    ctx.requestRender();
  }

  onPointerMove(state: PointerState, ctx: ToolContext): void {
    const world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    this.currentWorld = world;

    if (this.mode.type === 'cancelled') return;

    if (this.mode.type === 'link') {
      if (Math.hypot(state.x - this.mode.start.x, state.y - this.mode.start.y) > 6)
        this.mode = { type: 'idle' };
      return;
    }

    if (this.mode.type === 'arrow-handle') {
      ctx.setCursor?.(getArrowHandleCursor(this.mode.handle, true));
      applyArrowHandleDrag(
        this.mode.handle,
        this.mode.elementId,
        world,
        ctx,
        this.mode.drag ?? undefined,
      );
      return;
    }

    if (this.mode.type === 'line-handle') {
      ctx.setCursor?.('grabbing');
      const el = ctx.store.getById(this.mode.elementId);
      if (
        el &&
        el.type === 'shape' &&
        el.shape === 'line' &&
        !el.locked &&
        !(ctx.isLayerLocked?.(el.layerId) ?? false)
      ) {
        ctx.store.update(el.id, lineFromEndpoints(this.mode.fixed, world));
        ctx.requestRender();
      }
      return;
    }

    if (this.mode.type === 'extension-handle') {
      ctx.setCursor?.(this.mode.cursor);
      const stored = ctx.store.getById(this.mode.elementId);
      if (stored?.type === 'extension' && !stored.locked) {
        const adapter = ctx.elementRegistry?.getAdapter(stored.extensionType);
        const updated = adapter?.updateHandle?.(stored, this.mode.handleId, world, {
          zoom: ctx.camera.zoom,
          shiftKey: state.shiftKey,
          selectedCount: this._selectedIds.length,
          snap: this.deriveSnapContext(ctx),
        });
        if (updated) ctx.store.update(stored.id, updated);
        ctx.requestRender();
      }
      return;
    }

    if (this.mode.type === 'rotating') {
      const { elementId, center, startPointerAngle, startRotation } = this.mode;
      const a = Math.atan2(world.y - center.y, world.x - center.x);
      let next = startRotation + (a - startPointerAngle);
      if (state.shiftKey) next = Math.round(next / ROTATE_SNAP) * ROTATE_SNAP;
      ctx.store.update(elementId, { rotation: normalizeAngle(next) });
      ctx.requestRender();
      return;
    }

    if (this.mode.type === 'resizing') {
      ctx.setCursor?.(HANDLE_CURSORS[this.mode.handle]);
      this.handleResize(world, ctx, state.shiftKey);
      return;
    }

    if (this.mode.type === 'dragging' && this._selectedIds.length > 0) {
      this.hasDragged = true;
      if (!this.drag) this.startDrag(state.pointerType, ctx);
      ctx.setCursor?.('move');
      const snapped = this.snap(world, ctx);
      const dx = snapped.x - this.lastWorld.x;
      const dy = snapped.y - this.lastWorld.y;
      this.lastWorld = snapped;

      let adjDx = dx;
      let adjDy = dy;
      const move = getHierarchyMove(this._selectedIds, ctx.store);
      this.activeGuides = [];
      if (ctx.smartGuides) {
        // Candidates (non-selected visible elements) and the viewport rect don't change
        // during a single-pointer drag, so compute them once per drag and reuse each frame.
        if (this.dragSnapTargets === null) {
          const selSet = new Set(move.elements.map((element) => element.id));
          this.dragVisibleRect = ctx.getVisibleRect?.() ?? null;
          const candidates = (
            this.dragVisibleRect ? ctx.store.queryRect(this.dragVisibleRect) : ctx.store.getAll()
          ).filter((el) => !selSet.has(el.id));
          const targets: Bounds[] = [];
          for (const el of candidates) {
            const b = getElementBounds(el, ctx.elementRegistry);
            if (b) targets.push(b);
          }
          this.dragSnapTargets = targets;
        }
        const selectedEls = [...move.elements];
        const base = getElementsBoundingBox(selectedEls, ctx.elementRegistry);
        if (base) {
          const moving: Bounds = { x: base.x + dx, y: base.y + dy, w: base.w, h: base.h };
          const res = computeSnapGuides(moving, this.dragSnapTargets, SNAP_PX / ctx.camera.zoom);
          adjDx = dx + res.dx;
          adjDy = dy + res.dy;
          this.activeGuides = res.guides;
        }
      }

      if (!ctx.smartGuides) {
        const cs = ctx.constraintService;
        const deltas = new Map(
          move.roots.map((root) => {
            if (!cs?.isActive || !hasSize(root) || root.type === 'extension')
              return [root.id, { x: dx, y: dy }] as const;
            const center = cs.constrainPoint(
              {
                x: root.position.x + root.size.w / 2 + dx,
                y: root.position.y + root.size.h / 2 + dy,
              },
              { elementSize: { w: root.size.w, h: root.size.h } },
            );
            return [
              root.id,
              {
                x: center.x - root.size.w / 2 - root.position.x,
                y: center.y - root.size.h / 2 - root.position.y,
              },
            ] as const;
          }),
        );
        moveHierarchyByRoot(move, deltas, ctx.store);
      } else {
        moveHierarchyByRoot(
          move,
          new Map(move.roots.map((root) => [root.id, { x: adjDx, y: adjDy }])),
          ctx.store,
        );
      }
      updateExternalBoundArrows(
        move.elements.map((element) => element.id),
        ctx.store,
      );
      this.emitDrag('onDragMove', ctx);

      ctx.requestRender();
      return;
    }

    if (this.mode.type === 'marquee') {
      ctx.setCursor?.('crosshair');
      if (this.mode.shape === 'lasso') this.extendLasso(this.mode.path, world, ctx.camera.zoom);
      ctx.requestOverlayRender();
      return;
    }

    this.updateHoverCursor(world, ctx, state.shiftKey);
  }

  onPointerUp(state: PointerState, ctx: ToolContext): void {
    if (this.mode.type === 'link') {
      const id = this.mode.elementId;
      this.mode = { type: 'idle' };
      ctx.openLink?.(id);
      return;
    }
    this.emitDrag('onDragEnd', ctx);
    this.drag = null;

    if (this.mode.type === 'marquee') {
      const { shape, path, before, additive } = this.mode;
      const rect = this.getMarqueeRect();
      const base = additive ? before : [];
      if (shape === 'lasso')
        this.extendLasso(
          path,
          ctx.camera.screenToWorld({ x: state.x, y: state.y }),
          ctx.camera.zoom,
        );
      // A zero-size gesture is a click on empty space: it clears, with or without Shift.
      let ids: string[] = [];
      if (shape === 'lasso' && path.length > 1) ids = [...base, ...findElementsInLasso(path, ctx)];
      if (shape === 'rect' && rect) ids = [...base, ...findElementsInRect(rect, ctx)];
      this.setSelectedIds([...new Set(expandToGroups(ids, ctx.store.getAll()))]);
      ctx.requestRender();
    }

    if (!this.hasDragged && this.pendingSingleSelectId !== null) {
      this.setSelectedIds(expandToGroups([this.pendingSingleSelectId], ctx.store.getAll()));
    }
    const resizedNoteId = this.mode.type === 'resizing' ? this.mode.elementId : null;
    this.endGesture(ctx);

    if (resizedNoteId !== null) {
      const el = ctx.store.getById(resizedNoteId);
      // Runs during tool pointer-up, inside the InputHandler resize transaction, so the
      // height fit coalesces into the same undo step as the resize.
      if (el?.type === 'note') ctx.fitNoteHeight?.(resizedNoteId);
    }
  }

  onPointerCancel(_state: PointerState, ctx: ToolContext): void {
    const mode = this.mode;
    if (mode.type === 'link') {
      this.mode = { type: 'idle' };
      return;
    }
    if (mode.type === 'arrow-handle' && mode.drag)
      restoreArrowHandleDrag(mode.elementId, mode.drag, ctx);
    if (mode.type === 'dragging') this.revertDrag(ctx);
    if (mode.type === 'marquee') this.setSelectedIds(mode.before);
    if (
      mode.type === 'resizing' ||
      mode.type === 'rotating' ||
      mode.type === 'line-handle' ||
      mode.type === 'extension-handle'
    )
      this.restoreOrigin(mode.origin, ctx);
    this.endGesture(ctx);
  }

  private endGesture(ctx: ToolContext): void {
    this.pendingSingleSelectId = null;
    this.hasDragged = false;
    this.mode = { type: 'idle' };
    this.activeGuides = [];
    this.dragSnapTargets = null;
    this.dragVisibleRect = null;
    ctx.requestRender();
    ctx.setCursor?.('default');
  }

  private captureOrigin(id: string, ctx: ToolContext): Origin[] {
    const el = ctx.store.getById(id);
    if (!el) return [];
    const text = isBoundTextContainer(el, ctx.store.elementRegistry)
      ? getBoundText(el, ctx.store)
      : undefined;
    const related = [el, ...(text ? [text] : []), ...findBoundArrows(id, ctx.store)];
    return related.map((live) => ({ live, saved: structuredClone(live) }));
  }

  private restoreOrigin(origin: readonly Origin[], ctx: ToolContext): void {
    for (const { live, saved } of origin) {
      const current = ctx.store.getById(saved.id);
      if (!current || current === live) continue;
      // `update` merges, so a key the gesture added must be cleared explicitly.
      const added = Object.keys(current).filter((key) => !(key in saved) && !RESTORE_KEEP.has(key));
      ctx.store.update(saved.id, {
        ...saved,
        ...Object.fromEntries(added.map((key) => [key, undefined])),
      });
    }
  }

  private revertDrag(ctx: ToolContext): void {
    const drag = this.drag;
    if (!drag) return;
    restoreHierarchyOrigins(drag.allOrigins, ctx.store);
    updateExternalBoundArrows(drag.allOrigins.positions.keys(), ctx.store);
    this.emitDrag('onDragCancel', ctx);
    this.drag = null;
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): boolean {
    if (e.key === 'Escape' && this.mode.type === 'arrow-handle' && this.mode.drag) {
      restoreArrowHandleDrag(this.mode.elementId, this.mode.drag, ctx);
      this.mode = { type: 'cancelled' };
      return true;
    }
    const drag = this.drag;
    if (!drag) return false;
    const info = this.dragInfo(drag);
    for (const observer of this.dragObservers) {
      if (observer.onDragKeyDown?.(e, info, ctx)) return true;
    }
    if (e.key !== 'Escape') return false;

    this.revertDrag(ctx);
    this.mode = { type: 'cancelled' };
    this.activeGuides = [];
    ctx.requestRender();
    return true;
  }

  onHover(state: PointerState, ctx: ToolContext): void {
    const world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    const hoverId = this.updateHoverCursor(world, ctx, state.shiftKey);
    this.setHovered(hoverId, ctx);
  }

  renderOverlay(canvasCtx: CanvasRenderingContext2D): void {
    const theme = this.ctx?.theme ?? DEFAULT_THEME;
    if (this.mode.type === 'marquee') {
      const color = this.ctx?.selectionColor ?? theme.tokens.selection;
      const rect = this.getMarqueeRect();
      if (this.mode.shape === 'lasso') renderLasso(canvasCtx, this.mode.path, color);
      else if (rect) renderMarquee(canvasCtx, rect, color);
    }
    if (this.ctx)
      renderSelectionBoxes(canvasCtx, {
        selectedIds: this._selectedIds,
        store: this.ctx.store,
        zoom: this.ctx.camera.zoom,
        isLayerLocked: this.ctx.isLayerLocked,
        elementRegistry: this.ctx.elementRegistry,
        color: this.ctx.selectionColor ?? theme.tokens.selection,
        theme,
      });

    if (this.ctx) {
      const hovered =
        this.hoveredId !== null &&
        this.mode.type === 'idle' &&
        !this._selectedIds.includes(this.hoveredId)
          ? this.hoveredId
          : null;
      const zoom = this.ctx.camera.zoom;
      for (const id of badgeCandidates(this._selectedIds, hovered)) {
        const el = this.ctx.store.getById(id);
        if (el?.link === undefined) continue;
        const layout = getOverlayLayout(el, zoom, this.ctx.elementRegistry);
        if (layout)
          drawLinkBadge(
            canvasCtx,
            linkBadgeCenter(layout, zoom),
            zoom,
            this.ctx.selectionColor ?? theme.tokens.selection,
            theme,
          );
      }
    }

    if (this.mode.type === 'arrow-handle' && this.ctx) {
      const target = getArrowHandleDragTarget(
        this.mode.handle,
        this.mode.elementId,
        this.currentWorld,
        this.ctx,
      );
      if (target) {
        canvasCtx.save();
        canvasCtx.strokeStyle = this.ctx.selectionColor ?? theme.tokens.selection;
        canvasCtx.lineWidth = 2 / this.ctx.camera.zoom;
        canvasCtx.setLineDash([]);
        canvasCtx.strokeRect(target.x, target.y, target.w, target.h);
        canvasCtx.restore();
      }
    }

    if (this.hoveredId && this.ctx && this.mode.type === 'idle') {
      if (!this._selectedIds.includes(this.hoveredId)) {
        const el = this.ctx.store.getById(this.hoveredId);
        if (el?.type === 'arrow') {
          canvasCtx.save();
          canvasCtx.globalAlpha = 0.35;
          canvasCtx.setLineDash([]);
          renderArrowHoverHandle(
            canvasCtx,
            el,
            this.ctx.camera.zoom,
            this.ctx.store,
            this.ctx.selectionColor ?? theme.tokens.selection,
          );
          canvasCtx.restore();
        } else if (el) {
          const b = getElementBounds(el, this.ctx.elementRegistry);
          if (b) {
            canvasCtx.save();
            canvasCtx.strokeStyle = this.ctx.selectionColor ?? theme.tokens.selection;
            canvasCtx.globalAlpha = 0.35;
            canvasCtx.lineWidth = 1.5 / this.ctx.camera.zoom;
            canvasCtx.setLineDash([]);
            canvasCtx.strokeRect(b.x, b.y, b.w, b.h);
            canvasCtx.restore();
          }
        }
      }
    }

    if (this.mode.type === 'dragging' && this.ctx && this.activeGuides.length)
      renderGuideLines(canvasCtx, {
        guides: this.activeGuides,
        rect: this.dragVisibleRect,
        currentWorld: this.currentWorld,
        zoom: this.ctx.camera.zoom,
        theme,
      });
  }

  private startDrag(pointerType: PointerState['pointerType'], ctx: ToolContext): void {
    const origins = new Map<string, Point>();
    for (const id of this._selectedIds) {
      const el = ctx.store.getById(id);
      if (!el || el.locked) continue;
      if (el.type === 'arrow' && (el.fromBinding || el.toBinding)) continue;
      origins.set(id, el.position);
    }
    const move = getHierarchyMove([...origins.keys()], ctx.store);
    this.drag = {
      ids: [...origins.keys()],
      origins,
      allOrigins: captureHierarchyOrigins(move.elements),
      pointerType,
    };
    this.emitDrag('onDragStart', ctx);
  }

  private dragInfo(drag: LiveDrag): SelectDragInfo {
    return {
      ids: drag.ids,
      origins: drag.origins,
      pointer: this.currentWorld,
      pointerType: drag.pointerType,
    };
  }

  private emitDrag(event: DragHook, ctx: ToolContext): void {
    if (!this.drag) return;
    const info = this.dragInfo(this.drag);
    for (const observer of this.dragObservers) observer[event]?.(info, ctx);
  }

  private updateArrowsBoundTo(ids: Iterable<string>, ctx: ToolContext): void {
    updateArrowsBoundToElements(ids, ctx.store);
  }

  nudgeSelection(dx: number, dy: number, ctx: ToolContext): boolean {
    return SelectTool.moveElements(this._selectedIds, dx, dy, ctx);
  }

  /** Moves unlocked elements with their descendants and bound arrows; false when nothing may move. */
  public static moveElements(
    ids: readonly string[],
    dx: number,
    dy: number,
    ctx: ToolContext,
  ): boolean {
    const movableIds = ids.filter((id) => {
      const element = ctx.store.getById(id);
      return element !== undefined && !(ctx.isLayerLocked?.(element.layerId) ?? false);
    });
    const move = getHierarchyMove(movableIds, ctx.store);
    if (move.elements.length > 0) {
      moveHierarchyByRoot(
        move,
        new Map(move.roots.map((root) => [root.id, { x: dx, y: dy }])),
        ctx.store,
      );
      updateExternalBoundArrows(
        move.elements.map((element) => element.id),
        ctx.store,
      );
      ctx.requestRender();
    }
    return move.elements.length > 0;
  }

  private updateHoverCursor(world: Point, ctx: ToolContext, shiftKey: boolean): string | null {
    const arrowHit = hitTestArrowHandles(world, this._selectedIds, ctx);
    if (arrowHit) {
      ctx.setCursor?.(getArrowHandleCursor(arrowHit.handle, false));
      return null;
    }

    if (hitTestLineHandles(world, ctx, this._selectedIds)) {
      ctx.setCursor?.('grab');
      return null;
    }

    const extensionHandle = hitTestExtensionHandle(world, ctx, this._selectedIds, shiftKey);
    if (extensionHandle) {
      ctx.setCursor?.(extensionHandle.cursor);
      return null;
    }

    if (hitTestRotateHandle(world, ctx, this._selectedIds)) {
      ctx.setCursor?.('grab');
      return null;
    }

    const resizeHit = hitTestResizeHandle(world, ctx, this._selectedIds);
    if (resizeHit) {
      ctx.setCursor?.(HANDLE_CURSORS[resizeHit.handle]);
      return null;
    }

    const hovered = this.hoveredId;
    const linkId = hitTestLinkBadge(world, ctx, badgeCandidates(this._selectedIds, hovered));
    if (linkId !== null) {
      ctx.setCursor?.('pointer');
      return linkId;
    }

    const hit = hitTest(world, ctx);
    const hoveredEl = hit === null && hovered !== null ? ctx.store.getById(hovered) : undefined;
    const zoom = ctx.camera.zoom;
    const layout =
      hoveredEl?.link === undefined ? null : getOverlayLayout(hoveredEl, zoom, ctx.elementRegistry);
    const ne = layout?.corners.find(([h]) => h === 'ne')?.[1];
    if (hovered !== null && layout && ne) {
      // The badge sits outside the element; keep the hover between the `ne` corner and it.
      const c = linkBadgeCenter(layout, zoom);
      const r = LINK_BADGE_HIT_RADIUS / zoom;
      if (
        world.x >= Math.min(ne.x, c.x - r) &&
        world.x <= Math.max(ne.x, c.x + r) &&
        world.y >= Math.min(ne.y, c.y - r) &&
        world.y <= Math.max(ne.y, c.y + r)
      ) {
        ctx.setCursor?.('default');
        return hovered;
      }
    }
    ctx.setCursor?.(hit ? 'move' : 'default');
    return hit ? hit.id : null;
  }

  private setHovered(id: string | null, ctx: ToolContext): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    ctx.requestOverlayRender();
  }

  private handleResize(world: Point, ctx: ToolContext, shiftKey = false): void {
    if (this.mode.type !== 'resizing') return;

    const el = ctx.store.getById(this.mode.elementId);
    if (!el || !hasSize(el) || el.locked) return;

    const lockAspect = shiftKey !== (el.type === 'image');

    const angle = el.rotation ?? 0;
    let minHeight: ((width: number) => number) | undefined;
    if (isBoundTextContainer(el, ctx.store.elementRegistry)) {
      const text = getBoundText(el, ctx.store);
      if (text)
        minHeight = (width) => getBoundTextMinHeight(el, text, ctx.store.elementRegistry, width);
    }
    const patch =
      angle !== 0
        ? computeRotatedResize(
            el,
            this.mode.handle,
            angle,
            world,
            this.lastWorld,
            this.resizeAspectRatio,
            lockAspect,
            minHeight,
          )
        : computeResize(
            el,
            this.mode.handle,
            world,
            this.lastWorld,
            this.resizeAspectRatio,
            lockAspect,
            minHeight,
          );

    this.lastWorld = world;
    ctx.store.update(this.mode.elementId, patch);
    this.updateArrowsBoundTo([this.mode.elementId], ctx);
    ctx.requestRender();
  }

  private getOverlayLayout(el: CanvasElement, zoom: number): OverlayLayout | null {
    return getOverlayLayout(el, zoom);
  }

  private extendLasso(path: Point[], world: Point, zoom: number): void {
    const last = path[path.length - 1];
    if (last && Math.hypot(world.x - last.x, world.y - last.y) < LASSO_STEP_PX / zoom) return;
    path.push(world);
    // Halving keeps a very long drag bounded at little cost to the shape.
    if (path.length > LASSO_MAX_POINTS) {
      const kept = path.filter((_, i) => i % 2 === 0 || i === path.length - 1);
      path.splice(0, path.length, ...kept);
    }
  }

  private getMarqueeRect(): Bounds | null {
    if (this.mode.type !== 'marquee') return null;

    const { start } = this.mode;
    const end = this.currentWorld;
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const w = Math.abs(end.x - start.x);
    const h = Math.abs(end.y - start.y);

    if (w === 0 && h === 0) return null;
    return { x, y, w, h };
  }
}
