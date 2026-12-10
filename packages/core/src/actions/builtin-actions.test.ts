import { describe, it, expect, vi } from 'vitest';

import type { KeyboardActions } from '../canvas/keyboard-actions';
import type { ActionContext, ActionDefinition, ActionInvocation } from './types';
import type { Viewport } from '../canvas/viewport';
import type { ElementStore } from '../elements/element-store';
import { ElementRegistry } from '../elements/element-registry';
import { createShape } from '../elements/element-factory';
import { createFrame } from '../elements/frame-element';
import { ElementStore as Store } from '../elements/element-store';
import { LayerManager } from '../layers/layer-manager';
import {
  createBuiltinActions,
  createLinkActions,
  createToolAction,
  DEFAULT_TOOL_SHORTCUTS,
  BUILTIN_MENU_GROUPS,
  NUDGE_DELTAS,
} from './builtin-actions';
import type { BuiltinActionDeps, LinkActionDeps, ToolActionDeps } from './builtin-actions';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';

// ---------- helpers ----------

/** Every KeyboardActions method the built-in table calls, as concrete spy fns. */
interface SpyKeyboardActions {
  deleteSelected: ReturnType<typeof vi.fn>;
  deselect: ReturnType<typeof vi.fn>;
  undo: ReturnType<typeof vi.fn>;
  redo: ReturnType<typeof vi.fn>;
  selectAll: ReturnType<typeof vi.fn>;
  copy: ReturnType<typeof vi.fn>;
  paste: ReturnType<typeof vi.fn>;
  duplicate: ReturnType<typeof vi.fn>;
  zOrder: ReturnType<typeof vi.fn>;
  zoomToFit: ReturnType<typeof vi.fn>;
  group: ReturnType<typeof vi.fn>;
  ungroup: ReturnType<typeof vi.fn>;
  cut: ReturnType<typeof vi.fn>;
  toggleLock: ReturnType<typeof vi.fn>;
  rotate: ReturnType<typeof vi.fn>;
  nudge: ReturnType<typeof vi.fn>;
}

function makeSpyKeyboardActions(): SpyKeyboardActions {
  return {
    deleteSelected: vi.fn(),
    deselect: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    selectAll: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    duplicate: vi.fn(),
    zOrder: vi.fn(),
    zoomToFit: vi.fn(),
    group: vi.fn(),
    ungroup: vi.fn(),
    cut: vi.fn(),
    toggleLock: vi.fn(),
    rotate: vi.fn(),
    nudge: vi.fn().mockReturnValue(true),
  };
}

function makeDeps(overrides?: Partial<BuiltinActionDeps>): BuiltinActionDeps {
  return {
    keyboardActions: makeSpyKeyboardActions() as unknown as KeyboardActions,
    zoomByFactor: vi.fn(),
    zoomToLevel: vi.fn(),
    canPaste: vi.fn().mockReturnValue(false),
    clipboard: { copy: vi.fn(), cut: vi.fn() },
    cycleSelection: vi.fn().mockReturnValue(false),
    labels: () => DEFAULT_BOARD_STRINGS.actions,
    ...overrides,
  };
}

function makeCtx(overrides?: Partial<ActionContext>): ActionContext {
  return {
    viewport: {} as unknown as Viewport,
    store: { getById: vi.fn() } as unknown as ElementStore,
    selectedIds: ['el-1', 'el-2'],
    ...overrides,
  };
}

const defaultInvocation: ActionInvocation = { source: 'keyboard', shiftKey: false, repeat: false };

function findAction(actions: ActionDefinition[], id: string): ActionDefinition {
  const a = actions.find((d) => d.id === id);
  if (!a) throw new Error(`Action ${id} not found`);
  return a;
}

// ---------- Expected canonical order ----------
// DEFAULT_BINDINGS order (shortcut-map.ts:26-52) with edit.paste inserted
// directly after edit.copy (base switch order: copy, paste, duplicate).
const EXPECTED_IDS = [
  'edit.delete',
  'select.none',
  'edit.undo',
  'edit.redo',
  'select.all',
  'select.cycle',
  'select.cycle-reverse',
  'edit.copy',
  'edit.paste',
  'edit.duplicate',
  'arrange.bring-forward',
  'arrange.send-backward',
  'arrange.bring-to-front',
  'arrange.send-to-back',
  'selection.frame',
  'selection.remove-from-frame',
  'selection.dissolve-frame',
  'view.zoom-to-fit',
  'view.zoom-in',
  'view.zoom-out',
  'view.zoom-reset',
  'arrange.group',
  'arrange.ungroup',
  'edit.cut',
  'arrange.toggle-lock',
  'arrange.rotate-cw',
  'arrange.rotate-ccw',
  'arrange.nudge-left',
  'arrange.nudge-right',
  'arrange.nudge-up',
  'arrange.nudge-down',
];

