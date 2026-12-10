import type { Page } from '@playwright/test';
import type { Viewport } from '../src';
import { test, expect } from './fixtures/canvas-page';
import type { CanvasPage } from './fixtures/canvas-page';

// Local, not `declare global`: palette.e2e.ts types the same global differently.
interface FnWindow {
  __fieldnotes_viewport: Viewport;
}

let applicationErrors: string[] = [];

test.beforeEach(async ({ canvasPage }) => {
  applicationErrors = [];
  canvasPage.page.on('pageerror', (error) => applicationErrors.push(error.message));
  canvasPage.page.on('console', (message) => {
    if (message.type() === 'error') applicationErrors.push(message.text());
  });
});

test.afterEach(() => {
  expect(applicationErrors).toEqual([]);
});

interface Flowchart {
  readonly roots: string[];
  readonly added: string[];
}

async function buildFlowchart(canvasPage: CanvasPage): Promise<Flowchart> {
  const box = await canvasPage.wrapper().boundingBox();
  if (!box) throw new Error('Wrapper not found');
  const centre = { x: box.width / 2, y: box.height / 2 };
  return canvasPage.page.evaluate(async (centre) => {
    const vp = (window as unknown as FnWindow).__fieldnotes_viewport;
    const before = new Set(vp.store.getAll().map((element) => element.id));
    const roots = await vp.createElements(
      [
        {
          type: 'shape',
          id: 'start',
          x: 0,
          y: 0,
          width: 140,
          height: 60,
          fillColor: '#e0f2fe',
          label: 'Start',
        },
        {
          type: 'shape',
          id: 'ok',
          shape: 'diamond',
          x: 240,
          y: 100,
          width: 140,
          height: 100,
          label: 'OK?',
        },
        {
          type: 'shape',
          id: 'done',
          shape: 'ellipse',
          x: 160,
          y: 320,
          width: 140,
          height: 60,
          label: 'Done',
        },
        { type: 'arrow', from: { id: 'start' }, to: { id: 'ok' }, bend: 40 },
        { type: 'arrow', from: { id: 'ok' }, to: { id: 'done' }, routing: 'elbow' },
      ],
      { at: vp.camera.screenToWorld(centre) },
    );
    const added = vp.store
      .getAll()
      .map((element) => element.id)
      .filter((id) => !before.has(id));
    return { roots, added };
  }, centre);
}

const typesOf = (page: Page, ids: readonly string[]): Promise<string[]> =>
  page.evaluate((ids) => {
    const { store } = (window as unknown as FnWindow).__fieldnotes_viewport;
    return ids.map((id) => store.getById(id)?.type ?? 'missing');
  }, ids);

test('builds the flowchart', async ({ canvasPage }) => {
  const { roots, added } = await buildFlowchart(canvasPage);

  expect(roots).toHaveLength(5);
  expect(added).toHaveLength(8);
  expect(added).toEqual(expect.arrayContaining(roots));
  expect(await typesOf(canvasPage.page, roots)).toEqual([
    'shape',
    'shape',
    'shape',
    'arrow',
    'arrow',
  ]);
  const boundTexts = added.filter((id) => !roots.includes(id));
  expect(await typesOf(canvasPage.page, boundTexts)).toEqual(['text', 'text', 'text']);
});

