import type { Point } from '../core/types';
import type { CanvasElement } from '../elements/types';
import type { Camera } from './camera';
import type { ToolManager } from '../tools/tool-manager';
import type { ToolContext, PointerState } from '../tools/types';
import type { HistoryRecorder } from '../history/history-recorder';
import type { HistoryStack } from '../history/history-stack';
import type { ShortcutOptions, ShortcutsApi } from './shortcut-map';
import type { RotateDirection } from './selection-rotate';
import type { ActionRegistry } from '../actions/action-registry';
import { InputFilter } from './input-filter';
import type { ClipboardHost } from './clipboard-bridge';
import { ClipboardBridge } from './clipboard-bridge';
import { getDefaultElementRegistry } from '../elements/default-registry';
import { KeyboardActions } from './keyboard-actions';
import { KeyboardHandler } from './keyboard-handler';
import { KeyboardNavigation } from './keyboard-navigation';
import { PanInertia } from './pan-inertia';
import { isLiveControlTarget } from './live-control';
import { normalizeWheel, wheelZoomFactor } from './wheel';

const MIDDLE_BUTTON = 1;
const LONG_PRESS_MS = 500;

// WebKit GestureEvent fields; TypeScript's DOM lib has no type for it.
interface GestureLike {
  scale: number;
  clientX: number;
  clientY: number;
}

function isGestureLike(e: Event): e is Event & GestureLike {
  return (
    'scale' in e &&
    typeof e.scale === 'number' &&
    'clientX' in e &&
    typeof e.clientX === 'number' &&
    'clientY' in e &&
    typeof e.clientY === 'number'
  );
}

export interface InputHandlerOptions {
  toolManager?: ToolManager;
  toolContext?: ToolContext;
  historyRecorder?: HistoryRecorder;
  historyStack?: HistoryStack;
  fitToContent?: () => void;
  group?: () => void;
  ungroup?: () => void;
  toggleLock?: () => void;
  rotate?: (direction: RotateDirection) => void;
  openContextMenu?: (screenPos: Point, world: Point) => void;
  shortcuts?: ShortcutOptions;
  getCenteredWorld?: () => { x: number; y: number };
  clipboardHost?: ClipboardHost;
  panInertia?: boolean;
  /** Read at each flick; ignored when `panInertia` is given. */
  isMotionReduced?: () => boolean;
  /** True when the client point is on a selection handle, which wins over a live control. */
  isOnSelectionHandle?: (clientX: number, clientY: number) => boolean;
  /** Plain wheel scrolls the page and calls `onWheelPassThrough`; Ctrl/⌘+wheel and Safari gestures zoom. */
  embeddedWheel?: boolean;
  /** Plain wheel pans (`'pan'`, default) or zooms (`'zoom'`); Ctrl/⌘+wheel always zooms. */
  wheel?: 'pan' | 'zoom';
  onWheelPassThrough?: (e: WheelEvent) => void;
  /** A rejected pointerdown is ignored with all its later events. */
  acceptsPointer?: (e: PointerEvent) => boolean;
  actions: ActionRegistry;
  /** Called whenever a tool gesture starts or ends. */
  onToolGestureChange?: () => void;
  /** Called when the board handles a native paste event (KeyboardHandler.onPaste). */
  onBoardPaste?: () => void;
  /** A presentation is running or an overlay is open; keyboard navigation stands aside. */
  isKeyboardNavigationBlocked?: () => boolean;
  /** Shift+F10 / ContextMenu key; client coordinates; returns whether a menu opened. */
  openKeyboardContextMenu?: (clientPos: Point) => boolean;
}

