import type { Locator, Page } from '@playwright/test';
import type { PencilTool, Viewport } from '../src';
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

const undoCount = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.history
        .undoCount,
  );

const layerNames = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.layerManager
      .getLayers()
      .map((layer) => layer.name),
  );

// Narrow layouts hide the format panel behind its toggle; wide shows it outright.
async function openFormat(page: Page, isTouch: boolean): Promise<void> {
  const toggle = page.locator('.fieldnotes-ui-toggle-format');
  if (await toggle.isVisible()) await press(toggle, isTouch);
  await expect(page.locator('.fieldnotes-ui-format-panel')).toBeVisible();
}

async function selectAll(page: Page): Promise<void> {
  await page.evaluate(() =>
    (
      window as unknown as { __fieldnotes_viewport: Viewport }
    ).__fieldnotes_viewport.domLayer.parentElement?.focus(),
  );
  await page.keyboard.press('Control+a');
}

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

  test('Space pans after a toolbar click (desktop)', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Space is a keyboard path');
    await open(page);
    const pencil = page
      .locator('.fieldnotes-ui-toolbar')
      .getByRole('button', { name: 'Pencil tool', exact: true });
    await pencil.click();
    await expect.poll(() => activeTool(page)).toBe('pencil');
    const camera = () =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.camera
            .position,
      );
    const before = await camera();

    const box = await page.locator('#board').boundingBox();
    if (!box) throw new Error('Missing board box');
    const from = { x: box.x + box.width / 2 - 50, y: box.y + box.height * 0.4 };
    await page.keyboard.down('Space');
    await drag(page, false, from, { x: from.x + 100, y: from.y });
    await page.keyboard.up('Space');

    expect(await count(page)).toBe(0);
    expect(await camera()).not.toEqual(before);
    await expect(page.locator('.fieldnotes-ui-flyout')).toHaveCount(0);
    await expect(pencil).toHaveAttribute('aria-pressed', 'true');
    expect(await activeTool(page)).toBe('pencil');
  });

  test('styles a selection; a slider drag is one undo step', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    const width = () =>
      page.evaluate(() => {
        const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
        const shape = vp.store.getElementsByType('shape')[0];
        return shape?.strokeWidth;
      });
    await page.evaluate(() =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.addShape({
        shape: 'rectangle',
        strokeWidth: 2,
      }),
    );
    await openFormat(page, isTouch);

    const slider = page.locator('[data-style-key="strokeWidth"] input');
    await expect(slider).toHaveValue('2');
    const box = await slider.boundingBox();
    if (!box) throw new Error('Missing slider box');
    // Values 1 to 24 across the track; start on the thumb at 2, end near 12.
    const at = (value: number) => ({
      x: box.x + 8 + ((box.width - 16) * (value - 1)) / 23,
      y: box.y + box.height / 2,
    });
    await drag(page, isTouch, at(2), at(12));
    await expect.poll(width).toBeGreaterThan(4);

    await page.keyboard.press('Control+z');
    await expect.poll(width).toBe(2);
    await page.keyboard.press('Control+z');
    await expect.poll(() => count(page)).toBe(0);
  });

  test('styles the active tool, then draws', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await setTool(page, 'pencil');
    await openFormat(page, isTouch);
    const steps = await undoCount(page);
    await press(
      page
        .getByRole('group', { name: 'Stroke', exact: true })
        .getByRole('button', { name: '#e03131', exact: true }),
      isTouch,
    );

    const box = await page.locator('#board').boundingBox();
    if (!box) throw new Error('Missing board box');
    const y = box.y + box.height * 0.3;
    const x = box.x + box.width / 2;
    await drag(page, isTouch, { x: x - 80, y }, { x: x + 80, y: y + 40 });
    await page.waitForFunction(
      () =>
        (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.store
          .count === 1,
    );
    const color = await page.evaluate(
      () =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.store.getElementsByType('stroke')[0]?.color,
    );
    expect(color).toBe('#e03131');
    expect(await undoCount(page)).toBe(steps + 1);
  });

  test('mixed values', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await page.evaluate(() => {
      const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
      vp.addShape({ position: { x: 100, y: 200 }, strokeColor: '#1971c2' });
      vp.addShape({ position: { x: 300, y: 200 }, strokeColor: '#e03131' });
    });
    await selectAll(page);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as { __fieldnotes_viewport: Viewport }
            ).__fieldnotes_viewport.getSelectedIds().length,
        ),
      )
      .toBe(2);
    await openFormat(page, isTouch);

    const stroke = page.getByRole('group', { name: 'Stroke', exact: true });
    await expect(stroke).toHaveAttribute('data-mixed', '');
    await expect(stroke.locator('button[aria-pressed="true"]')).toHaveCount(0);

    const colors = () =>
      page.evaluate(() =>
        (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.store
          .getElementsByType('shape')
          .map((shape) => shape.strokeColor),
      );
    await press(stroke.getByRole('button', { name: '#2f9e44', exact: true }), isTouch);
    await expect.poll(colors).toEqual(['#2f9e44', '#2f9e44']);
    await page.keyboard.press('Control+z');
    await expect.poll(colors).toEqual(['#1971c2', '#e03131']);
  });

  test('typing in a field runs no shortcut', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await page.evaluate(() => {
      const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
      vp.store.add({
        id: 'typed',
        type: 'text',
        position: { x: 200, y: 200 },
        size: { w: 200, h: 28 },
        index: '',
        version: 1,
        locked: false,
        layerId: vp.layerManager.activeLayerId,
        text: 'Hello',
        fontSize: 16,
        color: '#1a1a1a',
        textAlign: 'left',
      });
    });
    await selectAll(page);
    await openFormat(page, isTouch);
    const tool = await activeTool(page);

    const field = page.locator('[data-style-key="fontSize"] input');
    await field.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('24');
    await page.keyboard.press('Enter');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const element = (
            window as unknown as { __fieldnotes_viewport: Viewport }
          ).__fieldnotes_viewport.store.getById('typed');
          return element?.type === 'text' ? element.fontSize : undefined;
        }),
      )
      .toBe(24);
    expect(await activeTool(page)).toBe(tool);
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.getSelectedIds(),
      ),
    ).toEqual(['typed']);
  });

  test('layers: add, rename, reorder, hide, lock', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await press(page.locator('.fieldnotes-ui-toggle-layers'), isTouch);
    const panel = page.locator('.fieldnotes-ui-layers-panel');
    await expect(panel).toBeVisible();
    await press(panel.getByRole('button', { name: 'Add layer', exact: true }), isTouch);
    await expect.poll(() => layerNames(page)).toHaveLength(2);
    const added = (await layerNames(page))[1] ?? '';

    await panel.locator('.fieldnotes-ui-layer-name', { hasText: added }).dblclick();
    const input = panel.locator('input[aria-label="Layer name"]');
    await input.fill('Ink');
    await input.press('Enter');
    await expect.poll(() => layerNames(page)).toEqual(['Layer 1', 'Ink']);

    const grip = await centre(panel.getByRole('button', { name: 'Reorder Ink', exact: true }));
    const below = await panel.locator('li.fieldnotes-ui-layer-row').last().boundingBox();
    if (!below) throw new Error('Missing row box');
    await drag(page, isTouch, grip, { x: grip.x, y: below.y + below.height - 3 });
    await expect.poll(() => layerNames(page)).toEqual(['Ink', 'Layer 1']);
    await page.keyboard.press('Control+z');
    await expect.poll(() => layerNames(page)).toEqual(['Layer 1', 'Ink']);

    const ink = () =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.layerManager
          .getLayers()
          .filter((layer) => layer.name === 'Ink')
          .map(({ visible, locked }) => ({ visible, locked })),
      );
    expect(await ink()).toEqual([{ visible: true, locked: false }]);
    await press(panel.getByRole('button', { name: 'Hide Ink', exact: true }), isTouch);
    await expect.poll(ink).toEqual([{ visible: false, locked: false }]);
    await press(panel.getByRole('button', { name: 'Lock Ink', exact: true }), isTouch);
    await expect.poll(ink).toEqual([{ visible: false, locked: true }]);
  });

  test('a press on a panel draws nothing', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await setTool(page, 'pencil');
    await openFormat(page, isTouch);
    const from = await centre(page.locator('.fieldnotes-ui-format-panel'));
    const to = await centre(page.locator('#board'));
    await drag(page, isTouch, from, to);
    expect(await count(page)).toBe(0);
  });

  test('sheets open and close with Escape', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page, '?width=640');
    const toggle = page.locator('.fieldnotes-ui-toggle-layers');
    const layers = page.locator('.fieldnotes-ui-layers-panel');
    await press(toggle, isTouch);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(layers).toBeVisible();
    await expect(page.locator('.fieldnotes-ui-format-panel')).toBeHidden();

    // With the sheet open, the toolbar's first button is still the topmost element at its centre.
    const first = await centre(page.locator('.fieldnotes-ui-toolbar-strip > button').first());
    const onToolbar = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('.fieldnotes-ui-toolbar') != null,
      first,
    );
    expect(onToolbar).toBe(true);

    await layers.getByRole('button', { name: 'Add layer', exact: true }).focus();
    await page.keyboard.press('Escape');
    await expect(layers).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('sheet by touch (ipad)', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'touch-only');
    await open(page);
    await setTool(page, 'pencil');
    const toggle = page.locator('.fieldnotes-ui-toggle-format');
    const panel = page.locator('.fieldnotes-ui-format-panel');
    await toggle.tap();
    await expect(panel).toBeVisible();
    await panel
      .getByRole('group', { name: 'Stroke', exact: true })
      .getByRole('button', { name: '#1971c2', exact: true })
      .tap();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as { __fieldnotes_viewport: Viewport }
            ).__fieldnotes_viewport.toolManager
              .getTool<PencilTool>('pencil')
              ?.getOptions().color,
        ),
      )
      .toBe('#1971c2');
    await toggle.tap();
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('wide layout shows the format panel without a toggle (desktop)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'wide needs a fine pointer');
    await open(page, '?width=1000');
    await setTool(page, 'pencil');
    const panel = page.locator('.fieldnotes-ui-format-panel');
    await expect(panel).toBeVisible();
    await expect(page.locator('.fieldnotes-ui-toggle-format')).toBeHidden();
    await setTool(page, 'hand');
    await expect(panel).toBeHidden();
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

  for (const [name, query, layout, project, setup] of [
    ['ui-wide-light', '?width=1000', 'wide', 'desktop-chrome', 'none'],
    ['ui-wide-dark', '?width=1000&theme=dark', 'wide', 'desktop-chrome', 'none'],
    ['ui-narrow-light', '?width=640', 'narrow', 'desktop-chrome', 'none'],
    ['ui-narrow-dark', '?width=640&theme=dark', 'narrow', 'desktop-chrome', 'none'],
    ['ui-narrow-light', '', 'narrow', 'ipad', 'none'],
    ['ui-narrow-dark', '?theme=dark', 'narrow', 'ipad', 'none'],
    ['ui-wide-light-panels', '?width=1000', 'wide', 'desktop-chrome', 'panels'],
    ['ui-wide-dark-panels', '?width=1000&theme=dark', 'wide', 'desktop-chrome', 'panels'],
    ['ui-narrow-light-sheet', '?width=640', 'narrow', 'desktop-chrome', 'sheet'],
    ['ui-narrow-dark-sheet', '?width=640&theme=dark', 'narrow', 'desktop-chrome', 'sheet'],
    ['ui-narrow-light-sheet', '', 'narrow', 'ipad', 'sheet'],
    ['ui-narrow-dark-sheet', '?theme=dark', 'narrow', 'ipad', 'sheet'],
  ] as const) {
    test(`baseline ${name} on ${project}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== project, `${name} belongs to ${project}`);
      const isTouch = project === 'ipad';
      await open(page, query);
      await expect(page.locator('[data-fieldnotes-ui-layout]')).toHaveAttribute(
        'data-fieldnotes-ui-layout',
        layout,
      );
      if (setup === 'panels') {
        await page.evaluate(() =>
          (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.addShape(
            { shape: 'rectangle' },
          ),
        );
        await press(page.locator('.fieldnotes-ui-toggle-layers'), isTouch);
        await expect(page.locator('.fieldnotes-ui-format-panel')).toBeVisible();
        await expect(page.locator('.fieldnotes-ui-layers-panel')).toBeVisible();
      }
      if (setup === 'sheet') {
        await setTool(page, 'pencil');
        await openFormat(page, isTouch);
      }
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

test.describe('ui editor library on the demo page', () => {
  const panel = (page: Page): Locator => page.locator('.fieldnotes-ui-library-panel');
  const toggle = (page: Page): Locator => page.locator('.fieldnotes-ui-toggle-library');

  async function openSheet(page: Page, isTouch: boolean): Promise<Point> {
    await open(page, '?library&width=640');
    await press(toggle(page), isTouch);
    await expect(panel(page)).toBeVisible();
    return centre(panel(page).getByRole('button', { name: 'Box', exact: true }));
  }

  // Clear of the top toolbar and the bottom sheet's resting place.
  async function dropPoint(page: Page): Promise<Point> {
    const box = await page.locator('#board').boundingBox();
    if (!box) throw new Error('Missing board box');
    return { x: box.x + box.width / 2, y: box.y + box.height * 0.3 };
  }

  const dragging = (page: Page): Promise<unknown> =>
    page.waitForFunction(() =>
      document.querySelector('.fieldnotes-ui-library-panel[data-dragging]'),
    );

  async function expectSheetHidden(page: Page): Promise<void> {
    await expect(page.locator('[data-fieldnotes-ui-dragging]')).toHaveCount(1);
    await expect(panel(page)).toHaveCSS('visibility', 'hidden');
  }

  async function expectLandedAndClosed(page: Page, at: Point): Promise<void> {
    await expect.poll(() => count(page)).toBe(1);
    const offset = await page.evaluate(({ x, y }) => {
      const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
      const rect = vp.domLayer.parentElement?.getBoundingClientRect();
      if (!rect) throw new Error('Missing board wrapper');
      const world = vp.camera.screenToWorld({ x: x - rect.left, y: y - rect.top });
      const [shape] = vp.store.getElementsByType('shape');
      if (!shape) throw new Error('No shape');
      return {
        x: shape.position.x + shape.size.w / 2 - world.x,
        y: shape.position.y + shape.size.h / 2 - world.y,
      };
    }, at);
    expect(Math.abs(offset.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(offset.y)).toBeLessThanOrEqual(1);
    await expect(panel(page)).toBeHidden();
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('[data-fieldnotes-ui-dragging]')).toHaveCount(0);
  }

  test('the library toggle appears only with a library', async ({ page }, testInfo) => {
    const isTouch = testInfo.project.name === 'ipad';
    await open(page);
    await expect(toggle(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);

    await open(page, '?library');
    await expect(panel(page)).toBeHidden();
    await press(toggle(page), isTouch);
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Box', exact: true })).toBeVisible();
  });

  test('a mouse drag from the sheet hides it, lands at the pointer and closes it', async ({
    page,
  }, testInfo) => {
    const from = await openSheet(page, testInfo.project.name === 'ipad');
    const to = await dropPoint(page);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await dragging(page);
    await expectSheetHidden(page);
    await page.mouse.up();
    await expectLandedAndClosed(page, to);
  });

  test('a touch long press drag from the sheet lands at the finger (ipad)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'touch-only');
    const from = await openSheet(page, true);
    const to = await dropPoint(page);
    const client = await page.context().newCDPSession(page);
    const touch = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      points: readonly Point[],
    ): Promise<unknown> =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i + 1 })),
      });
    await touch('touchStart', [from]);
    await dragging(page);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', [
        { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 },
      ]);
    }
    await expectSheetHidden(page);
    await touch('touchEnd', []);
    await expectLandedAndClosed(page, to);
  });
});
