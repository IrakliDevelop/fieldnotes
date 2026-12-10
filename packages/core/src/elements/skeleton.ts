import type { BoardStrings } from '../canvas/board-strings';
import { generateNKeysBetween } from '../core/fractional-index';
import type { Point } from '../core/types';
import { isBoundTextContainer, layoutNewBoundText } from './bound-text';
import { createId } from './create-id';
import { getDefaultElementRegistry } from './default-registry';
import { createImage, createNote, createShape, createStroke, createText } from './element-factory';
import type { ElementRegistry } from './element-registry';
import { escapePlainTextHtml, isNoteContentEmpty, sanitizeNoteHtml } from './note-sanitizer';
import { measureText } from './text-measure';
import type { ArrowStrokeStyle, BaseElement, CanvasElement, ShapeKind } from './types';

/** An arrow end: a world point, or `{ id }` naming another skeleton to bind to. */
export type SkeletonEnd = Point | { readonly id: string };

/** Bound text on a shape or an arrow. */
export interface SkeletonLabel {
  readonly text: string;
  readonly html?: boolean;
  readonly fontSize?: number;
  readonly color?: string;
}

interface SkeletonBase {
  readonly x: number;
  readonly y: number;
  /** A local name other skeletons refer to; never the element's id. */
  readonly id?: string;
  /** Skeletons with the same string form one group. */
  readonly group?: string;
  /** Radians, clockwise; ignored on frames. */
  readonly rotation?: number;
  readonly locked?: boolean;
  readonly link?: string;
}

/** A sticky note to build. */
export interface NoteSkeleton extends SkeletonBase {
  readonly type: 'note';
  readonly text?: string;
  readonly html?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly backgroundColor?: string;
  readonly textColor?: string;
  readonly fontSize?: number;
}

/** A text element to build. */
export interface TextSkeleton extends SkeletonBase {
  readonly type: 'text';
  readonly text: string;
  readonly html?: boolean;
  readonly fontSize?: number;
  readonly color?: string;
  readonly textAlign?: 'left' | 'center' | 'right';
  /** Wraps at this width; absent sizes the text to its longest line. */
  readonly width?: number;
}

/** A shape to build. */
export interface ShapeSkeleton extends SkeletonBase {
  readonly type: 'shape';
  readonly shape?: ShapeKind;
  readonly width?: number;
  readonly height?: number;
  readonly strokeColor?: string;
  readonly strokeWidth?: number;
  readonly fillColor?: string;
  /** Line only: the segment runs bottom-left to top-right. */
  readonly flip?: boolean;
  readonly label?: string | SkeletonLabel;
}

/** An arrow to build. */
export interface ArrowSkeleton extends Omit<SkeletonBase, 'x' | 'y' | 'rotation'> {
  readonly type: 'arrow';
  readonly from: SkeletonEnd;
  readonly to: SkeletonEnd;
  readonly label?: string | SkeletonLabel;
  readonly bend?: number;
  readonly routing?: 'bezier' | 'elbow';
  readonly color?: string;
  readonly width?: number;
  readonly strokeStyle?: ArrowStrokeStyle;
}

/** A frame to build. */
export interface FrameSkeleton extends SkeletonBase {
  readonly type: 'frame';
  readonly title?: string;
  readonly color?: string;
  readonly children?: readonly string[];
  /** Both or neither; neither fits the children with 24 px padding. */
  readonly width?: number;
  readonly height?: number;
}

/** An image to build. */
export interface ImageSkeleton extends SkeletonBase {
  readonly type: 'image';
  readonly src: string;
  readonly width?: number;
  readonly height?: number;
  readonly alt?: string;
}

/** A pen stroke to build. */
export interface StrokeSkeleton extends SkeletonBase {
  readonly type: 'stroke';
  /** Relative to `x`, `y`; pressure defaults to 0.5. */
  readonly points: readonly {
    readonly x: number;
    readonly y: number;
    readonly pressure?: number;
  }[];
  readonly color?: string;
  readonly width?: number;
  readonly opacity?: number;
}

