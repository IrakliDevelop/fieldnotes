import { test, expect } from '@playwright/test';
import type { CDPSession, Locator, Page } from '@playwright/test';
import { expectNoAxeViolations } from './helpers/axe';
import { unbracketed } from './helpers/pseudo';

interface Point {
  readonly x: number;
  readonly y: number;
}

const FIXTURE = decodeURIComponent(
  new URL('./fixtures/flowchart.excalidrawlib', import.meta.url).pathname,
);
// A board point clear of every chrome zone in both projects.
const DROP = { x: 400, y: 320 } as const;

const panel = (page: Page): Locator => page.locator('.fieldnotes-ui-library-panel');
const item = (page: Page, name: string): Locator =>
  panel(page).getByRole('button', { name, exact: true });
const count = (page: Page): Promise<number> =>
  page.evaluate(() => window.__playground.viewport.store.count);
const dragging = (page: Page): Promise<void> =>
  page
    .waitForFunction(() => document.querySelector('.fieldnotes-ui-library-panel[data-dragging]'))
    .then(() => undefined);

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`/?scene=whiteboard&blank${query}`);
  await page.waitForFunction(() => window.__playground !== undefined);
  await page.locator('[data-chrome="zoom"]').getByRole('button', { name: 'Library' }).click();
  await expect(panel(page)).toBeVisible();
}

async function centre(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('No bounding box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** The world point under a client point. */
const worldAt = (page: Page, point: Point): Promise<Point> =>
  page.evaluate(({ x, y }) => {
    const { viewport } = window.__playground;
    const rect = viewport.domLayer.parentElement?.getBoundingClientRect();
    if (!rect) throw new Error('No board wrapper');
    return viewport.camera.screenToWorld({ x: x - rect.left, y: y - rect.top });
  }, point);

/** The centre of the only shape on the board. */
const shapeCentre = (page: Page): Promise<Point> =>
  page.evaluate(() => {
    const shapes = window.__playground.viewport.store.getElementsByType('shape');
    const [shape] = shapes;
    if (!shape || shapes.length !== 1) throw new Error(`${shapes.length} shapes`);
    return { x: shape.position.x + shape.size.w / 2, y: shape.position.y + shape.size.h / 2 };
  });

async function expectLandedAt(page: Page, at: Point): Promise<void> {
  // Process step: a rectangle and its label.
  await expect.poll(() => count(page)).toBe(2);
  const world = await worldAt(page, at);
  const landed = await shapeCentre(page);
  expect(Math.abs(landed.x - world.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(landed.y - world.y)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Control+z');
  await expect.poll(() => count(page)).toBe(0);
}

/** Inserts are queued, so one awaited insert after a cancel shows whether the cancel queued one. */
async function expectNothingInserted(page: Page): Promise<void> {
  await expect(page.locator('body > img[style*="position: fixed"]')).toHaveCount(0);
  await page.evaluate(() =>
    window.__playground.viewport.createElements([{ type: 'shape', x: 0, y: 0 }]),
  );
  expect(await count(page)).toBe(1);
}

const touch = (
  client: CDPSession,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: readonly Point[],
): Promise<unknown> =>
  client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i + 1 })),
  });

function line(from: Point, to: Point, steps = 8): Point[] {
  return Array.from({ length: steps }, (_, i) => ({
    x: from.x + ((to.x - from.x) * (i + 1)) / steps,
    y: from.y + ((to.y - from.y) * (i + 1)) / steps,
  }));
}

async function longPressDrag(page: Page, from: Point, to: Point): Promise<CDPSession> {
  const client = await page.context().newCDPSession(page);
  await touch(client, 'touchStart', [from]);
  await dragging(page);
  for (const p of line(from, to)) await touch(client, 'touchMove', [p]);
  return client;
}

/** A mouse drag that has started, left over `to` with the button still down. */
async function mouseDragTo(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await dragging(page);
}

test('a mouse drag lands the item centred at the pointer in one undo step', async ({
  page,
}, testInfo) => {
  await open(page);
  await mouseDragTo(page, await centre(item(page, 'Process step')), DROP);
  await page.mouse.up();
  // Wide: the library is a side panel and stays open after the drop.
  if (testInfo.project.name === 'desktop-chrome') {
    await expect(page.locator('[data-chrome="library"]')).toBeVisible();
  }
  await expectLandedAt(page, DROP);
});

test('a touch long press drag lands at the finger', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'touch');
  await open(page);
  const client = await longPressDrag(page, await centre(item(page, 'Process step')), DROP);
  // Narrow: the sheet hides while the item is dragged and closes after the drop.
  await expect(page.locator('[data-chrome="library"]')).toHaveCSS('visibility', 'hidden');
  await touch(client, 'touchEnd', []);
  await expect(page.locator('[data-chrome="library"]')).toBeHidden();
  await expectLandedAt(page, DROP);
});

