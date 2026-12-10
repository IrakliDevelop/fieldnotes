import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, InjectionToken, NgZone, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MinimapController, Viewport } from '@fieldnotes/core';
import { FIELDNOTES_VIEWPORT } from './context';
import { FieldNotesCanvas } from './field-notes-canvas';
import { Minimap } from './minimap';
import { createTestViewport, destroyTestViewports } from './test-utils/create-test-viewport';

// Permissive fake 2D context: these tests assert controller lifecycle, not drawing output.
function makeContext(): CanvasRenderingContext2D {
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(target, prop) {
      if (typeof prop === 'string' && prop in target) return target[prop];
      return vi.fn();
    },
    set(target, prop, value) {
      if (typeof prop === 'string') target[prop] = value;
      return true;
    },
  };
  return new Proxy({}, handler) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => makeContext());
});

afterEach(() => {
  vi.restoreAllMocks();
  destroyTestViewports();
});

const DEFAULT_COLLAPSED = new InjectionToken<boolean>('DEFAULT_COLLAPSED');

@Component({
  imports: [FieldNotesCanvas, Minimap],
  template: `<fn-canvas (ready)="viewport = $event">
    @if (shown()) {
      <fn-minimap
        class="corner"
        [width]="width()"
        [height]="height()"
        [defaultCollapsed]="defaultCollapsed"
      />
    }
  </fn-canvas>`,
})
class Host {
  viewport: Viewport | null = null;
  readonly defaultCollapsed = inject(DEFAULT_COLLAPSED, { optional: true }) ?? false;
  readonly shown = signal(true);
  readonly width = signal(200);
  readonly height = signal(140);
}

@Component({
  imports: [Minimap],
  template: '<fn-minimap [defaultCollapsed]="true" />',
})
class NullViewportHost {}

async function mount(defaultCollapsed = false) {
  TestBed.configureTestingModule({
    providers: [{ provide: DEFAULT_COLLAPSED, useValue: defaultCollapsed }],
  });
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  const root: HTMLElement = fixture.nativeElement;
  const click = async (selector: string) => {
    root.querySelector<HTMLButtonElement>(selector)?.click();
    await fixture.whenStable();
  };
  return { fixture, host: fixture.componentInstance, root, click };
}

const collapseButton = 'button[aria-label="Collapse minimap"]';
const expandButton = 'button[aria-label="Expand minimap"]';

