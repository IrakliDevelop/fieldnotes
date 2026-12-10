import type { ElementStore } from './element-store';
import { NoteToolbar } from './note-toolbar';
import type { FontSizePreset } from './note-toolbar';
import { sanitizeNoteHtml } from './note-sanitizer';
import { toggleBold, toggleItalic, toggleUnderline } from './note-formatting';
import { DEFAULT_THEME } from '../canvas/theme';
import type { ResolvedTheme } from '../canvas/theme';
import { DEFAULT_BOARD_STRINGS } from '../canvas/board-strings';
import type { BoardStrings } from '../canvas/board-strings';

const FORMAT_SHORTCUTS: Record<string, () => void> = {
  b: toggleBold,
  i: toggleItalic,
  u: toggleUnderline,
};

export interface NoteEditorOptions {
  fontSizePresets?: FontSizePreset[];
  toolbar?: boolean;
  /** Read on use; DEFAULT_BOARD_STRINGS when absent. */
  strings?: () => BoardStrings;
  /** Read on show; the toolbar copies this element's direction. */
  board?: () => Element;
}

function ensureEditorStyles(): void {
  if (document.querySelector('style[data-fieldnotes-editor]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-fieldnotes-editor', '');
  style.textContent = `[data-fn-placeholder][data-fn-empty='true']::before {
  content: attr(data-fn-placeholder);
  color: #9e9e9e;
  position: absolute;
  pointer-events: none;
}`;
  document.head.appendChild(style);
}

function isNodeEmpty(node: HTMLElement): boolean {
  const text = node.textContent ?? '';
  return text.replace(/\u00a0/g, ' ').trim().length === 0;
}

export class NoteEditor {
  private editingId: string | null = null;
  private editingNode: HTMLDivElement | null = null;
  private blurHandler: ((e: FocusEvent) => void) | null = null;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private pointerHandler: ((e: PointerEvent) => void) | null = null;
  private inputHandler: (() => void) | null = null;
  private pendingEditId: string | null = null;
  private pendingToolbarPosition: (() => DOMRect | null) | null = null;
  private toolbarPosition: (() => DOMRect | null) | null = null;
  private onInputCallback: ((elementId: string) => void) | null = null;
  private beginHistory: ((id: string) => void) | null = null;
  private commitHistory: ((id: string) => void) | null = null;
  private onAbandonCallback: ((id: string) => void) | null = null;
  private focusReturnTarget: HTMLElement | null = null;
  private theme: ResolvedTheme = DEFAULT_THEME;
  private toolbar: NoteToolbar | null;
  private editingLabel: 'editText' | 'editNote' | 'editLabel' = 'editText';
  private readonly strings: () => BoardStrings;

  constructor(options?: NoteEditorOptions) {
    this.strings = options?.strings ?? (() => DEFAULT_BOARD_STRINGS);
    this.toolbar =
      options?.toolbar === false
        ? null
        : new NoteToolbar(options?.fontSizePresets, this.strings, options?.board);
  }

  get isEditing(): boolean {
    return this.editingId !== null;
  }

  get editingElementId(): string | null {
    return this.editingId;
  }

  isEditingOrPending(elementId: string): boolean {
    return this.editingId === elementId || this.pendingEditId === elementId;
  }

  setOnInput(callback: (elementId: string) => void): void {
    this.onInputCallback = callback;
  }

  setHistoryHooks(begin: (id: string) => void, commit: (id: string) => void): void {
    this.beginHistory = begin;
    this.commitHistory = commit;
  }

  setFocusReturnTarget(target: HTMLElement): void {
    this.focusReturnTarget = target;
  }

  setOnAbandon(callback: (id: string) => void): void {
    this.onAbandonCallback = callback;
  }

  setTheme(theme: ResolvedTheme): void {
    this.theme = theme;
    this.toolbar?.setTheme(theme);
    if (this.editingNode) this.editingNode.style.outline = `2px solid ${theme.tokens.focusRing}`;
  }

  startEditing(
    node: HTMLDivElement,
    elementId: string,
    store: ElementStore,
    toolbarPosition?: () => DOMRect | null,
  ): void {
    if (this.isEditingOrPending(elementId)) return;

    if (this.pendingEditId) this.onAbandonCallback?.(this.pendingEditId);
    if (this.editingId) {
      this.stopEditing(store);
    }

    this.pendingEditId = elementId;
    this.pendingToolbarPosition = toolbarPosition ?? null;

    requestAnimationFrame(() => {
      if (this.pendingEditId !== elementId) return;
      this.pendingEditId = null;
      this.toolbarPosition = this.pendingToolbarPosition;
      this.pendingToolbarPosition = null;
      this.activateEditing(node, elementId, store);
    });
  }

  stopEditing(store: ElementStore): void {
    if (this.pendingEditId) this.onAbandonCallback?.(this.pendingEditId);
    this.pendingEditId = null;
    this.pendingToolbarPosition = null;

    if (!this.editingId || !this.editingNode) return;

    const node = this.editingNode;
    const active = document.activeElement;
    const hadFocus = node.contains(active) || !!this.toolbar?.getElement()?.contains(active);

    if (this.blurHandler) {
      this.editingNode.removeEventListener('blur', this.blurHandler);
    }
    if (this.keyHandler) {
      this.editingNode.removeEventListener('keydown', this.keyHandler);
    }
    if (this.pointerHandler) {
      this.editingNode.removeEventListener('pointerdown', this.pointerHandler);
    }
    if (this.inputHandler) {
      this.editingNode.removeEventListener('input', this.inputHandler);
    }
    this.editingNode.removeAttribute('data-fn-placeholder');
    this.editingNode.removeAttribute('data-fn-empty');
    this.editingNode.removeAttribute('role');
    this.editingNode.removeAttribute('aria-multiline');
    this.editingNode.removeAttribute('aria-label');
    this.editingNode.removeAttribute('dir');

    const text = sanitizeNoteHtml(this.editingNode.innerHTML);
    const current = store.getById(this.editingId);
    const textChanged =
      !!current && (current.type === 'note' || current.type === 'text') && current.text !== text;

    this.editingNode.contentEditable = 'false';
    Object.assign(this.editingNode.style, {
      userSelect: 'none',
      cursor: 'default',
      outline: '',
      outlineOffset: '',
    });

    this.toolbar?.hide();

    // Live fitting and the final text write share this edit's history transaction.
    if (textChanged) {
      store.update(this.editingId, { text });
    }
    this.commitHistory?.(this.editingId);

    this.editingId = null;
    this.editingNode = null;
    this.blurHandler = null;
    this.keyHandler = null;
    this.pointerHandler = null;
    this.inputHandler = null;
    this.toolbarPosition = null;
    if (!hadFocus) return;
    this.focusReturnTarget?.focus({ preventScroll: true });
    if (node.contains(document.activeElement)) node.blur();
  }

  destroy(store: ElementStore): void {
    if (this.pendingEditId) this.onAbandonCallback?.(this.pendingEditId);
    this.pendingEditId = null;
    this.pendingToolbarPosition = null;
    if (this.isEditing) {
      this.stopEditing(store);
    }
  }

  /** Re-reads labels, placeholder and toolbar names for the node being edited. */
  refreshStrings(): void {
    this.toolbar?.refreshStrings();
    if (!this.editingNode) return;
    const strings = this.strings();
    this.editingNode.setAttribute('aria-label', strings.a11y[this.editingLabel]);
    this.editingNode.setAttribute('data-fn-placeholder', strings.editor.placeholder);
  }

  updateToolbarPosition(): void {
    if (this.editingNode) {
      this.toolbar?.updatePosition();
    }
  }

  private activateEditing(node: HTMLDivElement, elementId: string, store: ElementStore): void {
    this.editingId = elementId;
    this.editingNode = node;
    this.beginHistory?.(elementId);

    node.contentEditable = 'true';
    const element = store.getById(elementId);
    const strings = this.strings();
    this.editingLabel = 'editText';
    if (element?.type === 'note') this.editingLabel = 'editNote';
    else if (element?.type === 'text' && element.containerId) this.editingLabel = 'editLabel';
    node.setAttribute('role', 'textbox');
    node.setAttribute('aria-multiline', 'true');
    node.setAttribute('aria-label', strings.a11y[this.editingLabel]);
    // The dom layer is forced ltr; typed text picks its own direction.
    node.setAttribute('dir', 'auto');
    Object.assign(node.style, {
      userSelect: 'text',
      cursor: 'text',
      outline: `2px solid ${this.theme.tokens.focusRing}`,
      outlineOffset: '2px',
    });
    node.focus();

    const selection = window.getSelection?.();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }

    ensureEditorStyles();
    node.setAttribute('data-fn-placeholder', strings.editor.placeholder);
    node.setAttribute('data-fn-empty', String(isNodeEmpty(node)));
    this.inputHandler = () => {
      node.setAttribute('data-fn-empty', String(isNodeEmpty(node)));
      this.onInputCallback?.(elementId);
    };
    node.addEventListener('input', this.inputHandler);

    this.toolbar?.show(node, this.toolbarPosition ?? undefined);

    this.blurHandler = (e: FocusEvent) => {
      const related = e.relatedTarget as Node | null;
      if (related && this.toolbar?.getElement()?.contains(related)) return;
      this.stopEditing(store);
    };
    this.keyHandler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const action = FORMAT_SHORTCUTS[e.key.toLowerCase()];
        if (action) {
          e.preventDefault();
          action();
          return;
        }
      }
      if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) {
        this.stopEditing(store);
      }
      e.stopPropagation();
    };
    this.pointerHandler = (e: PointerEvent) => {
      e.stopPropagation();
    };

    node.addEventListener('blur', this.blurHandler);
    node.addEventListener('keydown', this.keyHandler);
    node.addEventListener('pointerdown', this.pointerHandler);
  }
}