/** A plain description of one element for `buildElements`. */
export type ElementSkeleton =
  | NoteSkeleton
  | TextSkeleton
  | ShapeSkeleton
  | ArrowSkeleton
  | FrameSkeleton
  | ImageSkeleton
  | StrokeSkeleton;

/** Options for `buildElements`. */
export interface BuildElementsOptions {
  readonly registry?: ElementRegistry;
  /** Default names (a frame's title). */
  readonly strings?: BoardStrings;
}

type BaseFields = Partial<Pick<BaseElement, 'rotation' | 'locked' | 'link' | 'groupId'>>;
type Buildable = NoteSkeleton | TextSkeleton | ShapeSkeleton | ImageSkeleton | StrokeSkeleton;

const FINITE = 'must be a finite number';
const NON_NEGATIVE = 'must be a non-negative number';
const isNonNegative = (value: number) => Number.isFinite(value) && value >= 0;
const isPositive = (value: number) => Number.isFinite(value) && value > 0;
const isUnit = (value: number) => value >= 0 && value <= 1;

function fail(index: number, reason: string): never {
  throw new Error(`Skeleton ${index}: ${reason}`);
}

function validate(skeleton: ElementSkeleton, index: number): Buildable {
  const check = (
    field: string,
    value: unknown,
    ok: (value: number) => boolean,
    reason: string,
  ): void => {
    if (value !== undefined && !(typeof value === 'number' && ok(value)))
      fail(index, `${field} ${reason}`);
  };
  const finite = (field: string, value: unknown): void => {
    if (!Number.isFinite(value)) fail(index, `${field} ${FINITE}`);
  };
  if (!isBuildable(skeleton)) fail(index, `unknown type "${String(skeleton.type)}"`);
  finite('x', skeleton.x);
  finite('y', skeleton.y);
  check('rotation', skeleton.rotation, Number.isFinite, FINITE);
  if (skeleton.type !== 'stroke') {
    check('width', skeleton.width, isNonNegative, NON_NEGATIVE);
    if (skeleton.type !== 'text') check('height', skeleton.height, isNonNegative, NON_NEGATIVE);
  }
  if (skeleton.type === 'note' || skeleton.type === 'text')
    check('fontSize', skeleton.fontSize, isPositive, 'must be positive');
  if (skeleton.type === 'shape') {
    check('strokeWidth', skeleton.strokeWidth, isNonNegative, NON_NEGATIVE);
    if (skeleton.label !== undefined && skeleton.shape === 'line')
      fail(index, 'a line cannot have a label');
    if (typeof skeleton.label === 'object')
      check('fontSize', skeleton.label.fontSize, isPositive, 'must be positive');
  }
  if (skeleton.type === 'stroke') {
    check('width', skeleton.width, isNonNegative, NON_NEGATIVE);
    check('opacity', skeleton.opacity, isUnit, 'must be between 0 and 1');
    if (skeleton.points.length < 2) fail(index, 'a stroke needs at least two points');
    for (const point of skeleton.points) {
      finite('x', point.x);
      finite('y', point.y);
      check('pressure', point.pressure, Number.isFinite, FINITE);
      check('pressure', point.pressure, isUnit, 'must be between 0 and 1');
    }
  }
  return skeleton;
}

function isBuildable(skeleton: ElementSkeleton): skeleton is Buildable {
  return ['note', 'text', 'shape', 'image', 'stroke'].includes(skeleton.type);
}

function toHtml(text: string, html: boolean | undefined): string {
  if (html) return sanitizeNoteHtml(text);
  return text.replace(/\r\n?/g, '\n').split('\n').map(escapePlainTextHtml).join('<br>');
}

