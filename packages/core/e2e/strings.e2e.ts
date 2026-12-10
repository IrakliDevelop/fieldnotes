import type { Page } from '@playwright/test';
import type { Viewport } from '../src';
import { test, expect } from './fixtures/canvas-page';
import { bracketed, unbracketed } from './helpers/pseudo';

interface Globals {
  __fieldnotes_viewport: Viewport;
  __fieldnotes_editor: { update(options: object): void };
}

const SCOPES = [
  '.fieldnotes-ui',
  '.fieldnotes-dialog',
  '.fieldnotes-context-menu',
  '[data-note-toolbar]',
  '.fieldnotes-board-hint',
  '.fieldnotes-board-status',
  '.fieldnotes-board',
  '[data-fn-placeholder]',
] as const;

type Check = (page: Page, scopes: readonly string[]) => Promise<string[]>;

/** An empty note below the centre, clear of the side panels; editing ends by deleting it. */
const addNote = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const viewport = (window as unknown as Globals).__fieldnotes_viewport;
    const rect = viewport.getVisibleRect();
    viewport.store.add({
      id: 'pseudo-note',
      type: 'note',
      position: { x: rect.x + rect.w / 2 - 100, y: rect.y + rect.h / 2 + 120 },
      size: { w: 200, h: 100 },
      text: '',
      backgroundColor: '#ffeb3b',
      textColor: '#000000',
      fontSize: 18,
      index: '',
      version: 1,
      locked: false,
      layerId: viewport.layerManager.activeLayerId,
    });
    return 'pseudo-note';
  });

const addShape = (page: Page): Promise<string> =>
  page.evaluate(() => (window as unknown as Globals).__fieldnotes_viewport.addShape());

async function screenPoint(page: Page, id: string): Promise<{ x: number; y: number }> {
  const point = await page.evaluate((elementId) => {
    const viewport = (window as unknown as Globals).__fieldnotes_viewport;
    const element = viewport.store.getById(elementId);
    const size = element && 'size' in element ? element.size : undefined;
    if (!element || !size) throw new Error(`Missing ${elementId}`);
    return viewport.camera.worldToScreen({
      x: element.position.x + size.w / 2,
      y: element.position.y + size.h / 2,
    });
  }, id);
  const box = await page.locator('#board').boundingBox();
  if (!box) throw new Error('Missing board box');
  return { x: box.x + point.x, y: box.y + point.y };
}

const focusBoard = (page: Page): Promise<void> =>
  page.evaluate(() =>
    (window as unknown as Globals).__fieldnotes_viewport.domLayer.parentElement?.focus(),
  );

const select = (page: Page, ids: string[]): Promise<void> =>
  page.evaluate(
    (selected) => (window as unknown as Globals).__fieldnotes_viewport.setSelection(selected),
    ids,
  );

const closeAll = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const viewport = (window as unknown as Globals).__fieldnotes_viewport;
    viewport.palette.close();
    viewport.shortcutsHelp.close();
    viewport.setSelection([]);
  });
  await focusBoard(page);
};

/** Opens every piece of chrome in turn; `check` must find nothing at each step. */
async function walk(page: Page, check: Check, shapeId: string) {
  const expectNone = async (step: string) => expect(await check(page, SCOPES), step).toEqual([]);

  await expectNone('toolbar at rest');

  await page.locator('.fieldnotes-ui-toolbar [aria-haspopup="menu"]').first().click();
  await expect(page.locator('.fieldnotes-ui-flyout')).toBeVisible();
  await expectNone('select flyout');
  await page.keyboard.press('Escape');

  await select(page, [shapeId]);
  const formatToggle = page.locator('.fieldnotes-ui-toggle-format');
  if (await formatToggle.isVisible()) await formatToggle.click();
  await expect(page.locator('.fieldnotes-ui-format-panel')).toBeVisible();
  await page.locator('.fieldnotes-ui-toggle-layers').click();
  await expect(page.locator('.fieldnotes-ui-layers-panel')).toBeVisible();
  await expectNone('format and layers panels');
  await page.locator('.fieldnotes-ui-toggle-layers').click();
  await closeAll(page);

  await page.keyboard.press('Control+k');
  await page.keyboard.type('r');
  await expect(
    page.locator('.fieldnotes-palette-option:not(:has(.fieldnotes-palette-badge))').first(),
  ).toBeVisible();
  await expectNone('palette');
  await closeAll(page);

  await page.keyboard.press('?');
  await expect(page.locator('.fieldnotes-key').first()).toBeVisible();
  await expectNone('help');
  await closeAll(page);

  const shape = await screenPoint(page, shapeId);
  await page.mouse.click(shape.x, shape.y, { button: 'right' });
  await expect(page.locator('.fieldnotes-context-menu-item').first()).toBeVisible();
  await expectNone('context menu');
  await closeAll(page);

  await select(page, [shapeId]);
  await page.evaluate(() =>
    (window as unknown as Globals).__fieldnotes_viewport.runAction('link.set'),
  );
  await expect(page.locator('.fieldnotes-dialog input')).toBeVisible();
  await expectNone('link prompt');
  await closeAll(page);

  const note = await screenPoint(page, await addNote(page));
  // The double click lands on the note's DOM node, which mounts on the next frame.
  await expect(page.locator('[data-element-id="pseudo-note"][data-initialized]')).toBeVisible();
  await page.mouse.dblclick(note.x, note.y);
  await expect(page.locator('[data-note-toolbar]')).toBeVisible();
  await expect(page.locator('[data-fn-placeholder]')).toHaveCount(1);
  await expectNone('note editing');
  await closeAll(page);
}

test.describe('board strings', () => {
  test('with the pseudo table every core and ui string is bracketed, and none after switching back', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'mouse and keyboard walk');
    await page.goto('/ui.html?strings=pseudo&width=1000');
    await page.waitForSelector('.fieldnotes-ui-toolbar');
    const shapeId = await addShape(page);
    await focusBoard(page);

    await walk(page, unbracketed, shapeId);

    const status = page.locator('.fieldnotes-board-status');
    await select(page, [shapeId]);
    await focusBoard(page);
    await page.keyboard.press('Delete');
    await expect(status).toHaveText(/\[Deleted /);
    expect(await unbracketed(page, ['.fieldnotes-board-status'])).toEqual([]);

    await page.evaluate(() => {
      const { __fieldnotes_viewport: viewport, __fieldnotes_editor: editor } =
        window as unknown as Globals;
      viewport.setStrings(undefined);
      editor.update({});
      // The first layer was named from the pseudo table; a switch never renames, so name it as a user would.
      for (const layer of viewport.layerManager.getLayers())
        viewport.layerManager.renameLayer(layer.id, 'Ink');
    });
    const shape = await addShape(page);
    await select(page, [shape]);
    await expect(status).not.toHaveText(/\[/);
    await focusBoard(page);
    // The checker itself: English library text must be flagged.
    const english = await unbracketed(page, SCOPES);
    expect(english).toContain('div.fieldnotes-board[aria-label]: Board');
    expect(english).toContainEqual(
      expect.stringMatching(/^button\.[^[]*\[aria-label\]: Hand tool$/),
    );
    await walk(page, bracketed, shape);
  });
});
