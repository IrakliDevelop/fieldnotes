import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { expectNoAxeViolations } from './helpers/axe';
import { expectNoOverlap, openStyle } from './helpers/layout';

type Dir = 'ltr' | 'rtl';
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function open(page: Page, dir: Dir): Promise<void> {
  await page.goto(`/?scene=whiteboard&blank${dir === 'rtl' ? '&dir=rtl' : ''}`);
  await page.waitForFunction(() => window.__playground !== undefined);
  await expect(page.locator('.fieldnotes-ui-toolbar')).toBeVisible();
}

async function box(locator: Locator): Promise<Box> {
  await expect(locator).toBeVisible();
  const measured = await locator.boundingBox();
  if (!measured) throw new Error('No bounding box');
  return measured;
}

const toolButton = (page: Page, name: string): Locator =>
  page.locator('.fieldnotes-ui-toolbar').getByRole('button', { name, exact: true });

/** The toolbar, zoom bar, format panel (a rectangle selected) and layers panel. */
async function chromeBoxes(page: Page, dir: Dir): Promise<Record<string, Box>> {
  await open(page, dir);
  const toolbar = await box(page.locator('.fieldnotes-ui-toolbar'));
  const zoom = await box(page.locator('[data-chrome="zoom"]'));
  await page.evaluate(() => {
    const { viewport } = window.__playground;
    viewport.setSelection([viewport.addShape()]);
  });
  const style = await box(await openStyle(page));
  await page.locator('[data-chrome="top-right"]').getByRole('button', { name: 'Layers' }).click();
  const layers = await box(page.locator('[data-chrome="layers"]'));
  return { toolbar, zoom, style, layers };
}

test('mirrored layout', async ({ page }) => {
  const ltr = await chromeBoxes(page, 'ltr');
  const rtl = await chromeBoxes(page, 'rtl');
  const width = page.viewportSize()?.width ?? 0;
  for (const [name, a] of Object.entries(ltr)) {
    const b = rtl[name];
    expect(b, name).toBeDefined();
    if (!b) continue;
    expect(Math.abs(b.x - (width - (a.x + a.width))), name).toBeLessThanOrEqual(2);
    expect(Math.abs(b.width - a.width), name).toBeLessThanOrEqual(2);
  }
});

test('toolbar order and arrow keys', async ({ page }) => {
  await open(page, 'rtl');
  const select = toolButton(page, 'Select tool');
  const hand = toolButton(page, 'Hand tool');
  expect((await box(select)).x).toBeGreaterThan((await box(hand)).x);

  await select.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(hand).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(select).toBeFocused();
});

test('flyout opens toward inline-start', async ({ page }) => {
  await open(page, 'rtl');
  const select = toolButton(page, 'Select tool');
  await select.click();
  const flyout = await box(page.locator('.fieldnotes-ui-flyout'));
  const button = await box(select);
  expect(Math.abs(flyout.x + flyout.width - (button.x + button.width))).toBeLessThanOrEqual(2);
});

test('undo and redo mirror, other icons do not', async ({ page }) => {
  await open(page, 'rtl');
  // By icon id: the narrow layout hides the zoom steps, which role queries skip.
  const transform = (icon: string): Promise<string> =>
    page
      .locator(`[data-chrome="zoom"] svg[data-icon="${icon}"]`)
      .evaluate((svg) => getComputedStyle(svg).transform);
  expect(await transform('undo')).toBe('matrix(-1, 0, 0, 1, 0, 0)');
  expect(await transform('redo')).toBe('matrix(-1, 0, 0, 1, 0, 0)');
  expect(await transform('zoom-in')).toBe('none');
});

test('board content stays ltr', async ({ page }) => {
  const note = async (dir: Dir): Promise<{ direction: string; box: Box }> => {
    await open(page, dir);
    await page.evaluate(() => {
      const { viewport } = window.__playground;
      viewport.store.add({
        id: 'rtl-note',
        type: 'note',
        position: { x: 100, y: 200 },
        size: { w: 200, h: 100 },
        text: 'Hello, world.',
        backgroundColor: '#ffeb3b',
        textColor: '#000000',
        fontSize: 18,
        index: '',
        version: 1,
        locked: false,
        layerId: viewport.layerManager.activeLayerId,
      });
    });
    const node = page.locator('[data-element-id="rtl-note"][data-initialized]');
    return {
      direction: await node.evaluate((el) => getComputedStyle(el).direction),
      box: await box(node),
    };
  };
  const ltr = await note('ltr');
  const rtl = await note('rtl');
  expect(rtl.direction).toBe('ltr');
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(rtl.box[key] - ltr.box[key]), key).toBeLessThanOrEqual(1);
  }
});

test('flyout in a scrolled strip at phone width (390px) opens toward inline-start', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'narrow strip');
  // The iPad's own width fits every tool; a phone width makes the strip scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'rtl');
  const strip = page.locator('.fieldnotes-ui-toolbar-strip');
  // Chromium's rtl scrollLeft runs from 0 to negative: the far end is the most negative value.
  const scrolled = await strip.evaluate((el) => {
    el.scrollLeft = -(el.scrollWidth - el.clientWidth);
    return el.scrollLeft;
  });
  expect(scrolled).toBeLessThan(0);
  const select = toolButton(page, 'Select tool');
  // A DOM click, so Playwright does not scroll the button back into view first.
  await select.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  const flyout = await box(page.locator('.fieldnotes-ui-flyout'));
  const button = await box(select);
  expect(await strip.evaluate((el) => el.scrollLeft)).toBe(scrolled);
  expect(Math.abs(flyout.x + flyout.width - (button.x + button.width))).toBeLessThanOrEqual(2);
});

for (const theme of ['light', 'dark'] as const) {
  const openThemed = async (page: Page): Promise<void> => {
    if (theme === 'dark') {
      await page.addInitScript(() => localStorage.setItem('fieldnotes-playground-theme', 'dark'));
    }
    await open(page, 'rtl');
    await expect(page.locator(`#stage [data-fieldnotes-theme="${theme}"]`)).toHaveCount(1);
  };

  test(`axe finds no violations, ${theme}`, async ({ page }) => {
    await openThemed(page);
    // Same as accessibility.e2e.ts: the playground page leaves landmarks to the host page.
    await expectNoAxeViolations(page, { disableRules: ['region'] });
  });

  test(`baseline, ${theme}`, async ({ page }) => {
    await openThemed(page);
    await expectNoOverlap(page);
    await expect(page).toHaveScreenshot(`rtl-editor-${theme}.png`, { maxDiffPixelRatio: 0.01 });
  });
}
