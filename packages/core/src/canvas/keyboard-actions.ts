import type { ToolManager } from '../tools/tool-manager';
import type { ToolContext } from '../tools/types';
import type { SelectTool } from '../tools/select-tool';
import type { HistoryRecorder } from '../history/history-recorder';
import type { HistoryStack } from '../history/history-stack';
import type { CanvasElement } from '../elements/types';
import type { Point } from '../core/types';
import { normalizeConstraintStep } from '../core/constraint-service';
import { createId } from '../elements/create-id';
import { getElementsBoundingBox } from '../elements/bounds';
import { ElementStore, replayWithoutDerivation } from '../elements/element-store';
import { getHierarchyClosure } from '../elements/hierarchy-ops';
import { getBoundText } from '../elements/bound-text';
import { elementLink, parseElementLink } from '../elements/link';
import type { RotateDirection } from './selection-rotate';

export interface KeyboardActionsDeps {
  getToolManager: () => ToolManager | null;
  getToolContext: () => ToolContext | null;
  getHistoryRecorder: () => HistoryRecorder | null;
  getHistoryStack: () => HistoryStack | null;
  isToolActive: () => boolean;
  fitToContent?: () => void;
  group?: () => void;
  ungroup?: () => void;
  toggleLock?: () => void;
  rotate?: (direction: RotateDirection) => void;
  getLastPointerWorld?: () => Point | null;
}

export class KeyboardActions {
  private clipboard: CanvasElement[] = [];
  private pasteCount = 0;
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null;
  private nudgeTxId: number | null = null;

  constructor(private readonly deps: KeyboardActionsDeps) {}

  dispose(): void {
    this.flushPendingNudge();
  }

  private selectTool(): { tool: SelectTool; ctx: ToolContext } | null {
    const tm = this.deps.getToolManager();
    const ctx = this.deps.getToolContext();
    if (!tm || !ctx) return null;
    const tool = tm.activeTool;
    if (tool?.name !== 'select') return null;
    return { tool: tool as SelectTool, ctx };
  }

  private selectableElements(ctx: ToolContext): CanvasElement[] {
    return ctx.store
      .getAll()
      .filter(
        (el) =>
          !el.locked &&
          (ctx.isLayerVisible?.(el.layerId) ?? true) &&
          !(ctx.isLayerLocked?.(el.layerId) ?? false) &&
          !(
            el.type === 'text' &&
            el.parentId === el.containerId &&
            el.parentId &&
            getBoundText(ctx.store.getById(el.parentId) ?? el, ctx.store)?.id === el.id
          ),
      );
  }

  nudge(dx: number, dy: number, byCell: boolean): boolean {
    if (this.deps.isToolActive()) return false;
    const sel = this.selectTool();
    if (!sel) return false;
    if (sel.tool.selectedIds.length === 0) return false;

    const cs = sel.ctx.constraintService;
    const nudgeStep = cs?.isActive
      ? normalizeConstraintStep(cs.getConstraintInfo()?.nudgeStep)
      : undefined;
    const step = byCell ? (nudgeStep ?? 10) : 1;
    if (this.nudgeTimer === null) {
      const recorder = this.deps.getHistoryRecorder();
      recorder?.begin();
      this.nudgeTxId = recorder?.currentTransactionId ?? null;
    } else {
      clearTimeout(this.nudgeTimer);
      const recorder = this.deps.getHistoryRecorder();
      if (recorder?.currentTransactionId !== this.nudgeTxId) {
        recorder?.begin();
        this.nudgeTxId = recorder?.currentTransactionId ?? null;
      }
    }
    const moved = sel.tool.nudgeSelection(dx * step, dy * step, sel.ctx);
    this.nudgeTimer = setTimeout(() => this.flushPendingNudge(), 400);
    return moved;
  }

  flushPendingNudge(): void {
    if (this.nudgeTimer === null) return;
    clearTimeout(this.nudgeTimer);
    this.nudgeTimer = null;
    const recorder = this.deps.getHistoryRecorder();
    if (recorder?.currentTransactionId === this.nudgeTxId) {
      recorder?.commit();
    }
    this.nudgeTxId = null;
  }

  deleteSelected(): boolean {
    if (this.deps.isToolActive()) return false;
    this.flushPendingNudge();
    const sel = this.selectTool();
    if (!sel) return false;
    const elements = getHierarchyClosure(sel.tool.selectedIds, sel.ctx.store).elements;
    if (elements.length === 0) return false;
    this.inHistory(() => {
      for (const element of [...elements].reverse()) sel.ctx.store.remove(element.id);
    });
    sel.ctx.requestRender();
    return true;
  }

  private inHistory(fn: () => void): void {
    const recorder = this.deps.getHistoryRecorder();
    if (recorder) recorder.run(fn);
    else fn();
  }

