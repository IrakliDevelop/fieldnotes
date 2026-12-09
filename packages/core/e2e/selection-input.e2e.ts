import type { CDPSession, Page } from '@playwright/test';
import type { SelectTool, Viewport } from '../src';
import { test, expect } from './fixtures/canvas-page';
import type { CanvasPage } from './fixtures/canvas-page';
import { singleFingerDraw } from './helpers/touch';

interface Point {
  x: number;
  y: number;
}

const camera = (page: Page): Promise<{ x: number; y: number; zoom: number }> =>
  page.evaluate(() => {
    const { camera } = (window as unknown as { __fieldnotes_viewport: Viewport })
      .__fieldnotes_viewport;
    return { x: camera.position.x, y: camera.position.y, zoom: camera.zoom };
  });

const undoCount = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.history
        .undoCount,
  );

const selectedIds = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (
      window as unknown as { __fieldnotes_viewport: Viewport }
    ).__fieldnotes_viewport.getSelectedIds(),
  );

const positionOf = (page: Page, id: string): Promise<Point | undefined> =>
  page.evaluate((elementId) => {
    const el = (
      window as unknown as { __fieldnotes_viewport: Viewport }
    ).__fieldnotes_viewport.store.getById(elementId);
    return el && { x: el.position.x, y: el.position.y };
  }, id);

// Adds a 40 px square centred on a page point and returns its id.
const addSquareAt = (page: Page, at: Point): Promise<string> =>
  page.evaluate((point) => {
    const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
    const wrapper = vp.domLayer.parentElement;
    if (!wrapper) throw new Error('wrapper not found');
    const rect = wrapper.getBoundingClientRect();
    const world = vp.camera.screenToWorld({ x: point.x - rect.left, y: point.y - rect.top });
    const id = vp.addShape({
      shape: 'rectangle',
      position: { x: world.x - 20, y: world.y - 20 },
      size: { w: 40, h: 40 },
    });
    vp.clearSelection();
    return id;
  }, at);

async function wrapperCentre(canvasPage: CanvasPage): Promise<Point> {
  const box = await canvasPage.wrapper().boundingBox();
  if (!box) throw new Error('Wrapper not found');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function touchDrag(client: CDPSession, points: Point[]): Promise<void> {
  const [first, ...rest] = points;
  if (!first) return;
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: first.x, y: first.y, id: 1 }],
  });
  for (const p of rest) {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: p.x, y: p.y, id: 1 }],
    });
  }
}

const line = (from: Point, to: Point, steps = 6): Point[] =>
  Array.from({ length: steps + 1 }, (_, i) => ({
    x: from.x + ((to.x - from.x) * i) / steps,
    y: from.y + ((to.y - from.y) * i) / steps,
  }));

// Reads one composited pixel of the board under a page point: base canvas, then strata in paint order.
const pixelAt = (page: Page, x: number, y: number): Promise<[number, number, number]> =>
  page.evaluate(
    ({ px, py }) => {
      const canvases = [
        ...document.querySelectorAll<HTMLCanvasElement>('#board canvas:not([data-paint-order])'),
        ...[
          ...document.querySelectorAll<HTMLCanvasElement>('#board canvas[data-paint-order]'),
        ].sort((a, b) => Number(a.dataset['paintOrder']) - Number(b.dataset['paintOrder'])),
      ];
      const out = document.createElement('canvas');
      out.width = 1;
      out.height = 1;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      for (const canvas of canvases) {
        const rect = canvas.getBoundingClientRect();
        const sx = ((px - rect.left) * canvas.width) / rect.width;
        const sy = ((py - rect.top) * canvas.height) / rect.height;
        ctx.drawImage(canvas, sx, sy, 1, 1, 0, 0, 1, 1);
      }
      const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b] as [number, number, number];
    },
    { px: x, py: y },
  );

const isRed = ([r, g, b]: [number, number, number]): boolean => r > 200 && g < 60 && b < 60;
const isBlue = ([r, g, b]: [number, number, number]): boolean => r < 60 && g < 60 && b > 200;

