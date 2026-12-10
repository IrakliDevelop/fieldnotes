import type { CanvasElement, HtmlElement } from '../elements/types';
import type { Bounds } from '../core/types';
import type { ElementStore } from '../elements/element-store';
import { DEFAULT_NOTE_FONT_SIZE } from '../elements/element-factory';
import { textFontFamilySetting } from '../elements/text-layout';
import { TEXT_PADDING } from '../elements/text-measure';
import { DoubleTapDetector } from './double-tap-detector';
import { LIVE_NODE_ATTR } from './live-control';
import { DEFAULT_THEME } from './theme';
import type { ResolvedTheme } from './theme';
import { DEFAULT_BOARD_STRINGS, formatString } from './board-strings';
import type { BoardStrings } from './board-strings';
export interface DomNodeManagerDeps {
  domLayer: HTMLDivElement;
  onEditRequest: (id: string) => void;
  isEditingElement: (id: string) => boolean;
  getVersion?: (id: string) => number;
  isInteracting?: (id: string) => boolean;
  /** Show a labelled placeholder in contentless html nodes; off when the host mounts its own. */
  htmlPlaceholders?: boolean;
  /** The placeholder's text; English when absent. */
  htmlPlaceholder?(htmlType: string | undefined): string;
  /** Gates the note and text double-tap edit listeners. */
  acceptsPointer?: (e: PointerEvent) => boolean;
  containerFill?: (element: CanvasElement) => string | null;
}

export class DomNodeManager {
  private domNodes = new Map<string, HTMLDivElement>();
  private strata = new Map<number, HTMLDivElement>();
  private htmlContent = new Map<string, HTMLElement>();
  /** Elements whose node carries host-supplied content (see `markHostOwnedContent`). */
  private hostOwnedContent = new Set<string>();
  /** Host-owned nodes removed from the DOM but kept alive for a later remount. */
  private preservedNodes = new Map<string, HTMLDivElement>();
  private readonly domLayer: HTMLDivElement;
  private readonly onEditRequest: (id: string) => void;
  private readonly isEditingElement: (id: string) => boolean;
  private readonly getVersion: ((id: string) => number) | null;
  private readonly isInteracting: (id: string) => boolean;
  private readonly htmlPlaceholders: boolean;
  private readonly htmlPlaceholder: (htmlType: string | undefined) => string;
  private readonly acceptsPointer: (e: PointerEvent) => boolean;
  private readonly containerFill: (element: CanvasElement) => string | null;
  private theme = DEFAULT_THEME;
  private lastSyncedVersion = new Map<string, number>();
  private lastSyncedZIndex = new Map<string, number>();
  private lastSyncedOpacity = new Map<string, number>();
  private lastSyncedClip = new Map<string, string>();
  // Nodes last set to display:none, so the per-frame hide of an off-screen node writes no style.
  private hidden = new Set<string>();
  private cameraTransform = '';

  constructor(deps: DomNodeManagerDeps) {
    this.domLayer = deps.domLayer;
    this.onEditRequest = deps.onEditRequest;
    this.isEditingElement = deps.isEditingElement;
    this.getVersion = deps.getVersion ?? null;
    this.isInteracting = deps.isInteracting ?? (() => false);
    this.htmlPlaceholders = deps.htmlPlaceholders ?? false;
    this.htmlPlaceholder =
      deps.htmlPlaceholder ?? ((t) => htmlPlaceholderText(DEFAULT_BOARD_STRINGS.editor, t));
    this.acceptsPointer = deps.acceptsPointer ?? (() => true);
    this.containerFill = deps.containerFill ?? (() => null);
  }

  getNode(id: string): HTMLDivElement | undefined {
    return this.domNodes.get(id);
  }

  setTheme(theme: ResolvedTheme): void {
    this.theme = theme;
    this.lastSyncedVersion.clear();
  }

  invalidateNode(id: string): void {
    this.lastSyncedVersion.delete(id);
  }

  setCameraTransform(transform: string): void {
    if (transform === this.cameraTransform) return;
    this.cameraTransform = transform;
    for (const stratum of this.strata.values()) stratum.style.transform = transform;
  }

