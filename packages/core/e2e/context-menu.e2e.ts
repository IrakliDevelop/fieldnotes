import type { Viewport } from '../src';
import { test, expect } from './fixtures/canvas-page';

test.describe('context menu defaults', () => {
  test('a host class rule beats the themed defaults on the dark theme', async ({
    canvasPage,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'right click is desktop-only');
    const { page } = canvasPage;
    await page.goto('/?theme=dark');
    await page.waitForFunction(() => window.__fieldnotes_viewport.getTheme().base === 'dark');

    const box = await canvasPage.wrapper().boundingBox();
    if (!box) throw new Error('Missing board box');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await canvasPage.selectTool('shape');
    await page.mouse.move(x - 60, y - 40);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 40, { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction(() => window.__fieldnotes_viewport.store.count === 1);

    await canvasPage.selectTool('select');
    await page.mouse.click(x, y, { button: 'right' });
    const item = page.locator('.fieldnotes-context-menu-item').first();
    await expect(item).toBeVisible();

    const colours = await page.evaluate(() => {
      const menu = document.querySelector('.fieldnotes-context-menu');
      const first = document.querySelector('.fieldnotes-context-menu-item');
      if (!menu || !first) throw new Error('Missing context menu');
      return {
        itemColor: getComputedStyle(first).color,
        menuBackground: getComputedStyle(menu).backgroundColor,
        themeBg: (menu as HTMLElement).style.getPropertyValue('--fieldnotes-context-menu-theme-bg'),
      };
    });
    expect(colours).toEqual({
      itemColor: 'rgb(34, 34, 34)',
      menuBackground: 'rgb(255, 255, 255)',
      themeBg: '#2a2b30',
    });
  });

  for (const [query, menuBackground, itemColor] of [
    ['?theme=dark', 'rgb(42, 43, 48)', 'rgb(232, 234, 237)'],
    ['', 'rgb(255, 255, 255)', 'rgb(26, 26, 26)'],
  ] as const) {
    test(`ui page without host css themes the menu from the board on ui.html${query}`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop-chrome', 'right click is desktop-only');
      await page.goto(`/ui.html${query}`);
      await page.waitForSelector('.fieldnotes-ui-toolbar');
      await page.evaluate(() => {
        const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
        vp.addShape();
        vp.setTool('select');
      });
      const box = await page.locator('#board').boundingBox();
      if (!box) throw new Error('Missing board box');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      const item = page.locator('.fieldnotes-context-menu-item').first();
      await expect(item).toBeVisible();
      await expect(page.locator('.fieldnotes-context-menu')).toHaveCSS(
        'background-color',
        menuBackground,
      );
      await expect(item).toHaveCSS('color', itemColor);
    });
  }
});
