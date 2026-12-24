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
  const text = dialog.getByLabel('Mermaid text');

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

test('imports a sequence diagram as one group and undoes it in one step', async ({ page }) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  await dialog
    .getByLabel('Mermaid text')
    .fill(
      'sequenceDiagram\nautonumber\nparticipant A as Alice\nA->>B: Hello\nB-->>A: Hi\nNote over A,B: done',
    );
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-chrome="toast"]')).toHaveText(
    'Diagram imported. 1 line ignored.',
  );
  // 2 boxes and their labels, 2 lifelines, 2 arrows and their labels, and a note.
  await expect.poll(() => elementCount(page)).toBe(11);
  const groups = await page.evaluate(() => {
    const all = window.__playground.viewport.store.getAll();
    return [
      ...new Set(
        all.filter((el) => !('containerId' in el && el.containerId)).map((el) => el.groupId),
      ),
    ];
  });
  expect(groups).toHaveLength(1);
  expect(groups[0]).toBeTruthy();

  await page.locator('[data-chrome="zoom"]').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => elementCount(page)).toBe(0);
});

test('counts ignored lines, not the notices on them', async ({ page }) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  await dialog.getByLabel('Mermaid text').fill('flowchart TD\nA:::c --> B:::c');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(page.locator('[data-chrome="toast"]')).toHaveText(
    'Diagram imported. 1 line ignored.',
  );
});

test('shows a failure that is not in the text by its message alone', async ({ page }) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  await page.evaluate(() => {
    window.__playground.viewport.createElements = () => Promise.reject(new Error('boom'));
  });
  await dialog.getByLabel('Mermaid text').fill('flowchart TD\nA --> B');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The diagram could not be drawn: boom');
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
  await dialog.getByLabel('Mermaid text').fill('flowchart TD\nA -> B');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByRole('alert')).not.toBeEmpty();
  await expectNoAxeViolations(page, { include: ['.mermaid-dialog'] });
});

test('announces the same error again and marks the text invalid while it shows', async ({
  page,
}) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  const text = dialog.getByLabel('Mermaid text');
  const alert = dialog.getByRole('alert');
  await expect(text).not.toHaveAttribute('aria-invalid');
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { alertTexts: seen });
    const target = document.querySelector('.mermaid-dialog [role="alert"]');
    if (!target) throw new Error('no alert');
    new MutationObserver(() => seen.push(target.textContent ?? '')).observe(target, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  const message = 'Line 2, column 3: Unknown link "->"; use -->, ---, -.->, ==> or ~~~.';

  await text.fill('flowchart TD\nA -> B');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(alert).toHaveText(message);
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { alertTexts: string[] }).alertTexts))
    .toEqual([message, '', message]);
  await expect(text).toHaveAttribute('aria-invalid', 'true');
  const id = await alert.getAttribute('id');
  expect(id).toBeTruthy();
  await expect(text).toHaveAttribute('aria-describedby', id ?? '');
});

test('a busy board shows its message without marking the text invalid', async ({ page }) => {
  await gotoBlank(page);
  const dialog = await openDialog(page);
  await dialog.getByLabel('Mermaid text').fill('flowchart TD\nA --> B');
  // An open transaction makes the board busy while the import runs.
  await page.evaluate(() =>
    window.__playground.viewport.transaction(() =>
      document.querySelector<HTMLButtonElement>('.mermaid-dialog button[type="submit"]')?.click(),
    ),
  );
  await expect(dialog.getByRole('alert')).toHaveText(
    'Nothing was imported. Finish what you are doing on the board and try again.',
  );
  await expect(dialog.getByLabel('Mermaid text')).not.toHaveAttribute('aria-invalid');
});