test('drag a node, arrows follow', async ({ canvasPage }) => {
  const { page } = canvasPage;
  const { roots } = await buildFlowchart(canvasPage);
  const [rectId, , , arrowId] = roots;
  if (!rectId || !arrowId) throw new Error('Flowchart not built');
  const box = await canvasPage.wrapper().boundingBox();
  if (!box) throw new Error('Wrapper not found');

  // Only the rectangle moves; a selected arrow would be dragged along with it.
  const grab = await page.evaluate((rectId) => {
    const vp = (window as unknown as FnWindow).__fieldnotes_viewport;
    vp.clearSelection();
    const rect = vp.store.getById(rectId);
    if (rect?.type !== 'shape') throw new Error('Rectangle missing');
    return {
      zoom: vp.camera.zoom,
      x: rect.position.x,
      y: rect.position.y,
      // Near the top-left corner, clear of the centred label.
      screen: vp.camera.worldToScreen({ x: rect.position.x + 12, y: rect.position.y + 10 }),
    };
  }, rectId);
  const { screen } = grab;

  await page.mouse.move(box.x + screen.x, box.y + screen.y);
  await page.mouse.down();
  await page.mouse.move(box.x + screen.x + 80, box.y + screen.y + 40, { steps: 8 });
  await page.mouse.up();

  const result = await page.evaluate(
    ({ rectId, arrowId }) => {
      const { store } = (window as unknown as FnWindow).__fieldnotes_viewport;
      const rect = store.getById(rectId);
      const arrow = store.getById(arrowId);
      if (rect?.type !== 'shape' || arrow?.type !== 'arrow') throw new Error('Elements missing');
      return {
        x: rect.position.x,
        y: rect.position.y,
        centre: { x: rect.position.x + rect.size.w / 2, y: rect.position.y + rect.size.h / 2 },
        from: arrow.from,
        binding: arrow.fromBinding?.elementId,
      };
    },
    { rectId, arrowId },
  );
  expect(result.x - grab.x).toBeCloseTo(80 / grab.zoom, 0);
  expect(result.y - grab.y).toBeCloseTo(40 / grab.zoom, 0);
  expect(result.from.x).toBeCloseTo(result.centre.x, 0);
  expect(result.from.y).toBeCloseTo(result.centre.y, 0);
  expect(result.binding).toBe(rectId);
});

test('undo removes it in one step', async ({ canvasPage }) => {
  const { page } = canvasPage;
  const { added } = await buildFlowchart(canvasPage);
  await page.evaluate(() => {
    const vp = (window as unknown as FnWindow).__fieldnotes_viewport;
    vp.domLayer.parentElement?.focus();
  });

  await page.keyboard.press('Control+z');

  await expect.poll(() => typesOf(page, added)).toEqual(Array.from(added, () => 'missing'));
});

test('diamond-flowchart baseline', async ({ canvasPage }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'one baseline, desktop only');
  const { page } = canvasPage;
  const { roots } = await buildFlowchart(canvasPage);
  const box = await canvasPage.wrapper().boundingBox();
  if (!box) throw new Error('Wrapper not found');
  const bounds = await page.evaluate((roots) => {
    const vp = (window as unknown as FnWindow).__fieldnotes_viewport;
    vp.clearSelection();
    const corners = roots.flatMap((id) => {
      const element = vp.store.getById(id);
      if (element?.type !== 'shape') return [];
      const { position, size } = element;
      return [position, { x: position.x + size.w, y: position.y + size.h }].map((point) =>
        vp.camera.worldToScreen(point),
      );
    });
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    return {
      left: Math.min(...xs),
      top: Math.min(...ys),
      right: Math.max(...xs),
      bottom: Math.max(...ys),
    };
  }, roots);
  await page.waitForFunction(
    () => (window as unknown as FnWindow).__fieldnotes_viewport.getTheme().base === 'light',
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page.addStyleTag({
    content:
      '#toolbar, #info, #layers-panel, #empty-hint, #toast-container, #shape-panel, #text-panel, #note-panel, #grid-panel, #template-panel, #measure-panel, #zorder-panel, [data-fieldnotes-minimap] { visibility: hidden !important; }',
  });

  // A clip around the diagram keeps a moved node or arrow above the 1% diff budget.
  const pad = 24;
  const left = Math.round(box.x + bounds.left - pad);
  const top = Math.round(box.y + bounds.top - pad);
  await expect(page).toHaveScreenshot('diamond-flowchart.png', {
    clip: {
      x: left,
      y: top,
      width: Math.round(box.x + bounds.right + pad) - left,
      height: Math.round(box.y + bounds.bottom + pad) - top,
    },
    maxDiffPixelRatio: 0.01,
  });
});