export class InputHandler {
  private isPanning = false;
  private lastPointer = { x: 0, y: 0 };
  private spaceHeld = false;
  private activePointers = new Map<number, { x: number; y: number; type: string }>();
  /** Pointers whose down the board ignored; their later events are the browser's. */
  private readonly ignoredPointers = new Set<number>();
  private lastPinchDistance = 0;
  private lastPinchCenter = { x: 0, y: 0 };
  private toolManager: ToolManager | null;
  private toolContext: ToolContext | null;
  private historyRecorder: HistoryRecorder | null;
  private historyStack: HistoryStack | null;
  private toolTransactionId: number | null = null;
  private ownsToolTransaction = false;
  private isToolActive = false;
  /** Pointer that started the active tool gesture; only its up/cancel/leave may end it. */
  private toolPointerId: number | null = null;
  private lastPointerEvent: PointerEvent | null = null;
  private readonly inputFilter = new InputFilter();
  private deferredDown: PointerEvent | null = null;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private longPressStart: { x: number; y: number } | null = null;
  private readonly abortController = new AbortController();
  private readonly actions: KeyboardActions;
  private readonly clipboard: ClipboardBridge;
  private readonly keyboard: KeyboardHandler;
  private readonly navigation: KeyboardNavigation;
  private readonly scope: 'focus' | 'window';
  private readonly openContextMenu?: (screenPos: Point, world: Point) => void;
  private readonly panInertia: PanInertia;
  private readonly isOnSelectionHandle?: (clientX: number, clientY: number) => boolean;
  private coastStoppedByPointer = false;
  private readonly embeddedWheel: boolean;
  private readonly wheel: 'pan' | 'zoom';
  private readonly onWheelPassThrough?: (e: WheelEvent) => void;
  private readonly acceptsPointer?: (e: PointerEvent) => boolean;
  private readonly onToolGestureChange?: () => void;
  /** From touch events, which also count touches the board ignored or the browser took over. */
  private touchCount = 0;
  private lastGestureScale = 1;

  constructor(
    private readonly element: HTMLElement,
    private readonly camera: Camera,
    options: InputHandlerOptions,
  ) {
    this.toolManager = options.toolManager ?? null;
    this.toolContext = options.toolContext ?? null;
    this.historyRecorder = options.historyRecorder ?? null;
    this.historyStack = options.historyStack ?? null;
    this.actions = new KeyboardActions({
      getToolManager: () => this.toolManager,
      getToolContext: () => this.toolContext,
      getHistoryRecorder: () => this.historyRecorder,
      getHistoryStack: () => this.historyStack,
      isToolActive: () => this.isToolActive,
      fitToContent: options.fitToContent,
      group: options.group,
      ungroup: options.ungroup,
      toggleLock: options.toggleLock,
      rotate: options.rotate,
      getLastPointerWorld: () => this.lastPointerWorld(),
    });
    this.openContextMenu = options.openContextMenu;
    this.isOnSelectionHandle = options.isOnSelectionHandle;
    this.embeddedWheel = options.embeddedWheel ?? false;
    this.wheel = options.wheel ?? 'pan';
    this.onWheelPassThrough = options.onWheelPassThrough;
    this.acceptsPointer = options.acceptsPointer;
    this.onToolGestureChange = options.onToolGestureChange;
    this.panInertia = new PanInertia({
      pan: (dx, dy) => this.camera.pan(dx, dy),
      now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
      requestFrame: (cb) =>
        typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(cb) : 0,
      cancelFrame: (id) => {
        if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(id);
      },
      enabled: () => options.panInertia ?? !(options.isMotionReduced?.() ?? false),
    });
    this.scope = options.shortcuts?.scope ?? 'focus';
    this.clipboard = new ClipboardBridge({
      keyboardActions: this.actions,
      document,
      element: this.element,
      isDisabled: (action) => this.keyboard.shortcuts.getBindings()[action]?.length === 0,
      canInsertNow: () => {
        this.flushPendingHistory();
        return !this.isToolActive && (this.historyRecorder?.currentTransactionId ?? null) === null;
      },
      // Handlers built without a viewport have no inserters: only memory pastes take effect.
      host: options.clipboardHost ?? {
        elementRegistry: getDefaultElementRegistry(),
        claimsFile: () => false,
        insertElements: () => undefined,
        insertFiles: () => false,
        insertText: () => undefined,
      },
    });
    this.navigation = new KeyboardNavigation({
      element: this.element,
      camera: this.camera,
      getToolManager: () => this.toolManager,
      getToolContext: () => this.toolContext,
      isToolActive: () => this.isToolActive,
      isMotionReduced: options.isMotionReduced ?? (() => false),
      stopCameraMotion: () => this.panInertia.cancel(),
      isBlocked: options.isKeyboardNavigationBlocked ?? (() => false),
      isCycleBound: () => (this.keyboard.shortcuts.getBindings()['select.cycle']?.length ?? 0) > 0,
      openContextMenu: options.openKeyboardContextMenu,
    });
    this.keyboard = new KeyboardHandler({
      element: this.element,
      camera: this.camera,
      keyboardActions: this.actions,
      clipboard: this.clipboard,
      actions: options.actions,
      scope: this.scope,
      shortcuts: options.shortcuts,
      abortSignal: this.abortController.signal,
      getToolContext: () => this.toolContext,
      getActiveTool: () => this.toolManager?.activeTool ?? null,
      getLastPointerEvent: () => this.lastPointerEvent,
      setSpaceHeld: (v) => {
        this.spaceHeld = v;
      },
      getActivePointerCount: () => this.activePointers.size,
      dispatchToolHover: (e) => this.dispatchToolHover(e),
      getLastPointerWorld: () => this.lastPointerWorld(),
      getCenteredWorld: options.getCenteredWorld ?? (() => ({ x: 0, y: 0 })),
      onBoardPaste: options.onBoardPaste,
      navigation: this.navigation,
    });
    this.element.style.touchAction = 'none';
    this.element.tabIndex = 0;
    this.bind();
  }