describe('Minimap', () => {
  it('renders an expanded minimap by default', async () => {
    const { root } = await mount();
    // Scoped to fn-minimap: core adds its own overlay canvases on later render frames.
    expect(root.querySelectorAll('fn-minimap canvas').length).toBe(1);
    expect(root.querySelector(collapseButton)?.textContent?.trim()).toBe('–');
  });

  it('renders only a button when defaultCollapsed', async () => {
    const { root } = await mount(true);
    expect(root.querySelectorAll('fn-minimap canvas').length).toBe(0);
    expect(root.querySelector(expandButton)?.textContent?.trim()).toBe('▣');
    expect(root.querySelector(collapseButton)).toBeNull();
  });

  it('the collapsed minimap button keeps its light chrome', async () => {
    const { root } = await mount(true);
    const button = root.querySelector<HTMLButtonElement>(expandButton);
    if (!button) throw new Error('no expand button');
    expect(button.style.background).toBe('rgba(255, 255, 255, 0.85)');
    expect(button.style.border).toBe('1px solid rgba(0, 0, 0, 0.15)');
    expect(button.style.color).toBe('');
  });

  it('keeps base light chrome while its viewport signal is null', async () => {
    TestBed.configureTestingModule({
      providers: [{ provide: FIELDNOTES_VIEWPORT, useValue: signal<Viewport | null>(null) }],
    });
    const fixture = TestBed.createComponent(NullViewportHost);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const button = root.querySelector<HTMLButtonElement>(expandButton);
    if (!button) throw new Error('no expand button');

    const style = button.getAttribute('style');
    if (!style) throw new Error('no inline style');
    expect(style).toContain('border: 1px solid rgba(0,0,0,0.15)');
    expect(style).toContain('background: rgba(255,255,255,0.85)');
    expect(style.indexOf('border: 1px solid rgba(0,0,0,0.15)')).toBeLessThan(
      style.indexOf('border-radius'),
    );
    expect(style.indexOf('background: rgba(255,255,255,0.85)')).toBeLessThan(
      style.indexOf('cursor'),
    );
    expect(button.style.background).toBe('rgba(255, 255, 255, 0.85)');
    expect(button.style.border).toBe('1px solid rgba(0, 0, 0, 0.15)');
    expect(button.style.color).toBe('');
  });

  it('the collapsed minimap button updates to dark chrome', async () => {
    const { fixture, host, root } = await mount(true);
    if (!host.viewport) throw new Error('viewport not mounted');

    host.viewport.setTheme('dark');
    await fixture.whenStable();
    const button = root.querySelector<HTMLButtonElement>(expandButton);
    if (!button) throw new Error('no expand button');
    expect(button.style.background).toBe('rgba(30, 31, 34, 0.85)');
    expect(button.style.border).toBe('1px solid rgba(255, 255, 255, 0.15)');
    expect(button.style.color).toBe('rgb(232, 234, 237)');
  });

  it('labels', async () => {
    const disposers = vi.fn();
    const original = Viewport.prototype.onStringsChange;
    const subscribe = vi.spyOn(Viewport.prototype, 'onStringsChange').mockImplementation(function (
      this: Viewport,
      listener,
    ) {
      const dispose = original.call(this, listener);
      return () => {
        disposers();
        dispose();
      };
    });
    const { fixture, host, root, click } = await mount(true);
    if (!host.viewport) throw new Error('viewport not mounted');
    expect(root.querySelector(expandButton)).not.toBeNull();

    host.viewport.setStrings({ minimap: { expand: 'Karte öffnen', collapse: 'Karte schließen' } });
    await fixture.whenStable();
    expect(root.querySelector('button[aria-label="Karte öffnen"]')).not.toBeNull();
    await click('button[aria-label="Karte öffnen"]');
    expect(root.querySelector('button[aria-label="Karte schließen"]')).not.toBeNull();

    const subscribed = subscribe.mock.calls.length;
    host.shown.set(false);
    await fixture.whenStable();
    expect(subscribed).toBeGreaterThan(0);
    expect(disposers).toHaveBeenCalledTimes(subscribed);
  });

  it('constructs no controller while collapsed', async () => {
    const requestDraw = vi.spyOn(MinimapController.prototype, 'requestDraw');
    await mount(true);
    expect(requestDraw).not.toHaveBeenCalled();
  });

  it('clicking collapse removes the canvas and disposes the controller', async () => {
    const dispose = vi.spyOn(MinimapController.prototype, 'dispose');
    const { root, click } = await mount();
    await click(collapseButton);
    expect(root.querySelectorAll('fn-minimap canvas').length).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(root.querySelector(expandButton)).not.toBeNull();
  });

  it('clicking expand after collapse recreates a controller', async () => {
    const dispose = vi.spyOn(MinimapController.prototype, 'dispose');
    const requestDraw = vi.spyOn(MinimapController.prototype, 'requestDraw');
    const { root, click } = await mount();
    expect(requestDraw).toHaveBeenCalledTimes(1);

    await click(collapseButton);
    await click(expandButton);

    expect(root.querySelectorAll('fn-minimap canvas').length).toBe(1);
    expect(requestDraw).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('an input change replaces the controller', async () => {
    const dispose = vi.spyOn(MinimapController.prototype, 'dispose');
    const requestDraw = vi.spyOn(MinimapController.prototype, 'requestDraw');
    const { fixture, host } = await mount();
    host.width.set(150);
    await fixture.whenStable();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(requestDraw).toHaveBeenCalledTimes(2);
  });

  it('destroying while expanded disposes the controller exactly once', async () => {
    const dispose = vi.spyOn(MinimapController.prototype, 'dispose');
    const { fixture, host } = await mount();
    host.shown.set(false);
    await fixture.whenStable();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('throws outside the provider', () => {
    expect(() => TestBed.createComponent(Minimap)).toThrow(
      'injectViewport must be used inside <fn-canvas>',
    );
  });

  it('applies width/height inputs to the canvas inline style', async () => {
    const { fixture, host, root } = await mount();
    host.width.set(120);
    host.height.set(80);
    await fixture.whenStable();
    const canvas = root.querySelector(collapseButton)?.parentElement?.querySelector('canvas');
    expect(canvas?.style.width).toBe('120px');
    expect(canvas?.style.height).toBe('80px');
  });

  it('a class on <fn-minimap> applies to the host', async () => {
    const { root } = await mount();
    const minimap = root.querySelector<HTMLElement>('fn-minimap.corner');
    expect(minimap?.querySelector(collapseButton)).not.toBeNull();
    expect(minimap && getComputedStyle(minimap).display).toBe('block');
  });

  it('follows a host-provided viewport signal and disposes when it returns to null', async () => {
    const dispose = vi.spyOn(MinimapController.prototype, 'dispose');
    const requestDraw = vi.spyOn(MinimapController.prototype, 'requestDraw');
    const provided = signal<Viewport | null>(null);
    TestBed.configureTestingModule({
      providers: [{ provide: FIELDNOTES_VIEWPORT, useValue: provided }],
    });
    const fixture = TestBed.createComponent(Minimap);
    await fixture.whenStable();
    expect(requestDraw).not.toHaveBeenCalled();

    provided.set(createTestViewport());
    await fixture.whenStable();
    expect(requestDraw).toHaveBeenCalledTimes(1);

    provided.set(createTestViewport());
    await fixture.whenStable();
    expect(requestDraw).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(1);

    provided.set(null);
    await fixture.whenStable();
    expect(dispose).toHaveBeenCalledTimes(2);
  });
});

describe('Minimap in a zone app', () => {
  it.runIf('Zone' in globalThis)(
    'a pointer drag on the minimap causes no change detection',
    async () => {
      const { host, root } = await mount();
      const before = host.viewport?.camera.position;
      const zone = TestBed.inject(NgZone);
      let turns = 0;
      zone.onMicrotaskEmpty.subscribe(() => turns++);

      const sibling = document.createElement('div');
      document.body.appendChild(sibling);
      zone.run(() => sibling.addEventListener('pointermove', () => undefined));
      sibling.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1 }));
      expect(turns).toBeGreaterThan(0);
      sibling.remove();

      turns = 0;
      const canvas = root.querySelector(collapseButton)?.parentElement?.querySelector('canvas');
      for (const [type, x] of [
        ['pointerdown', 10],
        ['pointermove', 40],
        ['pointermove', 80],
        ['pointerup', 80],
      ] as const) {
        canvas?.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 1,
            button: 0,
            clientX: x,
            clientY: x,
          }),
        );
      }
      expect(host.viewport?.camera.position).not.toEqual(before);
      expect(turns).toBe(0);
    },
  );
});