function build(skeleton: Buildable, base: BaseFields, registry: ElementRegistry): CanvasElement[] {
  const position = { x: skeleton.x, y: skeleton.y };
  switch (skeleton.type) {
    case 'note':
      return [
        {
          ...createNote({
            position,
            size: { w: skeleton.width ?? 200, h: skeleton.height ?? 100 },
            text: toHtml(skeleton.text ?? '', skeleton.html),
            backgroundColor: skeleton.backgroundColor,
            textColor: skeleton.textColor,
            fontSize: skeleton.fontSize,
          }),
          ...base,
        },
      ];
    case 'text': {
      const html = toHtml(skeleton.text, skeleton.html);
      const fontSize = skeleton.fontSize ?? 16;
      const { width } = skeleton;
      const size =
        width === undefined
          ? measureText(html, fontSize, null)
          : { w: width, h: measureText(html, fontSize, width).h };
      const text = createText({
        position,
        size,
        text: html,
        fontSize,
        color: skeleton.color,
        textAlign: skeleton.textAlign,
        wrap: width !== undefined,
        autoResize: true,
      });
      return [{ ...text, ...base }];
    }
    case 'shape': {
      const shape = {
        ...createShape({
          position,
          size: { w: skeleton.width ?? 100, h: skeleton.height ?? 100 },
          shape: skeleton.shape,
          strokeColor: skeleton.strokeColor,
          strokeWidth: skeleton.strokeWidth,
          fillColor: skeleton.fillColor,
          flip: skeleton.shape === 'line' ? skeleton.flip : undefined,
        }),
        ...base,
      };
      if (skeleton.label === undefined || !isBoundTextContainer(shape, registry)) return [shape];
      const label = typeof skeleton.label === 'string' ? { text: skeleton.label } : skeleton.label;
      const html = toHtml(label.text, label.html);
      // An empty label leaves no bound text, as clearing it while typing does.
      if (isNoteContentEmpty(html)) return [shape];
      const laid = layoutNewBoundText(
        shape,
        { text: html, fontSize: label.fontSize, color: label.color },
        registry,
      );
      // The store skips label derivation on replay, so the built shape carries its growth.
      return [Object.assign({}, shape, laid.container), laid.text];
    }
    case 'image': {
      const image = createImage({
        position,
        size: { w: skeleton.width ?? 300, h: skeleton.height ?? 200 },
        src: skeleton.src,
      });
      return [{ ...image, ...(skeleton.alt ? { alt: skeleton.alt } : {}), ...base }];
    }
    case 'stroke':
      return [
        {
          ...createStroke({
            position,
            points: skeleton.points.map((p) => ({ x: p.x, y: p.y, pressure: p.pressure ?? 0.5 })),
            color: skeleton.color,
            width: skeleton.width,
            opacity: skeleton.opacity,
          }),
          ...base,
        },
      ];
  }
}

/**
 * Builds linked elements without a board; throws `Skeleton <index>: <reason>` before building
 * anything. Needs `DOMParser` (text is sanitised and measured as HTML) and, for exact text sizes,
 * a canvas or `setTextMeasurer`.
 */
export function buildElements(
  skeletons: readonly ElementSkeleton[],
  options: BuildElementsOptions = {},
): CanvasElement[] {
  const registry = options.registry ?? getDefaultElementRegistry();
  // Sets and maps, not objects: names can come from untrusted files and be `__proto__`.
  const names = new Set<string>();
  const valid = skeletons.map((skeleton, index) => {
    const buildable = validate(skeleton, index);
    if (skeleton.id !== undefined) {
      if (names.has(skeleton.id)) fail(index, `duplicate id "${skeleton.id}"`);
      names.add(skeleton.id);
    }
    return buildable;
  });
  const groups = new Map<string, string>();
  const out = valid.flatMap((skeleton) => {
    const base: BaseFields = {};
    if (skeleton.rotation !== undefined) base.rotation = skeleton.rotation;
    if (skeleton.locked) base.locked = true;
    if (skeleton.link !== undefined) base.link = skeleton.link;
    if (skeleton.group !== undefined) {
      const groupId = groups.get(skeleton.group) ?? createId('group');
      groups.set(skeleton.group, groupId);
      base.groupId = groupId;
    }
    return build(skeleton, base, registry);
  });
  const keys = generateNKeysBetween(null, null, out.length);
  out.forEach((element, i) => {
    element.index = keys[i] ?? '';
  });
  return out;
}
