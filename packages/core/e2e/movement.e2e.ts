import { test, expect } from './fixtures/canvas-page';
import type { CanvasPage } from './fixtures/canvas-page';
import { singleFingerDraw } from './helpers/touch';
import type { Page } from '@playwright/test';

/**
 * Movement tracking in the demo: a square 40px grid with snap on, one 1×1 token
 * tracked through the toolbar's "Track movement" toggle (5 ft per cell, bands
 * 30/60). `__fieldnotes_movement` is the demo's `MovementTracker`; its live drag
 * is drawn locally and looped back through a `RemoteMovementOverlay`.
 */

const CELL = 40;
const GREEN = '#2E7D32';

/** 1×1 transparent PNG — the token's pixels are irrelevant, its box is not. */
const PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

interface Point {
  x: number;
  y: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Tracker {
  isTracked: (id: string) => boolean;
  getMovement: (id: string) => { feet: number; remaining: number | null } | null;
}

/** Square grid, snap on, and one cell-centred token, tracked via the toolbar toggle. */
async function setupTrackedToken(canvasPage: CanvasPage): Promise<{ id: string; box: Box }> {
  const page = canvasPage.page;
  await page.selectOption('#grid-type', 'square');
  await page.click('#grid-toggle');
  await page.click('#snap-toggle');
  expect(
    await page.evaluate(
      () => (window as unknown as { viewport: { snapToGrid: boolean } }).viewport.snapToGrid,
    ),
  ).toBe(true);

  const box = await canvasPage.wrapper().boundingBox();
  if (!box) throw new Error('Wrapper not found');
  const id = await page.evaluate(
    ({ cx, cy, cell, src }) => {
      const vp = (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
        camera: { screenToWorld: (p: Point) => Point };
        addImage: (src: string, p: Point, size: { w: number; h: number }) => string;
      };
      const near = vp.camera.screenToWorld({ x: cx, y: cy });
      const corner = {
        x: Math.round(near.x / cell) * cell - 2 * cell,
        y: Math.round(near.y / cell) * cell,
      };
      return vp.addImage(src, corner, { w: cell, h: cell });
    },
    { cx: box.width / 2, cy: box.height / 2, cell: CELL, src: PIXEL_PNG },
  );

  await canvasPage.selectTool('select');
  const centre = await tokenScreenCentre(page, box, id);
  await page.mouse.click(centre.x, centre.y);
  await expect(page.locator('#movement-track')).toBeEnabled();
  await page.click('#movement-track');
  await expect.poll(() => isTracked(page, id)).toBe(true);
  return { id, box };
}

async function isTracked(page: Page, id: string): Promise<boolean> {
  return page.evaluate((elementId) => {
    const tracker = (window as unknown as Record<string, unknown>).__fieldnotes_movement as
      Tracker | undefined;
    return tracker?.isTracked(elementId) ?? false;
  }, id);
}

async function feet(page: Page, id: string): Promise<number | null> {
  return page.evaluate((elementId) => {
    const tracker = (window as unknown as Record<string, unknown>).__fieldnotes_movement as Tracker;
    return tracker.getMovement(elementId)?.feet ?? null;
  }, id);
}

async function tokenPosition(page: Page, id: string): Promise<Point> {
  return page.evaluate((elementId) => {
    const vp = (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
      store: { getById: (id: string) => { position: Point } | undefined };
    };
    const el = vp.store.getById(elementId);
    if (!el) throw new Error(`Element ${elementId} is gone`);
    return el.position;
  }, id);
}

/** The token's centre in page coordinates, offset by `cells` grid cells. */
async function tokenScreenCentre(page: Page, box: Box, id: string, cells: Point = { x: 0, y: 0 }) {
  const p = await page.evaluate(
    ({ elementId, cells, cell }) => {
      const vp = (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
        store: {
          getById: (id: string) => { position: Point; size: { w: number; h: number } } | undefined;
        };
        camera: { worldToScreen: (p: Point) => Point };
      };
      const el = vp.store.getById(elementId);
      if (!el) throw new Error(`Element ${elementId} is gone`);
      return vp.camera.worldToScreen({
        x: el.position.x + el.size.w / 2 + cells.x * cell,
        y: el.position.y + el.size.h / 2 + cells.y * cell,
      });
    },
    { elementId: id, cells, cell: CELL },
  );
  return { x: box.x + p.x, y: box.y + p.y };
}

/** Presses on the token and moves it `cells` to the right, leaving the button down. */
async function pressAndDrag(page: Page, box: Box, id: string, cells: number): Promise<void> {
  const from = await tokenScreenCentre(page, box, id);
  const to = await tokenScreenCentre(page, box, id, { x: cells, y: 0 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
}

async function countColorPixels(page: Page, hex: string, tolerance = 40): Promise<number> {
  return page.evaluate(
    ({ hex, tolerance }) => {
      const canvas = window.__fnCompositeCanvas();
      const ctx = canvas.getContext('2d');
      if (!ctx) return -1;
      const r0 = parseInt(hex.slice(1, 3), 16);
      const g0 = parseInt(hex.slice(3, 5), 16);
      const b0 = parseInt(hex.slice(5, 7), 16);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if ((data[i + 3] ?? 0) < 10) continue;
        if (
          Math.abs((data[i] ?? 0) - r0) <= tolerance &&
          Math.abs((data[i + 1] ?? 0) - g0) <= tolerance &&
          Math.abs((data[i + 2] ?? 0) - b0) <= tolerance
        ) {
          count += 1;
        }
      }
      return count;
    },
    { hex, tolerance },
  );
}

/**
 * CSS-pixel height of the dark label pill drawn above `anchor`, the token's top
 * centre (wrapper-local CSS px). The crop is the pill's left end, clear of the
 * rotate handle under its middle; grid lines, dots, cell tints and the green
 * path are all lighter than the pill's 75%-black fill.
 */
async function labelHeight(page: Page, anchor: Point): Promise<number> {
  return page.evaluate((c) => {
    const canvas = window.__fnCompositeCanvas();
    const ctx = canvas.getContext('2d');
    if (!ctx) return -1;
    const dpr = window.devicePixelRatio;
    const x0 = Math.max(0, Math.round((c.x - 90) * dpr));
    const y0 = Math.max(0, Math.round((c.y - 80) * dpr));
    const w = Math.round(65 * dpr);
    const h = Math.round(60 * dpr);
    const data = ctx.getImageData(x0, y0, w, h).data;
    let top = Infinity;
    let bottom = -Infinity;
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const i = (row * w + col) * 4;
        const dark =
          (data[i + 3] ?? 0) > 200 &&
          (data[i] ?? 255) < 100 &&
          (data[i + 1] ?? 255) < 100 &&
          (data[i + 2] ?? 255) < 100;
        if (!dark) continue;
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
      }
    }
    return bottom < top ? 0 : (bottom - top + 1) / dpr;
  }, anchor);
}

