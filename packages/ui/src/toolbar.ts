import type { ActionDefinition, Tool, Viewport } from '@fieldnotes/core';
import { createButton } from './button';
import { createIcon } from './icons';
import { createPieceBase } from './piece';
import { shortcutText } from './shortcut-text';
import { defaultToolbarItems } from './toolbar-items';
import type { ToolVariant, ToolbarItem } from './toolbar-items';
import type { PieceOptions, UiPiece } from './types';

/** Options for createToolbar. */
export interface ToolbarOptions extends PieceOptions {
  /** Default: defaultToolbarItems(viewport), re-read when tools register. */
  items?: readonly ToolbarItem[];
}

type ToolItem = Extract<ToolbarItem, { tool: string }>;

interface Control {
  readonly key: string;
  readonly button: HTMLButtonElement;
  sync(): void;
}

interface Flyout {
  readonly button: HTMLButtonElement;
  readonly menu: HTMLElement;
  sync(): void;
}

// Core's palette uses the same test, so hints read the same in both.
const isMac = (): boolean => /Mac|iPhone|iPad|iPod/.test(navigator.platform);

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

  const onOutside = (event: PointerEvent) => {
    if (!event.composedPath().includes(root)) closeFlyout();
  };
  const closeFlyout = () => {
    if (!flyout) return;
    flyout.menu.remove();
    flyout.button.setAttribute('aria-expanded', 'false');
    flyout = null;
    doc.removeEventListener('pointerdown', onOutside);
  };

  const activate = (item: ToolItem) => {
    const run = () => {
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

  const actionButton = (
    id: string,
  ): { action: ActionDefinition; button: HTMLButtonElement } | null => {
    const action = viewport.actions.get(id);
    if (!action) return null;
    const label =
      typeof action.label === 'function'
        ? action.label({ viewport, store: viewport.store, selectedIds: viewport.getSelectedIds() })
        : action.label;
    const binding = viewport.shortcuts.getBindings()[id]?.[0];
    const keys = binding === undefined ? undefined : shortcutText(binding, isMac());
    const button = createButton(doc, { label, icon: action.icon, hint: keys?.hint });
    if (keys) {
      button.setAttribute('aria-keyshortcuts', keys.aria);
      button.title = `${label} (${keys.hint})`;
    }
    return { action, button };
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
    const entries = variants.map((variant) => {
      const entry = createButton(doc, { label: variant.label, icon: variant.icon });
      entry.setAttribute('role', 'menuitemradio');
      entry.addEventListener('click', () => {
        tool.setOptions?.(variant.options);
        activate(item);
        closeFlyout();
        button.focus();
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
    menu.style.left = `${button.offsetLeft - strip.scrollLeft}px`;
    const parent = root.offsetParent;
    const lower = parent !== null && 2 * root.offsetTop + root.offsetHeight > parent.clientHeight;
    menu.style[lower ? 'bottom' : 'top'] = 'calc(100% + 8px)';
    root.append(menu);
    const sync = () => {
      for (const { variant, entry } of entries) {
        entry.setAttribute('aria-checked', String(isCurrent(tool, variant)));
      }
    };
    sync();
    flyout = { button, menu, sync };
    button.setAttribute('aria-expanded', 'true');
    doc.addEventListener('pointerdown', onOutside);
    const checked = entries.find(({ entry }) => entry.getAttribute('aria-checked') === 'true');
    (checked ?? entries[0])?.entry.focus();
  };

  const toolControl = (item: ToolItem): Control | null => {
    const id = `tool.${item.tool}`;
    const tool = viewport.toolManager.getTool(item.tool);
    const made = tool ? actionButton(id) : null;
    if (!tool || !made) return null;
    const { action, button } = made;
    const variants = item.variants && item.variants.length >= 2 ? item.variants : undefined;
    button.addEventListener('click', () => {
      const wasOpen = flyout?.button === button;
      closeFlyout();
      activate(item);
      if (variants && !wasOpen) openFlyout(tool, item, variants, button);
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
    const made = actionButton(id);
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
        button.disabled = !viewport.actions.isEnabled(id);
      },
    };
  };

  const sync = () => {
    for (const control of controls) control.sync();
    flyout?.sync();
    const stop =
      controls.find((control) => control.button.getAttribute('aria-pressed') === 'true') ??
      controls[0];
    for (const control of controls) control.button.tabIndex = control === stop ? 0 : -1;
  };

  const render = () => {
    const focused = controls.find((control) => control.button === doc.activeElement)?.key;
    closeFlyout();
    for (const dispose of renderCleanups.splice(0)) dispose();
    strip.setAttribute('aria-label', base.strings.toolbar);
    controls = [];
    const nodes: HTMLElement[] = [];
    for (const item of current.items ?? defaultToolbarItems(viewport)) {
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
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % buttons.length;
        break;
      case 'ArrowLeft':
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
  base.onCleanup(viewport.actions.onStateChange(sync));
  base.onCleanup(() => {
    closeFlyout();
    for (const dispose of renderCleanups.splice(0)) dispose();
  });
  render();

  return {
    element: root,
    update: (next) => {
      current = next ?? {};
      base.setStrings(current.strings);
      render();
    },
    destroy: base.destroy,
  };
}
