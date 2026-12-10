import type { KeyboardActions } from '../canvas/keyboard-actions';
import type { ActionContext, ActionDefinition, ActionMenuPlacement } from './types';
import { toolLabel } from '../tools/tool-style';
import type { BoardStrings } from '../canvas/board-strings';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';
import { canDissolveFrame, canFrameSelection, removableFrameId } from '../elements/frame-commands';

/**
 * Dependencies required by the built-in action table.  The viewport wires
 * these when constructing the registry (Task 4).
 */
export interface BuiltinActionDeps {
  keyboardActions: KeyboardActions;
  zoomByFactor: (factor: number) => void;
  zoomToLevel: (level: number) => void;
  canPaste: () => boolean;
  clipboard: { copy(): void; cut(): void };
  /** Returns false when nothing happened, so a keyboard Tab keeps its default. */
  cycleSelection(direction: 1 | -1, requireFocus: boolean): boolean;
  labels: () => BoardStrings['actions'];
}

/** Context-menu groups emitted by the built-in table, in display order. */
export const BUILTIN_MENU_GROUPS = ['clipboard', 'arrange', 'transform', 'lock', 'link'] as const;

/** Default shortcut bindings for the ten built-in tool names. */
export const DEFAULT_TOOL_SHORTCUTS: Readonly<Record<string, readonly string[]>> = {
  select: ['v'],
  hand: ['h'],
  pencil: ['p'],
  eraser: ['e'],
  arrow: ['a'],
  note: ['n'],
  text: ['t'],
  shape: ['s'],
  frame: ['f'],
  laser: ['l'],
};

// ---------------------------------------------------------------------------
// Internal constants mirroring keyboard-handler.ts at base commit 19d9f9f
// ---------------------------------------------------------------------------

/** Zoom step used by the base keyboard handler. */
const ZOOM_STEP = 1.2;

/** Nudge action ids. */
export type NudgeActionId =
  'arrange.nudge-left' | 'arrange.nudge-right' | 'arrange.nudge-up' | 'arrange.nudge-down';