  setToolManager(toolManager: ToolManager, toolContext: ToolContext): void {
    this.toolManager = toolManager;
    this.toolContext = toolContext;
  }

  flushPendingHistory(): void {
    this.actions.flushPendingNudge();
  }

  get shortcuts(): ShortcutsApi {
    return this.keyboard.shortcuts;
  }

  /** Matches an event against the current shortcut bindings. */
  matchShortcut(event: KeyboardEvent): string | null {
    return this.keyboard.matchShortcut(event);
  }

  addKeyboardScope(element: HTMLElement): () => void {
    return this.keyboard.addScope(element);
  }

  /**
   * True while the camera glides under pan inertia, and while the pointer
   * gesture that just stopped such a glide is still down. Passive observers use
   * it to ignore a gesture that was only meant to halt the coast.
   */
  isCameraCoasting(): boolean {
    return this.panInertia.isCoasting() || this.coastStoppedByPointer;
  }

  getLastPointerEvent(): PointerEvent | null {
    return this.lastPointerEvent;
  }

  /** Cancels any active pan inertia coast. */
  stopPanInertia(): void {
    this.panInertia.cancel();
  }

  destroy(): void {
    this.panInertia.cancel();
    this.coastStoppedByPointer = false;
    this.actions.dispose();
    this.navigation.dispose();
    this.abortController.abort();
    this.inputFilter.reset();
    this.cancelLongPress();
    this.deferredDown = null;
    this.lastPointerEvent = null;
    this.element.removeAttribute('tabindex');
  }