// Legacy DEFAULT_BINDINGS from shortcut-map.ts
const EXPECTED_SHORTCUTS: Record<string, readonly string[] | undefined> = {
  'edit.delete': ['delete', 'backspace'],
  'select.none': ['escape'],
  'edit.undo': ['mod+z'],
  'edit.redo': ['mod+y', 'mod+shift+z'],
  'select.all': ['mod+a'],
  'select.cycle': ['tab'],
  'select.cycle-reverse': ['shift+tab'],
  'edit.copy': ['mod+c'],
  'edit.paste': undefined,
  'edit.duplicate': ['mod+d'],
  'arrange.bring-forward': [']'],
  'arrange.send-backward': ['['],
  'arrange.bring-to-front': ['mod+]'],
  'arrange.send-to-back': ['mod+['],
  'selection.frame': undefined,
  'selection.remove-from-frame': undefined,
  'selection.dissolve-frame': undefined,
  'view.zoom-to-fit': ['shift+1'],
  'view.zoom-in': ['mod+='],
  'view.zoom-out': ['mod+-'],
  'view.zoom-reset': ['mod+0'],
  'arrange.group': ['mod+g'],
  'arrange.ungroup': ['mod+shift+g'],
  'edit.cut': ['mod+x'],
  'arrange.toggle-lock': ['mod+shift+l'],
  'arrange.rotate-cw': ['r'],
  'arrange.rotate-ccw': ['shift+r'],
  'arrange.nudge-left': ['arrowleft'],
  'arrange.nudge-right': ['arrowright'],
  'arrange.nudge-up': ['arrowup'],
  'arrange.nudge-down': ['arrowdown'],
};