/** Nudge deltas per canonical id, mirroring the base handler's NUDGE_DELTAS. */
export const NUDGE_DELTAS: Readonly<Record<NudgeActionId, readonly [number, number]>> = {
  'arrange.nudge-left': [-1, 0],
  'arrange.nudge-right': [1, 0],
  'arrange.nudge-up': [0, -1],
  'arrange.nudge-down': [0, 1],
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hasSelection(ctx: ActionContext): boolean {
  return ctx.selectedIds.length > 0;
}

function menu(group: string, order: number): ActionMenuPlacement {
  return { group, order };
}

// ---------------------------------------------------------------------------
// Built-in action table
// ---------------------------------------------------------------------------

/**
 * Produce the 31 non-tool action definitions that replace the
 * `KeyboardHandler.runAction` switch.  Order follows `DEFAULT_BINDINGS` in
 * `shortcut-map.ts`, with `edit.paste` inserted directly after `edit.copy`.
 */
export function createBuiltinActions(deps: BuiltinActionDeps): ActionDefinition[] {
  const ka = deps.keyboardActions;
  const defaults = DEFAULT_BOARD_STRINGS.actions;

  return [
    // --- edit.delete (was 'delete') ---
    {
      id: 'edit.delete',
      label: defaults['edit.delete'],
      keywords: ['remove', 'trash'],
      icon: 'delete',
      shortcut: ['delete', 'backspace'],
      menu: menu('clipboard', 50),
      enabled: hasSelection,
      // true is "done" for announcements; undefined, unlike false, keeps the key prevented.
      perform: () => ka.deleteSelected() || undefined,
    },
    // --- select.none (was 'deselect') ---
    {
      id: 'select.none',
      label: defaults['select.none'],
      keywords: ['deselect', 'clear selection'],
      icon: 'none',
      shortcut: ['escape'],
      preventDefault: false,
      enabled: hasSelection,
      perform: () => ka.deselect(),
    },
    // --- edit.undo ---
    {
      id: 'edit.undo',
      label: defaults['edit.undo'],
      keywords: ['revert', 'back'],
      icon: 'undo',
      shortcut: ['mod+z'],
      perform: () => ka.undo() || undefined,
    },
    // --- edit.redo ---
    {
      id: 'edit.redo',
      label: defaults['edit.redo'],
      keywords: ['repeat', 'forward'],
      icon: 'redo',
      shortcut: ['mod+y', 'mod+shift+z'],
      perform: () => ka.redo() || undefined,
    },
    // --- select.all ---
    {
      id: 'select.all',
      label: defaults['select.all'],
      keywords: ['all', 'everything'],
      icon: 'all',
      shortcut: ['mod+a'],
      perform: () => ka.selectAll(),
    },
    // --- select.cycle ---
    {
      id: 'select.cycle',
      label: defaults['select.cycle'],
      keywords: ['next', 'cycle'],
      icon: 'cycle',
      shortcut: ['tab'],
      perform: (_ctx, inv) => deps.cycleSelection(1, inv.source === 'keyboard'),
    },
    // --- select.cycle-reverse ---
    {
      id: 'select.cycle-reverse',
      label: defaults['select.cycle-reverse'],
      keywords: ['previous', 'cycle back'],
      icon: 'cycle-reverse',
      shortcut: ['shift+tab'],
      perform: (_ctx, inv) => deps.cycleSelection(-1, inv.source === 'keyboard'),
    },
    // --- edit.copy ---
    {
      id: 'edit.copy',
      label: defaults['edit.copy'],
      keywords: ['clipboard', 'copy'],
      icon: 'copy',
      shortcut: ['mod+c'],
      menu: menu('clipboard', 20),
      enabled: hasSelection,
      perform: () => deps.clipboard.copy(),
    },
    // --- edit.paste (inserted after copy; no default shortcut) ---
    {
      id: 'edit.paste',
      label: defaults['edit.paste'],
      keywords: ['clipboard', 'insert'],
      icon: 'paste',
      menu: menu('clipboard', 30),
      enabled: () => deps.canPaste(),
      perform: () => ka.paste() || undefined,
    },
    // --- edit.duplicate ---
    {
      id: 'edit.duplicate',
      label: defaults['edit.duplicate'],
      keywords: ['clone', 'copy in place'],
      icon: 'duplicate',
      shortcut: ['mod+d'],
      menu: menu('clipboard', 40),
      enabled: hasSelection,
      perform: () => ka.duplicate() || undefined,
    },
    // --- arrange.bring-forward (was 'z-forward') ---
    {
      id: 'arrange.bring-forward',
      label: defaults['arrange.bring-forward'],
      keywords: ['forward', 'layer up'],
      icon: 'bring-forward',
      shortcut: [']'],
      menu: menu('arrange', 20),
      enabled: hasSelection,
      perform: () => ka.zOrder('forward'),
    },
    // --- arrange.send-backward (was 'z-backward') ---
    {
      id: 'arrange.send-backward',
      label: defaults['arrange.send-backward'],
      keywords: ['backward', 'layer down'],
      icon: 'send-backward',
      shortcut: ['['],
      menu: menu('arrange', 30),
      enabled: hasSelection,
      perform: () => ka.zOrder('backward'),
    },
    // --- arrange.bring-to-front (was 'z-front') ---
    {
      id: 'arrange.bring-to-front',
      label: defaults['arrange.bring-to-front'],
      keywords: ['front', 'top'],
      icon: 'bring-to-front',
      shortcut: ['mod+]'],
      menu: menu('arrange', 10),
      enabled: hasSelection,
      perform: () => ka.zOrder('front'),
    },
    // --- arrange.send-to-back (was 'z-back') ---
    {
      id: 'arrange.send-to-back',
      label: defaults['arrange.send-to-back'],
      keywords: ['back', 'bottom'],
      icon: 'send-to-back',
      shortcut: ['mod+['],
      menu: menu('arrange', 40),
      enabled: hasSelection,
      perform: () => ka.zOrder('back'),
    },
    {
      id: 'selection.frame',
      label: defaults['selection.frame'],
      keywords: ['frame', 'container'],
      icon: 'frame',
      menu: menu('arrange', 50),
      enabled: (ctx) =>
        canFrameSelection(
          ctx.selectedIds,
          ctx.store,
          ctx.viewport.elementRegistry,
          ctx.viewport.layerManager,
        ),
      perform: (ctx) => {
        if (
          !canFrameSelection(
            ctx.selectedIds,
            ctx.store,
            ctx.viewport.elementRegistry,
            ctx.viewport.layerManager,
          )
        ) {
          return false;
        }
        ctx.viewport.frameSelection(ctx.selectedIds);
      },
    },
    {
      id: 'selection.remove-from-frame',
      label: defaults['selection.remove-from-frame'],
      keywords: ['frame', 'remove', 'container'],
      icon: 'frame-remove',
      menu: menu('arrange', 60),
      enabled: (ctx) =>
        removableFrameId(
          ctx.selectedIds,
          ctx.store,
          ctx.viewport.elementRegistry,
          ctx.viewport.layerManager,
        ) !== undefined,
      perform: (ctx) => {
        const frameId = removableFrameId(
          ctx.selectedIds,
          ctx.store,
          ctx.viewport.elementRegistry,
          ctx.viewport.layerManager,
        );
        if (!frameId) return false;
        ctx.viewport.removeFromFrame(frameId, ctx.selectedIds);
      },
    },
    {
      id: 'selection.dissolve-frame',
      label: defaults['selection.dissolve-frame'],
      keywords: ['frame', 'dissolve', 'container'],
      icon: 'frame-dissolve',
      menu: menu('arrange', 70),
      enabled: (ctx) =>
        canDissolveFrame(
          ctx.selectedIds,
          ctx.store,
          ctx.viewport.elementRegistry,
          ctx.viewport.layerManager,
        ),
      perform: (ctx) => {
        if (
          !canDissolveFrame(
            ctx.selectedIds,
            ctx.store,
            ctx.viewport.elementRegistry,
            ctx.viewport.layerManager,
          )
        ) {
          return false;
        }
        ctx.viewport.dissolveFrame(ctx.selectedIds[0] ?? '');
      },
    },
    // --- view.zoom-to-fit (was 'zoom-fit') ---
    {
      id: 'view.zoom-to-fit',
      label: defaults['view.zoom-to-fit'],
      keywords: ['fit', 'frame all'],
      icon: 'zoom-to-fit',
      shortcut: ['shift+1'],
      perform: () => ka.zoomToFit(),
    },
    // --- view.zoom-in ---
    {
      id: 'view.zoom-in',
      label: defaults['view.zoom-in'],
      keywords: ['magnify', 'enlarge'],
      icon: 'zoom-in',
      shortcut: ['mod+='],
      perform: () => deps.zoomByFactor(ZOOM_STEP),
    },
    // --- view.zoom-out ---
    {
      id: 'view.zoom-out',
      label: defaults['view.zoom-out'],
      keywords: ['shrink', 'reduce'],
      icon: 'zoom-out',
      shortcut: ['mod+-'],
      perform: () => deps.zoomByFactor(1 / ZOOM_STEP),
    },
    // --- view.zoom-reset ---
    {
      id: 'view.zoom-reset',
      label: defaults['view.zoom-reset'],
      keywords: ['100%', 'actual size'],
      icon: 'zoom-reset',
      shortcut: ['mod+0'],
      perform: () => deps.zoomToLevel(1),
    },
    // --- arrange.group ---
    {
      id: 'arrange.group',
      label: defaults['arrange.group'],
      keywords: ['combine', 'merge'],
      icon: 'group',
      shortcut: ['mod+g'],
      enabled: hasSelection,
      perform: () => ka.group() || undefined,
    },
    // --- arrange.ungroup ---
    {
      id: 'arrange.ungroup',
      label: defaults['arrange.ungroup'],
      keywords: ['split', 'separate'],
      icon: 'ungroup',
      shortcut: ['mod+shift+g'],
      enabled: hasSelection,
      perform: () => ka.ungroup() || undefined,
    },
    // --- edit.cut ---
    {
      id: 'edit.cut',
      label: defaults['edit.cut'],
      keywords: ['move', 'clip'],
      icon: 'cut',
      shortcut: ['mod+x'],
      menu: menu('clipboard', 10),
      enabled: hasSelection,
      perform: () => deps.clipboard.cut(),
    },
    // --- arrange.toggle-lock ---
    {
      id: 'arrange.toggle-lock',
      label: (ctx: ActionContext): string => {
        const labels = deps.labels();
        const allLocked =
          ctx.selectedIds.length > 0 &&
          ctx.selectedIds.every((id) => ctx.store.getById(id)?.locked === true);
        return allLocked
          ? labels['arrange.toggle-lock:unlock']
          : labels['arrange.toggle-lock:lock'];
      },
      keywords: ['lock', 'freeze'],
      icon: 'toggle-lock',
      shortcut: ['mod+shift+l'],
      menu: menu('lock', 10),
      enabled: hasSelection,
      perform: () => ka.toggleLock() || undefined,
    },
    // --- arrange.rotate-cw ---
    {
      id: 'arrange.rotate-cw',
      label: defaults['arrange.rotate-cw'],
      keywords: ['rotate', 'clockwise'],
      icon: 'rotate-cw',
      shortcut: ['r'],
      menu: menu('transform', 10),
      enabled: hasSelection,
      perform: () => ka.rotate('cw'),
    },
    // --- arrange.rotate-ccw ---
    {
      id: 'arrange.rotate-ccw',
      label: defaults['arrange.rotate-ccw'],
      keywords: ['rotate', 'counter-clockwise'],
      icon: 'rotate-ccw',
      shortcut: ['shift+r'],
      menu: menu('transform', 20),
      enabled: hasSelection,
      perform: () => ka.rotate('ccw'),
    },
    // --- arrange.nudge-left ---
    {
      id: 'arrange.nudge-left',
      label: defaults['arrange.nudge-left'],
      keywords: ['move', 'left'],
      icon: 'nudge-left',
      shortcut: ['arrowleft'],
      allowShift: true,
      perform: (_ctx, inv) => {
        const d = NUDGE_DELTAS['arrange.nudge-left'];
        return ka.nudge(d[0], d[1], inv.shiftKey);
      },
    },
    // --- arrange.nudge-right ---
    {
      id: 'arrange.nudge-right',
      label: defaults['arrange.nudge-right'],
      keywords: ['move', 'right'],
      icon: 'nudge-right',
      shortcut: ['arrowright'],
      allowShift: true,
      perform: (_ctx, inv) => {
        const d = NUDGE_DELTAS['arrange.nudge-right'];
        return ka.nudge(d[0], d[1], inv.shiftKey);
      },
    },
    // --- arrange.nudge-up ---
    {
      id: 'arrange.nudge-up',
      label: defaults['arrange.nudge-up'],
      keywords: ['move', 'up'],
      icon: 'nudge-up',
      shortcut: ['arrowup'],
      allowShift: true,
      perform: (_ctx, inv) => {
        const d = NUDGE_DELTAS['arrange.nudge-up'];
        return ka.nudge(d[0], d[1], inv.shiftKey);
      },
    },
    // --- arrange.nudge-down ---
    {
      id: 'arrange.nudge-down',
      label: defaults['arrange.nudge-down'],
      keywords: ['move', 'down'],
      icon: 'nudge-down',
      shortcut: ['arrowdown'],
      allowShift: true,
      perform: (_ctx, inv) => {
        const d = NUDGE_DELTAS['arrange.nudge-down'];
        return ka.nudge(d[0], d[1], inv.shiftKey);
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Link actions
// ---------------------------------------------------------------------------

/** Viewport callbacks the link actions drive. */
export interface LinkActionDeps {
  setLink(ids: readonly string[], link: string | null): void;
  openLink(elementId: string): void;
  promptLink(ids: readonly string[], initial: string, label: string): void;
  labels: () => BoardStrings['actions'];
}

function linkedIds(ctx: ActionContext): string[] {
  return ctx.selectedIds.filter((id) => ctx.store.getById(id)?.link !== undefined);
}

function isEditable(ctx: ActionContext, id: string): boolean {
  const el = ctx.store.getById(id);
  return el !== undefined && !el.locked && !ctx.viewport.layerManager.isLayerLocked(el.layerId);
}

// setLink throws on locked ids, so removal only targets editable ones.
function removableLinkIds(ctx: ActionContext): string[] {
  return linkedIds(ctx).filter((id) => isEditable(ctx, id));
}

/** Set, remove and open element links; no default shortcuts. */
export function createLinkActions(deps: LinkActionDeps): ActionDefinition[] {
  const singleLink = (ctx: ActionContext) =>
    ctx.selectedIds.length === 1 ? ctx.store.getById(ctx.selectedIds[0] ?? '')?.link : undefined;
  const setLabel = (ctx: ActionContext) => {
    const labels = deps.labels();
    return singleLink(ctx) === undefined ? labels['link.set:add'] : labels['link.set:edit'];
  };
  return [
    {
      id: 'link.set',
      label: setLabel,
      keywords: ['link', 'url', 'hyperlink'],
      icon: 'link',
      menu: menu('link', 10),
      enabled: (ctx) => hasSelection(ctx) && ctx.selectedIds.every((id) => isEditable(ctx, id)),
      perform: (ctx) =>
        deps.promptLink(
          ctx.selectedIds,
          singleLink(ctx) ?? '',
          deps.labels()['link.set'] ?? setLabel(ctx),
        ),
    },
    {
      id: 'link.remove',
      label: DEFAULT_BOARD_STRINGS.actions['link.remove'],
      icon: 'link-off',
      menu: menu('link', 20),
      enabled: (ctx) => removableLinkIds(ctx).length > 0,
      perform: (ctx) => deps.setLink(removableLinkIds(ctx), null),
    },
    {
      id: 'link.open',
      label: DEFAULT_BOARD_STRINGS.actions['link.open'],
      icon: 'external-link',
      menu: menu('link', 30),
      enabled: (ctx) => linkedIds(ctx).length === 1,
      perform: (ctx) => {
        const [id] = linkedIds(ctx);
        if (id === undefined) return false;
        deps.openLink(id);
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Tool actions
// ---------------------------------------------------------------------------

/** Dependencies for creating a tool action. */
export interface ToolActionDeps {
  switchTool: (name: string) => void;
  isToolActive: () => boolean;
  hasTool: (name: string) => boolean;
  isCurrent: (name: string) => boolean;
}

/**
 * Create an action definition for a single tool.  The shortcut is looked up
 * from {@link DEFAULT_TOOL_SHORTCUTS}; tools not in the table get no default.
 */
export function createToolAction(
  name: string,
  deps: ToolActionDeps,
  face: { readonly label?: string; readonly icon?: string } = {},
): ActionDefinition {
  const shortcut = DEFAULT_TOOL_SHORTCUTS[name];
  return {
    id: `tool.${name}`,
    label: face.label ?? toolLabel(name),
    keywords: [name],
    icon: face.icon ?? name,
    shortcut,
    enabled: () => deps.hasTool(name) && !deps.isToolActive(),
    checked: () => deps.isCurrent(name),
    perform: () => deps.switchTool(name),
  };
}
