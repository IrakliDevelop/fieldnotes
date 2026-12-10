import type { Point } from '../core/types';
import type { ResolvedTheme } from './theme';
import { ensureContextMenuStyles } from './context-menu-styles';
import { isRtl } from './direction';

export type ContextMenuItem =
  { label: string; action: string; disabled?: boolean } | { separator: true };

export interface ContextMenuOptions {
  onCommand: (action: string) => void;
  onClose?: () => void;
  getTheme?: () => ResolvedTheme;
  onThemeChange?: (listener: (theme: ResolvedTheme) => void) => () => void;
  /** Called after Escape, Tab or a choice closes a menu that held focus. */
  onReturnFocus?: () => void;
  /** Keys reach the menu only while focus is in it, on this board, or nowhere. */
  board?: HTMLElement;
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

  open(items: ContextMenuItem[], screenPos: Point, options?: { focus?: boolean }): void {
    this.close();
    ensureContextMenuStyles(document);
    const el = document.createElement('div');
    el.className = 'fieldnotes-context-menu';
    el.setAttribute('role', 'menu');
    const rtl = this.options.board !== undefined && isRtl(this.options.board);
    if (rtl) el.dir = 'rtl';
    Object.assign(el.style, {
      position: 'fixed',
      left: `${screenPos.x}px`,
      top: `${screenPos.y}px`,
      // Matches @fieldnotes/ui's editor layer; appended later to body, so the menu paints above it.
      zIndex: '2147483647',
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
      btn.setAttribute('role', 'menuitem');
      if (item.disabled) {
        btn.disabled = true;
        btn.setAttribute('aria-disabled', 'true');
      } else {
        btn.addEventListener('click', () => {
          this.options.onCommand(item.action);
          this.dismiss();
        });
      }
      el.appendChild(btn);
    }
    const theme = this.options.getTheme?.();
    if (theme) applyTheme(el, theme);
    this.unsubscribeTheme = this.options.onThemeChange?.((t) => applyTheme(el, t)) ?? null;
    document.body.appendChild(el);
    this.el = el;
    this.clampToViewport(el, screenPos, rtl);
    const enabled = [...el.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (options?.focus) enabled[0]?.focus({ preventScroll: true });

    this.keyListener = (e: KeyboardEvent) => {
      if (!this.ownsKeys(el)) return;
      const n = enabled.length;
      const at = enabled.findIndex((b) => b === document.activeElement);
      let next: number | null = null;
      if (e.key === 'ArrowDown') next = (at + 1) % n;
      else if (e.key === 'ArrowUp') next = at <= 0 ? n - 1 : at - 1;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = n - 1;
      else if (e.key === 'Escape' || e.key === 'Tab') this.dismiss();
      else if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      // Handled here only, so the board's window shortcuts never see the key.
      e.preventDefault();
      e.stopPropagation();
      if (next !== null) enabled[next]?.focus({ preventScroll: true });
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
      this.options.onClose?.();
    }
  }

  dispose(): void {
    this.close();
  }

  private ownsKeys(el: HTMLElement): boolean {
    const active = document.activeElement;
    if (active === null || active === document.body || el.contains(active)) return true;
    // Read from the board's root so a shadow-root mount counts as the board.
    const root = this.options.board?.getRootNode();
    return (
      root !== undefined && 'activeElement' in root && root.activeElement === this.options.board
    );
  }

  /** Closes; focus returns to the board when it was inside the menu. */
  dismiss(): void {
    const hadFocus = this.el?.contains(document.activeElement) ?? false;
    this.close();
    if (hadFocus) this.options.onReturnFocus?.();
  }

  private clampToViewport(el: HTMLElement, screenPos: Point, rtl: boolean): void {
    const rect = el.getBoundingClientRect();
    // Under rtl the menu's top-right corner sits at the pointer.
    if (rtl) {
      el.style.left = `${Math.max(0, screenPos.x - rect.width)}px`;
    } else if (rect.width > 0 && screenPos.x + rect.width > window.innerWidth) {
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
