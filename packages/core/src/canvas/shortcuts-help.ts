import type { ActionContext, ActionsApi } from '../actions/types';
import { focusBoard, openDialogShell } from './dialog-shell';
import { DEFAULT_BOARD_STRINGS } from './board-strings';
import { formatBinding } from './format-binding';
import { buildHelpSections } from './palette-model';
import type { PaletteStrings } from './palette-strings';
import type { ResolvedTheme } from './theme';

export interface ShortcutsHelpApi {
  open(): void;
  close(): void;
  isOpen(): boolean;
}

export interface ShortcutsHelpDeps {
  container: HTMLElement;
  wrapper: HTMLElement;
  actions: ActionsApi;
  getActionContext(): ActionContext;
  getBindings(): Record<string, string[]>;
  matchShortcut(event: KeyboardEvent): string | null;
  isMac(): boolean;
  strings: PaletteStrings;
  closeOthers(): void;
  getTheme?: () => ResolvedTheme;
  hasContextMenu(): boolean;
}

export class ShortcutsHelp implements ShortcutsHelpApi {
  private disposeShell: (() => void) | null = null;
  private root: HTMLDivElement | null = null;
  private opener: Element | null = null;

  constructor(private readonly deps: ShortcutsHelpDeps) {}

  open(): void {
    if (this.root) return;
    this.deps.closeOthers();
    const root = document.createElement('div');
    root.className = 'fieldnotes-help';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', this.deps.strings.helpTitle);
    Object.assign(root.style, { maxHeight: '80vh', overflow: 'auto' });
    const title = document.createElement('h2');
    title.className = 'fieldnotes-help-title';
    title.textContent = this.deps.strings.helpTitle;
    const close = document.createElement('button');
    close.className = 'fieldnotes-help-close';
    close.type = 'button';
    close.textContent = this.deps.strings.close;
    close.addEventListener('click', () => this.close());
    root.append(title, close);
    for (const section of buildHelpSections(
      this.deps.actions.list(),
      this.deps.getBindings(),
      (definition) => this.deps.actions.label(definition.id),
      { ...DEFAULT_BOARD_STRINGS, palette: this.deps.strings },
      { contextMenu: this.deps.hasContextMenu() },
    )) {
      const sectionNode = document.createElement('section');
      sectionNode.className = 'fieldnotes-help-section';
      const heading = document.createElement('h3');
      heading.textContent = section.title;
      sectionNode.append(heading);
      for (const row of section.rows) {
        const rowNode = document.createElement('div');
        rowNode.className = 'fieldnotes-help-row';
        const rowLabel = document.createElement('span');
        rowLabel.textContent = row.label;
        rowNode.append(rowLabel);
        for (const binding of row.keys) {
          const key = document.createElement('kbd');
          key.className = 'fieldnotes-key';
          key.textContent = formatBinding(binding, {
            mac: this.deps.isMac(),
            keys: DEFAULT_BOARD_STRINGS.keys,
          });
          rowNode.append(key);
        }
        sectionNode.append(rowNode);
      }
      root.append(sectionNode);
    }
    this.root = root;
    this.opener = root.ownerDocument.activeElement;
    this.disposeShell = openDialogShell({
      container: this.deps.container,
      root,
      initialFocus: root,
      theme: this.deps.getTheme?.(),
      onDismiss: () => this.close(),
      onKeyDown: (event) => {
        if (
          (event.ctrlKey || event.metaKey || event.altKey) &&
          this.deps.matchShortcut(event) === 'palette.open'
        ) {
          event.preventDefault();
          return;
        }
        if (event.key === '?' && !event.repeat) this.close();
      },
    });
  }

  close(): void {
    const root = this.root;
    if (!root) return;
    this.disposeShell?.();
    this.disposeShell = null;
    this.root = null;
    focusBoard(this.deps.wrapper, root, this.opener);
  }

  isOpen(): boolean {
    return this.root !== null;
  }

  destroy(): void {
    if (!this.root) return;
    this.disposeShell?.();
    this.disposeShell = null;
    this.root = null;
  }
}
