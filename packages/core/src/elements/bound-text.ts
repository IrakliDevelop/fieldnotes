import type { Bounds } from '../core/types';
import { getArrowLabelAnchor, getArrowMidpoint } from './arrow-geometry';
import type { ArrowEndBounds } from './arrow-geometry';
import { createText } from './element-factory';
import { getDefaultElementRegistry } from './default-registry';
import { compareElementOrder } from './element-hierarchy';
import type { ElementStore } from './element-store';
import type { ElementRegistry } from './element-registry';
import { isNoteContentEmpty, sanitizeNoteHtml } from './note-sanitizer';
import { measureText } from './text-measure';
import type { ArrowElement, CanvasElement, ShapeElement, TextElement } from './types';

export const BOUND_TEXT_PADDING = 8;

type BoundTextShape = ShapeElement & { readonly shape: 'rectangle' | 'ellipse' | 'diamond' };

/** An element that can hold bound text: an arrow, a rectangle, an ellipse, a diamond, or an extension whose definition returns a `boundTextLayout`. */
export type BoundTextContainer =
  BoundTextShape | ArrowElement | Extract<CanvasElement, { type: 'extension' }>;

/** Options for `createBoundText`; `layerId` defaults to the container's layer. */
export interface CreateBoundTextOptions {
  readonly text?: string;
  readonly fontSize?: number;
  readonly color?: string;
  readonly layerId?: string;
  readonly index?: string;
  readonly version?: number;
}

/** Returns whether an element can hold bound text: an arrow, a rectangle, an ellipse, a diamond, or an extension whose `boundTextLayout` returns a layout. */
export function isBoundTextContainer(
  element: CanvasElement,
  registry: ElementRegistry,
): element is BoundTextContainer {
  if (element.type === 'arrow') return true;
  if (element.type === 'shape')
    return (
      element.shape === 'rectangle' || element.shape === 'ellipse' || element.shape === 'diamond'
    );
  if (element.type !== 'extension') return false;
  const layout = registry.getAdapter(element.extensionType)?.boundTextLayout?.(element);
  return layout !== null && layout !== undefined;
}

/** Returns the container's bound text element, or `undefined` when it has none. */
export function getBoundText(
  container: CanvasElement,
  store: ElementStore,
): TextElement | undefined {
  if (!isBoundTextContainer(container, store.elementRegistry)) return undefined;
  return store
    .getChildren(container.id)
    .find(
      (element): element is TextElement =>
        element.type === 'text' &&
        element.parentId === container.id &&
        element.containerId === container.id,
    );
}

/** Returns the matching container id for a bound text element. */
export function getBoundTextContainerId(element: CanvasElement): string | undefined {
  if (element.type !== 'text' || !element.containerId) return undefined;
  return element.parentId === element.containerId ? element.containerId : undefined;
}

export function findBoundText(
  container: BoundTextContainer,
  elements: readonly CanvasElement[],
): TextElement | undefined {
  return elements
    .filter(
      (element): element is TextElement =>
        element.type === 'text' &&
        element.parentId === container.id &&
        element.containerId === container.id,
    )
    .sort(compareElementOrder)[0];
}

function withMinimumWidth(box: Bounds): Bounds {
  if (box.w >= 16) return box;
  return { ...box, x: box.x - (16 - box.w) / 2, w: 16 };
}

function shapeBox(shape: BoundTextShape): Bounds {
  const { x, y } = shape.position;
  if (shape.shape === 'rectangle') {
    return withMinimumWidth({
      x: x + BOUND_TEXT_PADDING,
      y: y + BOUND_TEXT_PADDING,
      w: shape.size.w - BOUND_TEXT_PADDING * 2,
      h: Math.max(0, shape.size.h - BOUND_TEXT_PADDING * 2),
    });
  }
  if (shape.shape === 'diamond') {
    const { w, h } = shape.size;
    return withMinimumWidth({ x: x + w / 4, y: y + h / 4, w: w / 2, h: h / 2 });
  }
  const factor = Math.SQRT1_2;
  const w = shape.size.w * factor;
  const h = shape.size.h * factor;
  return withMinimumWidth({ x: x + (shape.size.w - w) / 2, y: y + (shape.size.h - h) / 2, w, h });
}