describe('createBuiltinActions', () => {
  it('emits the 31 non-tool ids in DEFAULT_BINDINGS order with edit.paste inserted after edit.copy', () => {
    const deps = makeDeps();
    const actions = createBuiltinActions(deps);
    const ids = actions.map((a) => a.id);
    expect(ids).toEqual(EXPECTED_IDS);
  });

  it('every definition has label, and shortcut equal to the legacy default bindings (edit.paste: shortcut undefined)', () => {
    const deps = makeDeps();
    const actions = createBuiltinActions(deps);
    for (const action of actions) {
      expect(action.label).toBeTruthy();
      const expected = EXPECTED_SHORTCUTS[action.id];
      if (expected === undefined) {
        expect(action.shortcut).toBeUndefined();
      } else {
        expect(action.shortcut).toEqual(expected);
      }
    }
  });

  // ---------- perform calls correct KeyboardActions methods ----------
  const PERFORM_TABLE: [string, keyof SpyKeyboardActions, unknown[]][] = [
    ['edit.delete', 'deleteSelected', []],
    ['select.none', 'deselect', []],
    ['edit.undo', 'undo', []],
    ['edit.redo', 'redo', []],
    ['select.all', 'selectAll', []],
    ['edit.paste', 'paste', []],
    ['edit.duplicate', 'duplicate', []],
    ['arrange.bring-forward', 'zOrder', ['forward']],
    ['arrange.send-backward', 'zOrder', ['backward']],
    ['arrange.bring-to-front', 'zOrder', ['front']],
    ['arrange.send-to-back', 'zOrder', ['back']],
    ['view.zoom-to-fit', 'zoomToFit', []],
    ['arrange.group', 'group', []],
    ['arrange.ungroup', 'ungroup', []],
    ['arrange.toggle-lock', 'toggleLock', []],
    ['arrange.rotate-cw', 'rotate', ['cw']],
    ['arrange.rotate-ccw', 'rotate', ['ccw']],
  ];

  it.each(PERFORM_TABLE)('%s calls keyboardActions.%s with %j', (id, method, args) => {
    const spies = makeSpyKeyboardActions();
    const deps = makeDeps({
      keyboardActions: spies as unknown as KeyboardActions,
    });
    const actions = createBuiltinActions(deps);
    const action = findAction(actions, id);
    const ctx = makeCtx();
    action.perform(ctx, defaultInvocation);
    expect(spies[method]).toHaveBeenCalledWith(...args);
  });

  it.each([
    ['select.cycle', 'keyboard', [1, true]],
    ['select.cycle', 'menu', [1, false]],
    ['select.cycle-reverse', 'keyboard', [-1, true]],
    ['select.cycle-reverse', 'api', [-1, false]],
  ] as const)(
    '%s from %s calls deps.cycleSelection with %j and returns its result',
    (id, source, args) => {
      const cycleSelection = vi.fn().mockReturnValue(false);
      const action = findAction(createBuiltinActions(makeDeps({ cycleSelection })), id);
      const invocation = { ...defaultInvocation, source };
      expect(action.perform(makeCtx(), invocation)).toBe(false);
      cycleSelection.mockReturnValue(true);
      expect(action.perform(makeCtx(), invocation)).toBe(true);
      expect(cycleSelection).toHaveBeenCalledWith(...args);
    },
  );

  it.each([
    ['edit.delete', 'deleteSelected'],
    ['edit.duplicate', 'duplicate'],
    ['edit.paste', 'paste'],
    ['arrange.group', 'group'],
    ['arrange.ungroup', 'ungroup'],
    ['arrange.toggle-lock', 'toggleLock'],
    ['edit.undo', 'undo'],
    ['edit.redo', 'redo'],
  ] as const)(
    '%s perform returns true when %s did something and undefined, not false, when it did not',
    (id, method) => {
      const spies = makeSpyKeyboardActions();
      const actions = createBuiltinActions(
        makeDeps({ keyboardActions: spies as unknown as KeyboardActions }),
      );
      const action = findAction(actions, id);
      spies[method].mockReturnValue(false);
      expect(action.perform(makeCtx(), defaultInvocation)).toBeUndefined();
      spies[method].mockReturnValue(true);
      expect(action.perform(makeCtx(), defaultInvocation)).toBe(true);
    },
  );

  it.each(['copy', 'cut'] as const)(
    'edit.%s calls the clipboard bridge, not keyboardActions',
    (method) => {
      const spies = makeSpyKeyboardActions();
      const clipboard = { copy: vi.fn(), cut: vi.fn() };
      const actions = createBuiltinActions(
        makeDeps({ keyboardActions: spies as unknown as KeyboardActions, clipboard }),
      );

      findAction(actions, `edit.${method}`).perform(makeCtx(), defaultInvocation);

      expect(clipboard[method]).toHaveBeenCalledOnce();
      expect(spies[method]).not.toHaveBeenCalled();
    },
  );

  it('view.zoom-in/out/reset call zoomByFactor/zoomToLevel with the base constants', () => {
    const zoomByFactor = vi.fn();
    const zoomToLevel = vi.fn();
    const deps = makeDeps({ zoomByFactor, zoomToLevel });
    const actions = createBuiltinActions(deps);
    const ctx = makeCtx();

    // ZOOM_STEP = 1.2 from keyboard-handler.ts
    findAction(actions, 'view.zoom-in').perform(ctx, defaultInvocation);
    expect(zoomByFactor).toHaveBeenCalledWith(1.2);

    findAction(actions, 'view.zoom-out').perform(ctx, defaultInvocation);
    expect(zoomByFactor).toHaveBeenCalledWith(1 / 1.2);

    findAction(actions, 'view.zoom-reset').perform(ctx, defaultInvocation);
    expect(zoomToLevel).toHaveBeenCalledWith(1);
  });

  it('select.none has preventDefault false; all others leave it undefined', () => {
    const deps = makeDeps();
    const actions = createBuiltinActions(deps);
    for (const action of actions) {
      if (action.id === 'select.none') {
        expect(action.preventDefault).toBe(false);
      } else {
        expect(action.preventDefault).toBeUndefined();
      }
    }
  });

  it('nudge actions have allowShift true, forward invocation.shiftKey, and return nudge() boolean', () => {
    const spies = makeSpyKeyboardActions();
    const nudge = spies.nudge;
    nudge.mockReturnValue(true);
    const deps = makeDeps({ keyboardActions: spies as unknown as KeyboardActions });
    const actions = createBuiltinActions(deps);
    const ctx = makeCtx();

    for (const [id, [dx, dy]] of Object.entries(NUDGE_DELTAS)) {
      const action = findAction(actions, id);
      expect(action.allowShift).toBe(true);

      // With shiftKey = true
      nudge.mockClear();
      const result = action.perform(ctx, { source: 'keyboard', shiftKey: true, repeat: false });
      expect(nudge).toHaveBeenCalledWith(dx, dy, true);
      expect(result).toBe(true);

      // With shiftKey = false
      nudge.mockReturnValue(false);
      nudge.mockClear();
      const result2 = action.perform(ctx, { source: 'keyboard', shiftKey: false, repeat: false });
      expect(nudge).toHaveBeenCalledWith(dx, dy, false);
      expect(result2).toBe(false);

      nudge.mockReturnValue(true);
    }
  });

  it('menu placement matches the spec section 6 table', () => {
    const deps = makeDeps();
    const actions = createBuiltinActions(deps);

    const EXPECTED_MENU: Record<string, { group: string; order: number }> = {
      'edit.cut': { group: 'clipboard', order: 10 },
      'edit.copy': { group: 'clipboard', order: 20 },
      'edit.paste': { group: 'clipboard', order: 30 },
      'edit.duplicate': { group: 'clipboard', order: 40 },
      'edit.delete': { group: 'clipboard', order: 50 },
      'arrange.bring-to-front': { group: 'arrange', order: 10 },
      'arrange.bring-forward': { group: 'arrange', order: 20 },
      'arrange.send-backward': { group: 'arrange', order: 30 },
      'arrange.send-to-back': { group: 'arrange', order: 40 },
      'selection.frame': { group: 'arrange', order: 50 },
      'selection.remove-from-frame': { group: 'arrange', order: 60 },
      'selection.dissolve-frame': { group: 'arrange', order: 70 },
      'arrange.rotate-cw': { group: 'transform', order: 10 },
      'arrange.rotate-ccw': { group: 'transform', order: 20 },
      'arrange.toggle-lock': { group: 'lock', order: 10 },
    };

    for (const action of actions) {
      const expected = EXPECTED_MENU[action.id];
      if (expected) {
        expect(action.menu).toEqual(expected);
      } else {
        expect(action.menu).toBeUndefined();
      }
    }

    const menuActions = actions.filter((a) => a.menu !== undefined);
    expect(menuActions).toHaveLength(15);
  });

  it('enabled: selection actions need selectedIds, edit.paste needs canPaste, undo/redo/view always', () => {
    const canPaste = vi.fn().mockReturnValue(false);
    const deps = makeDeps({ canPaste });
    const actions = createBuiltinActions(deps);

    const selectionRequired = [
      'edit.cut',
      'edit.copy',
      'edit.duplicate',
      'edit.delete',
      'select.none',
      'arrange.bring-to-front',
      'arrange.bring-forward',
      'arrange.send-backward',
      'arrange.send-to-back',
      'arrange.group',
      'arrange.ungroup',
      'arrange.toggle-lock',
      'arrange.rotate-cw',
      'arrange.rotate-ccw',
    ];

    const alwaysEnabled = [
      'edit.undo',
      'edit.redo',
      'select.all',
      'select.cycle',
      'select.cycle-reverse',
      'view.zoom-in',
      'view.zoom-out',
      'view.zoom-reset',
      'view.zoom-to-fit',
      'arrange.nudge-left',
      'arrange.nudge-right',
      'arrange.nudge-up',
      'arrange.nudge-down',
    ];

    const ctxWithSelection = makeCtx({ selectedIds: ['el-1'] });
    const ctxWithoutSelection = makeCtx({ selectedIds: [] });

    // Selection-required actions: enabled with selection, disabled without
    for (const id of selectionRequired) {
      const action = findAction(actions, id);
      const { enabled } = action;
      expect(enabled).toBeDefined();
      if (enabled) {
        expect(enabled(ctxWithSelection)).toBe(true);
        expect(enabled(ctxWithoutSelection)).toBe(false);
      }
    }

    // Always-enabled actions: no enabled predicate or always true
    for (const id of alwaysEnabled) {
      const action = findAction(actions, id);
      if (action.enabled) {
        expect(action.enabled(ctxWithSelection)).toBe(true);
        expect(action.enabled(ctxWithoutSelection)).toBe(true);
      }
      // else: undefined means always enabled, which is correct
    }

    // edit.paste requires canPaste
    const pasteAction = findAction(actions, 'edit.paste');
    const pasteEnabled = pasteAction.enabled;
    expect(pasteEnabled).toBeDefined();
    if (pasteEnabled) {
      canPaste.mockReturnValue(false);
      expect(pasteEnabled(ctxWithSelection)).toBe(false);
      canPaste.mockReturnValue(true);
      expect(pasteEnabled(ctxWithSelection)).toBe(true);
    }
  });

  it('arrange.toggle-lock label is Unlock when every selected element is locked, else Lock', () => {
    const deps = makeDeps();
    const actions = createBuiltinActions(deps);
    const action = findAction(actions, 'arrange.toggle-lock');

    // All locked -> Unlock
    const getById = vi
      .fn()
      .mockReturnValueOnce({ locked: true })
      .mockReturnValueOnce({ locked: true });
    const ctx = makeCtx({
      store: { getById } as unknown as ElementStore,
      selectedIds: ['a', 'b'],
    });
    expect(typeof action.label).toBe('function');
    expect((action.label as (ctx: ActionContext) => string)(ctx)).toBe('Unlock');

    // Not all locked -> Lock
    const getById2 = vi
      .fn()
      .mockReturnValueOnce({ locked: true })
      .mockReturnValueOnce({ locked: false });
    const ctx2 = makeCtx({
      store: { getById: getById2 } as unknown as ElementStore,
      selectedIds: ['a', 'b'],
    });
    expect((action.label as (ctx: ActionContext) => string)(ctx2)).toBe('Lock');

    // No selection -> Lock
    const ctx3 = makeCtx({ selectedIds: [] });
    expect((action.label as (ctx: ActionContext) => string)(ctx3)).toBe('Lock');
  });

  it('faces read labels', () => {
    const labels = () => ({
      ...DEFAULT_BOARD_STRINGS.actions,
      'arrange.toggle-lock:unlock': 'Déverrouiller',
      'link.set:edit': 'Modifier le lien',
    });
    const lock = findAction(createBuiltinActions(makeDeps({ labels })), 'arrange.toggle-lock');
    const locked = makeCtx({
      store: { getById: () => ({ locked: true }) } as unknown as ElementStore,
      selectedIds: ['a'],
    });
    expect(typeof lock.label === 'function' ? lock.label(locked) : lock.label).toBe(
      'Déverrouiller',
    );

    const store = new Store();
    const shape = createShape({ position: { x: 0, y: 0 }, size: { w: 10, h: 10 } });
    store.add({ ...shape, link: 'https://a.example' });
    const set = findAction(
      createLinkActions({ setLink: vi.fn(), openLink: vi.fn(), promptLink: vi.fn(), labels }),
      'link.set',
    );
    const linked = makeCtx({ store, selectedIds: [shape.id] });
    expect(typeof set.label === 'function' ? set.label(linked) : set.label).toBe(
      'Modifier le lien',
    );
  });

  it('defines frame actions with the specified labels, no shortcuts, and arrange order', () => {
    const actions = createBuiltinActions(makeDeps());
    expect(
      ['selection.frame', 'selection.remove-from-frame', 'selection.dissolve-frame'].map((id) => {
        const action = findAction(actions, id);
        return { label: action.label, shortcut: action.shortcut, menu: action.menu };
      }),
    ).toEqual([
      { label: 'Frame selection', shortcut: undefined, menu: { group: 'arrange', order: 50 } },
      { label: 'Remove from frame', shortcut: undefined, menu: { group: 'arrange', order: 60 } },
      { label: 'Dissolve frame', shortcut: undefined, menu: { group: 'arrange', order: 70 } },
    ]);
  });

  it('reruns frame action eligibility and invokes only the matching eligible command', () => {
    const registry = new ElementRegistry();
    const store = new Store(registry);
    const layers = new LayerManager(store);
    const layerId = layers.activeLayerId;
    const root = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 }, layerId, index: 'a0' }),
      id: 'root',
    };
    const member = {
      ...createShape({ position: { x: 30, y: 0 }, size: { w: 20, h: 20 }, layerId, index: 'a0' }),
      id: 'member',
      parentId: 'frame',
    };
    const frame = {
      ...createFrame({ position: { x: 0, y: 0 }, size: { w: 100, h: 80 }, layerId, index: 'a1' }),
      id: 'frame',
    };
    store.add(root);
    store.add(frame);
    store.add(member);
    const viewport = {
      elementRegistry: registry,
      layerManager: layers,
      frameSelection: vi.fn(),
      removeFromFrame: vi.fn(),
      dissolveFrame: vi.fn(),
    } as unknown as Viewport;
    const actions = createBuiltinActions(makeDeps());
    const frameAction = findAction(actions, 'selection.frame');
    const removeAction = findAction(actions, 'selection.remove-from-frame');
    const dissolveAction = findAction(actions, 'selection.dissolve-frame');
    const ctx = (selectedIds: readonly string[]): ActionContext => ({
      viewport,
      store,
      selectedIds,
    });

    expect(frameAction.enabled?.(ctx(['root']))).toBe(true);
    expect(frameAction.perform(ctx(['root']), defaultInvocation)).toBeUndefined();
    expect(viewport.frameSelection).toHaveBeenCalledWith(['root']);
    expect(removeAction.enabled?.(ctx(['member']))).toBe(true);
    expect(removeAction.perform(ctx(['member']), defaultInvocation)).toBeUndefined();
    expect(viewport.removeFromFrame).toHaveBeenCalledWith('frame', ['member']);
    expect(dissolveAction.enabled?.(ctx(['frame']))).toBe(true);
    expect(dissolveAction.perform(ctx(['frame']), defaultInvocation)).toBeUndefined();
    expect(viewport.dissolveFrame).toHaveBeenCalledWith('frame');

    for (const selectedIds of [[], ['missing'], ['member'], ['root', 'member']]) {
      expect(frameAction.enabled?.(ctx(selectedIds))).toBe(false);
    }
    expect(removeAction.enabled?.(ctx(['root']))).toBe(false);
    expect(dissolveAction.enabled?.(ctx(['root']))).toBe(false);
    expect(frameAction.perform(ctx(['missing']), defaultInvocation)).toBe(false);
    expect(viewport.frameSelection).toHaveBeenCalledTimes(1);
  });

  it('returns false without calling stale frame commands', () => {
    const registry = new ElementRegistry();
    const store = new Store(registry);
    const layers = new LayerManager(store);
    const layerId = layers.activeLayerId;
    const root = {
      ...createShape({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 }, layerId, index: 'a0' }),
      id: 'root',
    };
    const frame = {
      ...createFrame({ position: { x: 30, y: 0 }, size: { w: 100, h: 80 }, layerId, index: 'a1' }),
      id: 'frame',
    };
    const member = {
      ...createShape({ position: { x: 40, y: 30 }, size: { w: 20, h: 20 }, layerId, index: 'a0' }),
      id: 'member',
      parentId: frame.id,
    };
    store.add(root);
    store.add(frame);
    store.add(member);
    const viewport = {
      elementRegistry: registry,
      layerManager: layers,
      frameSelection: vi.fn(),
      removeFromFrame: vi.fn(),
      dissolveFrame: vi.fn(),
    } as unknown as Viewport;
    const actions = createBuiltinActions(makeDeps());
    const ctx = (selectedIds: readonly string[]): ActionContext => ({
      viewport,
      store,
      selectedIds,
    });
    const cases = [
      ['selection.frame', ['root'], root.id, 'frameSelection'],
      ['selection.remove-from-frame', ['member'], member.id, 'removeFromFrame'],
      ['selection.dissolve-frame', ['frame'], frame.id, 'dissolveFrame'],
    ] as const;
    for (const [actionId, selectedIds, id, command] of cases) {
      const action = findAction(actions, actionId);
      expect(action.enabled?.(ctx(selectedIds))).toBe(true);
      store.update(id, { locked: true });
      expect(action.perform(ctx(selectedIds), defaultInvocation)).toBe(false);
      expect(viewport[command]).not.toHaveBeenCalled();
      store.update(id, { locked: false });
    }
  });
});

