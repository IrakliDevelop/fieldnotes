import type { Bounds, Point, Size, StrokePoint } from '../core/types';
import type { ResolvedTheme } from '../canvas/theme';
import type { BoardStrings } from '../canvas/board-strings';

/** Theme data supplied to extension renderers for a single surface. */
export interface ElementRenderContext {
  readonly theme: ResolvedTheme;
  /** The board's resolved strings; absent in exports. */
  readonly strings?: BoardStrings;
}

export interface BaseElement {
  id: string;
  type: string;
  position: Point;
  /** Fractional order key within the layer; `''` only on input, meaning "place on top". */
  index: string;
  /** Per-element revision: local edits bump it, remote edits carry the accepted value. */
  version: number;
  /** Peer that wrote the accepted remote version; absent after a local edit. */
  editor?: string;
  locked: boolean;
  layerId: string;
  /** Optional flat group membership. Elements sharing a groupId select/move/delete as a unit. */
  groupId?: string;
  /** Optional containing element. Parent and child share a layer. */
  parentId?: string;
  /** Rotation in radians (clockwise) about the element's center. Absent = 0 (unrotated).
   * Applied to note/text/image/html/shape/stroke; ignored for arrows. Extension
   * element definitions own their rotation semantics. */
  rotation?: number;
  /** Opens from the select tool; `http(s)`, `mailto` or `#fn:element=<id>` only. */
  link?: string;
}

export interface StrokeElement extends BaseElement {
  type: 'stroke';
  points: StrokePoint[];
  color: string;
  width: number;
  opacity: number;
  /** Optional canvas blend mode (e.g. highlighter uses 'multiply'). */
  blendMode?: 'multiply';
}

export interface NoteElement extends BaseElement {
  type: 'note';
  size: Size;
  text: string;
  backgroundColor: string;
  textColor: string;
  fontSize?: number;
}

export interface Binding {
  elementId: string;
}

export type ArrowStrokeStyle = 'solid' | 'dashed' | 'dotted';

/** A user-fixed axis in an orthogonal arrow route. */
export interface ArrowFixedSegment {
  readonly axis: 'x' | 'y';
  readonly value: number;
}

/** Maximum number of user-fixed axes allowed on one arrow. */
export const MAX_ARROW_FIXED_SEGMENTS = 16;

export interface ArrowElement extends BaseElement {
  type: 'arrow';
  from: Point;
  to: Point;
  bend: number;
  color: string;
  width: number;
  fromBinding?: Binding;
  toBinding?: Binding;
  /** Derived from from/to/bend. Redundant in serialized state — safe to omit. */
  cachedControlPoint?: Point;
  /** @deprecated Use `viewport.setBoundText`. Loading a board moves the label into a bound `TextElement`. */
  label?: string;
  /** Line dash appearance. Absent = solid. Decoupled from binding. */
  strokeStyle?: ArrowStrokeStyle;
  /** Absent means the legacy bezier route. */
  routing?: 'bezier' | 'elbow';
  /** Ordered user-fixed axes for an elbow route. */
  fixedSegments?: readonly ArrowFixedSegment[];
}

export interface ImageElement extends BaseElement {
  type: 'image';
  size: Size;
  src: string;
  /** Mirrored left to right. Absent means false. */
  flipX?: boolean;
  /** Mirrored top to bottom. Absent means false. */
  flipY?: boolean;
  /** Text alternative; saved only when non-empty. At most MAX_IMAGE_ALT_LENGTH characters over sync. */
  alt?: string;
}

/** Longest `alt` the sync protocol accepts. */
export const MAX_IMAGE_ALT_LENGTH = 2000;

export interface HtmlElement extends BaseElement {
  type: 'html';
  size: Size;
  domId?: string;
  /**
   * Makes the element live. A press on a control (`a[href]`, `button`, `input`, `select`,
   * `textarea`, `label`, `summary`, editable content, `audio`/`video` with `controls`, `iframe`,
   * or `[data-fn-control]`) goes to the control; the board ignores it. A press on any other part
   * selects and moves the element like a note, so give it padding or a `data-fn-drag` area (it
   * wins over an enclosing control). A selected element's resize and rotate handles win over
   * controls. Host `contenteditable` content needs `user-select: text`. Synced: sanitize
   * anything built from `data`.
   */
  interactive?: boolean;
  /** Discriminator matching a renderer registered via `viewport.registerHtmlRenderer`. */
  htmlType?: string;
  /** Serializable payload passed to the registered renderer to rebuild the embed on load. */
  data?: Record<string, unknown>;
  /**
   * Host-owned element whose lifetime belongs to the embedding application, not the document.
   * Transient elements are excluded from exported state and never sent to the sync hub; a loaded
   * state may still carry the field, so it stays part of the persisted contract.
   */
  transient?: boolean;
}