test.describe('wheel on the demo board', () => {
  test.skip(({ isMobile }) => isMobile, 'wheel is desktop input');

  test('plain wheel pans', async ({ canvasPage }) => {
    const { page } = canvasPage;
    const mid = await wrapperCentre(canvasPage);
    await page.mouse.move(mid.x, mid.y);
    const before = await camera(page);
    await page.mouse.wheel(30, 40);
    await expect.poll(async () => (await camera(page)).y).not.toBe(before.y);
    const after = await camera(page);
    expect(Math.abs(after.x - (before.x - 30))).toBeLessThanOrEqual(1);
    expect(Math.abs(after.y - (before.y - 40))).toBeLessThanOrEqual(1);
    expect(after.zoom).toBe(before.zoom);
  });

  test('Ctrl+wheel zooms at the pointer', async ({ canvasPage }) => {
    const { page } = canvasPage;
    const mid = await wrapperCentre(canvasPage);
    const cursor = { x: mid.x + 120, y: mid.y - 80 };
    await page.mouse.move(cursor.x, cursor.y);
    const box = await canvasPage.wrapper().boundingBox();
    if (!box) throw new Error('Wrapper not found');
    const local = { x: cursor.x - box.x, y: cursor.y - box.y };
    const world = await page.evaluate(
      (p) =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.camera.screenToWorld(p),
      local,
    );
    const zoom = (await camera(page)).zoom;

    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');

    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(zoom);
    const screen = await page.evaluate(
      (p) =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.camera.worldToScreen(p),
      world,
    );
    expect(Math.abs(screen.x - local.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(screen.y - local.y)).toBeLessThanOrEqual(1);
  });

  test('line-mode wheel pans 16 px per line', async ({ canvasPage }) => {
    const { page } = canvasPage;
    const before = await camera(page);
    await canvasPage
      .wrapper()
      .evaluate((el) =>
        el.dispatchEvent(
          new WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true }),
        ),
      );
    const after = await camera(page);
    expect(Math.abs(after.y - (before.y - 48))).toBeLessThanOrEqual(1);
    expect(after.x).toBe(before.x);
  });
});

test.describe('cancelled gestures', () => {
  test('pointercancel mid-drag puts the rectangle back (ipad)', async ({
    canvasPage,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'touch cancel');
    const { page } = canvasPage;
    const mid = await wrapperCentre(canvasPage);
    const id = await addSquareAt(page, mid);
    const start = await positionOf(page, id);
    const undo = await undoCount(page);

    const client = await page.context().newCDPSession(page);
    await touchDrag(client, line(mid, { x: mid.x + 90, y: mid.y + 60 }));
    await expect.poll(() => positionOf(page, id)).not.toEqual(start);
    await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });

    await expect.poll(() => positionOf(page, id)).toEqual(start);
    expect(await undoCount(page)).toBe(undo);
  });

  test('pointercancel mid-drag puts the rectangle back (desktop)', async ({
    canvasPage,
  }, testInfo) => {
    test.skip(testInfo.project.name === 'ipad', 'mouse cancel');
    const { page } = canvasPage;
    const mid = await wrapperCentre(canvasPage);
    const id = await addSquareAt(page, mid);
    const start = await positionOf(page, id);
    const undo = await undoCount(page);

    await page.mouse.move(mid.x, mid.y);
    await page.mouse.down();
    await page.mouse.move(mid.x + 90, mid.y + 60, { steps: 6 });
    await expect.poll(() => positionOf(page, id)).not.toEqual(start);
    await canvasPage
      .wrapper()
      .evaluate((el) =>
        el.dispatchEvent(
          new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', bubbles: true }),
        ),
      );
    await page.mouse.up();

    await expect.poll(() => positionOf(page, id)).toEqual(start);
    expect(await undoCount(page)).toBe(undo);
  });

  test('pointercancel mid-marquee restores the selection (ipad)', async ({
    canvasPage,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'touch cancel');
    const { page } = canvasPage;
    const mid = await wrapperCentre(canvasPage);
    const a = await addSquareAt(page, { x: mid.x - 150, y: mid.y });
    await addSquareAt(page, { x: mid.x + 100, y: mid.y });
    await page.evaluate(
      (id) =>
        (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.setSelection([id]),
      a,
    );

    const client = await page.context().newCDPSession(page);
    await touchDrag(
      client,
      line({ x: mid.x + 40, y: mid.y - 60 }, { x: mid.x + 160, y: mid.y + 60 }),
    );
    // The marquee clears the selection at once and selects on release only.
    await expect.poll(() => selectedIds(page)).toEqual([]);
    await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });

    await expect.poll(() => selectedIds(page)).toEqual([a]);
  });
});