describe('createToolAction', () => {
  it('produces id tool.<name>, label <Name> tool, keywords [name], shortcut from DEFAULT_TOOL_SHORTCUTS for known tools, undefined otherwise', () => {
    const switchTool = vi.fn();
    const toolDeps: ToolActionDeps = {
      switchTool,
      isToolActive: vi.fn().mockReturnValue(false),
      hasTool: vi.fn().mockReturnValue(true),
      isCurrent: vi.fn().mockReturnValue(false),
    };

    // Known tool
    const pencilAction = createToolAction('pencil', toolDeps);
    expect(pencilAction.id).toBe('tool.pencil');
    expect(pencilAction.label).toBe('Pencil tool');
    expect(pencilAction.keywords).toEqual(['pencil']);
    expect(pencilAction.shortcut).toEqual(['p']);

    // Unknown tool
    const customAction = createToolAction('custom', toolDeps);
    expect(customAction.id).toBe('tool.custom');
    expect(customAction.label).toBe('Custom tool');
    expect(customAction.keywords).toEqual(['custom']);
    expect(customAction.shortcut).toBeUndefined();
    expect(createToolAction('laser', toolDeps).shortcut).toEqual(['l']);
  });

  it('enabled = hasTool && !isToolActive, perform calls switchTool(name)', () => {
    const switchTool = vi.fn();
    const hasTool = vi.fn().mockReturnValue(true);
    const isToolActive = vi.fn().mockReturnValue(false);
    const toolDeps: ToolActionDeps = {
      switchTool,
      hasTool,
      isToolActive,
      isCurrent: () => false,
    };

    const action = createToolAction('pencil', toolDeps);
    const ctx = makeCtx();

    const { enabled } = action;
    expect(enabled).toBeDefined();
    if (!enabled) return;

    // enabled: hasTool true, isToolActive false -> true
    expect(enabled(ctx)).toBe(true);

    // enabled: isToolActive true -> false
    isToolActive.mockReturnValue(true);
    expect(enabled(ctx)).toBe(false);

    // enabled: hasTool false -> false
    isToolActive.mockReturnValue(false);
    hasTool.mockReturnValue(false);
    expect(enabled(ctx)).toBe(false);

    // perform calls switchTool
    hasTool.mockReturnValue(true);
    action.perform(ctx, defaultInvocation);
    expect(switchTool).toHaveBeenCalledWith('pencil');
  });

  it('takes label and icon from the face, else derives them from the name', () => {
    const deps: ToolActionDeps = {
      switchTool: () => undefined,
      isToolActive: () => false,
      hasTool: () => true,
      isCurrent: () => false,
    };
    const faced = createToolAction('measure', deps, { label: 'Measure distance', icon: 'ruler' });
    expect([faced.label, faced.icon]).toEqual(['Measure distance', 'ruler']);
    const plain = createToolAction('measure', deps);
    expect([plain.label, plain.icon]).toEqual(['Measure tool', 'measure']);
  });

  it('checked follows isCurrent for its own name', () => {
    let current = 'select';
    const action = createToolAction('measure', {
      switchTool: () => undefined,
      isToolActive: () => false,
      hasTool: () => true,
      isCurrent: (name) => name === current,
    });
    expect(action.checked?.(makeCtx())).toBe(false);
    current = 'measure';
    expect(action.checked?.(makeCtx())).toBe(true);
  });

  it('DEFAULT_TOOL_SHORTCUTS has exactly the ten known tools', () => {
    expect(DEFAULT_TOOL_SHORTCUTS).toEqual({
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
    });
  });
});

