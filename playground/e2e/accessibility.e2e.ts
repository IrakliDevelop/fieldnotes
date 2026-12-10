import { test, expect } from '@playwright/test';
import { gotoBlank } from './helpers/board';
import { expectNoAxeViolations } from './helpers/axe';

// The playground page leaves landmarks to the host page; the toolbar and zoom zones are editor chrome placed by the host.
const disableRules = ['region'];

test('axe finds no violations with the format and layers panels open, light and dark', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'wide layout shows both panels at once');
  await gotoBlank(page);
  await page.evaluate(() => {
    const { viewport } = window.__playground;
    viewport.setSelection([viewport.addShape()]);
  });
  await expect(page.locator('[data-chrome="style"]')).toBeVisible();
  await page.locator('[data-chrome="top-right"]').getByRole('button', { name: 'Layers' }).click();
  await expect(page.locator('[data-chrome="layers"]')).toBeVisible();
  await expectNoAxeViolations(page, { disableRules });

  const menu = page.locator('[data-chrome="menu"]');
  await menu.getByRole('button', { name: 'Menu' }).click();
  await menu.getByRole('button', { name: 'Dark board' }).click();
  await expect(page.locator('#stage [data-fieldnotes-theme="dark"]')).toHaveCount(1);
  await expect(page.locator('[data-chrome="style"]')).toBeVisible();
  await expect(page.locator('[data-chrome="layers"]')).toBeVisible();
  await expectNoAxeViolations(page, { disableRules });
});
