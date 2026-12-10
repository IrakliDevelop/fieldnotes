import type { Camera } from './camera';
import type { Tool, ToolContext } from '../tools/types';
import type { ShortcutOptions, ShortcutsApi } from './shortcut-map';
import { ShortcutMap } from './shortcut-map';
import type { KeyboardActions } from './keyboard-actions';
import type { ActionRegistry } from '../actions/action-registry';
import type { ClipboardBridge } from './clipboard-bridge';
import { createBuiltinActions } from '../actions/builtin-actions';
import { isLiveControlTarget } from './live-control';
import type { KeyboardNavigation } from './keyboard-navigation';

export interface KeyboardHandlerDeps {
  element: HTMLElement;
  camera: Camera;
  keyboardActions: KeyboardActions;
  clipboard: ClipboardBridge;
  actions: ActionRegistry;
  scope: 'focus' | 'window';
  shortcuts?: ShortcutOptions;
  abortSignal: AbortSignal;
  getToolContext: () => ToolContext | null;
  getActiveTool: () => Tool | null;
  getLastPointerEvent: () => PointerEvent | null;
  setSpaceHeld: (v: boolean) => void;
  getActivePointerCount: () => number;
  dispatchToolHover: (e: PointerEvent) => void;
  getLastPointerWorld: () => { x: number; y: number } | null;
  getCenteredWorld: () => { x: number; y: number };
  onBoardPaste?: () => void;
  navigation?: Pick<KeyboardNavigation, 'handleKey' | 'cycle'>;
}

export class KeyboardHandler {
  private readonly shortcutMap: ShortcutMap;
  private readonly scopes = new Set<HTMLElement>();

  constructor(private readonly deps: KeyboardHandlerDeps) {
    this.shortcutMap = new ShortcutMap();

    deps.actions.attachShortcuts(this.shortcutMap);
    const ka = deps.keyboardActions;
    for (const def of createBuiltinActions({
      keyboardActions: ka,
      zoomByFactor: (f) => this.zoomByFactor(f),
      zoomToLevel: (l) => this.zoomToLevel(l),
      canPaste: () => ka.hasClipboard(),
      clipboard: deps.clipboard,
      cycleSelection: (d, focus) => this.deps.navigation?.cycle(d, focus) ?? false,
      labels: () => deps.actions.labels(),
    })) {
      deps.actions.register(def);
    }

    // Apply user overrides after defaults so first-registered wins on conflicts.
    const userBindings = deps.shortcuts?.bindings;
    if (userBindings) {
      for (const [action, bindings] of Object.entries(userBindings)) {
        this.shortcutMap.rebind(action, bindings);
      }
    }

    window.addEventListener('keydown', this.onKeyDown, { signal: deps.abortSignal });
    window.addEventListener('keyup', this.onKeyUp, { signal: deps.abortSignal });
    window.addEventListener('paste', this.onPaste, { signal: deps.abortSignal });
    window.addEventListener('copy', this.onCopy, { signal: deps.abortSignal });
    window.addEventListener('cut', this.onCut, { signal: deps.abortSignal });
    window.addEventListener('beforecopy', this.onBeforeCopy, { signal: deps.abortSignal });
    window.addEventListener('beforecut', this.onBeforeCopy, { signal: deps.abortSignal });
  }

  get shortcuts(): ShortcutsApi {
    return this.shortcutMap;
  }

  /** Focus inside `element` counts as in scope; returns a disposer. */
  addScope(element: HTMLElement): () => void {
    this.scopes.add(element);
    return () => this.scopes.delete(element);
  }

  /** Matches an event against the current shortcut bindings. */
  matchShortcut(event: KeyboardEvent): string | null {
    return this.shortcutMap.match(event);
  }

  private viewportCenter(): { x: number; y: number } {
    const rect = this.deps.element.getBoundingClientRect();
    return { x: rect.width / 2, y: rect.height / 2 };
  }

  private zoomByFactor(factor: number): void {
    this.deps.camera.zoomAt(this.deps.camera.zoom * factor, this.viewportCenter());
  }

  private zoomToLevel(level: number): void {
    this.deps.camera.zoomAt(level, this.viewportCenter());
  }

  private shouldHandle(target: EventTarget | null): boolean {
    if (isLiveControlTarget(target, this.deps.element)) return false;
    const el = target as HTMLElement | null;
    if (el?.isContentEditable) return false;
    const tag = el?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
    return this.isInScope();
  }

  private isControlActivation(e: KeyboardEvent): boolean {
    if (e.key !== 'Enter' && e.key !== ' ') return false;
    const el = e.target;
    if (!(el instanceof Element)) return false;
    const control = el.closest('button, a[href], summary');
    return control !== null;
  }

  onKeyDown = (e: KeyboardEvent): void => {
    if (!this.shouldHandle(e.target)) return;
    if (this.isControlActivation(e)) return;

    if (e.key === ' ') {
      this.deps.setSpaceHeld(true);
    }

    const tool = this.deps.getActiveTool();
    const ctx = this.deps.getToolContext();
    if (tool?.onKeyDown && ctx && tool.onKeyDown(e, ctx)) {
      e.preventDefault();
      return;
    }
    if (this.deps.navigation?.handleKey(e)) {
      e.preventDefault();
      return;
    }

    const id = this.shortcutMap.match(e);
    if (id !== null) {
      const def = this.deps.actions.get(id);
      if (!def) return;
      const enabled = this.deps.actions.isEnabled(id);
      const handled =
        enabled &&
        this.deps.actions.run(id, { source: 'keyboard', shiftKey: e.shiftKey, repeat: e.repeat });
      if (def.preventDefault !== false && (handled || !enabled)) {
        e.preventDefault();
      }
    }
  };

  onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === ' ') {
      this.deps.setSpaceHeld(false);
      if (this.deps.getActivePointerCount() === 0) {
        const lastPointerEvent = this.deps.getLastPointerEvent();
        if (lastPointerEvent) {
          this.deps.dispatchToolHover(lastPointerEvent);
        } else {
          this.deps.getToolContext()?.setCursor?.('default');
        }
      }
    }
  };

  onPaste = (e: ClipboardEvent): void => {
    if (!this.shouldHandle(e.target)) return;
    // Before the paste: a memory paste changes the selection synchronously.
    this.deps.onBoardPaste?.();
    this.deps.clipboard.paste(e, this.deps.getLastPointerWorld() ?? this.deps.getCenteredWorld());
  };

  onCopy = (e: ClipboardEvent): void => {
    this.deps.clipboard.handleCopy(e, this.shouldHandle(e.target), false);
  };

  onCut = (e: ClipboardEvent): void => {
    this.deps.clipboard.handleCopy(e, this.shouldHandle(e.target), true);
  };

  onBeforeCopy = (e: Event): void => {
    this.deps.clipboard.handleBeforeCopy(e, this.shouldHandle(e.target));
  };

  private isInScope(): boolean {
    if (this.deps.scope === 'window') return true;
    const active = document.activeElement;
    if (active === this.deps.element || this.deps.element.contains(active)) return true;
    for (const scope of this.scopes) if (scope.contains(active)) return true;
    return false;
  }
}