export interface TextElement extends BaseElement {
  type: 'text';
  size: Size;
  text: string;
  fontSize: number;
  color: string;
  textAlign: 'left' | 'center' | 'right';
  /** Whether text wraps at the element width; absent means true. */
  wrap?: boolean;
  /** Whether text changes the element size; absent means true. */
  autoResize?: boolean;
  /** Id of the container this text is bound to; ignored unless it equals `parentId`. */
  containerId?: string;
}

export type ShapeKind = 'rectangle' | 'ellipse' | 'diamond' | 'line';

export interface ShapeElement extends BaseElement {
  type: 'shape';
  shape: ShapeKind;
  size: Size;
  strokeColor: string;
  strokeWidth: number;
  fillColor: string;
  /** Line-only: which bbox diagonal the segment runs along. Absent/false = main diagonal. */
  flip?: boolean;
}

export type CanvasElement =
  | StrokeElement
  | NoteElement
  | ArrowElement
  | ImageElement
  | HtmlElement
  | TextElement
  | ShapeElement
  | ExtensionElementEnvelope;

export type ElementType = CanvasElement['type'];

// ─── Extension element model (Phase 1 — additive) ────────────────────────────

export interface ExtensionElementEnvelope extends BaseElement {
  readonly type: 'extension';
  readonly extensionType: string;
  readonly data: Record<string, unknown>;
  /** Version of `data` in the owning type's schema; absent means 1. */
  readonly dataVersion?: number;
  /** Opts the element into core resize handles; the definition's `bounds` should read it. */
  readonly size?: Size;
}

export interface ExtensionInteractionHandle {
  readonly id: string;
  readonly cursor: string;
}

export interface ExtensionInteractionContext {
  readonly zoom: number;
  readonly shiftKey: boolean;
  /** Number of selected elements; handles drawn only for a single selection should gate on it. */
  readonly selectedCount: number;
  readonly snap: {
    readonly enabled: boolean;
    readonly size?: number;
    readonly mode?: string;
  };
}

/** The axis a selection flip mirrors across: `'horizontal'` swaps left and right. */
export type FlipAxis = 'horizontal' | 'vertical';

export interface ElementInteractionAdapter<T extends BaseElement> {
  hitTestHandle?(
    el: T,
    point: Point,
    context: ExtensionInteractionContext,
  ): ExtensionInteractionHandle | null;
  updateHandle?(el: T, handleId: string, point: Point, context: ExtensionInteractionContext): T;
  renderSelection?(
    ctx: CanvasRenderingContext2D,
    el: T,
    context: {
      readonly zoom: number;
      readonly selectedCount: number;
      readonly theme: ResolvedTheme;
    },
  ): void;
  rotate?(el: T, pivot: Point, delta: number): T;
  /** Mirrors the element's own content about its centre; core has already mirrored position and rotation. */
  flip?(el: T, axis: FlipAxis): T;
}

export interface ElementTypeDefinition<T extends BaseElement> {
  readonly type: string;
  readonly legacyTypes: readonly string[];
  decodeLegacy(raw: Record<string, unknown>): T;
  validateData(data: Record<string, unknown>): boolean;
  /** Validates the complete typed element after envelope data is unwrapped. */
  validateElement?(el: T): boolean;
  unwrap(el: ExtensionElementEnvelope): T;
  wrap(el: T): ExtensionElementEnvelope;
  bounds(el: T): Bounds | null;
  /** Optional world-space rectangle which clips this element's descendants. */
  clipBounds?(el: T): Bounds | null;
  /** Text the board search matches; absent or `null` means not searchable. */
  searchText?(el: T): string | null;
  /** What a screen reader hears when this element is the selection; defaults to searchText. */
  describe?(el: T): string;
  /** Supplies the text layout box for an extension that accepts bound text. */
  boundTextLayout?(el: T): BoundTextLayout<T> | null;
  hitTest?(el: T, point: Point): boolean;
  interaction?: ElementInteractionAdapter<T>;
  /** `'canvas'` and `'hybrid'` draw with `render` on the canvas; `'none'` is treated the same
   *  (the canvas pass still calls `render` if defined); `'dom'` is rejected by `register`. */
  renderMode?: 'canvas' | 'dom' | 'hybrid' | 'none';
  /** When true, the element renders on a separate full-viewport pass with explicit
   *  world bounds rather than inline with layer elements. Used for viewport-filling
   *  elements like grids. */
  fullCanvas?: boolean;
  render?(
    ctx: CanvasRenderingContext2D,
    el: T,
    allElements: readonly CanvasElement[],
    worldBounds?: { minX: number; minY: number; maxX: number; maxY: number },
    context?: ElementRenderContext,
  ): void;
  emitSvg?(
    el: T,
    allElements: readonly CanvasElement[],
    viewBox: { x: number; y: number; w: number; h: number },
    context?: ElementRenderContext,
  ): string;
  /** Current version of `data` (positive integer, default 1); above 1 requires `migrate`. */
  dataVersion?: number;
  /** Upgrades persisted `data` stored at `fromVersion` to the current `dataVersion`. */
  migrate?(data: Record<string, unknown>, fromVersion: number): Record<string, unknown>;
  /** Rewrites ids embedded in a pasted or duplicated clone through the source-to-clone `idMap`. */
  cloneRemap?(el: T, idMap: ReadonlyMap<string, string>): T;
}