test.describe('movement tracking', () => {
  test('a mouse drag of three cells counts 15 ft with the overlay shown only mid-drag, and a second drag continues to 30 ft', async ({
    canvasPage,
  }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    expect(await countColorPixels(page, GREEN)).toBe(0);

    await pressAndDrag(page, box, id, 3);
    await expect.poll(() => countColorPixels(page, GREEN)).toBeGreaterThan(50);
    await page.mouse.up();
    await expect.poll(() => countColorPixels(page, GREEN)).toBe(0);
    expect(await feet(page, id)).toBe(15);

    await pressAndDrag(page, box, id, 3);
    await page.mouse.up();
    await expect.poll(() => feet(page, id)).toBe(30);
  });

  test('Escape mid-drag restores the position uncounted, and Ctrl+Z undoes a counted move and its feet', async ({
    canvasPage,
  }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);

    await pressAndDrag(page, box, id, 3);
    await page.mouse.up();
    await expect.poll(() => feet(page, id)).toBe(15);
    const afterFirst = await tokenPosition(page, id);

    await pressAndDrag(page, box, id, 2);
    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(afterFirst.x + 2 * CELL);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await tokenPosition(page, id)).toEqual(afterFirst);
    expect(await feet(page, id)).toBe(15);

    await pressAndDrag(page, box, id, 3);
    await page.mouse.up();
    await expect.poll(() => feet(page, id)).toBe(30);
    expect(await tokenPosition(page, id)).toEqual({ x: afterFirst.x + 3 * CELL, y: afterFirst.y });

    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => feet(page, id)).toBe(15);
    expect(await tokenPosition(page, id)).toEqual(afterFirst);
  });

  test('a touch drag of three cells counts 15 ft like a mouse drag', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const start = await tokenPosition(page, id);
    const points = [];
    for (let i = 0; i <= 12; i++) {
      points.push(await tokenScreenCentre(page, box, id, { x: (3 * i) / 12, y: 0 }));
    }

    await singleFingerDraw(page, points);

    await expect.poll(() => feet(page, id)).toBe(15);
    expect(await tokenPosition(page, id)).toEqual({ x: start.x + 3 * CELL, y: start.y });
  });

  test('Misty Step places the token two cells away without spending feet', async ({
    canvasPage,
  }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const start = await tokenPosition(page, id);
    const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });

    await page.click('#movement-misty-step');
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
                toolManager: { activeTool: { name: string } | null };
              }
            ).toolManager.activeTool?.name,
        ),
      )
      .toBe('vtt-place');
    await page.mouse.click(target.x, target.y);

    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(start.x + 2 * CELL);
    expect(await feet(page, id)).toBe(0);
  });

  test('the live label pill keeps its screen height at zoom 0.25', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const localTop = async (): Promise<Point> => {
      const p = await tokenScreenCentre(page, box, id, { x: 0, y: -0.5 });
      return { x: p.x - box.x, y: p.y - box.y };
    };

    await pressAndDrag(page, box, id, 3);
    const top = await localTop();
    await expect.poll(() => labelHeight(page, top)).toBeGreaterThan(10);
    const atZoom1 = await labelHeight(page, top);
    await page.mouse.up();

    await page.evaluate((anchor) => {
      const vp = (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
        camera: { zoomAt: (level: number, p: Point) => void; zoom: number };
      };
      vp.camera.zoomAt(0.25, anchor);
    }, top);
    // A 10px token sits inside its own selection handles; deselect so the press drags it.
    const empty = await tokenScreenCentre(page, box, id, { x: 0, y: 8 });
    await page.mouse.click(empty.x, empty.y);
    await expect(page.locator('#movement-track')).toBeDisabled();

    await pressAndDrag(page, box, id, 3);
    const zoomedTop = await localTop();
    await expect
      .poll(async () => Math.abs((await labelHeight(page, zoomedTop)) - atZoom1))
      .toBeLessThanOrEqual(2);
    await page.mouse.up();
  });
});