test('a pen drag lands at the pen', async ({ page }) => {
  await open(page);
  const client = await page.context().newCDPSession(page);
  const pen = (type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', p: Point, buttons: number) =>
    client.send('Input.dispatchMouseEvent', {
      type,
      x: p.x,
      y: p.y,
      pointerType: 'pen',
      button: type === 'mouseMoved' && buttons === 0 ? 'none' : 'left',
      buttons,
      clickCount: type === 'mouseMoved' ? 0 : 1,
    });
  const from = await centre(item(page, 'Process step'));
  await pen('mouseMoved', from, 0);
  await pen('mousePressed', from, 1);
  for (const p of line(from, DROP)) await pen('mouseMoved', p, 1);
  await pen('mouseReleased', DROP, 0);
  await expectLandedAt(page, DROP);
});

test('Escape cancels a drag', async ({ page }) => {
  await open(page);
  await mouseDragTo(page, await centre(item(page, 'Process step')), DROP);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expectNothingInserted(page);
});

test('a release over the toolbar inserts nothing', async ({ page }) => {
  await open(page);
  const toolbar = await centre(page.locator('.fieldnotes-ui-toolbar'));
  await mouseDragTo(page, await centre(item(page, 'Process step')), toolbar);
  await page.mouse.up();
  await expectNothingInserted(page);
});

test('a second finger cancels a touch drag', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'touch');
  await open(page);
  const client = await longPressDrag(page, await centre(item(page, 'Process step')), DROP);
  await touch(client, 'touchStart', [DROP, { x: DROP.x + 120, y: DROP.y }]);
  await touch(client, 'touchEnd', []);
  await expectNothingInserted(page);
});

test('a touch swipe on the grid scrolls it and inserts nothing', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'touch');
  await open(page);
  // Two columns in a short sheet, so the grid overflows.
  await page.addStyleTag({
    content:
      '[data-chrome="library"] { inset-inline-end: auto !important; width: 180px; max-height: 200px; }',
  });
  const from = await centre(item(page, 'Decision'));
  const client = await page.context().newCDPSession(page);
  await touch(client, 'touchStart', [from]);
  for (const p of line(from, { x: from.x, y: from.y - 120 })) await touch(client, 'touchMove', [p]);
  await touch(client, 'touchEnd', []);
  await expect.poll(() => panel(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expectNothingInserted(page);
});

test('a tap inserts at the view centre', async ({ page }, testInfo) => {
  await open(page);
  const start = item(page, 'Start');
  if (testInfo.project.name === 'ipad') await start.tap();
  else await start.click();
  await expect.poll(() => count(page)).toBe(2);
  const view = await page.evaluate(() => {
    const rect = window.__playground.viewport.getVisibleRect();
    return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  });
  const landed = await shapeCentre(page);
  expect(Math.abs(landed.x - view.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(landed.y - view.y)).toBeLessThanOrEqual(1);
});

test('an imported Excalidraw library inserts with its bound arrows', async ({ page }) => {
  await open(page);
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: 'Import' }).click();
  await (await chooser).setFiles(FIXTURE);
  await item(page, 'Flowchart').click();
  await expect.poll(() => count(page)).toBe(8);
  const board = await page.evaluate(() => {
    const { store } = window.__playground.viewport;
    const shapes = store.getElementsByType('shape');
    const shapeIds = new Set(shapes.map((shape) => shape.id));
    return {
      shapes: shapes.map((shape) => shape.shape).sort(),
      bound: store
        .getElementsByType('arrow')
        .map(
          (arrow) =>
            shapeIds.has(arrow.fromBinding?.elementId ?? '') &&
            shapeIds.has(arrow.toBinding?.elementId ?? ''),
        ),
    };
  });
  expect(board).toEqual({ shapes: ['diamond', 'rectangle', 'rectangle'], bound: [true, true] });
});

test("two pages of one browser keep each other's added items", async ({ page }) => {
  const other = await page.context().newPage();
  await open(page);
  await open(other);
  const items = (p: Page): Locator => panel(p).locator('.fieldnotes-ui-library-item');
  await expect(items(page)).toHaveCount(5);
  await expect(items(other)).toHaveCount(5);
  for (const p of [page, other]) {
    await p.evaluate(() => {
      const { viewport } = window.__playground;
      viewport.setSelection([viewport.addShape()]);
    });
    await panel(p).getByRole('button', { name: 'Add selection' }).click();
  }
  await expect(items(page)).toHaveCount(7);
  await expect(items(other)).toHaveCount(7);
});

