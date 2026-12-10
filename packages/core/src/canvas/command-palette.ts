import type { ActionContext, ActionDefinition, ActionsApi } from '../actions/types';
import type { ElementStore } from '../elements/element-store';
import type { ElementRegistry } from '../elements/element-registry';
import { getElementVisualBounds } from '../elements/element-bounds';
import { SceneSearch } from '../elements/scene-search';
import type { SceneSearchHit } from '../elements/scene-search';
import type { Bounds } from '../core/types';
import type { Camera } from './camera';
import { CameraAnimator } from './camera-animator';
import type { FrameScheduler } from './camera-animator';
import { focusBoard, openDialogShell } from './dialog-shell';
import { LingerOverlay } from './linger-overlay';
import { systemPrefersReducedMotion } from './motion';
import type { LingerOverlayHost } from './linger-overlay';
import { DEFAULT_BOARD_STRINGS, formatString } from './board-strings';
import type { BoardStrings } from './board-strings';
import { formatBinding } from './format-binding';
import { revealView, searchActions } from './palette-model';
import type { PaletteActionRow } from './palette-model';
import type { ShortcutsHelpApi } from './shortcuts-help';
import type { ResolvedTheme } from './theme';
import { visuallyHidden } from './viewport-dom';

export interface PaletteApi {
  /** Opens the palette with `query` in the input (empty by default); re-opening replaces it. */
  open(query?: string): void;
  close(): void;
  isOpen(): boolean;
}

export interface CommandPaletteDeps {
  container: HTMLElement;
  wrapper: HTMLElement;
  actions: ActionsApi;
  getActionContext(): ActionContext;
  getBindings(): Record<string, string[]>;
  store: ElementStore;
  registry: ElementRegistry;
  isLayerVisible(layerId: string): boolean;
  camera: Camera;
  getCanvasSize(): { w: number; h: number };
  overlayHost: LingerOverlayHost;
  stopCameraMotion(): void;
  closeContextMenu(): void;
  help: ShortcutsHelpApi;
  matchShortcut(event: KeyboardEvent): string | null;
  selectionColor: string | (() => string);
  isMac(): boolean;
  getStrings(): BoardStrings;
  frames?: FrameScheduler;
  now?: () => number;
  getTheme?: () => ResolvedTheme;
  /** Absent: the system query, sampled on open as today. */
  reducedMotion?: () => boolean;
}

interface HitExcerpt {
  text: string;
  markStart: number;
  markEnd: number;
}

interface PaletteElementRow {
  kind: 'element';
  hit: SceneSearchHit;
  badge: string;
}

type PaletteRow = PaletteActionRow | PaletteElementRow;

function hitExcerpt(hit: SceneSearchHit): HitExcerpt {
  let lineStart = 0;
  let lineEnd = hit.text.length;
  for (const boundary of hit.text.matchAll(/\r?\n/gu)) {
    if (hit.start <= boundary.index) {
      lineEnd = boundary.index;
      break;
    }
    lineStart = boundary.index + boundary[0].length;
  }
  const characters = Array.from(hit.text.slice(lineStart, lineEnd));
  const matchStart = Math.min(Math.max(hit.start - lineStart, 0), lineEnd - lineStart);
  const matchEnd = Math.min(Math.max(hit.end - lineStart, matchStart), lineEnd - lineStart);
  let start = 0;
  let startOffset = 0;
  for (const character of characters) {
    if (startOffset >= matchStart) break;
    startOffset += character.length;
    start += 1;
  }
  let end = start;
  let endOffset = startOffset;
  for (const character of characters.slice(start)) {
    if (endOffset >= matchEnd) break;
    endOffset += character.length;
    end += 1;
  }
  const windowStart = Math.max(start - 40, 0);
  const windowEnd = Math.min(windowStart + 80, characters.length);
  const before = characters.slice(windowStart, Math.max(start, windowStart)).join('');
  const marked = characters.slice(Math.max(start, windowStart), Math.min(end, windowEnd)).join('');
  const after = characters.slice(Math.min(end, windowEnd), windowEnd).join('');
  const leading = windowStart > 0 ? '…' : '';
  const trailing = windowEnd < characters.length ? '…' : '';
  const markStart = leading.length + before.length;
  return {
    text: `${leading}${before}${marked}${after}${trailing}`,
    markStart,
    markEnd: markStart + marked.length,
  };
}

