import {
  createFormatPanel,
  createLayersPanel,
  createToolbar,
  createZoomBar,
  DEFAULT_UI_STRINGS,
} from '@fieldnotes/ui';
import { icon, registerPlaygroundIcons } from '../icons';
import { pseudoStrings } from '../pseudo-strings';
import type { Scene, SceneId, SceneInstance, Shell } from '../scene';
import { renderMenu } from './menu';
import { renderSceneSwitcher } from './scene-switcher';
import { createToaster } from './toast';

/** The scene currently in the stage; `instance` is null when its mount threw. */
export interface Mounted {
  readonly id: SceneId;
  readonly instance: SceneInstance | null;
}

const MAX_AVATARS = 4;

// `?strings=pseudo` brackets the pieces' labels, as the scenes do the board's.
const strings =
  new URLSearchParams(location.search).get('strings') === 'pseudo'
    ? pseudoStrings(DEFAULT_UI_STRINGS)
    : undefined;

function avatar(className: string, text: string, title: string): HTMLElement {
  const el = document.createElement('span');
  el.className = className;
  // Names come from peers, so they only ever reach textContent.
  el.textContent = text;
  el.title = title;
  return el;
}

const initials = (name: string): string =>
  name
    .split(' ')
    .map((word) => word.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();

// Core binds these to select.cycle and the nudges; in the chrome they belong to the browser.
const CHROME_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

function sheetToggle(label: string, name: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.setAttribute('aria-expanded', 'false');
  button.append(icon(name));
  return button;
}

function zone(parent: HTMLElement, name: string, island = true): HTMLElement {
  const root = document.createElement('div');
  if (island) root.className = 'island';
  root.dataset['chrome'] = name;
  parent.append(root);
  return root;
}

/** Builds the chrome zones in `chrome` and returns the Shell scenes talk to. */
export function createShell(
  chrome: HTMLElement,
  scenes: readonly Scene[],
  current: () => Mounted | null,
  switchScene: (id: SceneId) => void,
): Shell {
  registerPlaygroundIcons();
  const header = document.createElement('div');
  header.className = 'header-row';
  chrome.append(header);
  const closeMenu = renderMenu(zone(header, 'menu'));
  const tools = zone(header, 'tools', false);
  const switcher = document.createElement('div');
  switcher.className = 'scene-switcher';
  // Narrow layouts only, pinned at the start of the tool pill: the sheet opens on demand.
  const styleToggle = sheetToggle('Style', 'palette');
  styleToggle.dataset['styleToggle'] = '';
  tools.append(styleToggle);
  const layersToggle = sheetToggle('Layers', 'layers');
  const avatars = document.createElement('div');
  avatars.className = 'avatars';
  const topRight = zone(header, 'top-right');
  topRight.append(switcher, layersToggle, avatars);
  const zoom = zone(chrome, 'zoom', false);
  const style = zone(chrome, 'style', false);
  const layers = zone(chrome, 'layers', false);
  const setStyleOpen = (open: boolean): void => {
    style.toggleAttribute('data-open', open);
    styleToggle.setAttribute('aria-expanded', String(open));
    if (open) setLayersOpen(false);
  };
  const setLayersOpen = (open: boolean): void => {
    layers.hidden = !open;
    layersToggle.setAttribute('aria-expanded', String(open));
    if (open) setStyleOpen(false);
  };
  setLayersOpen(false);
  styleToggle.addEventListener('click', () =>
    setStyleOpen(styleToggle.getAttribute('aria-expanded') !== 'true'),
  );
  layersToggle.addEventListener('click', () =>
    setLayersOpen(layersToggle.getAttribute('aria-expanded') !== 'true'),
  );
  const closeOnEscape = (
    el: HTMLElement,
    toggle: HTMLButtonElement,
    setOpen: (open: boolean) => void,
  ): void => {
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || toggle.getAttribute('aria-expanded') !== 'true') return;
      // A toggle a resize to wide hid can still read expanded; Escape then belongs to the board.
      if (toggle.offsetParent === null) return;
      // Core's select.none must not also run.
      event.stopPropagation();
      setOpen(false);
      toggle.focus();
    });
  };
  closeOnEscape(style, styleToggle, setStyleOpen);
  closeOnEscape(layers, layersToggle, setLayersOpen);
  const toast = createToaster(zone(chrome, 'toast', false));
  let unbinders: (() => void)[] = [];
  const boardWrapper = (): HTMLElement | null =>
    current()?.instance?.viewport.domLayer.parentElement ?? null;
  chrome.addEventListener('keydown', (event) => {
    if (CHROME_KEYS.has(event.key)) event.stopPropagation();
  });
  // The playground's digit keys stay with a widget's own controls, as before core bound them.
  document.addEventListener('keydown', (event) => {
    const { target } = event;
    if (
      /^\d$/.test(event.key) &&
      target instanceof Element &&
      target.closest('[data-element-id]')
    ) {
      event.stopPropagation();
    }
  });
  // Focus dropped to the page goes back to the board; a press on bare chrome blurs the board itself.
  document.addEventListener('focusout', (event) => {
    // A window losing focus (Alt-Tab) also blurs with no related target; leave that alone.
    if (event.relatedTarget === null && document.hasFocus()) {
      boardWrapper()?.focus({ preventScroll: true });
    }
  });

  return {
    toast,
    setPeers: (peers) => {
      const shown = peers.slice(0, MAX_AVATARS).map((peer) => {
        const el = avatar('avatar', initials(peer.name), peer.name);
        el.dataset['peer'] = peer.id;
        el.style.backgroundColor = peer.color;
        return el;
      });
      const extra = peers.length - MAX_AVATARS;
      if (extra > 0) shown.push(avatar('avatar avatar-more', `+${extra}`, `${extra} more`));
      avatars.replaceChildren(...shown);
      // Phones show only this count, as a badge on the Collaborate button.
      const collaborate = topRight.querySelector<HTMLElement>('[data-collaborate]');
      if (!collaborate) return;
      if (peers.length > 0) collaborate.dataset['peerCount'] = String(peers.length);
      else delete collaborate.dataset['peerCount'];
    },
    refresh: () => {
      closeMenu();
      for (const unbind of unbinders) unbind();
      unbinders = [];
      const mounted = current();
      if (!mounted) return;
      renderSceneSwitcher(switcher, scenes, mounted.id, switchScene);
      const { instance } = mounted;
      for (const el of [tools, zoom, layersToggle]) el.hidden = !instance;
      if (!instance) {
        style.hidden = true;
        setStyleOpen(false);
        setLayersOpen(false);
        return;
      }
      const { viewport } = instance;
      for (const [name, key] of Object.entries(instance.keys)) {
        const id = `tool.${name}`;
        const rest = (viewport.shortcuts.getBindings()[id] ?? []).filter((b) => b !== key);
        viewport.shortcuts.rebind(id, [key, ...rest]);
      }
      const toolbar = createToolbar(viewport, { items: instance.toolbar, strings });
      const zoomBar = createZoomBar(viewport, { strings });
      const formatPanel = createFormatPanel(viewport, {
        ...instance.format,
        strings,
        onContentChange: (hasContent) => {
          style.hidden = !hasContent;
          styleToggle.disabled = !hasContent;
          if (!hasContent) setStyleOpen(false);
        },
      });
      const layersPanel = createLayersPanel(viewport, { strings });
      tools.append(toolbar.element);
      zoom.append(zoomBar.element);
      style.append(formatPanel.element);
      layers.append(layersPanel.element);
      if (document.activeElement === document.body) boardWrapper()?.focus({ preventScroll: true });
      unbinders = [
        toolbar.destroy,
        zoomBar.destroy,
        formatPanel.destroy,
        layersPanel.destroy,
        viewport.addKeyboardScope(chrome),
      ];
    },
  };
}