  storeHtmlContent(elementId: string, dom: HTMLElement): void {
    this.htmlContent.set(elementId, dom);
    // Content arriving (or changing) is not reflected in the element's own data version, so
    // the dirty-tracking fast path in syncDomNode must be invalidated explicitly — otherwise a
    // contentless node stuck at pointerEvents:'none' (G2) would never re-render once content
    // shows up.
    this.lastSyncedVersion.delete(elementId);
  }

  /**
   * Marks an element's node as carrying content the HOST mounted into it directly
   * (`ViewportOptions.onHtmlElementMount`). That content is never recorded in
   * `htmlContent` — the host appends straight into the node — so a detach would
   * destroy it and no remount could ever bring it back. Preserving the node itself
   * (rather than a guessed-at child) keeps arbitrary subtrees, host-attached
   * listeners, and the host's own reference to the node all valid.
   *
   * Callers mark UNCONDITIONALLY, without inspecting the node — a host that only attaches
   * listeners or styles owns its node just as much as one that appended children, and
   * there is no way to tell those apart from the outside. Two consequences follow, both
   * accepted: a node the host never populated can still round-trip back into the DOM (the
   * documented exception to "never had content -> never remount", reachable only via
   * `onHtmlElementMount`), and one detached `<div>` is retained per such element for its
   * lifetime.
   */
  markHostOwnedContent(elementId: string): void {
    this.hostOwnedContent.add(elementId);
  }

  hasContent(elementId: string): boolean {
    return this.htmlContent.has(elementId);
  }

  resetHtmlContent(elementId: string): void {
    this.htmlContent.delete(elementId);
    // Replacing an element's content ends host ownership: the caller owns it now, and a
    // stale preserved node would remount the OLD content ahead of the new.
    this.hostOwnedContent.delete(elementId);
    this.preservedNodes.delete(elementId);
    this.lastSyncedVersion.delete(elementId);
    this.lastSyncedZIndex.delete(elementId);
    this.lastSyncedOpacity.delete(elementId);
    this.lastSyncedClip.delete(elementId);
    const node = this.domNodes.get(elementId);
    if (!node) return;
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
    delete node.dataset['initialized'];
  }

  syncDomNode(element: CanvasElement, zIndex = 0, opacity = 1, clip?: Bounds | null): void {
    let node = this.domNodes.get(element.id);
    if (!node) {
      const preserved = this.preservedNodes.get(element.id);
      if (preserved) {
        // Host-owned node coming back from a canvas detour: reattach the ORIGINAL node so
        // the host's content survives. A fresh node here would be permanently empty.
        this.preservedNodes.delete(element.id);
        node = preserved;
      } else {
        node = document.createElement('div');
        node.dataset['elementId'] = element.id;
        Object.assign(node.style, {
          position: 'absolute',
          pointerEvents: 'auto',
        });
      }
      this.getStratum(zIndex).appendChild(node);
      this.domNodes.set(element.id, node);
    } else if (this.getVersion) {
      const currentVersion = this.getVersion(element.id);
      const lastVersion = this.lastSyncedVersion.get(element.id);
      const lastZ = this.lastSyncedZIndex.get(element.id);
      const lastOpacity = this.lastSyncedOpacity.get(element.id);
      const clipKey =
        clip === undefined ? this.lastSyncedClip.get(element.id) : this.clipKey(element, clip);
      if (
        lastVersion === currentVersion &&
        lastZ === zIndex &&
        lastOpacity === opacity &&
        clipKey === this.lastSyncedClip.get(element.id)
      ) {
        return;
      }
    }

    const deferredStratumMove =
      this.isEditingElement(element.id) &&
      node.parentElement?.dataset['paintOrder'] !== String(zIndex);
    if (!deferredStratumMove && node.parentElement !== this.getStratum(zIndex)) {
      const previousStratum = node.parentElement;
      this.getStratum(zIndex).appendChild(node);
      if (previousStratum?.childElementCount === 0) {
        const previousOrder = Number(previousStratum.dataset['paintOrder']);
        previousStratum.remove();
        this.strata.delete(previousOrder);
      }
    }

    if (this.getVersion) {
      this.lastSyncedVersion.set(element.id, this.getVersion(element.id));
      if (!deferredStratumMove) this.lastSyncedZIndex.set(element.id, zIndex);
      this.lastSyncedOpacity.set(element.id, opacity);
      if (clip !== undefined) this.lastSyncedClip.set(element.id, this.clipKey(element, clip));
    }

    const size = 'size' in element && element.type !== 'extension' ? element.size : null;
    this.hidden.delete(element.id);
    Object.assign(node.style, {
      display: 'block',
      left: `${element.position.x}px`,
      top: `${element.position.y}px`,
      width: size ? `${size.w}px` : 'auto',
      height: size ? `${size.h}px` : 'auto',
      zIndex: String(this.lastSyncedZIndex.get(element.id) ?? zIndex),
      opacity: String(opacity),
      transform: element.rotation ? `rotate(${element.rotation}rad)` : '',
      transformOrigin: '50% 50%',
    });
    if (clip !== undefined) node.style.clipPath = this.clipKey(element, clip);

    this.renderDomContent(node, element);
  }