let paletteId = 0;

export class CommandPalette implements PaletteApi {
  readonly help: ShortcutsHelpApi;
  private readonly search: SceneSearch;
  private readonly id = ++paletteId;
  private root: HTMLDivElement | null = null;
  private input: HTMLInputElement | null = null;
  private list: HTMLDivElement | null = null;
  private status: HTMLDivElement | null = null;
  private rows: PaletteRow[] = [];
  private activeKey: string | null = null;
  private rowSignature: string | null = null;
  private disposeShell: (() => void) | null = null;
  private opener: Element | null = null;
  private unsubscribers: (() => void)[] = [];
  private scheduled = false;
  private animator: CameraAnimator | null = null;
  private highlight: LingerOverlay<Bounds> | null = null;
  private highlightReduced = false;
  private highlightedElementId: string | null = null;
  private reduceMotion = false;

  constructor(private readonly deps: CommandPaletteDeps) {
    this.help = deps.help;
    this.search = new SceneSearch(deps.registry);
  }

  open(query = ''): void {
    this.reduceMotion = this.deps.reducedMotion?.() ?? systemPrefersReducedMotion();
    if (this.input) {
      this.input.value = query;
      this.render();
      this.input.focus({ preventScroll: true });
      return;
    }
    this.deps.closeContextMenu();
    this.help.close();
    const root = document.createElement('div');
    root.className = 'fieldnotes-palette';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    const { placeholder } = this.deps.getStrings().palette;
    root.setAttribute('aria-label', placeholder);
    const input = document.createElement('input');
    input.className = 'fieldnotes-palette-input';
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-autocomplete', 'list');
    input.placeholder = placeholder;
    const list = document.createElement('div');
    const listId = `fieldnotes-palette-list-${this.id}`;
    list.className = 'fieldnotes-palette-list';
    list.id = listId;
    list.setAttribute('role', 'listbox');
    Object.assign(list.style, { maxHeight: '60vh', overflow: 'auto' });
    input.setAttribute('aria-controls', listId);
    const status = document.createElement('div');
    status.className = 'fieldnotes-palette-status';
    status.setAttribute('aria-live', 'polite');
    visuallyHidden(status);
    input.value = query;
    input.addEventListener('input', () => this.render());
    root.append(input, list, status);
    this.root = root;
    this.input = input;
    this.list = list;
    this.status = status;
    this.opener = root.ownerDocument.activeElement;
    this.disposeShell = openDialogShell({
      container: this.deps.container,
      root,
      initialFocus: input,
      textInput: input,
      theme: this.deps.getTheme?.(),
      onDismiss: () => this.close(),
      onKeyDown: (event) => this.onKeyDown(event),
    });
    this.subscribe();
    this.render();
  }

  close(): void {
    const root = this.root;
    if (!root) return;
    this.highlight?.linger('find');
    this.highlightedElementId = null;
    this.teardown();
    focusBoard(this.deps.wrapper, root, this.opener);
  }

  isOpen(): boolean {
    return this.root !== null;
  }

  destroy(): void {
    this.teardown();
    this.animator?.dispose();
    this.animator = null;
    this.highlight?.dispose();
    this.highlight = null;
    this.highlightedElementId = null;
  }