async function effectsActive(page: Page): Promise<number> {
  return page.evaluate(() =>
    (
      (window as unknown as Record<string, unknown>).__fieldnotes_effects as {
        active: () => number;
      }
    ).active(),
  );
}

/** Largest `active()` a cast reached since the last `resetPeak`, recorded in-page. */
async function peakActive(page: Page): Promise<number> {
  return page.evaluate(() =>
    (
      (window as unknown as Record<string, unknown>).__fieldnotes_effects as {
        peakActive: () => number;
      }
    ).peakActive(),
  );
}

async function resetPeak(page: Page): Promise<void> {
  await page.evaluate(() =>
    (
      (window as unknown as Record<string, unknown>).__fieldnotes_effects as {
        resetPeak: () => void;
      }
    ).resetPeak(),
  );
}

async function armMistyStep(page: Page): Promise<void> {
  await page.click('#movement-misty-step');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
              toolManager: { activeTool: { name: string } | null };
            }
          ).toolManager.activeTool?.name,
      ),
    )
    .toBe('vtt-place');
}

/** Arms Misty Step and clicks two cells right of the token; returns the start position. */
async function castMistyStep(canvasPage: CanvasPage): Promise<{ id: string; start: Point }> {
  const page = canvasPage.page;
  const { id, box } = await setupTrackedToken(canvasPage);
  const start = await tokenPosition(page, id);
  const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
  await armMistyStep(page);
  await resetPeak(page);
  await page.mouse.click(target.x, target.y);
  return { id, start };
}

