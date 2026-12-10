import type { Camera } from '../canvas/camera';
import type { ElementStore } from '../elements/element-store';
import type { Bounds } from '../core/types';
import type { ConstraintServiceAccess } from '../core/constraint-service';
import type { ElementRegistry } from '../elements/element-registry';
import type { ResolvedTheme } from '../canvas/theme';
import type { BoardStrings } from '../canvas/board-strings';
import type { ElementStyle } from '../elements/element-style';

export interface ToolContext {
  camera: Camera;
  store: ElementStore;
  requestRender: () => void;
  /** Repaints only the overlay (this tool's renderOverlay and registered overlays). Use requestRender when the scene changed. */
  requestOverlayRender: () => void;
  switchTool?: (name: string) => void;
  setSelection?: (ids: string[]) => void;
  editElement?: (id: string) => void;
  fitNoteHeight?: (id: string) => void;
  setCursor?: (cursor: string) => void;
  activeLayerId?: string;
  isLayerVisible?: (layerId: string) => boolean;
  isLayerLocked?: (layerId: string) => boolean;
  /** Returns whether a layer still exists. */
  hasLayer?: (layerId: string) => boolean;
  smartGuides?: boolean;
  getVisibleRect?: () => Bounds;
  constraintService?: ConstraintServiceAccess;
  elementRegistry?: ElementRegistry;
  /** Active viewport theme; tools fall back to `DEFAULT_THEME`. */
  theme?: ResolvedTheme;
  /** Colour of selection chrome; tools fall back to `theme.tokens.selection`. */
  selectionColor?: string;
  /** Opens the element's link through the viewport's open path. */
  openLink?: (elementId: string) => void;
  /** Absent means false. */
  isMotionReduced?: () => boolean;
  /** The board's resolved strings; absent outside a viewport. */
  getStrings?: () => BoardStrings;
}

export interface PointerState {
  x: number;
  y: number;
  pressure: number;
  pointerType: 'mouse' | 'touch' | 'pen';
  shiftKey: boolean;
  /** Absent means false. */
  altKey?: boolean;
}

export interface Tool {
  readonly name: string;
  /** Shown by UI layers; `tool.<name>` uses it. Read once, from the first tool registered under a name. */
  readonly label?: string;
  /** Icon id; UI layers map it to a glyph. */
  readonly icon?: string;
  onPointerDown(state: PointerState, ctx: ToolContext): void;
  onPointerMove(state: PointerState, ctx: ToolContext): void;
  onPointerUp(state: PointerState, ctx: ToolContext): void;
  /**
   * The gesture was taken over (a second pointer started navigation) or the
   * platform cancelled the pointer. Optional: tools without it receive
   * `onPointerUp` instead, exactly as before. Implement it when "up" and
   * "abandon" must differ (a multi-step tool must not treat a pinch as input).
   * The gesture's history transaction is still committed afterwards (an
   * in-progress store mutation must never be left open); a tool that wants
   * abandon semantics must revert its own store mutations before returning.
   */
  onPointerCancel?(state: PointerState, ctx: ToolContext): void;
  onHover?(state: PointerState, ctx: ToolContext): void;
  /**
   * Offered every keydown that reaches the canvas (never from editable
   * targets, and only within the viewport's keyboard scope) BEFORE the
   * shortcut map. Return `true` to consume it (default prevented, no shortcut
   * runs). Listeners are owned by the viewport, so a tool holds no DOM
   * subscriptions and deactivation cannot leak.
   */
  onKeyDown?(event: KeyboardEvent, ctx: ToolContext): boolean;
  onActivate?(ctx: ToolContext): void;
  onDeactivate?(ctx: ToolContext): void;
  renderOverlay?(ctx: CanvasRenderingContext2D): void;
  getOptions?(): object;
  setOptions?(options: object): void;
  onOptionsChange?(listener: () => void): () => void;
  /** The style keys this tool supports, with their current values. */
  getStyle?(): Partial<ElementStyle>;
  /** Applies the supported keys through `setOptions`; other keys are ignored. */
  setStyle?(patch: Partial<ElementStyle>): void;
}

export type ToolName =
  | 'hand'
  | 'select'
  | 'pencil'
  | 'eraser'
  | 'arrow'
  | 'note'
  | 'image'
  | 'text'
  | 'shape'
  | 'frame'
  | 'laser'
  | 'ping';
