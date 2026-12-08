import type { UiStrings } from './strings';

/** A mounted piece of editor chrome. */
export interface UiPiece<Options = never> {
  readonly element: HTMLElement;
  /** Replaces the piece's options and re-renders; no argument resets to the defaults. */
  update(options?: Options): void;
  /** Removes the element, listeners and subscriptions. Safe to call twice. */
  destroy(): void;
}

/** Options every piece accepts. */
export interface PieceOptions {
  /** Overrides for the package's own labels. */
  strings?: Partial<UiStrings>;
  /** Default true. False: the host links `@fieldnotes/ui/styles.css` itself. */
  injectStyles?: boolean;
  /** Inject into this shadow root instead of the document. */
  styleRoot?: ShadowRoot;
  /** Build the piece in this document (a container in another frame). Default: the global document. */
  document?: Document;
}
