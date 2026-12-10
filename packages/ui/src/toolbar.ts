import type { Tool, Viewport } from '@fieldnotes/core';
import { canRunNow, createActionButton, createButton } from './button';
import { isRtl } from './direction';
import { createIcon } from './icons';
import { createPieceBase, nextId } from './piece';
import { defaultToolbarItems } from './toolbar-items';
import type { ToolVariant, ToolbarItem } from './toolbar-items';
import type { PieceOptions, UiPiece } from './types';

/** Options for createToolbar. */
export interface ToolbarOptions extends PieceOptions {
  /** Default: defaultToolbarItems(viewport), re-read when tools register. */
  items?: readonly ToolbarItem[];
}

type ToolItem = Extract<ToolbarItem, { tool: string }>;

const ICON_AND_HINT = { icon: true, hint: true };

interface Control {
  readonly key: string;
  readonly button: HTMLButtonElement;
  sync(): void;
}

interface Flyout {
  readonly button: HTMLButtonElement;
  readonly menu: HTMLElement;
  readonly onFocusOut: (event: FocusEvent) => void;
  sync(): void;
}

const isNode = (target: EventTarget | null): target is Node =>
  target !== null && 'nodeType' in target;

function isCurrent(tool: Tool, variant: ToolVariant): boolean {
  const actual = new Map<string, unknown>(Object.entries(tool.getOptions?.() ?? {}));
  return Object.entries(variant.options).every(([key, value]) => Object.is(actual.get(key), value));
}

