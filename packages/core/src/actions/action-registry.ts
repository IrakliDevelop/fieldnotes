import type { ActionContext, ActionDefinition, ActionInvocation, ActionsApi } from './types';
import { resolveActionId } from './legacy-action-ids';
import { reportFailure } from '../core/report-failure';
import { resolveActionLabel } from './action-label';
import type { BoardStrings } from '../canvas/board-strings';
import { DEFAULT_BOARD_STRINGS, own } from '../canvas/board-strings';

export interface ShortcutDefaultsSink {
  setDefault(id: string, bindings: readonly string[], allowShift: boolean): void;
  clearDefault(id: string): void;
}

/** One completed action run, as `onRun` reports it. */
export interface ActionRun {
  readonly id: string;
  /** Captured before perform. */
  readonly selectedIds: readonly string[];
  /** The active tool's name, captured before perform. */
  readonly toolBefore: string | null;
  /** What perform returned. */
  readonly result: unknown;
}

export class ActionRegistry implements ActionsApi {
  private readonly definitions = new Map<string, ActionDefinition>();
  private readonly listeners = new Set<() => void>();
  private readonly stateListeners = new Set<() => void>();
  private readonly runListeners = new Set<(run: ActionRun) => void>();
  private cancelFrame: (() => void) | undefined;
  private disposed = false;
  private sink: ShortcutDefaultsSink | undefined;

  constructor(
    private readonly getContext: () => ActionContext,
    private readonly getLabels: () => BoardStrings['actions'] = () => DEFAULT_BOARD_STRINGS.actions,
    /** The host table's name for a tool, or undefined. */
    private readonly getToolName: (name: string) => string | undefined = () => undefined,
  ) {}

  /** Internal: the resolved `actions` section. */
  labels(): BoardStrings['actions'] {
    return this.getLabels();
  }

  label(id: string): string {
    const def = this.get(id);
    if (!def) return '';
    const toolName = def.id.startsWith('tool.') ? this.getToolName(def.id.slice(5)) : undefined;
    return own(this.getLabels(), def.id) ?? toolName ?? resolveActionLabel(def, this.getContext());
  }

  attachShortcuts(sink: ShortcutDefaultsSink): void {
    this.sink = sink;
    for (const def of this.definitions.values()) {
      if (def.shortcut) {
        sink.setDefault(def.id, def.shortcut, def.allowShift === true);
      }
    }
  }

  register(definition: ActionDefinition): () => void {
    const canonicalId = resolveActionId(definition.id);
    if (canonicalId !== definition.id) {
      throw new Error(
        `Action "${definition.id}" is a legacy alias; register the canonical id "${canonicalId}" instead`,
      );
    }
    if (definition.id.length === 0) {
      throw new Error('Action id must not be empty');
    }
    if (this.definitions.has(definition.id)) {
      throw new Error(`Action "${definition.id}" is already registered`);
    }

    if (this.sink && definition.shortcut) {
      this.sink.setDefault(definition.id, definition.shortcut, definition.allowShift === true);
    }

    this.definitions.set(definition.id, definition);
    this.emitChange();

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      this.definitions.delete(definition.id);
      if (this.sink && definition.shortcut) {
        this.sink.clearDefault(definition.id);
      }
      this.emitChange();
    };
  }

  get(id: string): ActionDefinition | undefined {
    return this.definitions.get(resolveActionId(id));
  }

  list(): readonly ActionDefinition[] {
    return [...this.definitions.values()];
  }

  isEnabled(id: string): boolean {
    const def = this.get(id);
    if (!def) return false;
    if (def.enabled) {
      try {
        return def.enabled(this.getContext());
      } catch (error) {
        console.error(`[fieldnotes] action enabled() failed for "${def.id}"`, error);
        return false;
      }
    }
    return true;
  }

  isChecked(id: string): boolean {
    const def = this.get(id);
    if (!def?.checked) return false;
    try {
      return def.checked(this.getContext());
    } catch (error) {
      console.error(`[fieldnotes] action checked() failed for "${def.id}"`, error);
      return false;
    }
  }

  run(id: string, invocation?: Partial<ActionInvocation>): boolean {
    const resolved = resolveActionId(id);
    const def = this.definitions.get(resolved);
    if (!def) return false;

    const ctx = this.getContext();
    if (def.enabled) {
      try {
        if (!def.enabled(ctx)) return false;
      } catch (error) {
        console.error(`[fieldnotes] action enabled() failed for "${resolved}"`, error);
        return false;
      }
    }

    const fullInvocation: ActionInvocation = {
      source: invocation?.source ?? 'api',
      shiftKey: invocation?.shiftKey ?? false,
      repeat: invocation?.repeat ?? false,
    };

    const selectedIds = [...ctx.selectedIds];
    // Test and plugin contexts may lack a viewport or tool manager.
    const toolBefore = ctx.viewport?.toolManager?.activeTool?.name ?? null;
    const result = def.perform(ctx, fullInvocation);
    if (result === false) return false;
    for (const listener of [...this.runListeners]) {
      try {
        listener({ id: resolved, selectedIds, toolBefore, result });
      } catch (error) {
        reportFailure(error, 'action run listener failed');
      }
    }
    return true;
  }

  /** After a run whose perform did not return false. */
  onRun(listener: (run: ActionRun) => void): () => void {
    this.runListeners.add(listener);
    return () => {
      this.runListeners.delete(listener);
    };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onStateChange(listener: () => void): () => void {
    if (this.disposed) return () => undefined;
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  notifyStateChange(): void {
    if (this.stateListeners.size === 0 || this.cancelFrame) return;
    if (typeof requestAnimationFrame === 'undefined') {
      const timer = setTimeout(() => this.emitStateChange(), 16);
      this.cancelFrame = () => clearTimeout(timer);
    } else {
      const frame = requestAnimationFrame(() => this.emitStateChange());
      this.cancelFrame = () => cancelAnimationFrame(frame);
    }
  }

  /** Cancels a pending frame, clears state listeners and ignores later ones. */
  dispose(): void {
    this.disposed = true;
    this.cancelFrame?.();
    this.cancelFrame = undefined;
    this.stateListeners.clear();
  }

  private emitStateChange(): void {
    this.cancelFrame = undefined;
    for (const listener of [...this.stateListeners]) {
      try {
        listener();
      } catch (error) {
        console.error('[fieldnotes] action state listener failed', error);
      }
    }
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error('[fieldnotes] action listener failed', error);
      }
    }
  }
}