describe('BUILTIN_MENU_GROUPS', () => {
  it('contains the five built-in groups in order with link last', () => {
    expect(BUILTIN_MENU_GROUPS).toEqual(['clipboard', 'arrange', 'transform', 'lock', 'link']);
  });
});

describe('createLinkActions', () => {
  function setup() {
    const store = new Store(new ElementRegistry());
    const add = (id: string, extra: { link?: string; locked?: boolean; layerId?: string } = {}) =>
      store.add({
        ...createShape({ position: { x: 0, y: 0 }, size: { w: 20, h: 20 }, layerId: 'l1' }),
        id,
        ...extra,
      });
    add('plain');
    add('linked', { link: 'https://a.example' });
    add('linked2', { link: 'https://b.example' });
    add('locked', { locked: true });
    add('on-locked-layer', { layerId: 'locked-layer' });
    add('locked-linked', { link: 'https://c.example', locked: true });
    add('linked-on-locked-layer', { link: 'https://d.example', layerId: 'locked-layer' });
    const isLayerLocked = vi.fn((layerId: string) => layerId === 'locked-layer');
    const viewport = { layerManager: { isLayerLocked } } as unknown as Viewport;
    const deps: LinkActionDeps = {
      setLink: vi.fn(),
      openLink: vi.fn(),
      promptLink: vi.fn(),
      labels: () => DEFAULT_BOARD_STRINGS.actions,
    };
    const actions = createLinkActions(deps);
    const ctx = (selectedIds: readonly string[]): ActionContext => ({
      viewport,
      store,
      selectedIds,
    });
    return { deps, actions, ctx, isLayerLocked };
  }

  it('returns set, remove and open in the link menu group without shortcuts', () => {
    const { actions } = setup();
    expect(actions.map((a) => [a.id, a.menu, a.shortcut])).toEqual([
      ['link.set', { group: 'link', order: 10 }, undefined],
      ['link.remove', { group: 'link', order: 20 }, undefined],
      ['link.open', { group: 'link', order: 30 }, undefined],
    ]);
  });

  it.each([
    [[], false],
    [['plain'], true],
    [['plain', 'linked'], true],
    [['missing'], false],
    [['plain', 'locked'], false],
    [['plain', 'on-locked-layer'], false],
  ])('link.set enabled for %j is %s', (ids, expected) => {
    const { actions, ctx } = setup();
    expect(findAction(actions, 'link.set').enabled?.(ctx(ids))).toBe(expected);
  });

  it('link.set consults the layer lock of the selected element', () => {
    const { actions, ctx, isLayerLocked } = setup();
    findAction(actions, 'link.set').enabled?.(ctx(['plain']));
    expect(isLayerLocked).toHaveBeenCalledWith('l1');
  });

  it.each([
    [['linked'], 'Edit link'],
    [['plain'], 'Add link'],
    [['linked', 'linked2'], 'Add link'],
  ])('link.set label for %j is %s', (ids, expected) => {
    const { actions, ctx } = setup();
    const label = findAction(actions, 'link.set').label;
    expect(typeof label === 'function' ? label(ctx(ids)) : label).toBe(expected);
  });

  it.each([
    [['linked'], 'https://a.example', 'Edit link'],
    [['plain'], '', 'Add link'],
    [['linked', 'linked2'], '', 'Add link'],
  ])('link.set for %j prompts with %j titled %s', (ids, initial, label) => {
    const { actions, ctx, deps } = setup();
    findAction(actions, 'link.set').perform(ctx(ids), defaultInvocation);
    expect(deps.promptLink).toHaveBeenCalledWith(ids, initial, label);
  });

  it('link.set prompt title takes a host entry under the plain id', () => {
    const { actions, ctx, deps } = setup();
    deps.labels = () => ({ ...DEFAULT_BOARD_STRINGS.actions, 'link.set': 'Verknüpfen' });
    findAction(actions, 'link.set').perform(ctx(['plain']), defaultInvocation);
    expect(deps.promptLink).toHaveBeenCalledWith(['plain'], '', 'Verknüpfen');
  });

  it.each([
    [[], false],
    [['plain'], false],
    [['plain', 'linked'], true],
    [['locked-linked'], false],
    [['linked-on-locked-layer'], false],
    [['locked-linked', 'linked'], true],
  ])('link.remove enabled for %j is %s', (ids, expected) => {
    const { actions, ctx } = setup();
    expect(findAction(actions, 'link.remove').enabled?.(ctx(ids))).toBe(expected);
  });

  it('link.remove clears only the editable selected elements that have a link', () => {
    const { actions, ctx, deps } = setup();
    findAction(actions, 'link.remove').perform(
      ctx(['plain', 'linked', 'locked-linked', 'linked2', 'linked-on-locked-layer']),
      defaultInvocation,
    );
    expect(deps.setLink).toHaveBeenCalledWith(['linked', 'linked2'], null);
  });

  it.each([
    [['plain'], false],
    [['linked'], true],
    [['plain', 'linked'], true],
    [['linked', 'linked2'], false],
  ])('link.open enabled for %j is %s', (ids, expected) => {
    const { actions, ctx } = setup();
    expect(findAction(actions, 'link.open').enabled?.(ctx(ids))).toBe(expected);
  });

  it('link.open opens the one linked selected element', () => {
    const { actions, ctx, deps } = setup();
    findAction(actions, 'link.open').perform(ctx(['plain', 'linked']), defaultInvocation);
    expect(deps.openLink).toHaveBeenCalledWith('linked');
  });
});