/** Renders the registered tools and the given actions, with flyouts and arrow-key movement. */
export function createToolbar(
  viewport: Viewport,
  options: ToolbarOptions = {},
): UiPiece<ToolbarOptions> {
  const base = createPieceBase(viewport, 'fieldnotes-ui-toolbar fieldnotes-ui-island', options);
  const root = base.element;
  const doc = root.ownerDocument;
  const strip = doc.createElement('div');
  strip.className = 'fieldnotes-ui-toolbar-strip';
  strip.setAttribute('role', 'toolbar');
  strip.setAttribute('aria-orientation', 'horizontal');
  root.append(strip);
  let current = options;
  let controls: Control[] = [];
  let flyout: Flyout | null = null;
  const renderCleanups: (() => void)[] = [];
  let destroyed = false;
  // Only the latest activation may finish, so a slow gate cannot override a later click.
  let activation = 0;

  const onOutside = (event: PointerEvent) => {
    if (!event.composedPath().includes(root)) closeFlyout();
  };
  const closeFlyout = () => {
    if (!flyout) return;
    flyout.menu.remove();
    flyout.button.setAttribute('aria-expanded', 'false');
    flyout.button.removeAttribute('aria-controls');
    flyout.button.removeEventListener('focusout', flyout.onFocusOut);
    flyout = null;
    doc.removeEventListener('pointerdown', onOutside);
  };

  /** Runs the gate, then `apply` and the tool action; a cancelled gate changes nothing. */
  const activate = (item: ToolItem, apply?: () => void) => {
    const token = ++activation;
    const run = () => {
      if (destroyed || token !== activation) return;
      apply?.();
      viewport.actions.run(`tool.${item.tool}`, { source: 'api' });
    };
    const gate = item.beforeActivate;
    if (!gate) {
      run();
      return;
    }
    void Promise.resolve()
      .then(gate)
      .catch(() => false)
      .then((ok) => {
        if (ok) run();
      });
  };

  const openFlyout = (
    tool: Tool,
    item: ToolItem,
    variants: readonly ToolVariant[],
    button: HTMLButtonElement,
  ) => {
    const menu = doc.createElement('div');
    menu.className = 'fieldnotes-ui-flyout fieldnotes-ui-island';
    menu.setAttribute('role', 'menu');
    menu.id = nextId('flyout');
    const entries = variants.map((variant) => {
      const entry = createButton(doc, { label: variant.label, icon: variant.icon });
      entry.setAttribute('role', 'menuitemradio');
      entry.addEventListener('click', (event) => {
        const pick = () => tool.setOptions?.(variant.options);
        // The button click already ran the gate for an active tool; picking is not an activation.
        if (viewport.toolManager.activeTool === tool) pick();
        else activate(item, pick);
        closeFlyout();
        if (event.detail === 0) button.focus();
        else base.focusBoard();
      });
      return { variant, entry };
    });
    menu.append(...entries.map(({ entry }) => entry));
    menu.addEventListener('keydown', (event) => {
      const index = entries.findIndex(({ entry }) => entry === doc.activeElement);
      if (event.key === 'Escape') {
        closeFlyout();
        button.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        // Nothing focused: ArrowUp starts at the last item.
        const next = index === -1 && step < 0 ? -1 : (index + step) % entries.length;
        entries.at(next)?.entry.focus();
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    });
    const r = root.getBoundingClientRect();
    const win = doc.defaultView ?? window;
    // Rects, not scrollLeft, under rtl: Chromium's rtl scrollLeft is negative.
    // `right` counts from the padding edge, so the island's border comes off.
    if (isRtl(root)) {
      const border = parseFloat(win.getComputedStyle(root).borderRightWidth) || 0;
      menu.style.right = `${r.right - border - button.getBoundingClientRect().right}px`;
    } else menu.style.left = `${button.offsetLeft - strip.scrollLeft}px`;
    // Open toward the larger visible part of the board, wherever the host wraps the toolbar.
    const a = (viewport.domLayer.parentElement ?? root).getBoundingClientRect();
    const top = Math.max(a.top, 0);
    const bottom = Math.min(a.bottom, win.innerHeight);
    menu.dataset.side = r.top + r.bottom > top + bottom ? 'up' : 'down';
    root.append(menu);
    const sync = () => {
      for (const { variant, entry } of entries) {
        entry.setAttribute('aria-checked', String(isCurrent(tool, variant)));
      }
    };
    sync();
    // A null target is a press on something unfocusable (Safari buttons); onOutside handles presses.
    const onFocusOut = (event: FocusEvent) => {
      const to = event.relatedTarget;
      if (isNode(to) && to !== button && !menu.contains(to)) closeFlyout();
    };
    menu.addEventListener('focusout', onFocusOut);
    button.addEventListener('focusout', onFocusOut);
    flyout = { button, menu, onFocusOut, sync };
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', menu.id);
    doc.addEventListener('pointerdown', onOutside);
    const checked = entries.find(({ entry }) => entry.getAttribute('aria-checked') === 'true');
    (checked ?? entries[0])?.entry.focus();
  };

  const toolControl = (item: ToolItem): Control | null => {
    const id = `tool.${item.tool}`;
    const tool = viewport.toolManager.getTool(item.tool);
    const made = tool ? createActionButton(doc, viewport, id, ICON_AND_HINT) : null;
    if (!tool || !made) return null;
    const { action, button } = made;
    const variants = item.variants && item.variants.length >= 2 ? item.variants : undefined;
    button.addEventListener('click', () => {
      const wasOpen = flyout?.button === button;
      closeFlyout();
      // A re-render during an async gate replaces this button; its flyout would be orphaned.
      const open =
        variants && !wasOpen
          ? () => button.isConnected && openFlyout(tool, item, variants, button)
          : undefined;
      activate(item, open);
    });
    let shown = action.icon;
    const control: Control = {
      key: id,
      button,
      sync: () => {
        button.setAttribute('aria-pressed', String(viewport.actions.isChecked(id)));
        if (!variants) return;
        const icon = variants.find((variant) => isCurrent(tool, variant))?.icon ?? action.icon;
        const svg = icon === undefined || icon === shown ? null : createIcon(icon, doc);
        if (!svg) return;
        button.firstElementChild?.replaceWith(svg);
        shown = icon;
      },
    };
    if (variants) {
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
      const unsubscribe = tool.onOptionsChange?.(sync);
      if (unsubscribe) renderCleanups.push(unsubscribe);
    }
    return control;
  };

  const actionControl = (id: string): Control | null => {
    const made = createActionButton(doc, viewport, id, ICON_AND_HINT);
    if (!made) return null;
    const { button } = made;
    button.addEventListener('click', () => {
      closeFlyout();
      viewport.actions.run(id, { source: 'api' });
    });
    return {
      key: id,
      button,
      sync: () => {
        button.disabled = !canRunNow(viewport, id);
      },
    };
  };

  const sync = () => {
    for (const control of controls) control.sync();
    flyout?.sync();
    const stop =
      controls.find((control) => control.button.getAttribute('aria-pressed') === 'true') ??
      controls.find((control) => !control.button.disabled);
    for (const control of controls) control.button.tabIndex = control === stop ? 0 : -1;
  };

  const render = () => {
    const focused = controls.find((control) => control.button === doc.activeElement)?.key;
    closeFlyout();
    for (const dispose of renderCleanups.splice(0)) dispose();
    strip.setAttribute('aria-label', base.strings.toolbar);
    controls = [];
    const nodes: HTMLElement[] = [];
    for (const item of current.items ?? defaultToolbarItems(viewport, base.strings)) {
      if ('separator' in item) {
        const separator = doc.createElement('div');
        separator.className = 'fieldnotes-ui-separator';
        separator.setAttribute('role', 'separator');
        nodes.push(separator);
        continue;
      }
      const control = 'tool' in item ? toolControl(item) : actionControl(item.action);
      if (!control) continue;
      controls.push(control);
      nodes.push(control.button);
    }
    strip.replaceChildren(...nodes);
    sync();
    controls.find((control) => control.key === focused)?.button.focus();
  };

  strip.addEventListener('keydown', (event) => {
    const buttons = controls.map((control) => control.button).filter((button) => !button.disabled);
    const index = buttons.findIndex((button) => button === doc.activeElement);
    const rtl = isRtl(strip);
    let next: number;
    switch (event.key) {
      case rtl ? 'ArrowLeft' : 'ArrowRight':
        next = (index + 1) % buttons.length;
        break;
      case rtl ? 'ArrowRight' : 'ArrowLeft':
        next = index - 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = -1;
        break;
      default:
        return;
    }
    event.preventDefault();
    // The piece base already isolates the arrows.
    if (event.key === 'Home' || event.key === 'End') event.stopPropagation();
    buttons.at(next)?.focus();
  });

  base.onCleanup(viewport.toolManager.onRegister(render));
  base.onCleanup(viewport.actions.onChange(render));
  base.onCleanup(viewport.shortcuts.onChange(render));
  base.onCleanup(viewport.onStringsChange(render));
  base.onCleanup(viewport.actions.onStateChange(sync));
  base.onCleanup(viewport.history.onChange(sync));
  base.onCleanup(() => {
    destroyed = true;
    closeFlyout();
    for (const dispose of renderCleanups.splice(0)) dispose();
  });
  render();

  return {
    element: root,
    update: (next) => {
      if (destroyed) return;
      current = next ?? {};
      base.setStrings(current.strings);
      render();
    },
    destroy: base.destroy,
  };
}
