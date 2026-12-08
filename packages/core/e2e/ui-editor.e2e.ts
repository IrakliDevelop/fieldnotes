import type { Locator, Page } from '@playwright/test';
import type { Viewport } from '../src';
import { test, expect } from './fixtures/canvas-page';
import { singleFingerDraw } from './helpers/touch';

interface Point {
  x: number;
  y: number;
}

const TOOLS = [
  ['select', 'Select tool'],
  ['hand', 'Hand tool'],
  ['pencil', 'Pencil tool'],
  ['eraser', 'Eraser tool'],
  ['arrow', 'Arrow tool'],
  ['shape', 'Shape tool'],
  ['text', 'Text tool'],
  ['note', 'Note tool'],
  ['frame', 'Frame tool'],
  ['laser', 'Laser tool'],
] as const;

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`/ui.html${query}`);
  await page.waitForSelector('.fieldnotes-ui-toolbar');
}

const count = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.store.count,
  );

const activeTool = (page: Page): Promise<string | undefined> =>
  page.evaluate(
    () =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.toolManager
        .activeTool?.name,
  );

const setTool = (page: Page, name: string): Promise<void> =>
  page.evaluate(
    (tool) =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.setTool(
        tool,
      ),
    name,
  );

async function centre(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Missing box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function drag(page: Page, isTouch: boolean, from: Point, to: Point): Promise<void> {
  const points = [0, 1, 2, 3, 4, 5].map((i) => ({
    x: from.x + ((to.x - from.x) * i) / 5,
    y: from.y + ((to.y - from.y) * i) / 5,
  }));
  if (isTouch) {
    await singleFingerDraw(page, points);
    return;
  }
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(point.x, point.y, { steps: 3 });
  await page.mouse.up();
}

const press = (locator: Locator, isTouch: boolean): Promise<void> =>
  isTouch ? locator.tap() : locator.click();

test.describe('ui editor on the demo page', () => {
  test('picks each tool by click or tap, then draws', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    const toolbar = page.locator('.fieldnotes-ui-toolbar');
    for (const [name, label] of TOOLS) {
      const button = toolbar.getByRole('button', { name: label, exact: true });
      await press(button, isTouch);
      await expect.poll(() => activeTool(page)).toBe(name);
      await expect(button).toHaveAttribute('aria-pressed', 'true');
    }

    await press(toolbar.getByRole('button', { name: 'Pencil tool', exact: true }), isTouch);
    const mid = await centre(page.locator('#board'));
    await drag(page, isTouch, { x: mid.x - 80, y: mid.y - 40 }, { x: mid.x + 80, y: mid.y + 40 });
    await page.waitForFunction(
      () =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.store.getElementsByType('stroke').length === 1,
    );
  });

  test('keyboard walk of the toolbar (desktop)', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'keyboard walk is desktop-only');
    await open(page);
    // Two shapes give Tab's select.cycle something to select if it leaked from the toolbar.
    await page.evaluate(() => {
      const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
      vp.addShape({ position: { x: 100, y: 300 } });
      vp.addShape({ position: { x: 300, y: 300 } });
    });
    const buttons = page.locator('.fieldnotes-ui-toolbar-strip > button');
    const focusedIndex = () =>
      buttons.evaluateAll((all) => all.findIndex((button) => button === document.activeElement));

    await page.locator('.fieldnotes-ui-toolbar button[aria-pressed="true"]').focus();
    const start = await focusedIndex();
    expect(start).toBeGreaterThanOrEqual(0);
    await page.keyboard.press('ArrowRight');
    expect(await focusedIndex()).toBe(start + 1);
    await page.keyboard.press('End');
    expect(await focusedIndex()).toBe((await buttons.count()) - 1);

    await page.keyboard.press('p');
    await expect.poll(() => activeTool(page)).toBe('pencil');

    const selected = () =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.getSelectedIds(),
      );
    const before = await selected();
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => document.activeElement?.closest('.fieldnotes-ui-toolbar') === null),
    ).toBe(true);
    expect(await selected()).toEqual(before);
    expect(await activeTool(page)).toBe('pencil');
  });

  test('a press on chrome draws nothing', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await setTool(page, 'pencil');
    const from = await centre(page.locator('.fieldnotes-ui-zoom-bar'));
    const to = await centre(page.locator('#board'));
    await drag(page, isTouch, from, to);
    expect(await count(page)).toBe(0);
  });

  test('a stroke under the toolbar is one stroke', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await setTool(page, 'pencil');
    const box = await page.locator('.fieldnotes-ui-toolbar').boundingBox();
    if (!box) throw new Error('Missing toolbar box');
    const y = box.y + box.height / 2;
    const from = { x: box.x - 40, y };
    const to = { x: box.x + box.width + 40, y };
    await drag(page, isTouch, from, to);
    await page.waitForFunction(
      () =>
        (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.store
          .count > 0,
    );

    const strokes = await page.evaluate(() =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.store
        .getElementsByType('stroke')
        .map((stroke) => stroke.points.map((point) => point.x)),
    );
    expect(strokes).toHaveLength(1);
    const xs = strokes[0] ?? [];
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(0.8 * (to.x - from.x));
  });

  test('chrome paints above DOM elements', async ({ page }) => {
    await open(page);
    const box = await page.locator('.fieldnotes-ui-toolbar').boundingBox();
    if (!box) throw new Error('Missing toolbar box');
    await page.evaluate((rect) => {
      const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
      const board = document.getElementById('board');
      if (!board) throw new Error('Missing #board');
      const origin = board.getBoundingClientRect();
      const dom = document.createElement('div');
      // No id: addHtmlElement would resolve an id against the document.
      dom.dataset.cover = '';
      dom.style.cssText = 'width: 100%; height: 100%; background: rgb(200, 60, 60)';
      const topLeft = vp.camera.screenToWorld({
        x: rect.x - origin.left - 40,
        y: rect.y - origin.top - 40,
      });
      vp.addHtmlElement(
        dom,
        topLeft,
        {
          w: (rect.width + 80) / vp.camera.zoom,
          h: (rect.height + 80) / vp.camera.zoom,
        },
        { interactive: true },
      );
    }, box);
    // The margin outside the toolbar proves the element covers the toolbar's area.
    await page.waitForFunction(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-cover]') != null,
      { x: box.x - 20, y: box.y + box.height / 2 },
    );

    const button = await centre(page.locator('.fieldnotes-ui-toolbar-strip > button').first());
    const onChrome = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('.fieldnotes-ui-toolbar') != null,
      button,
    );
    expect(onChrome).toBe(true);
  });

  test('undo and redo buttons', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    const redo = page.getByRole('button', { name: 'Redo', exact: true });
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();

    await setTool(page, 'pencil');
    const mid = await centre(page.locator('#board'));
    await drag(page, isTouch, { x: mid.x - 80, y: mid.y }, { x: mid.x + 80, y: mid.y + 40 });
    await expect(undo).toBeEnabled();

    await press(undo, isTouch);
    await expect.poll(() => count(page)).toBe(0);
    await expect(undo).toBeDisabled();
    await expect(redo).toBeEnabled();

    await press(redo, isTouch);
    await expect.poll(() => count(page)).toBe(1);
  });

  test('theme switch changes board and chrome together', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await press(page.getByRole('radio', { name: 'Dark theme' }), isTouch);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as { __fieldnotes_viewport: Viewport }
            ).__fieldnotes_viewport.getTheme().base,
        ),
      )
      .toBe('dark');
    await expect(page.locator('#board > div').first()).toHaveAttribute(
      'data-fieldnotes-theme',
      'dark',
    );
    await expect(page.locator('.fieldnotes-ui-toolbar')).toHaveAttribute(
      'data-fieldnotes-theme',
      'dark',
    );

    const system = page.getByRole('radio', { name: 'System theme' });
    await press(system, isTouch);
    await expect(system).toHaveAttribute('aria-checked', 'true');
  });

  for (const [width, layout, lower] of [
    [640, 'narrow', true],
    [1000, 'wide', false],
  ] as const) {
    test(`${layout} container at ${width}px`, async ({ page }, testInfo) => {
      test.skip(
        layout === 'wide' && testInfo.project.name !== 'desktop-chrome',
        'wide needs a fine pointer',
      );
      await open(page, `?width=${width}`);
      await expect(page.locator('[data-fieldnotes-ui-layout]')).toHaveAttribute(
        'data-fieldnotes-ui-layout',
        layout,
      );
      const board = await page.locator('#board').boundingBox();
      if (!board) throw new Error('Missing board box');
      const toolbar = await centre(page.locator('.fieldnotes-ui-toolbar'));
      expect(toolbar.y > board.y + board.height / 2).toBe(lower);

      const steps = page.locator('.fieldnotes-ui-zoom-step');
      expect(await steps.count()).toBeGreaterThan(0);
      for (const step of await steps.all()) {
        if (lower) await expect(step).toBeHidden();
        else await expect(step).toBeVisible();
      }
    });
  }

  for (const [name, query, layout, project] of [
    ['ui-wide-light', '?width=1000', 'wide', 'desktop-chrome'],
    ['ui-wide-dark', '?width=1000&theme=dark', 'wide', 'desktop-chrome'],
    ['ui-narrow-light', '?width=640', 'narrow', 'desktop-chrome'],
    ['ui-narrow-dark', '?width=640&theme=dark', 'narrow', 'desktop-chrome'],
    ['ui-narrow-light', '', 'narrow', 'ipad'],
    ['ui-narrow-dark', '?theme=dark', 'narrow', 'ipad'],
  ] as const) {
    test(`baseline ${name} on ${project}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== project, `${name} belongs to ${project}`);
      await open(page, query);
      await expect(page.locator('[data-fieldnotes-ui-layout]')).toHaveAttribute(
        'data-fieldnotes-ui-layout',
        layout,
      );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      await expect(page.locator('#board')).toHaveScreenshot(`${name}.png`, {
        maxDiffPixelRatio: 0.01,
      });
    });
  }
});