export interface ElementTypeAdapter {
  readonly type: string;
  readonly legacyTypes: readonly string[];
  /** `'canvas'` and `'hybrid'` draw with `render` on the canvas; `'none'` is treated the same
   *  (the canvas pass still calls `render` if defined); `'dom'` is rejected by `register`. */
  readonly renderMode: 'canvas' | 'dom' | 'hybrid' | 'none';
  readonly fullCanvas: boolean;
  /** Validates the complete stored extension envelope when its definition opts in. */
  validateElement?(el: ExtensionElementEnvelope): boolean;
  validateEnvelope(el: ExtensionElementEnvelope): boolean;
  decodeLegacy(raw: Record<string, unknown>): ExtensionElementEnvelope;
  wrap(el: BaseElement): ExtensionElementEnvelope;
  unwrap(el: ExtensionElementEnvelope): BaseElement;
  bounds(el: ExtensionElementEnvelope): Bounds | null;
  clipBounds?(el: ExtensionElementEnvelope): Bounds | null;
  searchText?(el: ExtensionElementEnvelope): string | null;
  /** What a screen reader hears when this element is the selection; defaults to searchText. */
  describe?(el: ExtensionElementEnvelope): string;
  boundTextLayout?(el: ExtensionElementEnvelope): BoundTextLayout<ExtensionElementEnvelope> | null;
  hitTest?(el: ExtensionElementEnvelope, point: Point): boolean;
  hitTestHandle?(
    el: ExtensionElementEnvelope,
    point: Point,
    context: ExtensionInteractionContext,
  ): ExtensionInteractionHandle | null;
  updateHandle?(
    el: ExtensionElementEnvelope,
    handleId: string,
    point: Point,
    context: ExtensionInteractionContext,
  ): ExtensionElementEnvelope;
  renderSelection?(
    ctx: CanvasRenderingContext2D,
    el: ExtensionElementEnvelope,
    context: {
      readonly zoom: number;
      readonly selectedCount: number;
      readonly theme: ResolvedTheme;
    },
  ): void;
  rotate?(el: ExtensionElementEnvelope, pivot: Point, delta: number): ExtensionElementEnvelope;
  flip?(el: ExtensionElementEnvelope, axis: FlipAxis): ExtensionElementEnvelope;
  render?(
    ctx: CanvasRenderingContext2D,
    el: ExtensionElementEnvelope,
    allElements: readonly CanvasElement[],
    worldBounds?: { minX: number; minY: number; maxX: number; maxY: number },
    context?: ElementRenderContext,
  ): void;
  emitSvg?(
    el: ExtensionElementEnvelope,
    allElements: readonly CanvasElement[],
    viewBox: { x: number; y: number; w: number; h: number },
    context?: ElementRenderContext,
  ): string;
  readonly dataVersion?: number;
  migrate?(data: Record<string, unknown>, fromVersion: number): Record<string, unknown>;
  cloneRemap?(
    el: ExtensionElementEnvelope,
    idMap: ReadonlyMap<string, string>,
  ): ExtensionElementEnvelope;
}

/** Layout supplied by a container that accepts a bound text child. */
export interface BoundTextLayout<T> {
  readonly box: Bounds;
  readonly grow?: (el: T, boxHeight: number) => T;
}

export interface ElementTypeKey<T extends BaseElement> {
  readonly type: string;
  readonly matches: (envelope: ExtensionElementEnvelope) => boolean;
  readonly validateData: (data: Record<string, unknown>) => boolean;
  readonly unwrap: (envelope: ExtensionElementEnvelope) => T;
  readonly wrap: (el: T) => ExtensionElementEnvelope;
}
