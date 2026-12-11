import type { LibraryItem, Point, Viewport } from '@fieldnotes/core';

const START_DISTANCE = 4;
const TOUCH_SLOP = 8;
const TOUCH_DELAY_MS = 300;
const GHOST_SIZE = 72;

export interface LibraryDragOptions {
  /** The ghost's image URL; '' leaves it blank. */
  thumbnail(item: LibraryItem): Promise<string>;
  onStart(): void;
  /** Every press ends here once; `started` is false for a press that stayed a click. */
  onEnd(started: boolean): void;
}

export interface LibraryDrag {
  /** Attach before the button's own click listener, so a drag's click is swallowed first. */
  attach(button: HTMLButtonElement, item: LibraryItem, onDrop: (at: Point) => void): void;
  /** Call on any pointerdown in the panel: a new press means a swallowed click never came. */
  releaseClick(): void;
  /** True from pointerdown until the press or drag ends. */
  readonly pressing: boolean;
  /** True while a grid touchmove must not scroll: a pen press or a started touch drag. */
  readonly holdsScroll: boolean;
  destroy(): void;
}

interface Press {
  pointerId: number;
  pointerType: string;
  button: HTMLButtonElement;
  item: LibraryItem;
  onDrop: (at: Point) => void;
  x: number;
  y: number;
  ghost: HTMLImageElement | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** A touch that moved past the slop: it never drags and never clicks. */
  abandoned: boolean;
}

const canPick = (node: Node): node is Document | ShadowRoot => 'elementFromPoint' in node;

/** Drags library items from their buttons onto the board under a ghost thumbnail. */
export function createLibraryDrag(viewport: Viewport, options: LibraryDragOptions): LibraryDrag {
  let press: Press | null = null;
  let swallow: HTMLButtonElement | null = null;

  // Client coordinates are physical, so the ghost uses left and top, not logical insets.
  const place = (ghost: HTMLImageElement, x: number, y: number) => {
    ghost.style.left = `${x - GHOST_SIZE / 2}px`;
    ghost.style.top = `${y - GHOST_SIZE / 2}px`;
  };

  const start = (current: Press, x: number, y: number) => {
    const doc = current.button.ownerDocument;
    const ghost = doc.createElement('img');
    ghost.alt = '';
    ghost.draggable = false;
    // Inline only: no stylesheet reaches body when the editor sits in a shadow root.
    Object.assign(ghost.style, {
      position: 'fixed',
      width: `${GHOST_SIZE}px`,
      height: `${GHOST_SIZE}px`,
      opacity: '0.8',
      pointerEvents: 'none',
      zIndex: '2147483647',
    });
    place(ghost, x, y);
    void options.thumbnail(current.item).then((src) => {
      if (src) ghost.src = src;
    });
    doc.body.append(ghost);
    current.ghost = ghost;
    options.onStart();
  };

  const worldPoint = (x: number, y: number): Point | null => {
    const wrapper = viewport.domLayer.parentElement;
    if (!wrapper) return null;
    const root = wrapper.getRootNode();
    const target = canPick(root) ? root.elementFromPoint(x, y) : null;
    if (!target || !wrapper.contains(target) || target.closest('.fieldnotes-ui')) return null;
    const rect = wrapper.getBoundingClientRect();
    return viewport.camera.screenToWorld({ x: x - rect.left, y: y - rect.top });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !press?.ghost) return;
    // Core's select.none must not also run.
    event.preventDefault();
    event.stopPropagation();
    end(null);
  };
  const onOtherPointer = (event: PointerEvent) => {
    if (event.pointerId !== press?.pointerId) end(null);
  };
  const onContextMenu = (event: Event) => event.preventDefault();

  const end = (drop: { x: number; y: number } | null) => {
    if (!press) return;
    const { button, ghost, onDrop, timer, abandoned } = press;
    press = null;
    clearTimeout(timer);
    const doc = button.ownerDocument;
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('pointerdown', onOtherPointer, true);
    doc.removeEventListener('contextmenu', onContextMenu, true);
    // The pointer click this press may still produce lands on its button.
    if (ghost || abandoned) swallow = button;
    if (!ghost) {
      options.onEnd(false);
      return;
    }
    ghost.remove();
    const at = drop && worldPoint(drop.x, drop.y);
    if (at) onDrop(at);
    options.onEnd(true);
  };

  return {
    attach(button, item, onDrop) {
      button.addEventListener('click', (event) => {
        // detail 0 is Enter or Space, never the press's click.
        if (swallow !== button || event.detail === 0) return;
        swallow = null;
        event.stopImmediatePropagation();
      });
      button.addEventListener('pointerdown', (event) => {
        if (press || !event.isPrimary || event.button !== 0) return;
        button.setPointerCapture(event.pointerId);
        const next: Press = {
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          button,
          item,
          onDrop,
          x: event.clientX,
          y: event.clientY,
          ghost: null,
          timer: undefined,
          abandoned: false,
        };
        if (next.pointerType === 'touch') {
          next.timer = setTimeout(() => start(next, next.x, next.y), TOUCH_DELAY_MS);
        }
        press = next;
        const doc = button.ownerDocument;
        doc.addEventListener('keydown', onKeyDown, true);
        doc.addEventListener('pointerdown', onOtherPointer, true);
        doc.addEventListener('contextmenu', onContextMenu, true);
      });
      button.addEventListener('pointermove', (event) => {
        if (event.pointerId !== press?.pointerId) return;
        const { clientX: x, clientY: y } = event;
        if (press.ghost) {
          place(press.ghost, x, y);
          return;
        }
        const moved = Math.hypot(x - press.x, y - press.y);
        // A moving finger scrolls the grid, so touch never starts a drag by movement.
        if (press.pointerType === 'touch') {
          if (moved <= TOUCH_SLOP) return;
          clearTimeout(press.timer);
          press.abandoned = true;
          return;
        }
        if (moved >= START_DISTANCE) start(press, x, y);
      });
      button.addEventListener('pointerup', (event) => {
        if (event.pointerId === press?.pointerId) end({ x: event.clientX, y: event.clientY });
      });
      const cancel = (event: PointerEvent) => {
        if (event.pointerId === press?.pointerId) end(null);
      };
      button.addEventListener('pointercancel', cancel);
      button.addEventListener('lostpointercapture', cancel);
    },
    get pressing() {
      return press !== null;
    },
    get holdsScroll() {
      return press !== null && (press.pointerType === 'pen' || press.ghost !== null);
    },
    releaseClick: () => {
      swallow = null;
    },
    destroy: () => {
      end(null);
      swallow = null;
    },
  };
}
