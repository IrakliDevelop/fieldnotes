import type { Size } from '../core/types';
import type { Tool, ToolContext, PointerState } from './types';
import { createImage } from '../elements/element-factory';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';

export interface ImageToolOptions {
  size?: Size;
}

export class ImageTool implements Tool {
  readonly name = 'image';
  readonly label = DEFAULT_BOARD_STRINGS.tools.image;
  readonly icon = 'image';
  private size: Size;
  private src: string | null = null;

  constructor(options: ImageToolOptions = {}) {
    this.size = options.size ?? { w: 300, h: 200 };
  }

  setSrc(src: string): void {
    this.src = src;
  }

  onPointerDown(_state: PointerState, _ctx: ToolContext): void {
    // No action on pointer down — image is placed on pointer up
  }

  onPointerMove(_state: PointerState, _ctx: ToolContext): void {
    // No action on pointer move
  }

  onPointerUp(state: PointerState, ctx: ToolContext): void {
    if (!this.src) return;

    const world = ctx.camera.screenToWorld({ x: state.x, y: state.y });
    const cs = ctx.constraintService;
    const snapped = cs?.isActive ? cs.constrainPoint(world) : world;
    const image = createImage({
      position: {
        x: snapped.x - this.size.w / 2,
        y: snapped.y - this.size.h / 2,
      },
      size: { ...this.size },
      src: this.src,
      layerId: ctx.activeLayerId ?? '',
    });
    ctx.store.add(image);
    ctx.requestRender();

    this.src = null;
    ctx.switchTool?.('select');
  }

  /** Placement happens on pointer up; a cancelled gesture must not place anything. */
  onPointerCancel(_state: PointerState, _ctx: ToolContext): void {
    // Intentionally empty: without this, ToolManager falls back to onPointerUp.
  }
}