test('a palm touch while the pen draws changes nothing (ipad)', async ({
  canvasPage,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'pen and palm');
  const { page } = canvasPage;
  await page.evaluate(() =>
    (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.setTool(
      'pencil',
    ),
  );
  const mid = await wrapperCentre(canvasPage);
  const cam = await camera(page);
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
  const penPath = line({ x: mid.x - 200, y: mid.y - 150 }, { x: mid.x + 100, y: mid.y - 150 }, 10);
  const palmPath = line({ x: mid.x, y: mid.y + 150 }, { x: mid.x + 120, y: mid.y + 250 });
  const [penStart] = penPath;
  if (!penStart) throw new Error('empty pen path');

  await pen('mouseMoved', penStart, 0);
  await pen('mousePressed', penStart, 1);
  await touchDrag(client, palmPath);
  for (const p of penPath.slice(1)) await pen('mouseMoved', p, 1);
  const penEnd = penPath[penPath.length - 1] ?? penStart;
  await pen('mouseReleased', penEnd, 0);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  await expect.poll(() => canvasPage.getElementsByType('stroke')).toHaveLength(1);
  expect(await camera(page)).toEqual(cam);
  const box = await canvasPage.wrapper().boundingBox();
  if (!box) throw new Error('Wrapper not found');
  const screenPoints = await page.evaluate(() => {
    const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
    return vp.store
      .getElementsByType('stroke')
      .flatMap((s) =>
        s.points.map((p) =>
          vp.camera.worldToScreen({ x: s.position.x + p.x, y: s.position.y + p.y }),
        ),
      );
  });
  expect(screenPoints.length).toBeGreaterThan(1);
  for (const sp of screenPoints) {
    for (const palm of palmPath) {
      expect(Math.hypot(sp.x + box.x - palm.x, sp.y + box.y - palm.y)).toBeGreaterThan(50);
    }
  }
});

test.describe('lasso', () => {
  test('Alt+drag lassoes the enclosed centres only (desktop)', async ({ canvasPage }, testInfo) => {
    test.skip(testInfo.project.name === 'ipad', 'Alt needs a keyboard');
    const { page } = canvasPage;
    const mid = await wrapperCentre(canvasPage);
    // Triangle A(0,0) B(400,0) C(0,400) around o; the hypotenuse is x + y = 400.
    const o = { x: mid.x - 200, y: mid.y - 200 };
    const at = (x: number, y: number): Point => ({ x: o.x + x, y: o.y + y });
    const inA = await addSquareAt(page, at(80, 80));
    const inB = await addSquareAt(page, at(80, 250));
    await addSquareAt(page, at(330, 330));

    const corners = [at(0, 0), at(400, 0), at(0, 400), at(0, 0)];
    await page.keyboard.down('Alt');
    await page.mouse.move(o.x, o.y);
    await page.mouse.down();
    for (const p of corners.slice(1)) await page.mouse.move(p.x, p.y, { steps: 20 });
    await page.mouse.up();
    await page.keyboard.up('Alt');

    expect((await selectedIds(page)).sort()).toEqual([inA, inB].sort());
  });

  test('lasso from the toolbar by touch (ipad)', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'touch on the ui toolbar');
    await page.goto('/ui.html');
    await page.waitForSelector('.fieldnotes-ui-toolbar');
    const board = await page.locator('#board').boundingBox();
    if (!board) throw new Error('Missing board box');
    const mid = { x: board.x + board.width / 2, y: board.y + board.height / 2 };
    const inside = await addSquareAt(page, mid);
    await addSquareAt(page, { x: mid.x, y: mid.y + 150 });

    await page
      .locator('.fieldnotes-ui-toolbar')
      .getByRole('button', { name: 'Select tool', exact: true })
      .tap();
    await page.getByRole('menuitemradio', { name: 'Lasso selection' }).tap();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as { __fieldnotes_viewport: Viewport }
            ).__fieldnotes_viewport.toolManager
              .getTool<SelectTool>('select')
              ?.getOptions().marquee,
        ),
      )
      .toBe('lasso');

    const loop = Array.from({ length: 25 }, (_, i) => ({
      x: mid.x + 60 * Math.cos((i / 24) * 2 * Math.PI),
      y: mid.y + 60 * Math.sin((i / 24) * 2 * Math.PI),
    }));
    await singleFingerDraw(page, loop);

    await expect.poll(() => selectedIds(page)).toEqual([inside]);
  });
});