  undo(): boolean {
    if (this.deps.isToolActive()) return false;
    this.flushPendingNudge();
    const ctx = this.deps.getToolContext();
    const stack = this.deps.getHistoryStack();
    if (!stack || !ctx) return false;
    const recorder = this.deps.getHistoryRecorder();
    recorder?.pause();
    const replayed = stack.undo(ctx.store);
    recorder?.resume();
    ctx.requestRender();
    return replayed;
  }

  redo(): boolean {
    if (this.deps.isToolActive()) return false;
    this.flushPendingNudge();
    const ctx = this.deps.getToolContext();
    const stack = this.deps.getHistoryStack();
    if (!stack || !ctx) return false;
    const recorder = this.deps.getHistoryRecorder();
    recorder?.pause();
    const replayed = stack.redo(ctx.store);
    recorder?.resume();
    ctx.requestRender();
    return replayed;
  }

  /** The selection's hierarchy closure; `[]` during a gesture or without a selection. */
  copyableElements(): CanvasElement[] {
    if (this.deps.isToolActive()) return [];
    const sel = this.selectTool();
    if (!sel) return [];
    return [...getHierarchyClosure(sel.tool.selectedIds, sel.ctx.store).elements];
  }

  copy(): void {
    const elements = this.copyableElements();
    if (elements.length === 0) return;
    this.clipboard = elements.map((element) => structuredClone(element));
    this.pasteCount = 0;
  }

  cut(): void {
    if (this.deps.isToolActive()) return;
    this.copy();
    this.deleteSelected();
  }

  hasClipboard(): boolean {
    return this.clipboard.length > 0;
  }

  paste(): boolean {
    if (this.deps.isToolActive()) return false;
    this.flushPendingNudge();
    if (this.clipboard.length === 0) return false;
    const sel = this.selectTool();
    if (!sel) return false;

    const cursor = this.deps.getLastPointerWorld?.() ?? null;
    if (cursor) {
      const bbox = getElementsBoundingBox(
        this.clipboard,
        this.deps.getToolContext()?.elementRegistry,
      );
      if (bbox) {
        const centerX = bbox.x + bbox.w / 2;
        const centerY = bbox.y + bbox.h / 2;
        this.insertClones(this.clipboard, { x: cursor.x - centerX, y: cursor.y - centerY }, sel);
        return true;
      }
    }

    this.pasteCount++;
    this.insertClones(this.clipboard, { x: this.pasteCount * 20, y: this.pasteCount * 20 }, sel);
    return true;
  }

  duplicate(): boolean {
    if (this.deps.isToolActive()) return false;
    this.flushPendingNudge();
    const sel = this.selectTool();
    if (!sel) return false;
    const source = getHierarchyClosure(sel.tool.selectedIds, sel.ctx.store).elements;
    if (source.length === 0) return false;
    this.insertClones(source, { x: 20, y: 20 }, sel);
    return true;
  }

  /** Inserts clones of `source` centred on `anchor`; returns the selected root ids. */
  insertElements(source: readonly CanvasElement[], anchor: Point | null): string[] {
    if (this.deps.isToolActive() || source.length === 0) return [];
    this.flushPendingNudge();
    if (this.deps.getToolManager()?.activeTool?.name !== 'select') {
      this.deps.getToolContext()?.switchTool?.('select');
    }
    const sel = this.selectTool();
    if (!sel) return [];
    const bbox = getElementsBoundingBox([...source], sel.ctx.elementRegistry);
    const offset =
      anchor && bbox
        ? { x: anchor.x - (bbox.x + bbox.w / 2), y: anchor.y - (bbox.y + bbox.h / 2) }
        : { x: 0, y: 0 };
    try {
      return this.insertClones(source, offset, sel);
    } catch {
      return [];
    }
  }

  deselect(): void {
    if (this.deps.isToolActive()) return;
    const sel = this.selectTool();
    if (!sel) return;
    if (sel.tool.selectedIds.length === 0) return;
    sel.tool.setSelection([]);
    sel.ctx.requestRender();
  }

  selectAll(): void {
    if (this.deps.isToolActive()) return;
    const tm = this.deps.getToolManager();
    const ctx = this.deps.getToolContext();
    if (!tm || !ctx) return;
    if (tm.activeTool?.name !== 'select') {
      ctx.switchTool?.('select');
    }
    const sel = this.selectTool();
    if (!sel) return;
    const ids = this.selectableElements(sel.ctx)
      .filter(
        (el) =>
          el.type !== 'extension' ||
          sel.ctx.elementRegistry?.getAdapter(el.extensionType)?.fullCanvas !== true,
      )
      .map((el) => el.id);
    sel.tool.setSelection(ids);
    sel.ctx.requestRender();
  }

