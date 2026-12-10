import type { CameraOptions } from './camera';
import type { ShortcutOptions } from './shortcut-map';
import type { BackgroundOptions } from './background';
import type { Theme } from './theme';
import type { MotionSetting } from './motion';
import type { A11yOptions } from './a11y-strings';
import type { BoardStringsInput } from './board-strings';
import type { FontSizePreset } from '../elements/note-toolbar';
import type { CanvasElement } from '../elements/types';
import type { Tool } from '../tools/types';
import type { AssetResolver, ImageErrorInfo } from './content-inserter';
import type { ElementRegistry } from '../elements/element-registry';
import type { RequiredCapabilities, ViewportPlugin } from './viewport-plugin';

export interface ViewportOptions {
  camera?: CameraOptions;
  background?: BackgroundOptions;
  /** Board theme. Default `'light'`; `'system'` follows the system preference. */
  theme?: Theme;
  fontSizePresets?: FontSizePreset[];
  toolbar?: boolean;
  placeholder?: string;
  shortcuts?: ShortcutOptions;
  onHtmlElementMount?: (
    elementId: string,
    domId: string | undefined,
    container: HTMLDivElement,
  ) => void;
  /**
   * Called for every drop before core acts; return `false` to let core handle the drop.
   * `true` or nothing means the host owns it.
   */
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- returning nothing keeps the host-owns-it contract
  onDrop?: (event: DragEvent, worldPosition: { x: number; y: number }) => boolean | void;
  /**
   * Called for every paste core would handle, before core acts; return `false` to let core
   * handle it. `true` or nothing means the host owns the paste.
   */
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- returning nothing keeps the host-owns-it contract
  onPaste?: (event: ClipboardEvent, worldPosition: { x: number; y: number }) => boolean | void;
  onImageError?: (info: ImageErrorInfo) => void;
  /** Host upload for dropped, pasted and imported images; without it images inline as base64. */
  assets?: AssetResolver;
  /** CSS-pixel margin cached beyond the viewport. Default `256`. Set `0` to disable. */
  panBufferMargin?: number;
  /** Enable the built-in context menu. Default `true`. */
  contextMenu?: boolean;
  /** Coast (inertial glide) after a pan flick. Default `true`. */
  panInertia?: boolean;
  /** `'system'` (default) follows prefers-reduced-motion; `'reduced'` turns off pan inertia and animated camera moves. An explicit `panInertia` or a feature's `animate` wins. */
  motion?: MotionSetting;
  /** Board label, announcement strings, and whether the live region exists. */
  a11y?: A11yOptions;
  /** Everything the board says; missing keys fall back to `a11y.strings`, `placeholder`, `fontSizePresets`, then English. */
  strings?: BoardStringsInput;
  /** Element type registry; defaults to a per-viewport registry layered over the global default. */
  elementRegistry?: ElementRegistry;
  /** Domain plugins to install. Each plugin self-wires via the host API. */
  plugins?: ViewportPlugin[];
  /** Render capabilities that must remain installed after optional-plugin rollback. */
  requiredCapabilities?: RequiredCapabilities;
  /**
   * Tools registered after plugins start, replacing same-named plugin tools; activates `select` when present.
   * If a plugin activated a tool that an option tool replaces, the plugin's instance stays active.
   */
  tools?: Tool[];
  /**
   * Board inside a scrolling page: plain wheel and, until `setEmbeddedEngaged(true)`, touch scroll
   * the page; Ctrl/⌘+wheel zooms; mouse and pen work as usual. Input only, read at construction.
   * Not gated: `setActivation`, the minimap, `PingInput` and `CameraAnimator`. Default `false`.
   */
  embedded?: boolean;
  /** Plain wheel pans (`'pan'`, default) or zooms (`'zoom'`). Ctrl/⌘+wheel and pinch always zoom. Read at construction. */
  wheel?: 'pan' | 'zoom';
  /**
   * Colour of selection outlines, handles, marquee, lock badges, binding highlights and arrow
   * previews. Default `#2196F3`.
   */
  selectionColor?: string;
  /**
   * Called before every link open; return `true` to handle it yourself, for example
   * cross-board navigation. `event` is the last pointer event seen (it may be a pointermove),
   * or `null` for keyboard, menu and command palette opens.
   */
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- returning nothing lets core open the link
  onOpenLink?: (link: string, event: PointerEvent | null) => boolean | void;
}

export interface HitTestOptions {
  /** Skip elements on locked layers. Default `true` (selection semantics). */
  respectLayerLock?: boolean;
  /** Applied inside the candidate walk; the topmost passing element wins. */
  match?: (element: CanvasElement) => boolean;
}