test('flip from the format panel mirrors the image and undoes in one step (desktop)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === 'ipad', 'the wide layout needs a fine pointer');
  await page.goto('/ui.html?width=1000');
  await page.waitForSelector('.fieldnotes-ui-toolbar');
  const board = await page.locator('#board').boundingBox();
  if (!board) throw new Error('Missing board box');
  const mid = { x: board.x + board.width / 2, y: board.y + board.height / 2 };
  const probe = { x: mid.x - 100 + 10, y: mid.y };
  const boardColour = await pixelAt(page, probe.x, probe.y);

  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">' +
    '<rect width="100" height="100" fill="#ff0000"/>' +
    '<rect x="100" width="100" height="100" fill="#0000ff"/></svg>';
  const id = await page.evaluate(
    ({ src, point }) => {
      const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
      const wrapper = vp.domLayer.parentElement;
      if (!wrapper) throw new Error('wrapper not found');
      const rect = wrapper.getBoundingClientRect();
      const world = vp.camera.screenToWorld({ x: point.x - rect.left, y: point.y - rect.top });
      return vp.addImage(src, { x: world.x - 100, y: world.y - 50 }, { w: 200, h: 100 });
    },
    { src: `data:image/svg+xml,${encodeURIComponent(svg)}`, point: mid },
  );
  await expect.poll(() => pixelAt(page, probe.x, probe.y)).not.toEqual(boardColour);
  expect(isRed(await pixelAt(page, probe.x, probe.y))).toBe(true);

  await page.evaluate(
    (imageId) =>
      (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport.setSelection(
        [imageId],
      ),
    id,
  );
  await page
    .locator('.fieldnotes-ui-format-panel')
    .getByRole('button', { name: 'Flip horizontally' })
    .click();
  await expect
    .poll(() =>
      page.evaluate((imageId) => {
        const el = (
          window as unknown as { __fieldnotes_viewport: Viewport }
        ).__fieldnotes_viewport.store.getById(imageId);
        return el?.type === 'image' ? el.flipX : undefined;
      }, id),
    )
    .toBe(true);

  await page.evaluate(() => {
    const vp = (window as unknown as { __fieldnotes_viewport: Viewport }).__fieldnotes_viewport;
    vp.clearSelection();
    vp.domLayer.parentElement?.focus();
  });
  await expect.poll(async () => isBlue(await pixelAt(page, probe.x, probe.y))).toBe(true);

  await page.keyboard.press('Control+z');
  await expect.poll(async () => isRed(await pixelAt(page, probe.x, probe.y))).toBe(true);
});

// Chromium's CDP density override fires no `change` on resolution media queries, so the test fires it.
test('a simulated pixel-density change event keeps the board sharp (desktop)', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === 'ipad', 'desktop density override');
  await page.addInitScript(() => {
    const lists: MediaQueryList[] = [];
    (window as unknown as { __resolutionQueries: MediaQueryList[] }).__resolutionQueries = lists;
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) => {
      const list = original(query);
      if (query.startsWith('(resolution:')) lists.push(list);
      return list;
    };
  });
  await page.goto('/');
  await page.waitForSelector('#canvas canvas');
  const size = page.viewportSize();
  if (!size) throw new Error('No viewport size');
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: size.width,
    height: size.height,
    deviceScaleFactor: 2,
    mobile: false,
  });
  try {
    await page.evaluate(() => {
      const lists = (window as unknown as { __resolutionQueries: MediaQueryList[] })
        .__resolutionQueries;
      if (lists.length === 0) throw new Error('no resolution query was registered');
      for (const list of [...lists]) list.dispatchEvent(new Event('change'));
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const wrapper = document.querySelector('#canvas > div');
          const base = document.querySelector('#canvas canvas:not([data-paint-order])');
          if (!(wrapper instanceof HTMLElement) || !(base instanceof HTMLCanvasElement))
            return false;
          return base.width === wrapper.clientWidth * 2;
        }),
      )
      .toBe(true);
  } finally {
    await client.send('Emulation.clearDeviceMetricsOverride');
  }
});
