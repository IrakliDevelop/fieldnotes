import type { Page } from '@playwright/test';
import type { Point, Viewport } from '../src';
import { test, expect } from './fixtures/canvas-page';

const WRAPPER = '.fieldnotes-board';
const DESKTOP_ONLY = 'keyboard and mouse are desktop-only';

const selection = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (
      window as unknown as { __fieldnotes_viewport: Viewport }
    ).__fieldnotes_viewport.getSelectedIds(),
  );

const wrapperFocused = (page: Page): Promise<boolean> =>
  page.evaluate((sel) => document.activeElement === document.querySelector(sel), WRAPPER);

async function openUi(page: Page, query = ''): Promise<void> {
  await page.goto(`/ui.html?width=1000${query}`);
  await page.waitForSelector('.fieldnotes-ui-toolbar');
}

async function tabToBoard(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Tab');
  expect(await wrapperFocused(page)).toBe(true);
}

test.describe('board accessibility', () => {
  test('keyboard-only journey selects, cycles, nudges, clears and leaves the board', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', DESKTOP_ONLY);
    await openUi(page);
    const ids = await page.evaluate(() => {
      const v = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
      const add = (x: number, y: number, text: string): string => {
        const id = v.addShape({ position: { x, y }, size: { w: 100, h: 60 } });
        v.setBoundText(id, text);
        return id;
      };
      const result = {
        alpha: add(100, 100, 'Alpha'),
        beta: add(300, 100, 'Beta'),
        gamma: add(100, 300, 'Gamma'),
      };
      v.clearSelection();
      return result;
    });
    const status = page.locator('.fieldnotes-board-status');
    const gammaX = (): Promise<number | undefined> =>
      page.evaluate(
        (id) =>
          (
            window as unknown as { __fieldnotes_viewport: Viewport }
          ).__fieldnotes_viewport.store.getById(id)?.position.x,
        ids.gamma,
      );

    await tabToBoard(page);
    await page.keyboard.press('Enter');
    expect(await selection(page)).toEqual([ids.alpha]);
    await expect(status).toHaveText('Rectangle: Alpha');

    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    expect(await selection(page)).toEqual([ids.gamma]);
    await expect(status).toHaveText('Rectangle: Gamma');

    const x = await gammaX();
    await page.keyboard.press('ArrowRight');
    expect(await gammaX()).toBe((x ?? 0) + 1);

    await page.keyboard.press('Escape');
    expect(await selection(page)).toEqual([]);
    await expect(status).toHaveText('Selection cleared');
    expect(await wrapperFocused(page)).toBe(true);

    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(
        (sel) =>
          document.activeElement !== document.querySelector(sel) &&
          document.activeElement?.closest('.fieldnotes-ui') !== null,
        WRAPPER,
      ),
    ).toBe(true);
  });

  test('Shift+F10 and the ContextMenu key open one menu and Escape returns to the board', async ({
    canvasPage,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', DESKTOP_ONLY);
    const { page } = canvasPage;
    const id = await page.evaluate(() =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.addShape(),
    );
    await page.locator(WRAPPER).focus();
    const menu = page.locator('.fieldnotes-context-menu[role="menu"]');
    const items = menu.locator('[role="menuitem"]');

    for (const key of ['Shift+F10', 'ContextMenu']) {
      await page.keyboard.press(key);
      await expect(menu).toHaveCount(1);
      await expect(items.nth(0)).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(items.nth(1)).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      expect(await wrapperFocused(page)).toBe(true);
      expect(await selection(page)).toEqual([id]);
    }
  });

  for (const [reducedMotion, coasts] of [
    ['reduce', false],
    ['no-preference', true],
  ] as const) {
    test(`a middle-button flick ${coasts ? 'coasts' : 'stops'} with reduced motion '${reducedMotion}'`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop-chrome', DESKTOP_ONLY);
      await page.emulateMedia({ reducedMotion });
      await page.goto('/');
      await page.waitForSelector('#canvas canvas');
      await page.evaluate(() =>
        (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.setTool(
          'hand',
        ),
      );
      const box = await page.locator(WRAPPER).boundingBox();
      if (!box) throw new Error('Missing board box');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down({ button: 'middle' });
      for (const dx of [10, 20, 30]) await page.mouse.move(x + dx, y);
      await page.mouse.up({ button: 'middle' });
      // The 300 ms wait is the assertion itself: a coast would have moved the camera by then.
      const [atUp, later] = await page.evaluate(async () => {
        const camera = (window as unknown as { __fieldnotes_viewport: Viewport })
          .__fieldnotes_viewport.camera;
        const first: Point = { ...camera.position };
        await new Promise((resolve) => setTimeout(resolve, 300));
        return [first, { ...camera.position }];
      });
      if (coasts) expect(later).not.toEqual(atUp);
      else expect(later).toEqual(atUp);
    });
  }

  for (const [theme, colour] of [
    ['light', 'rgb(55, 48, 163)'],
    ['dark', 'rgb(165, 180, 252)'],
  ] as const) {
    test(`keyboard focus draws the ${theme} ring`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop-chrome', DESKTOP_ONLY);
      await openUi(page, theme === 'dark' ? '&theme=dark' : '');
      await tabToBoard(page);
      const wrapper = page.locator(WRAPPER);
      const shadow = await wrapper.evaluate((el) => getComputedStyle(el, '::after').boxShadow);
      expect(shadow).toContain(colour);
      const clip = await wrapper.boundingBox();
      if (!clip) throw new Error('Missing board box');
      // toHaveScreenshot's `style` option left the chrome visible here; page.screenshot honours it.
      await page.addStyleTag({ content: '.fieldnotes-ui { visibility: hidden !important; }' });
      await expect(page).toHaveScreenshot(`board-focus-ring-${theme}.png`, {
        clip,
        maxDiffPixelRatio: 0.01,
      });
    });
  }

  test('pointer focus shows no ring', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', DESKTOP_ONLY);
    await openUi(page);
    const wrapper = page.locator(WRAPPER);
    const box = await wrapper.boundingBox();
    if (!box) throw new Error('Missing board box');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect(await wrapperFocused(page)).toBe(true);
    const content = await wrapper.evaluate((el) => getComputedStyle(el, '::after').content);
    expect(['none', 'normal']).toContain(content);
  });
});
