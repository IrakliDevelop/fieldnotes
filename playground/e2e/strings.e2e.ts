import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { unbracketed } from './helpers/pseudo';

// The header, menu and scene switcher are host chrome, so they stay outside these scopes.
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

const expectNone = async (page: Page, step: string): Promise<void> =>
  expect(await unbracketed(page, SCOPES), step).toEqual([]);

const focusBoard = (page: Page): Promise<void> =>
  page.evaluate(() => window.__playground.viewport.domLayer.parentElement?.focus());

const select = (page: Page, ids: string[]): Promise<void> =>
  page.evaluate((selected) => window.__playground.viewport.setSelection(selected), ids);

async function screenPoint(page: Page, id: string): Promise<{ x: number; y: number }> {
  const point = await page.evaluate((elementId) => {
    const { viewport } = window.__playground;
    const element = viewport.store.getById(elementId);
    const size = element && 'size' in element ? element.size : undefined;
    if (!element || !size) throw new Error(`Missing ${elementId}`);
    const screen = viewport.camera.worldToScreen({
      x: element.position.x + size.w / 2,
      y: element.position.y + size.h / 2,
    });
    const box = viewport.domLayer.parentElement?.getBoundingClientRect();
    if (!box) throw new Error('Missing board wrapper');
    return { x: box.x + screen.x, y: box.y + screen.y };
  }, id);
  return point;
}

const closeAll = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const { viewport } = window.__playground;
    viewport.palette.close();
    viewport.shortcutsHelp.close();
    viewport.setSelection([]);
  });
  await focusBoard(page);
};

test('with the pseudo table every core and ui string in the playground is bracketed', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'mouse and keyboard walk');
  await page.goto('/?scene=whiteboard&blank&strings=pseudo');
  await page.waitForFunction(() => window.__playground !== undefined);
  await page.waitForSelector('.fieldnotes-ui-toolbar');
  const shapeId = await page.evaluate(() => window.__playground.viewport.addShape());
  await focusBoard(page);

  await expectNone(page, 'toolbar at rest');

  await page.locator('.fieldnotes-ui-toolbar [aria-haspopup="menu"]').first().click();
  await expect(page.locator('.fieldnotes-ui-flyout')).toBeVisible();
  await expectNone(page, 'select flyout');
  await page.keyboard.press('Escape');

  await select(page, [shapeId]);
  const styleToggle = page.locator('[data-style-toggle]');
  if (!(await page.locator('.fieldnotes-ui-format-panel').isVisible())) await styleToggle.click();
  await expect(page.locator('.fieldnotes-ui-format-panel')).toBeVisible();
  await expectNone(page, 'format panel');
  const layersToggle = page.getByRole('button', { name: 'Layers', exact: true });
  await layersToggle.click();
  await expect(page.locator('.fieldnotes-ui-layers-panel')).toBeVisible();
  await expectNone(page, 'layers panel');
  await layersToggle.click();
  await closeAll(page);

  await page.keyboard.press('Control+k');
  await page.keyboard.type('r');
  await expect(
    page.locator('.fieldnotes-palette-option:not(:has(.fieldnotes-palette-badge))').first(),
  ).toBeVisible();
  await expectNone(page, 'palette');
  await closeAll(page);

  await page.keyboard.press('?');
  await expect(page.locator('.fieldnotes-key').first()).toBeVisible();
  await expectNone(page, 'help');
  await closeAll(page);

  const shape = await screenPoint(page, shapeId);
  await page.mouse.click(shape.x, shape.y, { button: 'right' });
  await expect(page.locator('.fieldnotes-context-menu-item').first()).toBeVisible();
  await expectNone(page, 'context menu');
  await closeAll(page);

  await select(page, [shapeId]);
  await page.evaluate(() => window.__playground.viewport.runAction('link.set'));
  await expect(page.locator('.fieldnotes-dialog input')).toBeVisible();
  await expectNone(page, 'link prompt');
  await closeAll(page);

  const noteId = await page.evaluate(() => {
    const { viewport } = window.__playground;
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
  const note = await screenPoint(page, noteId);
  // The double click lands on the note's DOM node, which mounts on the next frame.
  await expect(page.locator('[data-element-id="pseudo-note"][data-initialized]')).toBeVisible();
  await page.mouse.dblclick(note.x, note.y);
  await expect(page.locator('[data-note-toolbar]')).toBeVisible();
  await expect(page.locator('[data-fn-placeholder]')).toHaveCount(1);
  await expectNone(page, 'note editing');

  await page.keyboard.press('Escape');
  await select(page, [shapeId]);
  const status = page.locator('.fieldnotes-board-status');
  await focusBoard(page);
  await page.keyboard.press('Delete');
  await expect(status).toHaveText(/\[Deleted /);
  expect(await unbracketed(page, ['.fieldnotes-board-status'])).toEqual([]);

  // The checker itself: English library text must be flagged.
  await page.evaluate(() => window.__playground.viewport.setStrings(undefined));
  const english = await unbracketed(page, SCOPES);
  expect(english).toContain('div.fieldnotes-board[aria-label]: Board');
  expect(english).toContainEqual(expect.stringMatching(/^button\.[^[]*\[aria-label\]: Hand tool$/));
});
