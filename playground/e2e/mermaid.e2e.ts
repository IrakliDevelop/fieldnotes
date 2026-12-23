import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectNoAxeViolations } from './helpers/axe';
import { gotoBlank } from './helpers/board';

const elementCount = (page: Page): Promise<number> =>
  page.evaluate(() => window.__playground.viewport.store.count);

async function openDialog(page: Page) {
  await page.locator('[data-chrome="menu"]').getByRole('button', { name: 'Menu' }).click();
  await page.locator('[data-menu-item="import-mermaid"]').click();
  const dialog = page.getByRole('dialog', { name: 'Import Mermaid' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('imports a flowchart, shows an error until it is fixed, and undoes in one step', async ({
  page,
}) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  const text = dialog.getByLabel('Flowchart text');

  await text.fill('flowchart TD\nA[Start] --> B{Ready?}\nB -->|yes| C([Done])\nB -> A');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Line 4, column 3');
  await expect(dialog).toBeVisible();
  await expect(text).toHaveValue(/B -> A$/);
  expect(await elementCount(page)).toBe(0);

  await text.fill('flowchart TD\nA[Start] --> B{Ready?}\nB -->|yes| C([Done])\nB -.-> A');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-chrome="toast"]')).toHaveText(
    'Diagram imported. 2 parts drawn differently.',
  );
  // The stadium and the link back to A are drawn differently. 3 shapes and their labels, 3 arrows and one arrow label.
  await expect.poll(() => elementCount(page)).toBe(10);

  await page.locator('[data-chrome="zoom"]').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => elementCount(page)).toBe(0);
});

test('Escape closes the dialog and returns focus to the menu button', async ({ page }) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Menu' })).toBeFocused();
});

test('the open dialog has no axe violations', async ({ page }) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  await dialog.getByLabel('Flowchart text').fill('flowchart TD\nA -> B');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByRole('alert')).not.toBeEmpty();
  await expectNoAxeViolations(page, { include: ['.mermaid-dialog'] });
});