  private subscribe(): void {
    const schedule = () => {
      if (this.scheduled) return;
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        if (this.root) this.render();
      });
    };
    this.unsubscribers = [this.deps.store.onChange(schedule), this.deps.actions.onChange(schedule)];
  }

  private unsubscribe(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers = [];
    this.scheduled = false;
  }

  private rowsFor(query: string): PaletteRow[] {
    const actions = searchActions(this.deps.actions.list(), query, {
      isEnabled: (id) => this.deps.actions.isEnabled(id),
      label: (definition) => this.deps.actions.label(definition.id),
      bindings: this.deps.getBindings(),
    });
    if (!query.trim()) return actions;
    const { types } = this.deps.getStrings().palette;
    const hits = this.search.search(this.deps.store.getAll(), query, {
      filter: (element) => this.deps.isLayerVisible(element.layerId),
    });
    return [
      ...actions,
      ...hits.map((hit) => ({
        kind: 'element' as const,
        hit,
        badge: types[hit.type] ?? hit.type,
      })),
    ];
  }

  private render(): void {
    const input = this.input;
    const list = this.list;
    const status = this.status;
    if (!input || !list || !status) return;
    const prior = this.activeKey;
    const strings = this.deps.getStrings();
    this.rows = this.rowsFor(input.value);
    if (
      this.highlightedElementId !== null &&
      !this.rows.some((row) => row.kind === 'element' && row.hit.id === this.highlightedElementId)
    ) {
      this.clearHighlight();
    }
    const first = this.rows[0];
    if (this.rows.some((row) => this.key(row) === prior)) this.activeKey = prior;
    else if (first) this.activeKey = this.key(first);
    else this.activeKey = null;
    if (!this.activeKey) input.removeAttribute('aria-activedescendant');
    const signature = JSON.stringify([
      this.activeKey,
      this.rows.map((row) => {
        if (row.kind === 'action') {
          return [
            this.key(row),
            row.label,
            row.keys.map((binding) =>
              formatBinding(binding, { mac: this.deps.isMac(), keys: strings.keys }),
            ),
          ];
        }
        const excerpt = hitExcerpt(row.hit);
        return [this.key(row), excerpt.text, excerpt.markStart, excerpt.markEnd, row.badge];
      }),
    ]);
    if (signature === this.rowSignature) return;
    this.rowSignature = signature;
    list.replaceChildren();
    const actions = this.rows.filter((row): row is PaletteActionRow => row.kind === 'action');
    const elements = this.rows.filter((row): row is PaletteElementRow => row.kind === 'element');
    if (actions.length) {
      list.append(this.group('actions', strings.palette.actions, actions));
    }
    if (elements.length) {
      list.append(this.group('board', strings.palette.board, elements));
    }
    if (!this.rows.length) {
      const empty = document.createElement('div');
      empty.className = 'fieldnotes-palette-empty';
      empty.textContent = strings.palette.noResults;
      list.append(empty);
    }
    status.textContent = this.rows.length
      ? formatString(strings.palette.results, { count: this.rows.length })
      : strings.palette.noResults;
  }

  private group(
    kind: 'actions' | 'board',
    title: string,
    rows: readonly PaletteRow[],
  ): HTMLElement {
    const group = document.createElement('div');
    group.className = 'fieldnotes-palette-group';
    group.setAttribute('role', 'group');
    const heading = document.createElement('div');
    heading.className = 'fieldnotes-palette-group-title';
    heading.id = `fieldnotes-palette-title-${this.id}-${kind}`;
    heading.setAttribute('role', 'presentation');
    heading.textContent = title;
    group.setAttribute('aria-labelledby', heading.id);
    group.append(heading);
    for (const row of rows) group.append(this.option(row));
    return group;
  }

  private option(row: PaletteRow): HTMLElement {
    const option = document.createElement('div');
    const key = this.key(row);
    const selected = key === this.activeKey;
    option.className = 'fieldnotes-palette-option';
    if (selected) option.classList.add('fieldnotes-palette-option--active');
    option.id = `fieldnotes-palette-option-${this.id}-${key}`;
    option.dataset.key = row.kind === 'action' ? row.id : row.hit.id;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(selected));
    option.addEventListener('click', () => this.commit(row));
    if (row.kind === 'action') {
      const label = document.createElement('span');
      label.textContent = row.label;
      const keys = document.createElement('span');
      keys.className = 'fieldnotes-palette-keys';
      for (const binding of row.keys) {
        const kbd = document.createElement('kbd');
        kbd.className = 'fieldnotes-key';
        kbd.textContent = formatBinding(binding, {
          mac: this.deps.isMac(),
          keys: this.deps.getStrings().keys,
        });
        keys.append(kbd);
      }
      option.append(label, keys);
    } else {
      this.appendHit(option, row.hit, row.badge);
    }
    if (selected) {
      this.input?.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView?.({ block: 'nearest' });
    }
    return option;
  }

  private appendHit(option: HTMLElement, hit: SceneSearchHit, badge: string): void {
    const excerpt = hitExcerpt(hit);
    option.append(document.createTextNode(excerpt.text.slice(0, excerpt.markStart)));
    const mark = document.createElement('mark');
    mark.textContent = excerpt.text.slice(excerpt.markStart, excerpt.markEnd);
    const badgeElement = document.createElement('span');
    badgeElement.className = 'fieldnotes-palette-badge';
    badgeElement.textContent = badge;
    option.append(mark, document.createTextNode(excerpt.text.slice(excerpt.markEnd)), badgeElement);
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (
      (event.ctrlKey || event.metaKey || event.altKey) &&
      this.deps.matchShortcut(event) === 'palette.open'
    ) {
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = this.rows.findIndex((row) => this.key(row) === this.activeKey);
      const next =
        event.key === 'ArrowDown'
          ? Math.min(index + 1, this.rows.length - 1)
          : Math.max(index - 1, 0);
      const row = this.rows[next];
      if (row) {
        this.activeKey = this.key(row);
        this.onActiveRow(row);
        this.render();
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const row = this.rows.find((candidate) => this.key(candidate) === this.activeKey);
      if (row) this.commit(row);
    }
  }

  private commit(row: PaletteRow): void {
    if (row.kind === 'action') {
      this.close();
      this.deps.actions.run(row.id, { source: 'menu' });
      return;
    }
    this.reveal(row.hit);
    this.close();
  }

  private key(row: PaletteRow): string {
    return row.kind === 'action' ? `action:${row.id}` : `element:${row.hit.id}`;
  }

  private onActiveRow(row: PaletteRow): void {
    if (row.kind === 'element') {
      this.reveal(row.hit);
      return;
    }
    this.clearHighlight();
  }

  private clearHighlight(): void {
    this.highlight?.remove('find');
    this.highlightedElementId = null;
  }

  private teardown(): void {
    this.unsubscribe();
    this.disposeShell?.();
    this.disposeShell = null;
    this.root = null;
    this.input = null;
    this.list = null;
    this.status = null;
    this.rows = [];
    this.activeKey = null;
    this.rowSignature = null;
  }

  private reveal(hit: SceneSearchHit): void {
    const element = this.deps.store.getById(hit.id);
    if (!element) {
      this.clearHighlight();
      return;
    }
    const bounds = getElementVisualBounds(element, this.deps.registry);
    if (!bounds) {
      this.clearHighlight();
      return;
    }
    this.deps.stopCameraMotion();
    const size = this.deps.getCanvasSize();
    const view = revealView(bounds, this.deps.camera.getVisibleRect(size.w, size.h));
    if (this.animator === null) {
      this.animator = new CameraAnimator(this.deps.wrapper, this.deps.camera, {
        getCanvasSize: this.deps.getCanvasSize,
        interactive: true,
        frames: this.deps.frames,
        now: this.deps.now,
      });
    }
    if (this.reduceMotion) this.animator.jumpTo(view);
    else this.animator.animateTo(view);
    if (this.highlight === null || this.highlightReduced !== this.reduceMotion) {
      this.highlight?.dispose();
      this.highlightReduced = this.reduceMotion;
      this.highlight = new LingerOverlay(
        this.deps.overlayHost,
        { holdMs: 1500, fadeMs: this.reduceMotion ? 0 : 400 },
        (ctx, entry, alpha) => {
          const pad = 4 / this.deps.camera.zoom;
          ctx.globalAlpha = alpha;
          ctx.strokeStyle =
            typeof this.deps.selectionColor === 'function'
              ? this.deps.selectionColor()
              : this.deps.selectionColor;
          ctx.lineWidth = 2 / this.deps.camera.zoom;
          ctx.strokeRect(entry.x - pad, entry.y - pad, entry.w + pad * 2, entry.h + pad * 2);
        },
        this.deps.now,
      );
    }
    this.highlight.set('find', bounds);
    this.highlightedElementId = hit.id;
  }
}

export function createPaletteActions(
  palette: PaletteApi,
  help: ShortcutsHelpApi,
): ActionDefinition[] {
  return [
    {
      id: 'palette.open',
      label: DEFAULT_BOARD_STRINGS.actions['palette.open'],
      keywords: ['search', 'find', 'commands', 'go to'],
      shortcut: ['mod+k'],
      enabled: () => !palette.isOpen(),
      perform: () => palette.open(),
    },
    {
      id: 'palette.help',
      label: DEFAULT_BOARD_STRINGS.actions['palette.help'],
      keywords: ['help', 'keys', 'bindings', 'shortcuts'],
      shortcut: ['?'],
      allowShift: true,
      enabled: () => !help.isOpen(),
      perform: (_context, invocation) => {
        if (invocation.repeat) return false;
        help.open();
      },
    },
  ];
}