  private bind(): void {
    const opts = { signal: this.abortController.signal };

    this.element.addEventListener('wheel', this.onWheel, { ...opts, passive: false });
    this.element.addEventListener('pointerdown', this.onPointerDown, opts);
    this.element.addEventListener('pointermove', this.onPointerMove, opts);
    this.element.addEventListener('pointerup', this.onPointerUp, opts);
    this.element.addEventListener('pointerleave', this.onPointerLeave, opts);
    this.element.addEventListener('pointercancel', this.onPointerCancel, opts);
    this.element.addEventListener('lostpointercapture', this.onLostPointerCapture, opts);
    this.element.addEventListener('contextmenu', this.onContextMenu, opts);

    // A gesture whose up/cancel/leave never arrives (tab switch, iframe or OS
    // gesture stealing the pointer) would otherwise leave `activePointers`
    // populated forever, so the next single finger looks like a pinch and every
    // stroke is cancelled. Page-level abandon, mirroring `ElementActivation`.
    window.addEventListener('blur', this.onInterrupt, opts);
    document.addEventListener('visibilitychange', this.onInterrupt, opts);

    if (!this.embeddedWheel) return;
    this.element.addEventListener('gesturestart', this.onGesture, { ...opts, passive: false });
    this.element.addEventListener('gesturechange', this.onGesture, { ...opts, passive: false });
    for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) {
      this.element.addEventListener(type, this.onTouchCount, { ...opts, passive: true });
    }
  }

  private onWheel = (e: WheelEvent): void => {
    if (this.embeddedWheel && !e.ctrlKey && !e.metaKey) {
      this.onWheelPassThrough?.(e);
      return;
    }
    e.preventDefault();
    this.panInertia.cancel();
    const { dx, dy } = normalizeWheel(e, this.element.clientHeight);
    if (e.ctrlKey || e.metaKey || this.wheel === 'zoom') {
      const rect = this.element.getBoundingClientRect();
      this.camera.zoomAt(this.camera.zoom * wheelZoomFactor(dy), {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });
      return;
    }
    // Some browsers leave Shift+wheel as a vertical delta; treat it as horizontal.
    if (e.shiftKey && dx === 0) this.camera.pan(-dy, 0);
    else this.camera.pan(-dx, -dy);
  };

  private onTouchCount = (e: TouchEvent): void => {
    this.touchCount = e.touches.length;
  };

  // iOS also fires gesture events for two-finger touch, which the pointer path or the page owns.
  private onGesture = (e: Event): void => {
    if (this.touchCount > 0 || !isGestureLike(e)) return;
    e.preventDefault();
    if (e.type === 'gesturestart') {
      this.lastGestureScale = 1;
      return;
    }
    const rect = this.element.getBoundingClientRect();
    this.camera.zoomAt(this.camera.zoom * (e.scale / this.lastGestureScale), {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
    this.lastGestureScale = e.scale;
  };

  private onPointerDown = (e: PointerEvent): void => {
    // Palm rejection: a touch while a pen is down would otherwise pinch and cancel the pen.
    if (
      e.pointerType === 'touch' &&
      [...this.activePointers.values()].some((p) => p.type === 'pen')
    ) {
      this.ignoredPointers.add(e.pointerId);
      return;
    }
    if (this.acceptsPointer?.(e) === false) {
      this.ignoredPointers.add(e.pointerId);
      return;
    }
    // A reused pointerId means its earlier ignored press ended outside the wrapper.
    this.ignoredPointers.delete(e.pointerId);
    const onControl =
      isLiveControlTarget(e.target, this.element) &&
      !(this.isOnSelectionHandle?.(e.clientX, e.clientY) ?? false);
    // Mouse and pen are untracked: without wrapper capture their release may never arrive.
    if (onControl && e.pointerType !== 'touch') {
      this.ignoredPointers.add(e.pointerId);
      return;
    }
    if (onControl) {
      // Touch has implicit capture, so a control touch still counts toward two-finger navigation.
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      if (this.activePointers.size === 2) {
        this.startPinch();
        this.cancelToolIfActive(e);
      }
      return;
    }

    // A pointer landing on the canvas STOPS a coast, and the stop is recorded
    // before it happens. Passive observers (element activation) are registered
    // after this handler, so by the time they see the same pointerdown
    // `panInertia.isCoasting()` already reads false and a gesture whose only
    // purpose was to halt the glide would look like a deliberate tap. The flag
    // outlives the cancel until the gesture's last pointer is released.
    if (this.panInertia.isCoasting()) this.coastStoppedByPointer = true;
    this.panInertia.cancel();
    this.focusSelf();
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });

    this.element.setPointerCapture?.(e.pointerId);

    if (this.activePointers.size === 2) {
      this.cancelLongPress();
      this.startPinch();
      this.cancelToolIfActive(e);
      return;
    }

    if (e.button === MIDDLE_BUTTON || (e.button === 0 && this.spaceHeld)) {
      this.cancelLongPress();
      this.isPanning = true;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      return;
    }

    if (
      this.activePointers.size === 1 &&
      (e.button === 0 || e.pointerType === 'touch' || e.pointerType === 'pen')
    ) {
      const result = this.inputFilter.filterDown(e);
      if (result.action === 'suppress') return;
      if (result.action === 'defer') {
        this.deferredDown = e;
        this.startLongPress(e);
        return;
      }
      this.dispatchToolDown(e);
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.ignoredPointers.has(e.pointerId)) return;
    this.lastPointerEvent = e;

    if (this.activePointers.has(e.pointerId)) {
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    }

    if (this.activePointers.size >= 2) {
      this.handlePinchMove();
      return;
    }

    if (this.isPanning) {
      const dx = e.clientX - this.lastPointer.x;
      const dy = e.clientY - this.lastPointer.y;
      this.lastPointer = { x: e.clientX, y: e.clientY };
      this.camera.pan(dx, dy);
      this.panInertia.sample(dx, dy);
      return;
    }

    if (e.pointerType === 'pen' && !this.activePointers.has(e.pointerId)) {
      this.dispatchToolHover(e);
    } else if (this.isToolActive) {
      this.dispatchToolMove(e);
    } else if (this.deferredDown) {
      const result = this.inputFilter.filterMove(e);
      if (result.action === 'dispatch') {
        this.cancelLongPress();
        this.dispatchToolDown(this.deferredDown);
        this.deferredDown = null;
        this.dispatchToolMove(e);
      }
    } else if (this.activePointers.size === 0) {
      this.dispatchToolHover(e);
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.finishPointer(e, false);
  };

  private onPointerCancel = (e: PointerEvent): void => {
    this.finishPointer(e, true);
  };

  private finishPointer(e: PointerEvent, cancelled: boolean): void {
    if (this.ignoredPointers.delete(e.pointerId)) return;
    // Pointer events that never had a matching down must not mutate another
    // pointer's active or still-deferred gesture. Touch taps are deferred until
    // movement/up, so `isToolActive` alone does not own them yet.
    const foreignToolEnd =
      this.isToolActive && this.toolPointerId !== null && e.pointerId !== this.toolPointerId;
    const foreignDeferredEnd =
      this.deferredDown !== null && e.pointerId !== this.deferredDown.pointerId;
    if (!this.activePointers.has(e.pointerId) && (foreignToolEnd || foreignDeferredEnd)) return;

    this.cancelLongPress();
    try {
      this.element.releasePointerCapture(e.pointerId);
    } catch {
      // Already released (e.g., pointercancel fired first)
    }
    const removedActivePointer = this.activePointers.delete(e.pointerId);

    if (removedActivePointer && this.activePointers.size >= 2) {
      // Pointer membership may have changed the first-two navigation pair. Rebaseline before the
      // next move so the replacement pointer cannot produce a discontinuous pan or zoom.
      this.startPinch();
    } else if (this.activePointers.size < 2) {
      this.lastPinchDistance = 0;
      const remainingPointer = this.activePointers.values().next().value;
      if (remainingPointer && this.isPanning) {
        this.lastPointer = { ...remainingPointer };
      }
    }

    if (this.isPanning && this.activePointers.size === 0) {
      this.isPanning = false;
      this.panInertia.release();
    }

    // The gesture that stopped a coast is over once nothing is left down. If it
    // released into a new coast, `panInertia.isCoasting()` reports that instead.
    if (this.activePointers.size === 0) this.coastStoppedByPointer = false;

    const upResult = this.inputFilter.filterUp(e);

    if (this.isToolActive) {
      // A hovering pen leaving the canvas, or a pointer that never went down,
      // must not end another pointer's gesture.
      if (this.toolPointerId !== null && e.pointerId !== this.toolPointerId) return;
      if (cancelled) this.dispatchToolCancel(e);
      else this.dispatchToolUp(e);
      this.setToolActive(false);
      this.toolPointerId = null;
    } else if (this.deferredDown && upResult.pendingTap) {
      if (e.pointerId !== this.deferredDown.pointerId) return;
      // The press was still deferred when the pointer ended. Promote it so the
      // tool sees a complete gesture, but a CANCELLED promotion must abandon,
      // not commit: a tap the platform took away is not a tap the user made.
      this.dispatchToolDown(this.deferredDown);
      if (cancelled) this.dispatchToolCancel(e);
      else this.dispatchToolUp(e);
      this.deferredDown = null;
      this.setToolActive(false);
      this.toolPointerId = null;
    } else {
      this.deferredDown = null;
    }
  }

  /** Cancels touch-owned gestures as a pointercancel would; mouse and pen gestures continue. */
  cancelTouchGestures(): void {
    this.panInertia.cancel();
    this.cancelLongPress();
    const touchIds = [...this.activePointers]
      .filter(([, pointer]) => pointer.type === 'touch')
      .map(([id]) => id);
    if (touchIds.length === 0) return;

    const toolPointer =
      this.toolPointerId === null ? undefined : this.activePointers.get(this.toolPointerId);
    if (this.isToolActive && toolPointer?.type === 'touch') {
      this.dispatchToolCancel(
        new PointerEvent('pointercancel', {
          pointerType: 'touch',
          clientX: toolPointer.x,
          clientY: toolPointer.y,
        }),
      );
      this.setToolActive(false);
      this.toolPointerId = null;
    }
    if (this.deferredDown?.pointerType === 'touch') this.deferredDown = null;

    for (const id of touchIds) {
      this.activePointers.delete(id);
      this.ignoredPointers.add(id);
      try {
        this.element.releasePointerCapture(id);
      } catch {
        // Already released by the browser.
      }
    }
    this.lastPinchDistance = 0;
    const remaining = this.activePointers.values().next().value;
    if (remaining) {
      this.lastPointer = { x: remaining.x, y: remaining.y };
      return;
    }
    this.isPanning = false;
    this.coastStoppedByPointer = false;
  }

  get isToolGestureActive(): boolean {
    return this.isToolActive;
  }

  private setToolActive(active: boolean): void {
    if (this.isToolActive === active) return;
    this.isToolActive = active;
    this.onToolGestureChange?.();
  }

  hasClipboard(): boolean {
    return this.actions.hasClipboard();
  }

  insertElements(elements: CanvasElement[], anchor: Point): string[] {
    return this.actions.insertElements(elements, anchor);
  }

  private startPinch(): void {
    this.panInertia.cancel();
    this.cancelLongPress();
    this.inputFilter.reset();
    this.deferredDown = null;
    this.isPanning = true;
    const [a, b] = this.getPinchPoints();
    this.lastPinchDistance = this.distance(a, b);
    this.lastPinchCenter = this.midpoint(a, b);
    this.lastPointer = { ...this.lastPinchCenter };
  }

  private handlePinchMove(): void {
    const [a, b] = this.getPinchPoints();
    const dist = this.distance(a, b);
    const center = this.midpoint(a, b);

    if (this.lastPinchDistance > 0) {
      const scale = dist / this.lastPinchDistance;
      const newZoom = this.camera.zoom * scale;
      const rect = this.element.getBoundingClientRect();
      this.camera.zoomAt(newZoom, {
        x: center.x - rect.left,
        y: center.y - rect.top,
      });
    }

    const dx = center.x - this.lastPointer.x;
    const dy = center.y - this.lastPointer.y;
    this.camera.pan(dx, dy);
    this.panInertia.sample(dx, dy);

    this.lastPinchDistance = dist;
    this.lastPinchCenter = center;
    this.lastPointer = { ...center };
  }

  private getPinchPoints(): [{ x: number; y: number }, { x: number; y: number }] {
    const pts = [...this.activePointers.values()];
    return [pts[0] ?? { x: 0, y: 0 }, pts[1] ?? { x: 0, y: 0 }];
  }

  private distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  private midpoint(
    a: { x: number; y: number },
    b: { x: number; y: number },
  ): { x: number; y: number } {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  private lastPointerWorld(): { x: number; y: number } | null {
    const e = this.lastPointerEvent;
    if (!e) return null;
    const rect = this.element.getBoundingClientRect();
    return this.camera.screenToWorld({ x: e.clientX - rect.left, y: e.clientY - rect.top });
  }

  private onContextMenu = (e: MouseEvent): void => {
    if (isLiveControlTarget(e.target, this.element)) return;
    e.preventDefault();
    if (this.toolManager?.activeTool?.name !== 'select') return;
    const rect = this.element.getBoundingClientRect();
    const world = this.camera.screenToWorld({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    this.openContextMenu?.({ x: e.clientX, y: e.clientY }, world);
  };

  private onPointerLeave = (e: PointerEvent): void => {
    this.lastPointerEvent = null;
    if (!this.activePointers.has(e.pointerId)) return;
    this.onPointerUp(e);
  };

  private onInterrupt = (): void => {
    this.abandonGestures();
  };

  // Fired after a normal release too, but by then `finishPointer` has already
  // removed the pointer. Still-held means the platform took the pointer away.
  private onLostPointerCapture = (e: PointerEvent): void => {
    if (!this.activePointers.has(e.pointerId)) return;
    this.finishPointer(e, true);
  };

  private toPointerState(e: PointerEvent): PointerState {
    const rect = this.element.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      pressure: e.pressure,
      pointerType: e.pointerType === 'touch' || e.pointerType === 'pen' ? e.pointerType : 'mouse',
      shiftKey: e.shiftKey,
      altKey: e.altKey,
    };
  }

  private dispatchToolDown(e: PointerEvent): void {
    if (!this.toolManager || !this.toolContext) return;
    this.actions.flushPendingNudge();
    const recorder = this.historyRecorder;
    recorder?.begin();
    this.toolTransactionId = recorder?.currentTransactionId ?? null;
    this.ownsToolTransaction = recorder !== null;
    this.setToolActive(true);
    this.toolPointerId = e.pointerId;
    this.toolManager.handlePointerDown(this.toPointerState(e), this.toolContext);
  }

  private dispatchToolMove(e: PointerEvent): void {
    if (!this.toolManager || !this.toolContext) return;
    this.toolManager.handlePointerMove(this.toPointerState(e), this.toolContext);
  }

  private dispatchToolHover(e: PointerEvent): void {
    if (!this.toolManager?.activeTool || !this.toolContext) return;
    const tool = this.toolManager.activeTool;
    if (tool.onHover) {
      tool.onHover(this.toPointerState(e), this.toolContext);
    }
  }

  private dispatchToolUp(e: PointerEvent): void {
    if (!this.toolManager || !this.toolContext) return;
    this.toolManager.handlePointerUp(this.toPointerState(e), this.toolContext);
    this.commitToolTransaction();
  }

  private dispatchToolCancel(e: PointerEvent): void {
    if (!this.toolManager || !this.toolContext) return;
    this.toolManager.handlePointerCancel(this.toPointerState(e), this.toolContext);
    this.commitToolTransaction();
  }

  private commitToolTransaction(): void {
    const recorder = this.historyRecorder;
    if (!recorder || !this.ownsToolTransaction) return;
    if (
      this.toolTransactionId === null ||
      recorder.currentTransactionId === this.toolTransactionId
    ) {
      recorder.commit();
    }
    this.toolTransactionId = null;
    this.ownsToolTransaction = false;
  }

  private isInScope(): boolean {
    if (this.scope === 'window') return true;
    const active = document.activeElement;
    return active === this.element || this.element.contains(active);
  }

  private focusSelf(): void {
    if (this.scope !== 'focus' || this.isInScope()) return;
    this.element.focus({ preventScroll: true, focusVisible: false });
  }

  private cancelToolIfActive(e: PointerEvent): void {
    this.cancelLongPress();
    if (this.isToolActive) {
      this.dispatchToolCancel(e);
      this.setToolActive(false);
      this.toolPointerId = null;
    }
    this.deferredDown = null;
  }

  /**
   * Drops every held pointer and in-progress gesture. Used when the platform
   * stops delivering pointer events for pointers we still believe are down.
   */
  private abandonGestures(): void {
    this.cancelLongPress();
    if (this.isToolActive) {
      const e = this.lastPointerEvent ?? new PointerEvent('pointercancel');
      this.dispatchToolCancel(e);
      this.setToolActive(false);
      this.toolPointerId = null;
    }
    this.deferredDown = null;
    for (const pointerId of this.activePointers.keys()) {
      try {
        this.element.releasePointerCapture(pointerId);
      } catch {
        // Capture already gone; that is the case we are recovering from.
      }
    }
    this.activePointers.clear();
    this.ignoredPointers.clear();
    this.lastPinchDistance = 0;
    if (this.isPanning) {
      this.isPanning = false;
      this.panInertia.cancel();
    }
    this.inputFilter.reset();
    this.coastStoppedByPointer = false;
  }

  private startLongPress(e: PointerEvent): void {
    if (e.pointerType !== 'touch') return;
    if (this.toolManager?.activeTool?.name !== 'select') return;
    this.longPressStart = { x: e.clientX, y: e.clientY };
    this.longPressTimer = setTimeout(() => this.fireLongPress(), LONG_PRESS_MS);
  }

  private cancelLongPress(): void {
    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    this.longPressStart = null;
  }

  private fireLongPress(): void {
    this.longPressTimer = null;
    if (!this.deferredDown || this.activePointers.size !== 1 || this.isPanning) return;
    const start = this.longPressStart;
    if (!start) return;
    const rect = this.element.getBoundingClientRect();
    const world = this.camera.screenToWorld({ x: start.x - rect.left, y: start.y - rect.top });
    this.deferredDown = null;
    this.openContextMenu?.({ x: start.x, y: start.y }, world);
  }
}
