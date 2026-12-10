import type { Viewport } from './viewport';
import { MinimapController } from './minimap-controller';
import type { MinimapControllerOptions } from './minimap-controller';
import type { ResolvedTheme } from './theme';

const WIDTH = 200;
const HEIGHT = 140;
const MARGIN = 16;

/**
 * Built-in bottom, inline-end minimap installed by `minimapFeature()`. Thin DOM
 * wrapper over `MinimapController`, which owns rendering, invalidation, and
 * tap/drag navigation.
 */
export class Minimap {
  private readonly canvas: HTMLCanvasElement;
  private readonly controller: MinimapController;

  constructor(
    container: HTMLElement,
    viewport: Viewport,
    controllerOptions?: MinimapControllerOptions,
  ) {
    const canvas = document.createElement('canvas');
    Object.assign(canvas.style, {
      position: 'absolute',
      insetInlineEnd: `${MARGIN}px`,
      bottom: `${MARGIN}px`,
      width: `${WIDTH}px`,
      height: `${HEIGHT}px`,
      background: 'rgba(255,255,255,0.85)',
      border: '1px solid rgba(0,0,0,0.15)',
      borderRadius: '4px',
      zIndex: '10',
    });
    canvas.dataset.fieldnotesMinimap = 'true';
    container.appendChild(canvas);
    this.canvas = canvas;
    this.setTheme(viewport.getTheme());
    this.controller = new MinimapController(viewport, canvas, {
      width: WIDTH,
      height: HEIGHT,
      ...controllerOptions,
    });
  }

  setTheme(theme: ResolvedTheme): void {
    this.canvas.style.background = theme.tokens.minimapBackground;
    this.canvas.style.border = `1px solid ${theme.tokens.minimapBorder}`;
  }

  scheduleDraw(): void {
    this.controller.requestDraw();
  }

  invalidateScene(): void {
    this.controller.invalidateScene();
  }

  destroy(): void {
    this.controller.dispose();
    this.canvas.remove();
  }
}
