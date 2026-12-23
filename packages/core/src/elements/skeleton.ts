import type { BoardStrings } from '../canvas/board-strings';
import { unionBounds } from '../canvas/selection-rotate';
import { generateNKeysBetween } from '../core/fractional-index';
import type { Bounds, Point } from '../core/types';
import type { ArrowEndBounds } from './arrow-geometry';
import { getElementCenter } from './arrow-binding';
import { isBoundTextContainer, layoutNewBoundText, type BoundTextContainer } from './bound-text';
import { createId } from './create-id';
import { getDefaultElementRegistry } from './default-registry';
import { getArrowEndBounds, getElementVisualBounds } from './element-bounds';
import {
  createArrow,
  createImage,
  createNote,
  createShape,
  createStroke,
  createText,
} from './element-factory';
import { fitFrameRect } from './frame-commands';
import { createFrame } from './frame-element';
import type { ElementRegistry } from './element-registry';
import { escapePlainTextHtml, isNoteContentEmpty, sanitizeNoteHtml } from './note-sanitizer';
import { measureText } from './text-measure';
import { MAX_ARROW_FIXED_SEGMENTS } from './types';
import type {
  ArrowFixedSegment,
  ArrowStrokeStyle,
  BaseElement,
  CanvasElement,
  ShapeKind,
} from './types';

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
  /** Used only with routing `'elbow'`. */
  readonly fixedSegments?: readonly ArrowFixedSegment[];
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
type ResolveBounds = (id: string) => ArrowEndBounds | null;

const TYPES = ['note', 'text', 'shape', 'arrow', 'frame', 'image', 'stroke'];

const FINITE = 'must be a finite number';
const NON_NEGATIVE = 'must be a non-negative number';
const isNonNegative = (value: number) => Number.isFinite(value) && value >= 0;
const isPositive = (value: number) => Number.isFinite(value) && value > 0;
const isUnit = (value: number) => value >= 0 && value <= 1;

function fail(index: number, reason: string): never {
  throw new Error(`Skeleton ${index}: ${reason}`);
}