function shapeMinHeight(shape: BoundTextShape, textHeight: number): number {
  if (shape.shape === 'ellipse') return textHeight * Math.SQRT2;
  // The inscribed box is half the diamond's height, so it holds the text plus the padding.
  if (shape.shape === 'diamond') return 2 * textHeight + BOUND_TEXT_PADDING * 2;
  return textHeight + BOUND_TEXT_PADDING * 2;
}

export function getBoundTextBox(
  container: BoundTextContainer,
  registry: ElementRegistry,
  resolveBounds: (id: string) => ArrowEndBounds | null,
): Bounds {
  if (container.type === 'shape') return shapeBox(container);
  if (container.type === 'arrow') {
    const point = getArrowLabelAnchor(container, resolveBounds);
    return { x: point.x, y: point.y, w: 0, h: 0 };
  }
  const box = registry.getAdapter(container.extensionType)?.boundTextLayout?.(container)?.box;
  return withMinimumWidth(box ?? { x: container.position.x, y: container.position.y, w: 16, h: 0 });
}

export function getBoundTextMinHeight(
  container: BoundTextContainer,
  text: TextElement,
  registry: ElementRegistry,
  candidateWidth: number,
): number {
  const currentWidth = getBoundTextBox(container, registry, () => null).w;
  if (container.type === 'arrow' || !container.size) return text.size.h;
  const candidate = {
    ...container,
    size: { ...container.size, w: candidateWidth },
  };
  const candidateInnerWidth = getBoundTextBox(candidate, registry, () => null).w;
  const height =
    Math.abs(currentWidth - candidateInnerWidth) < 1e-6
      ? text.size.h
      : measureText(text.text, text.fontSize, candidateInnerWidth).h;
  return container.type === 'shape' ? shapeMinHeight(container, height) : height;
}

export function layoutBoundText(
  container: BoundTextContainer,
  text: TextElement,
  options: {
    readonly registry: ElementRegistry;
    readonly resolveBounds: (id: string) => ArrowEndBounds | null;
    readonly remeasure: boolean;
  },
): { text: Partial<TextElement> | null; container: Partial<BoundTextContainer> | null } {
  let current = container;
  let box = getBoundTextBox(current, options.registry, options.resolveBounds);
  let measured: Bounds;
  if (current.type === 'arrow') {
    measured = options.remeasure
      ? { x: 0, y: 0, ...measureText(text.text, text.fontSize, null) }
      : { x: 0, y: 0, ...text.size };
  } else {
    measured =
      options.remeasure === false
        ? { x: 0, y: 0, w: box.w, h: text.size.h }
        : { x: 0, y: 0, ...measureText(text.text, text.fontSize, box.w) };
  }
  const width =
    current.type === 'arrow' ? (options.remeasure ? Math.max(24, measured.w) : measured.w) : box.w;
  const height = measured.h;
  let containerPatch: Partial<BoundTextContainer> | null = null;
  if (!isNoteContentEmpty(text.text) && current.type === 'shape') {
    const delta = Math.max(0, shapeMinHeight(current, height) - current.size.h);
    if (delta > 1e-6) {
      const rotation = current.rotation ?? 0;
      const offsetX = (-Math.sin(rotation) * delta) / 2;
      const offsetY = ((Math.cos(rotation) - 1) * delta) / 2;
      const grownShape = {
        ...current,
        size: { w: current.size.w, h: current.size.h + delta },
        position: { x: current.position.x + offsetX, y: current.position.y + offsetY },
      };
      containerPatch = { size: grownShape.size, position: grownShape.position };
      current = grownShape;
      box = getBoundTextBox(current, options.registry, options.resolveBounds);
    }
  } else if (
    !isNoteContentEmpty(text.text) &&
    current.type === 'extension' &&
    height > box.h + 1e-6
  ) {
    const layout = options.registry.getAdapter(current.extensionType)?.boundTextLayout?.(current);
    const grown = layout?.grow?.(current, height);
    if (grown && grown !== current) {
      const grownBox = getBoundTextBox(grown, options.registry, options.resolveBounds);
      if (grownBox.h >= box.h) {
        containerPatch = grown;
        current = grown;
        box = grownBox;
        if (Math.abs(box.w - width) > 1e-6)
          measured = { x: 0, y: 0, ...measureText(text.text, text.fontSize, box.w) };
      }
    }
  }
  const nextWidth = current.type === 'arrow' ? width : box.w;
  const nextHeight = current.type === 'arrow' ? height : measured.h;
  const position =
    current.type === 'arrow'
      ? { x: box.x - nextWidth / 2, y: box.y - nextHeight / 2 }
      : { x: box.x + (box.w - nextWidth) / 2, y: box.y + (box.h - nextHeight) / 2 };
  const rotation = current.type === 'shape' && current.rotation ? current.rotation : undefined;
  const textPatch: Partial<TextElement> = {
    position,
    size: { w: nextWidth, h: nextHeight },
    ...(rotation === undefined ? { rotation: undefined } : { rotation }),
  };
  return { text: textPatch, container: containerPatch };
}