test('a library saved by a newer version is never overwritten', async ({ page }) => {
  await open(page);
  // serializeLibrary's shape, written by hand because the page has no ui import.
  const newer = await page.evaluate(() => {
    const { viewport } = window.__playground;
    const shape = viewport.store.getById(viewport.addShape());
    const { version } = JSON.parse(viewport.exportJSON()) as { version: number };
    const text = JSON.stringify({
      type: 'fieldnotes/library',
      version: 1,
      stateVersion: version + 1,
      items: [{ id: 'later', elements: [shape] }],
    });
    localStorage.setItem('fieldnotes-playground-library', text);
    return text;
  });
  await open(page);
  await expect(page.locator('[data-chrome="toast"]')).toContainText(
    "This library was saved by a newer version. Changes won't be saved.",
  );
  await page.evaluate(() => {
    const { viewport } = window.__playground;
    viewport.setSelection([viewport.addShape()]);
  });
  await panel(page).getByRole('button', { name: 'Add selection' }).click();
  await expect(panel(page).locator('.fieldnotes-ui-library-item')).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('fieldnotes-playground-library'))).toBe(
    newer,
  );
});

test('under rtl ArrowRight moves focus to the previous item', async ({ page }) => {
  await open(page, '&dir=rtl');
  await item(page, 'Process step').focus();
  await page.keyboard.press('ArrowRight');
  await expect(item(page, 'Decision')).toBeFocused();
});

test('ArrowDown moves focus one row down and ArrowUp moves it back', async ({ page }, testInfo) => {
  await open(page);
  // The wide sheet fits every item in one row; two columns give it rows.
  if (testInfo.project.name === 'ipad') {
    await page.addStyleTag({
      content: '[data-chrome="library"] { inset-inline-end: auto !important; width: 180px; }',
    });
  }
  const items = panel(page).locator('.fieldnotes-ui-library-item');
  await expect(items).toHaveCount(5);
  // The first item on the second row, read from the cells' boxes.
  const below = await panel(page)
    .locator('.fieldnotes-ui-library-cell')
    .evaluateAll((cells) => {
      const tops = cells.map((cell) => cell.getBoundingClientRect().top);
      return tops.findIndex((top) => top > (tops[0] ?? 0));
    });
  expect(below).toBeGreaterThan(0);
  await items.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(below)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(items.first()).toBeFocused();
});

test('with the pseudo table every string in the panel is bracketed', async ({ page }) => {
  await open(page);
  // One unnamed item, so its label is the panel's own fallback string. The JSON is
  // serializeLibrary's shape, written by hand because the page has no ui import.
  await page.evaluate(() => {
    const { viewport } = window.__playground;
    const shape = viewport.store.getById(viewport.addShape());
    const { version } = JSON.parse(viewport.exportJSON()) as { version: number };
    localStorage.setItem(
      'fieldnotes-playground-library',
      JSON.stringify({
        type: 'fieldnotes/library',
        version: 1,
        stateVersion: version,
        items: [{ id: 'unnamed', elements: [shape] }],
      }),
    );
  });
  await open(page, '&strings=pseudo');
  const only = panel(page).locator('.fieldnotes-ui-library-item');
  await expect(only).toHaveCount(1);
  expect(await only.getAttribute('aria-label')).toBe('[Item 1]');
  expect(await unbracketed(page, ['.fieldnotes-ui-library-panel'])).toEqual([]);

  await only.click();
  await expect(page.locator('.fieldnotes-board-status')).not.toBeEmpty();
  expect(
    await unbracketed(page, ['.fieldnotes-ui-library-panel', '.fieldnotes-board-status']),
  ).toEqual([]);
});

for (const theme of ['light', 'dark'] as const) {
  test(`axe and baseline with the panel open, ${theme}`, async ({ page }) => {
    if (theme === 'dark') {
      await page.addInitScript(() => localStorage.setItem('fieldnotes-playground-theme', 'dark'));
    }
    await open(page);
    await expect(page.locator(`#stage [data-fieldnotes-theme="${theme}"]`)).toHaveCount(1);
    await expect(panel(page).locator('.fieldnotes-ui-library-item')).toHaveCount(5);
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLImageElement>('.fieldnotes-ui-library-thumb')].every(
        (img) => img.complete && img.naturalWidth > 0,
      ),
    );
    // Same as accessibility.e2e.ts: the playground page leaves landmarks to the host page.
    await expectNoAxeViolations(page, { disableRules: ['region'] });
    await expect(panel(page)).toHaveScreenshot(`library-panel-${theme}.png`, {
      maxDiffPixelRatio: 0.01,
    });
  });
}
