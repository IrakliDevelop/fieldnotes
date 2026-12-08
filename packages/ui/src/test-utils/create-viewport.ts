import { Viewport, createDefaultTools } from '@fieldnotes/core';
import type { ViewportOptions } from '@fieldnotes/core';

const made: { viewport: Viewport; container: HTMLDivElement }[] = [];

/** A real Viewport on a container appended to document.body. */
export function createViewport(options?: ViewportOptions): Viewport {
  const container = document.createElement('div');
  document.body.append(container);
  const viewport = new Viewport(container, { tools: createDefaultTools(), ...options });
  made.push({ viewport, container });
  return viewport;
}

/** Destroys and removes everything createViewport made; call from afterEach. */
export function destroyViewports(): void {
  for (const { viewport, container } of made.splice(0)) {
    viewport.destroy();
    container.remove();
  }
}