  hideDomNode(id: string): void {
    if (this.hidden.has(id)) return;
    const node = this.domNodes.get(id);
    if (node) {
      node.style.display = 'none';
      this.lastSyncedVersion.delete(id);
      this.hidden.add(id);
    }
  }

  removeDomNode(id: string): void {
    this.htmlContent.delete(id);
    this.hostOwnedContent.delete(id);
    this.preservedNodes.delete(id);
    this.detachNodeElement(id);
  }

  /** Removes the node but KEEPS htmlContent, so a later re-mount restores the original embed.
   *  The registry renderer only runs on loadState and store add, not on a routing change, so
   *  dropping content here would be unrecoverable. For a host-owned node there is no recorded content at
   *  all, so the node ITSELF is kept alive off-DOM and reattached by `syncDomNode`.
   *  Use `removeDomNode` when the element itself is gone. */
  detachDomNode(id: string): void {
    if (this.hostOwnedContent.has(id)) {
      const node = this.domNodes.get(id);
      if (node) this.preservedNodes.set(id, node);
    }
    this.detachNodeElement(id);
  }

  /** Shared by `removeDomNode` and `detachDomNode`: clears dirty-tracking caches, removes the
   *  node from the DOM, and cleans up its stratum if now empty. Does NOT touch `htmlContent` —
   *  that distinction is each caller's own responsibility. */
  private detachNodeElement(id: string): void {
    this.lastSyncedVersion.delete(id);
    this.lastSyncedZIndex.delete(id);
    this.lastSyncedOpacity.delete(id);
    this.lastSyncedClip.delete(id);
    this.hidden.delete(id);
    const node = this.domNodes.get(id);
    if (!node) return;
    const stratum = node.parentElement;
    node.remove();
    this.domNodes.delete(id);
    if (stratum?.childElementCount === 0) {
      const order = Number(stratum.dataset['paintOrder']);
      stratum.remove();
      this.strata.delete(order);
    }
  }

  /** Reconciles BOTH directions synchronously. Canvas/missing routing detaches the node
   *  (content preserved); dom routing remounts preserved content immediately, so a painter
   *  unregistration does not wait for an unrelated render pass. */
  reconcileHtmlRouting(
    store: ElementStore,
    resolve: (el: HtmlElement) => 'dom' | 'canvas' | 'missing',
  ): void {
    for (const el of store.getElementsByType('html')) {
      if (resolve(el) !== 'dom') {
        this.detachDomNode(el.id);
        continue;
      }
      // Reverse transition: only meaningful when content — recorded content, or a preserved
      // host-owned node — survived a detach.
      if (
        (this.htmlContent.has(el.id) || this.preservedNodes.has(el.id)) &&
        !this.domNodes.has(el.id)
      ) {
        this.syncDomNode(el);
      }
    }
  }

