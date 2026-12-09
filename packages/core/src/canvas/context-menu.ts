import type { Point } from '../core/types';
import type { ResolvedTheme } from './theme';
import { ensureContextMenuStyles } from './context-menu-styles';

export type ContextMenuItem =
  { label: string; action: string; disabled?: boolean } | { separator: true };

export interface ContextMenuOptions {
  onCommand: (action: string) => void;
  onClose: () => void;
  getTheme?: () => ResolvedTheme;
  onThemeChange?: (listener: (theme: ResolvedTheme) => void) => () => void;
}

export class ContextMenu {
  private el: HTMLDivElement | null = null;
  private outsideListener: ((e: PointerEvent) => void) | null = null;
  private keyListener: ((e: KeyboardEvent) => void) | null = null;
  private unsubscribeTheme: (() => void) | null = null;

  constructor(private readonly options: ContextMenuOptions) {}

  isOpen(): boolean {
    return this.el !== null;
  }

  open(items: ContextMenuItem[], screenPos: Point): void {
    this.close();
    ensureContextMenuStyles(document);
    const el = document.createElement('div');
    el.className = 'fieldnotes-context-menu';
    Object.assign(el.style, {
      position: 'fixed',
      left: `${screenPos.x}px`,
      top: `${screenPos.y}px`,
      zIndex: '10000',
      display: 'flex',
      flexDirection: 'column',
    });
    for (const item of items) {
      if ('separator' in item) {
        const sep = document.createElement('div');
        sep.className = 'fieldnotes-context-menu-separator';
        sep.setAttribute('role', 'separator');
        Object.assign(sep.style, {
          height: '1px',
          margin: '4px 0',
          background: 'currentColor',
          opacity: '0.2',
        });
        el.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'fieldnotes-context-menu-item' +
        (item.disabled ? ' fieldnotes-context-menu-item--disabled' : '');
      btn.textContent = item.label;
      if (item.disabled) {
        btn.disabled = true;
      } else {
        btn.addEventListener('click', () => {
          this.options.onCommand(item.action);
          this.close();
        });
      }
      el.appendChild(btn);
    }
    const theme = this.options.getTheme?.();
    if (theme) applyTheme(el, theme);
    this.unsubscribeTheme = this.options.onThemeChange?.((t) => applyTheme(el, t)) ?? null;
    document.body.appendChild(el);
    this.el = el;
    this.clampToViewport(el, screenPos);

    this.keyListener = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Consumed so later Escape listeners see it as handled.
      e.preventDefault();
      this.close();
    };
    document.addEventListener('keydown', this.keyListener);

    this.outsideListener = (e: PointerEvent) => {
      if (this.el && !this.el.contains(e.target as Node)) this.close();
    };
    // Defer attaching so the opening gesture's own pointerdown doesn't immediately close it.
    setTimeout(() => {
      if (this.outsideListener) document.addEventListener('pointerdown', this.outsideListener);
    }, 0);
  }

  close(): void {
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;
    if (this.keyListener) {
      document.removeEventListener('keydown', this.keyListener);
      this.keyListener = null;
    }
    if (this.outsideListener) {
      document.removeEventListener('pointerdown', this.outsideListener);
      this.outsideListener = null;
    }
    if (this.el) {
      this.el.remove();
      this.el = null;
      this.options.onClose();
    }
  }

  dispose(): void {
    this.close();
  }

  private clampToViewport(el: HTMLElement, screenPos: Point): void {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && screenPos.x + rect.width > window.innerWidth) {
      el.style.left = `${Math.max(0, screenPos.x - rect.width)}px`;
    }
    if (rect.height > 0 && screenPos.y + rect.height > window.innerHeight) {
      el.style.top = `${Math.max(0, screenPos.y - rect.height)}px`;
    }
  }
}

function applyTheme(el: HTMLElement, { tokens }: ResolvedTheme): void {
  const vars: [string, string][] = [
    ['bg', tokens.toolbarBackground],
    ['border', tokens.toolbarBorder],
    ['active', tokens.toolbarActive],
    ['fg', tokens.chromeText],
    ['focus-ring', tokens.focusRing],
  ];
  for (const [name, value] of vars) {
    // An empty token (light chromeText) falls back to the stylesheet default.
    if (value) el.style.setProperty(`--fieldnotes-context-menu-theme-${name}`, value);
    else el.style.removeProperty(`--fieldnotes-context-menu-theme-${name}`);
  }
}