test.describe('Misty Step effect', () => {
  test('a mouse cast moves the token at once, plays for about 480 ms, then stops painting', async ({
    canvasPage,
  }) => {
    const page = canvasPage.page;
    const { id, start } = await castMistyStep(canvasPage);

    expect(await peakActive(page)).toBe(1);
    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(start.x + 2 * CELL);
    expect(await feet(page, id)).toBe(0);
    await expect.poll(() => effectsActive(page), { timeout: 2000 }).toBe(0);

    const painted = await page.evaluate(async () => {
      const vp = (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
        getRenderStats: () => { frameCount: number };
      };
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      await frame();
      await frame();
      const before = vp.getRenderStats().frameCount;
      const end = performance.now() + 200;
      for (let i = 0; i < 6 || performance.now() < end; i++) await frame();
      return vp.getRenderStats().frameCount - before;
    });
    expect(painted).toBe(0);
  });

  test('undo cancels the effect in one step and redo does not replay it', async ({
    canvasPage,
  }) => {
    const page = canvasPage.page;
    const { id, start } = await castMistyStep(canvasPage);
    await page.keyboard.press('ControlOrMeta+z');

    await expect.poll(() => tokenPosition(page, id)).toEqual(start);
    expect(await effectsActive(page)).toBe(0);

    await resetPeak(page);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => tokenPosition(page, id)).toEqual({ x: start.x + 2 * CELL, y: start.y });
    expect(await peakActive(page)).toBe(0);
  });

  test('a touch tap casts and plays the effect', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const start = await tokenPosition(page, id);
    const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
    await armMistyStep(page);
    await resetPeak(page);

    await singleFingerDraw(page, [target]);

    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(start.x + 2 * CELL);
    expect(await peakActive(page)).toBe(1);
    await expect.poll(() => effectsActive(page), { timeout: 2000 }).toBe(0);
  });

  test('a pen tap casts and plays the effect', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const start = await tokenPosition(page, id);
    const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
    await armMistyStep(page);
    await resetPeak(page);

    await page.evaluate(() => {
      const types: string[] = [];
      (window as unknown as Record<string, unknown>).__pointer_types = types;
      window.addEventListener('pointerdown', (e) => types.push(e.pointerType), { capture: true });
    });
    const client = await page.context().newCDPSession(page);
    const pen = { x: target.x, y: target.y, button: 'left', pointerType: 'pen' } as const;
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pen, button: 'none' });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pen, clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...pen,
      clickCount: 1,
    });

    expect(
      await page.evaluate(() => (window as unknown as Record<string, unknown>).__pointer_types),
    ).toEqual(['pen']);
    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(start.x + 2 * CELL);
    expect(await peakActive(page)).toBe(1);
    await expect.poll(() => effectsActive(page), { timeout: 2000 }).toBe(0);
  });

  test('zooming and panning during playback keeps the token placed and the effect finishing', async ({
    canvasPage,
  }) => {
    const page = canvasPage.page;
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    const { id, start } = await castMistyStep(canvasPage);
    expect(await peakActive(page)).toBe(1);

    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    const box = await canvasPage.wrapper().boundingBox();
    if (!box) throw new Error('Wrapper not found');
    await page.mouse.move(box.x + 100, box.y + 100);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(box.x + 160, box.y + 140, { steps: 5 });
    await page.mouse.up({ button: 'middle' });

    await expect.poll(() => effectsActive(page), { timeout: 2000 }).toBe(0);
    expect(await tokenPosition(page, id)).toEqual({ x: start.x + 2 * CELL, y: start.y });
    expect(errors).toEqual([]);
  });

  test('a player fog view moves the token without the effect', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const start = await tokenPosition(page, id);
    await page.evaluate((p) => {
      const fog = (window as unknown as Record<string, unknown>).__fieldnotes_fog_manager as {
        initialize(options: {
          bounds: { x: number; y: number; w: number; h: number };
          base: 'covered';
          cellSize: number;
        }): void;
        setViewMode(mode: 'player'): void;
      };
      fog.initialize({
        bounds: { x: p.x - 256, y: p.y - 256, w: 512, h: 512 },
        base: 'covered',
        cellSize: 32,
      });
      fog.setViewMode('player');
    }, start);
    const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
    await armMistyStep(page);
    await resetPeak(page);
    await page.mouse.click(target.x, target.y);

    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(start.x + 2 * CELL);
    expect(await peakActive(page)).toBe(0);
  });

  test('reduced motion moves the token without the effect', async ({ canvasPage }) => {
    const page = canvasPage.page;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { id, start } = await castMistyStep(canvasPage);

    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(start.x + 2 * CELL);
    expect(await peakActive(page)).toBe(0);
  });

  test('switching effects off moves the token without the effect', async ({ canvasPage }) => {
    const page = canvasPage.page;
    await page.evaluate(() =>
      (
        (window as unknown as Record<string, unknown>).__fieldnotes_effects as {
          setEnabled: (on: boolean) => void;
        }
      ).setEnabled(false),
    );
    const { id, start } = await castMistyStep(canvasPage);

    await expect.poll(async () => (await tokenPosition(page, id)).x).toBe(start.x + 2 * CELL);
    expect(await peakActive(page)).toBe(0);
  });

  test('Escape and an out-of-range click leave the token and play nothing', async ({
    canvasPage,
  }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const start = await tokenPosition(page, id);
    const near = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
    const far = await tokenScreenCentre(page, box, id, { x: 0, y: 8 });

    await armMistyStep(page);
    await resetPeak(page);
    // Clicking the toolbar button took focus; Escape reaches the board only while it has focus.
    await canvasPage.wrapper().focus();
    await page.keyboard.press('Escape');
    await page.mouse.click(near.x, near.y);
    expect(await peakActive(page)).toBe(0);
    expect(await tokenPosition(page, id)).toEqual(start);

    const centre = await tokenScreenCentre(page, box, id);
    await page.mouse.click(centre.x, centre.y);
    await armMistyStep(page);
    await page.mouse.click(far.x, far.y);
    expect(await peakActive(page)).toBe(0);
    expect(await tokenPosition(page, id)).toEqual(start);
    await page.keyboard.press('Escape');
  });

  test('a cast on a hex grid plays the effect and lands the token', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    await page.selectOption('#grid-type', 'hex');
    const start = await tokenPosition(page, id);
    const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
    await armMistyStep(page);
    await resetPeak(page);
    await page.mouse.click(target.x, target.y);

    await expect.poll(async () => (await tokenPosition(page, id)).x).not.toBe(start.x);
    expect(await peakActive(page)).toBe(1);
    await expect.poll(() => effectsActive(page), { timeout: 2000 }).toBe(0);
  });

  test('a store batch clears a playing effect', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
    await armMistyStep(page);

    // A board load emits only `batch`; fog's own reset would mask it here, so batch a remove.
    // Batching in the frame the effect starts keeps the check inside its 480 ms window.
    const counts = page.evaluate(async (tokenId) => {
      const w = window as unknown as Record<string, unknown>;
      const effects = w.__fieldnotes_effects as { active: () => number };
      const vp = w.__fieldnotes_viewport as {
        suspendNotifications(): { resume(): void };
        store: { remove(id: string): void };
      };
      const end = performance.now() + 3000;
      while (effects.active() === 0) {
        if (performance.now() > end) throw new Error('effect never started');
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const before = effects.active();
      const batch = vp.suspendNotifications();
      vp.store.remove(tokenId);
      batch.resume();
      return [before, effects.active()];
    }, id);
    await page.mouse.click(target.x, target.y);
    expect(await counts).toEqual([1, 0]);
  });

  test('switching to a player fog view mid-effect clears it', async ({ canvasPage }) => {
    const page = canvasPage.page;
    const { id, box } = await setupTrackedToken(canvasPage);
    const start = await tokenPosition(page, id);
    // Fog exists but its view is off, so the cast plays; initialize alone would clear on 'change'.
    await page.evaluate((p) => {
      const fog = (window as unknown as Record<string, unknown>).__fieldnotes_fog_manager as {
        initialize(options: {
          bounds: { x: number; y: number; w: number; h: number };
          base: 'covered';
          cellSize: number;
        }): void;
      };
      fog.initialize({
        bounds: { x: p.x - 256, y: p.y - 256, w: 512, h: 512 },
        base: 'covered',
        cellSize: 32,
      });
    }, start);
    const target = await tokenScreenCentre(page, box, id, { x: 2, y: 0 });
    await armMistyStep(page);

    const counts = page.evaluate(async () => {
      const w = window as unknown as Record<string, unknown>;
      const effects = w.__fieldnotes_effects as { active: () => number };
      const fog = w.__fieldnotes_fog_manager as { setViewMode(mode: 'player'): void };
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const end = performance.now() + 3000;
      while (effects.active() === 0) {
        if (performance.now() > end) throw new Error('effect never started');
        await frame();
      }
      const before = effects.active();
      fog.setViewMode('player');
      await frame();
      return [before, effects.active()];
    });
    await page.mouse.click(target.x, target.y);
    expect(await counts).toEqual([1, 0]);
  });
});
