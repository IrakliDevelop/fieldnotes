import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Theme, Viewport } from '@fieldnotes/core';
import { createThemeSwitch } from './theme-switch';
import { createViewport, destroyViewports } from './test-utils/create-viewport';
import { trackSubscriptions } from './test-utils/track-subscriptions';

let viewport: Viewport;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  viewport = createViewport();
});

afterEach(() => {
  destroyViewports();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  document.head.querySelectorAll('style[data-fieldnotes-ui]').forEach((style) => style.remove());
});

const mount = (options?: Parameters<typeof createThemeSwitch>[1]) => {
  const piece = createThemeSwitch(viewport, options);
  document.body.append(piece.element);
  return piece;
};
const radio = (root: HTMLElement, label: string) => {
  const found = root.querySelector<HTMLButtonElement>(`[role="radio"][aria-label="${label}"]`);
  if (!found) throw new Error(`no radio ${label}`);
  return found;
};
const checked = (root: HTMLElement) =>
  [...root.querySelectorAll('[aria-checked="true"]')].map((el) => el.getAttribute('aria-label'));
const keydown = (target: Element, key: string) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe('createThemeSwitch', () => {
  it('renders three radios with Light checked by default', () => {
    const piece = mount();
    expect(piece.element.getAttribute('role')).toBe('radiogroup');
    expect(piece.element.getAttribute('aria-label')).toBe('Theme');
    const radios = [...piece.element.querySelectorAll('[role="radio"]')];
    expect(radios.map((el) => el.getAttribute('aria-label'))).toEqual([
      'Light theme',
      'Dark theme',
      'System theme',
    ]);
    expect(radios.every((el) => el.querySelector('svg') !== null)).toBe(true);
    expect(checked(piece.element)).toEqual(['Light theme']);
  });

  it('chooses system without changing the resolved light theme', () => {
    const piece = mount();
    radio(piece.element, 'System theme').click();
    expect(viewport.getThemeSpec()).toBe('system');
    expect(checked(piece.element)).toEqual(['System theme']);
    expect(viewport.getTheme().base).toBe('light');
  });

  it('checks none for a spec set from outside that is none of the three', () => {
    const piece = mount();
    viewport.setTheme({ base: 'dark' });
    expect(checked(piece.element)).toEqual([]);
  });

  it('passes custom theme objects to setTheme by reference', () => {
    const themes: [Theme, Theme, Theme] = [{ base: 'light' }, { base: 'dark' }, 'system'];
    const piece = mount({ themes });
    radio(piece.element, 'Dark theme').click();
    expect(viewport.getThemeSpec()).toBe(themes[1]);
    expect(checked(piece.element)).toEqual(['Dark theme']);
  });

  it('themes its own root dark after choosing dark', () => {
    const piece = mount();
    radio(piece.element, 'Dark theme').click();
    expect(piece.element.dataset.fieldnotesTheme).toBe('dark');
  });

  it('keeps one tab stop and selects with the arrow keys', () => {
    const piece = mount();
    const light = radio(piece.element, 'Light theme');
    const dark = radio(piece.element, 'Dark theme');
    const system = radio(piece.element, 'System theme');
    expect([light.tabIndex, dark.tabIndex, system.tabIndex]).toEqual([0, -1, -1]);
    light.focus();
    keydown(light, 'ArrowRight');
    expect(viewport.getThemeSpec()).toBe('dark');
    expect(document.activeElement).toBe(dark);
    expect([light.tabIndex, dark.tabIndex, system.tabIndex]).toEqual([-1, 0, -1]);
    keydown(dark, 'ArrowLeft');
    keydown(light, 'ArrowLeft');
    expect(viewport.getThemeSpec()).toBe('system');
    expect(document.activeElement).toBe(system);
  });

  it('moves with ArrowDown as ArrowRight and ArrowUp as ArrowLeft', () => {
    const piece = mount();
    const light = radio(piece.element, 'Light theme');
    light.focus();
    keydown(light, 'ArrowDown');
    expect(viewport.getThemeSpec()).toBe('dark');
    expect(document.activeElement).toBe(radio(piece.element, 'Dark theme'));
    keydown(radio(piece.element, 'Dark theme'), 'ArrowUp');
    keydown(light, 'ArrowUp');
    expect(viewport.getThemeSpec()).toBe('system');
    expect(document.activeElement).toBe(radio(piece.element, 'System theme'));
  });

  it('reverses ArrowLeft and ArrowRight under rtl but keeps ArrowDown forward', () => {
    const container = document.createElement('div');
    container.dir = 'rtl';
    document.body.append(container);
    const piece = createThemeSwitch(viewport);
    container.append(piece.element);
    const light = radio(piece.element, 'Light theme');
    const dark = radio(piece.element, 'Dark theme');
    light.focus();
    keydown(light, 'ArrowLeft');
    expect(document.activeElement).toBe(dark);
    expect(viewport.getThemeSpec()).toBe('dark');
    keydown(dark, 'ArrowRight');
    expect(document.activeElement).toBe(light);
    keydown(light, 'ArrowDown');
    expect(document.activeElement).toBe(dark);
  });

  it('keeps a tab stop on the first radio when none is checked', () => {
    const piece = mount();
    viewport.setTheme({ base: 'dark' });
    expect(radio(piece.element, 'Light theme').tabIndex).toBe(0);
  });

  it('takes labels from strings and update', () => {
    const piece = mount({ strings: { themeSwitch: 'Thème', themeDark: 'Sombre' } });
    expect(piece.element.getAttribute('aria-label')).toBe('Thème');
    expect(radio(piece.element, 'Sombre').getAttribute('role')).toBe('radio');
    piece.update();
    expect(piece.element.getAttribute('aria-label')).toBe('Theme');
    expect(radio(piece.element, 'Dark theme').getAttribute('role')).toBe('radio');
  });

  it('keeps focus on a radio across update()', () => {
    const sw = createThemeSwitch(createViewport());
    document.body.append(sw.element);
    const dark = sw.element.querySelector<HTMLButtonElement>('[aria-label="Dark theme"]');
    dark?.focus();
    sw.update({ strings: { themeDark: 'Sombre' } });
    expect(document.activeElement).toBe(dark);
    expect(dark?.getAttribute('aria-label')).toBe('Sombre');
  });

  it('passes the themes from update() to setTheme by reference', () => {
    const piece = mount();
    const themes: [Theme, Theme, Theme] = [{ base: 'light' }, { base: 'dark' }, 'system'];
    piece.update({ themes });
    radio(piece.element, 'Light theme').click();
    expect(viewport.getThemeSpec()).toBe(themes[0]);
    expect(checked(piece.element)).toEqual(['Light theme']);
  });

  it('leaves nothing open after a double destroy', () => {
    const tracker = trackSubscriptions(viewport);
    const piece = mount();
    piece.destroy();
    piece.destroy();
    expect(tracker.open()).toBe(0);
    expect(tracker.listeners()).toBe(0);
    expect(piece.element.isConnected).toBe(false);
  });

  it('ignores update after destroy', () => {
    const tracker = trackSubscriptions(viewport);
    const piece = mount();
    piece.destroy();
    piece.update({ strings: { themeSwitch: 'Thème' } });
    expect(tracker.open()).toBe(0);
    expect(piece.element.getAttribute('aria-label')).toBe('Theme');
  });

  it('survives the viewport being destroyed first', () => {
    const tracker = trackSubscriptions(viewport);
    const piece = mount();
    viewport.destroy();
    expect(() => piece.destroy()).not.toThrow();
    expect(tracker.open()).toBe(0);
    expect(piece.element.isConnected).toBe(false);
  });
});