  clearDomNodes(): void {
    this.domNodes.forEach((node) => node.remove());
    this.domNodes.clear();
    this.htmlContent.clear();
    this.hostOwnedContent.clear();
    this.preservedNodes.clear();
    this.lastSyncedVersion.clear();
    this.lastSyncedZIndex.clear();
    this.lastSyncedOpacity.clear();
    this.lastSyncedClip.clear();
    this.hidden.clear();
    for (const stratum of this.strata.values()) stratum.remove();
    this.strata.clear();
  }

  private clipKey(element: CanvasElement, clip: Bounds | null): string {
    if (!clip) return '';
    const size = 'size' in element && element.type !== 'extension' ? element.size : null;
    if (!size) return '';
    const center = { x: element.position.x + size.w / 2, y: element.position.y + size.h / 2 };
    const angle = -(element.rotation ?? 0);
    const corners = [
      { x: clip.x, y: clip.y },
      { x: clip.x + clip.w, y: clip.y },
      { x: clip.x + clip.w, y: clip.y + clip.h },
      { x: clip.x, y: clip.y + clip.h },
    ];
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const points = corners.map((corner) => {
      const x = corner.x - center.x;
      const y = corner.y - center.y;
      return `${x * cos - y * sin + center.x - element.position.x}px ${x * sin + y * cos + center.y - element.position.y}px`;
    });
    return `polygon(${points.join(', ')})`;
  }