function validate(skeleton: ElementSkeleton, index: number): void {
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
  if (!TYPES.includes(skeleton.type)) fail(index, `unknown type "${String(skeleton.type)}"`);
  if ('label' in skeleton && typeof skeleton.label === 'object')
    check('fontSize', skeleton.label.fontSize, isPositive, 'must be positive');
  if (skeleton.type === 'arrow') {
    for (const [field, end] of [
      ['from', skeleton.from],
      ['to', skeleton.to],
    ] as const) {
      if ('id' in end) continue;
      finite(`${field}.x`, end.x);
      finite(`${field}.y`, end.y);
    }
    check('bend', skeleton.bend, Number.isFinite, FINITE);
    check('width', skeleton.width, isNonNegative, NON_NEGATIVE);
    const segments: unknown = skeleton.fixedSegments ?? [];
    if (!Array.isArray(segments)) fail(index, 'fixedSegments must be an array');
    const entries: readonly unknown[] = segments;
    if (entries.length > MAX_ARROW_FIXED_SEGMENTS)
      fail(index, `fixedSegments must have at most ${MAX_ARROW_FIXED_SEGMENTS} segments`);
    for (const segment of entries) {
      if (typeof segment !== 'object' || segment === null)
        fail(index, 'fixedSegments entries must be objects');
      const axis = 'axis' in segment ? segment.axis : undefined;
      if (axis !== 'x' && axis !== 'y') fail(index, 'fixedSegments axis must be "x" or "y"');
      finite('fixedSegments value', 'value' in segment ? segment.value : undefined);
    }
    return;
  }
  finite('x', skeleton.x);
  finite('y', skeleton.y);
  check('rotation', skeleton.rotation, Number.isFinite, FINITE);
  if (skeleton.type !== 'stroke') {
    check('width', skeleton.width, isNonNegative, NON_NEGATIVE);
    if (skeleton.type !== 'text') check('height', skeleton.height, isNonNegative, NON_NEGATIVE);
  }
  if (
    skeleton.type === 'frame' &&
    (skeleton.width === undefined) !== (skeleton.height === undefined)
  )
    fail(index, 'width and height go together');
  if (skeleton.type === 'note' || skeleton.type === 'text')
    check('fontSize', skeleton.fontSize, isPositive, 'must be positive');
  if (skeleton.type === 'shape') {
    check('strokeWidth', skeleton.strokeWidth, isNonNegative, NON_NEGATIVE);
    if (skeleton.label !== undefined && skeleton.shape === 'line')
      fail(index, 'a line cannot have a label');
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
}

function checkReferences(
  skeletons: readonly ElementSkeleton[],
  names: ReadonlyMap<string, ElementSkeleton>,
): void {
  const framed = new Set<string>();
  skeletons.forEach((skeleton, index) => {
    const target = (id: string) => names.get(id) ?? fail(index, `unknown id "${id}"`);
    if (skeleton.type === 'arrow') {
      for (const end of [skeleton.from, skeleton.to]) {
        if (!('id' in end)) continue;
        const { type } = target(end.id);
        if (type === 'frame' || type === 'arrow' || type === 'stroke')
          fail(index, `an arrow cannot bind to ${type === 'arrow' ? 'an' : 'a'} ${type}`);
      }
    }
    if (skeleton.type !== 'frame') return;
    for (const id of skeleton.children ?? []) {
      if (target(id).type === 'frame') fail(index, 'a frame cannot be a frame child');
      if (framed.has(id)) fail(index, `"${id}" is in two frames`);
      framed.add(id);
    }
  });
}

function toHtml(text: string, html: boolean | undefined): string {
  if (html) return sanitizeNoteHtml(text);
  return text.replace(/\r\n?/g, '\n').split('\n').map(escapePlainTextHtml).join('<br>');
}

function withLabel(
  container: BoundTextContainer,
  label: string | SkeletonLabel | undefined,
  registry: ElementRegistry,
  resolveBounds?: ResolveBounds,
): CanvasElement[] {
  if (label === undefined) return [container];
  const spec: SkeletonLabel = typeof label === 'string' ? { text: label } : label;
  const html = toHtml(spec.text, spec.html);
  // An empty label leaves no bound text, as clearing it while typing does.
  if (isNoteContentEmpty(html)) return [container];
  const laid = layoutNewBoundText(
    container,
    { text: html, fontSize: spec.fontSize, color: spec.color },
    registry,
    resolveBounds,
  );
  // The store skips label derivation on replay, so the built container carries its growth.
  return [Object.assign({}, container, laid.container), laid.text];
}

function buildArrow(
  skeleton: ArrowSkeleton,
  index: number,
  base: BaseFields,
  target: (name: string) => CanvasElement,
  registry: ElementRegistry,
  resolveBounds: ResolveBounds,
): CanvasElement[] {
  const end = (end: SkeletonEnd) => {
    if (!('id' in end)) return { point: { x: end.x, y: end.y } };
    const element = target(end.id);
    return { point: getElementCenter(element), binding: { elementId: element.id } };
  };
  const from = end(skeleton.from);
  const to = end(skeleton.to);
  if (from.point.x === to.point.x && from.point.y === to.point.y)
    fail(index, 'arrow has zero length');
  const arrow = {
    ...createArrow({
      from: from.point,
      to: to.point,
      position: from.point,
      // An elbow route ignores bend, as a tool-drawn elbow arrow has none.
      bend: skeleton.routing === 'elbow' ? 0 : skeleton.bend,
      color: skeleton.color,
      width: skeleton.width,
      strokeStyle: skeleton.strokeStyle,
      routing: skeleton.routing === 'elbow' ? 'elbow' : undefined,
      fromBinding: from.binding,
      toBinding: to.binding,
      fixedSegments:
        skeleton.routing === 'elbow'
          ? skeleton.fixedSegments?.map(({ axis, value }) => ({ axis, value }))
          : undefined,
    }),
    ...base,
  };
  return withLabel(arrow, skeleton.label, registry, resolveBounds);
}

function frameRect(skeleton: FrameSkeleton, childBounds: Bounds[]): Bounds {
  const { x, y, width, height } = skeleton;
  if (width !== undefined && height !== undefined)
    return { x, y, w: Math.max(80, width), h: Math.max(48, height) };
  if (childBounds.length > 0) return fitFrameRect(unionBounds(childBounds));
  return { x, y, w: 80, h: 48 };
}

function buildFrame(
  skeleton: FrameSkeleton,
  base: BaseFields,
  children: CanvasElement[][],
  options: BuildElementsOptions,
  registry: ElementRegistry,
): CanvasElement[] {
  const rect = frameRect(
    skeleton,
    children.flat().flatMap((element) => getElementVisualBounds(element, registry) ?? []),
  );
  const frame = {
    ...createFrame({
      position: { x: rect.x, y: rect.y },
      size: { w: rect.w, h: rect.h },
      title: skeleton.title ?? options.strings?.names.frame ?? 'Frame',
      color: skeleton.color,
    }),
    ...base,
  };
  for (const [child] of children) if (child) child.parentId = frame.id;
  return [frame];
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
      if (!isBoundTextContainer(shape, registry)) return [shape];
      return withLabel(shape, skeleton.label, registry);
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
  const names = new Map<string, ElementSkeleton>();
  skeletons.forEach((skeleton, index) => {
    validate(skeleton, index);
    if (skeleton.id === undefined) return;
    if (names.has(skeleton.id)) fail(index, `duplicate id "${skeleton.id}"`);
    names.set(skeleton.id, skeleton);
  });
  checkReferences(skeletons, names);
  const groups = new Map<string, string>();
  const baseOf = (skeleton: ElementSkeleton): BaseFields => {
    const base: BaseFields = {};
    if (skeleton.type !== 'arrow' && skeleton.type !== 'frame' && skeleton.rotation !== undefined)
      base.rotation = skeleton.rotation;
    if (skeleton.locked) base.locked = true;
    if (skeleton.link !== undefined) base.link = skeleton.link;
    if (skeleton.group !== undefined) {
      const groupId = groups.get(skeleton.group) ?? createId('group');
      groups.set(skeleton.group, groupId);
      base.groupId = groupId;
    }
    return base;
  };
  // Arrows need their targets built (and grown), frames need their children.
  const built: CanvasElement[][] = [];
  const byName = new Map<string, CanvasElement[]>();
  const record = (index: number, skeleton: ElementSkeleton, elements: CanvasElement[]) => {
    built[index] = elements;
    if (skeleton.id !== undefined) byName.set(skeleton.id, elements);
  };
  skeletons.forEach((skeleton, index) => {
    if (skeleton.type !== 'arrow' && skeleton.type !== 'frame')
      record(index, skeleton, build(skeleton, baseOf(skeleton), registry));
  });
  const byId = new Map(built.flat().map((element) => [element.id, element]));
  const resolveBounds: ResolveBounds = (id) => {
    const element = byId.get(id);
    return element ? getArrowEndBounds(element, registry) : null;
  };
  skeletons.forEach((skeleton, index) => {
    if (skeleton.type !== 'arrow') return;
    // checkReferences already rejected unknown names.
    const target = (name: string) => byName.get(name)?.[0] ?? fail(index, `unknown id "${name}"`);
    const elements = buildArrow(skeleton, index, baseOf(skeleton), target, registry, resolveBounds);
    record(index, skeleton, elements);
  });
  skeletons.forEach((skeleton, index) => {
    if (skeleton.type !== 'frame') return;
    const children = (skeleton.children ?? []).map((name) => byName.get(name) ?? []);
    record(index, skeleton, buildFrame(skeleton, baseOf(skeleton), children, options, registry));
  });
  // A child follows its parent; an arrow follows its targets so a store derives its label alike.
  const typeAt = (index: number) => skeletons[index]?.type;
  const out = [
    ...built.filter((_, index) => typeAt(index) === 'frame'),
    ...built.filter((_, index) => typeAt(index) !== 'frame' && typeAt(index) !== 'arrow'),
    ...built.filter((_, index) => typeAt(index) === 'arrow'),
  ].flat();
  const keys = generateNKeysBetween(null, null, out.length);
  out.forEach((element, i) => {
    element.index = keys[i] ?? '';
  });
  return out;
}