  cycleSelection(direction: 1 | -1): void {
    if (this.deps.isToolActive()) return;
    const tm = this.deps.getToolManager();
    const ctx = this.deps.getToolContext();
    if (!tm || !ctx) return;
    if (tm.activeTool?.name !== 'select') ctx.switchTool?.('select');
    const sel = this.selectTool();
    if (!sel) return;
    const eligible = this.selectableElements(sel.ctx);
    if (eligible.length === 0) return;
    const idxs = sel.tool.selectedIds
      .map((id) => eligible.findIndex((e) => e.id === id))
      .filter((i) => i >= 0);
    const anchor =
      idxs.length === 0
        ? direction > 0
          ? -1
          : 0
        : direction > 0
          ? Math.max(...idxs)
          : Math.min(...idxs);
    const next = (anchor + direction + eligible.length) % eligible.length;
    const target = eligible[next];
    if (!target) return;
    sel.tool.setSelection([target.id]);
    sel.ctx.requestRender();
  }

  zoomToFit(): void {
    if (this.deps.isToolActive()) return;
    this.deps.fitToContent?.();
  }

  // The deps decide on the same selection; it is read first to report whether they acted.
  group(): boolean {
    if (this.deps.isToolActive()) return false;
    if (!this.deps.group) return false;
    const count = this.selectTool()?.tool.selectedIds.length ?? 0;
    this.deps.group();
    return count >= 2;
  }

  ungroup(): boolean {
    if (this.deps.isToolActive()) return false;
    if (!this.deps.ungroup) return false;
    const sel = this.selectTool();
    const grouped =
      sel?.tool.selectedIds.some((id) => sel.ctx.store.getById(id)?.groupId !== undefined) ?? false;
    this.deps.ungroup();
    return grouped;
  }

  toggleLock(): boolean {
    if (this.deps.isToolActive()) return false;
    if (!this.deps.toggleLock) return false;
    const count = this.selectTool()?.tool.selectedIds.length ?? 0;
    this.deps.toggleLock();
    return count > 0;
  }

  rotate(direction: RotateDirection): void {
    if (this.deps.isToolActive()) return;
    this.flushPendingNudge();
    const sel = this.selectTool();
    if (!sel) return;
    if (sel.tool.selectedIds.length === 0) return;
    this.deps.rotate?.(direction);
  }

  zOrder(operation: 'forward' | 'backward' | 'front' | 'back'): void {
    if (this.deps.isToolActive()) return;
    this.flushPendingNudge();
    const sel = this.selectTool();
    if (!sel) return;
    const ids = sel.tool.selectedIds;
    if (ids.length === 0) return;
    const roots = getHierarchyClosure(ids, sel.ctx.store).roots;
    this.inHistory(() => {
      for (const { id } of roots) {
        switch (operation) {
          case 'forward':
            sel.ctx.store.bringForward(id);
            break;
          case 'backward':
            sel.ctx.store.sendBackward(id);
            break;
          case 'front':
            sel.ctx.store.bringToFront(id);
            break;
          case 'back':
            sel.ctx.store.sendToBack(id);
            break;
        }
      }
    });
    sel.ctx.requestRender();
  }

  private insertClones(
    source: readonly CanvasElement[],
    offset: Point,
    sel: { tool: SelectTool; ctx: ToolContext },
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
      clone.position = { x: clone.position.x + offset.x, y: clone.position.y + offset.y };

      if (clone.type === 'arrow') {
        const arrow = clone;
        arrow.from = { x: arrow.from.x + offset.x, y: arrow.from.y + offset.y };
        arrow.to = { x: arrow.to.x + offset.x, y: arrow.to.y + offset.y };
        if (arrow.fixedSegments) {
          arrow.fixedSegments = arrow.fixedSegments.map((segment) => ({
            axis: segment.axis,
            value: segment.value + (segment.axis === 'x' ? offset.x : offset.y),
          }));
        }
        delete arrow.cachedControlPoint;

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

      if (sel.ctx.activeLayerId) {
        clone.layerId = sel.ctx.activeLayerId;
      }

      let added: CanvasElement = clone;
      if (clone.type === 'extension') {
        const adapter = sel.ctx.elementRegistry?.getAdapter(clone.extensionType);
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
      if (sel.ctx.store.getById(clone.id) || cloneIds.has(clone.id)) {
        throw new Error(`Clone id collision "${clone.id}"`);
      }
      cloneIds.add(clone.id);
    }
    const preflight = new ElementStore(sel.ctx.store.elementRegistry);
    for (const element of sel.ctx.store.getAll()) preflight.add(element);
    for (const clone of clones) preflight.add(clone);

    this.inHistory(() => {
      replayWithoutDerivation(sel.ctx.store, () => {
        for (const clone of clones) sel.ctx.store.add(clone);
      });
    });
    const selectedRoots = clones
      .filter((clone) => clone.parentId === undefined || !cloneIds.has(clone.parentId))
      .map((clone) => clone.id);
    sel.tool.setSelection(selectedRoots);
    sel.ctx.requestRender();
    return selectedRoots;
  }
}