  private getStratum(order: number): HTMLDivElement {
    let stratum = this.strata.get(order);
    if (stratum) return stratum;
    stratum = document.createElement('div');
    stratum.dataset['paintOrder'] = String(order);
    Object.assign(stratum.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      transformOrigin: '0 0',
      transform: this.cameraTransform,
      zIndex: String(order),
    });
    this.domLayer.appendChild(stratum);
    this.strata.set(order, stratum);
    return stratum;
  }

  reattachHtmlContent(store: ElementStore): void {
    for (const el of store.getElementsByType('html')) {
      if (el.domId) {
        const dom = document.getElementById(el.domId);
        if (dom) {
          this.htmlContent.set(el.id, dom);
        }
      }
    }
  }

  private renderDomContent(node: HTMLDivElement, element: CanvasElement): void {
    if (element.type === 'note') {
      if (!node.dataset['initialized']) {
        node.dataset['initialized'] = 'true';
        Object.assign(node.style, {
          backgroundColor: element.backgroundColor,
          color: element.textColor,
          padding: '8px',
          borderRadius: '4px',
          boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
          fontSize: `${element.fontSize ?? DEFAULT_NOTE_FONT_SIZE}px`,
          overflow: 'hidden',
          cursor: 'default',
          userSelect: 'none',
          wordWrap: 'break-word',
          boxSizing: 'border-box',
        });
        node.innerHTML = element.text || '';

        // One-time per node: this pointerup/double-tap listener is attached once (guarded by
        // `initialized`) for note/text nodes and is GC'd with the node — no teardown.
        // `resetHtmlContent()` (the only path clearing `initialized`) is html-only, and the html
        // init branch attaches no listener, so re-init is safe. INVARIANT: never call
        // resetHtmlContent on a note/text node, and if you add a listener to the html init branch,
        // add matching teardown in resetHtmlContent — else a second listener would stack.
        const detector = new DoubleTapDetector();
        node.addEventListener('pointerup', (e) => {
          if (this.acceptsPointer(e) && detector.feed(e)) {
            e.stopPropagation();
            const id = node.dataset['elementId'];
            if (id) this.onEditRequest(id);
          }
        });
      }

      const family = textFontFamilySetting();
      node.style.fontFamily = family ?? '';
      node.style.backgroundColor = this.theme.adapt(element.backgroundColor);
      node.style.color = this.theme.adaptOn(element.textColor, element.backgroundColor);

      if (!this.isEditingElement(element.id)) {
        const text = element.text || '';
        if (node.innerHTML !== text) {
          node.innerHTML = text;
        }
        node.style.fontSize = `${element.fontSize ?? DEFAULT_NOTE_FONT_SIZE}px`;
      }
    }

    if (element.type === 'html') {
      const content = this.htmlContent.get(element.id);
      // A data update mid-interaction must not drop the pointer events InteractMode granted.
      const pointerEvents = element.interactive || this.isInteracting(element.id) ? 'auto' : 'none';
      node.toggleAttribute(LIVE_NODE_ATTR, element.interactive === true);
      if (!node.dataset['initialized']) {
        if (content) {
          node.dataset['initialized'] = 'true';
          node.querySelector(':scope > .fn-html-placeholder')?.remove();
          Object.assign(node.style, { overflow: 'hidden', pointerEvents });
          node.appendChild(content);
        } else {
          // G2: a contentless html node must not swallow pointer events. This is what an
          // unknown htmlType on an older client produces.
          node.style.pointerEvents = 'none';
          if (this.htmlPlaceholders && !node.firstChild) {
            node.appendChild(
              createHtmlPlaceholder(this.htmlPlaceholder(element.htmlType), this.theme),
            );
          }
        }
      } else {
        node.style.pointerEvents = pointerEvents;
      }
      const placeholder = node.querySelector<HTMLElement>(':scope > .fn-html-placeholder');
      if (placeholder) {
        placeholder.style.border = `1px dashed ${this.theme.tokens.widgetPlaceholderStroke}`;
        placeholder.style.color = this.theme.tokens.widgetPlaceholderText;
      }
    }

    if (element.type === 'text') {
      if (!node.dataset['initialized']) {
        node.dataset['initialized'] = 'true';
        Object.assign(node.style, {
          padding: `${TEXT_PADDING}px`,
          fontSize: `${element.fontSize}px`,
          color: element.color,
          textAlign: element.textAlign,
          background: 'none',
          border: 'none',
          boxShadow: 'none',
          overflow: 'visible',
          cursor: 'default',
          userSelect: 'none',
          wordWrap: element.wrap === false ? 'normal' : 'break-word',
          whiteSpace: element.wrap === false ? 'pre' : 'normal',
          boxSizing: 'border-box',
          lineHeight: '1.4',
        });
        node.innerHTML = element.text || '';

        // One-time per node; see the note branch above for the one-listener-per-node invariant.
        const detector = new DoubleTapDetector();
        node.addEventListener('pointerup', (e) => {
          if (this.acceptsPointer(e) && detector.feed(e)) {
            e.stopPropagation();
            const id = node.dataset['elementId'];
            if (id) this.onEditRequest(id);
          }
        });
      }

      const family = textFontFamilySetting();
      node.style.fontFamily = family ?? '';
      const fill = this.containerFill(element);
      node.style.color =
        fill === null ? this.theme.adapt(element.color) : this.theme.adaptOn(element.color, fill);

      if (!this.isEditingElement(element.id)) {
        const text = element.text || '';
        if (node.innerHTML !== text) {
          node.innerHTML = text;
        }
        Object.assign(node.style, {
          fontSize: `${element.fontSize}px`,
          textAlign: element.textAlign,
          wordWrap: element.wrap === false ? 'normal' : 'break-word',
          whiteSpace: element.wrap === false ? 'pre' : 'normal',
        });
      }
    }
  }
}

/** The text of an html element's placeholder: its type's widget name, or the generic one. */
export function htmlPlaceholderText(
  editor: BoardStrings['editor'],
  htmlType: string | undefined,
): string {
  return htmlType ? formatString(editor.htmlTypeWidget, { type: htmlType }) : editor.htmlWidget;
}

function createHtmlPlaceholder(text: string, theme: ResolvedTheme): HTMLDivElement {
  const placeholder = document.createElement('div');
  placeholder.className = 'fn-html-placeholder';
  placeholder.textContent = text;
  Object.assign(placeholder.style, {
    boxSizing: 'border-box',
    width: '100%',
    height: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: `1px dashed ${theme.tokens.widgetPlaceholderStroke}`,
    borderRadius: '4px',
    color: theme.tokens.widgetPlaceholderText,
    font: '12px sans-serif',
    pointerEvents: 'none',
  });
  return placeholder;
}