/** Creates a text element bound to `container`, centred in a shape or at an arrow's midpoint. Add it with `store.add` inside `viewport.transaction`, or call `viewport.setBoundText` instead. */
export function createBoundText(
  container: BoundTextContainer,
  options: CreateBoundTextOptions = {},
  registry: ElementRegistry = getDefaultElementRegistry(),
): TextElement {
  return layoutNewBoundText(container, options, registry).text;
}

/** Bound text laid out in `container`, and the container patch that layout grew (null when none). */
export function layoutNewBoundText(
  container: BoundTextContainer,
  options: CreateBoundTextOptions,
  registry: ElementRegistry,
  resolveBounds: (id: string) => ArrowEndBounds | null = () => null,
): { text: TextElement; container: Partial<BoundTextContainer> | null } {
  const arrow = container.type === 'arrow';
  const point = arrow
    ? getArrowMidpoint(container.from, container.to, container.bend)
    : container.type === 'shape'
      ? {
          x: container.position.x + container.size.w / 2,
          y: container.position.y + container.size.h / 2,
        }
      : container.position;
  const text = createText({
    position: point,
    text: sanitizeNoteHtml(options.text ?? ''),
    fontSize: options.fontSize ?? (arrow ? 14 : 16),
    color: options.color ?? '#1a1a1a',
    layerId: options.layerId ?? container.layerId,
    index: options.index,
    version: options.version,
    parentId: container.id,
    containerId: container.id,
    textAlign: 'center',
    wrap: !arrow,
    autoResize: true,
  });
  const result = layoutBoundText(container, text, { registry, resolveBounds, remeasure: true });
  return { text: result.text ? { ...text, ...result.text } : text, container: result.container };
}

export interface BoundTextWriteDeps {
  readonly store: ElementStore;
  readonly registry: ElementRegistry;
  isLayerLocked(layerId: string): boolean;
  transaction(run: () => void): void;
  requestRender(): void;
}

export function writeBoundText(
  containerId: string,
  html: string,
  deps: BoundTextWriteDeps,
): string | undefined {
  const { store } = deps;
  const container = store.getById(containerId);
  if (!container || !isBoundTextContainer(container, deps.registry)) return undefined;
  if (container.locked || deps.isLayerLocked(container.layerId)) return undefined;
  const existing = getBoundText(container, store);
  deps.transaction(() => {
    if (container.type === 'arrow' && container.label) {
      store.update(container.id, { label: undefined });
    }
    if (isNoteContentEmpty(html)) {
      if (existing) store.remove(existing.id);
      return;
    }
    if (existing) {
      store.update(existing.id, { text: html });
    } else {
      const text = createBoundText(container, { text: html }, deps.registry);
      store.add(text);
    }
  });
  deps.requestRender();
  return getBoundText(container, store)?.id;
}
