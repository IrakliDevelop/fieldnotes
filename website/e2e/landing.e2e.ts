import { expect, test } from '@playwright/test';
import { expectNoAxeViolations } from './helpers';

test.describe('landing without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('landing renders without JavaScript', async ({ page }) => {
    await page.goto('/');
    const main = page.getByRole('main');

    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'A shared canvas that sends each person only what they may see.',
    );
    await expect(
      main.getByText(
        'Rules on the server decide which elements, layers and cursors each person receives',
        { exact: false },
      ),
    ).toBeVisible();
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      'An infinite canvas for the browser with a sync server you host. The server sends each person only the elements, layers and cursors they may see.',
    );
    await expect(main.getByRole('button', { name: /npm install @fieldnotes\/core/ })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Try it in the playground' })).toHaveAttribute(
      'href',
      /\/playground\/$/,
    );

    const facts = main.locator('dl');
    await expect(facts.locator('dt')).toHaveText(['Licence', 'Framework', 'Multiplayer', 'Input']);
    await expect(facts.locator('dd')).toHaveText([
      'MIT. No licence key, no watermark.',
      'None needed. React, Vue, Svelte and Angular bindings if you want them.',
      'Your own WebSocket relay. Read rules you give it decide what each person receives.',
      'Mouse, touch and pen with pressure.',
    ]);
    await expect(facts.locator('dd a')).toHaveText([
      'None needed. React, Vue, Svelte and Angular bindings if you want them.',
      'Your own WebSocket relay. Read rules you give it decide what each person receives.',
      'Mouse, touch and pen with pressure.',
    ]);
    expect(
      await facts.locator('dd a').evaluateAll((all) => all.map((a) => a.getAttribute('href'))),
    ).toEqual([
      '/docs/using-react/',
      '/docs/multiplayer/',
      '/docs/tools-and-input/#mouse-touch-and-pen',
    ]);
    await expect(main.getByRole('link', { name: 'canRead', exact: true })).toHaveAttribute(
      'href',
      '/docs/multiplayer/#send-each-person-only-what-they-may-see',
    );
    await expect(main.getByRole('link', { name: 'seesUnderFog', exact: true })).toHaveAttribute(
      'href',
      '/docs/tabletop-maps/#share-the-fog',
    );
    await expect(main.getByRole('link', { name: 'Open the tabletop scene' })).toHaveCount(1);

    await expect(page.getByRole('heading', { level: 2 })).toHaveText([
      'The sync server checks who may read each element',
      'It already runs a D&D table',
      'Ten lines to a board that saves',
      'Live HTML on the board',
      'How it compares',
      'Not built yet',
      'Why this exists',
    ]);

    const compares = page.getByRole('region', { name: 'How it compares' });
    await expect(
      compares.getByRole('link', { name: 'MIT. No licence key, no watermark.' }),
    ).toHaveAttribute('href', 'https://github.com/IrakliDevelop/fieldnotes/blob/master/LICENSE');
    await expect(compares.getByRole('columnheader')).toHaveText([
      'Field Notes',
      'tldraw',
      'Excalidraw',
    ]);
    await expect(compares.getByRole('rowheader')).toHaveCount(6);
    await expect(compares.getByText('Quickdraw')).toHaveCount(0);
    await expect(compares.getByRole('link', { name: 'Read the full comparison' })).toHaveAttribute(
      'href',
      '/compare/',
    );

    const notBuilt = page.getByRole('region', { name: 'Not built yet' }).getByRole('listitem');
    await expect(notBuilt).toHaveText([
      'Vector PDF with selectable text',
      'Animated effects for tabletop tokens, starting with a teleport effect',
    ]);

    const packages = page.getByRole('contentinfo').getByRole('row');
    await expect(packages.getByRole('link')).toHaveText([
      '@fieldnotes/core',
      '@fieldnotes/ui',
      '@fieldnotes/react',
      '@fieldnotes/vue',
      '@fieldnotes/svelte',
      '@fieldnotes/angular',
      '@fieldnotes/sync',
      '@fieldnotes/sync-server',
      '@fieldnotes/sync-redis',
      '@fieldnotes/vtt',
    ]);
    await expect(packages.locator('td:last-child')).toHaveText(Array(10).fill(/^\d+\.\d+\.\d+/));

    // Below 820px the headline is not on the board, so nothing claims it can be dragged.
    const frame = page.locator('[data-hero-frame]');
    const annotation = page.getByText('This headline is on the canvas too. Drag it.');
    if (test.info().project.name === 'phone') {
      await expect(frame).toBeHidden();
      await expect(annotation).toBeHidden();
    } else {
      await expect(frame).toBeVisible();
      await expect(annotation).toBeVisible();
    }
  });
});

test('the ten lines sample is reader code, not the board harness', async ({ page }) => {
  await page.goto('/');
  const code = page.getByRole('region', { name: 'Ten lines to a board that saves' }).locator('pre');
  await expect(code).toContainText("new Viewport(document.getElementById('board')!");
  await expect(code).not.toContainText('createBoard');
  await expect(code).not.toContainText('extra');
});

test('forwards old playground links', async ({ page, baseURL }) => {
  for (const query of ['?scene=tabletop&room=r1&guest#x', '?room=r1&guest', '?blank']) {
    await page.goto(`/${query}`);
    await page.waitForURL('**/playground/**');
    expect(page.url()).toBe(`${baseURL}/playground/${query}`);
  }

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(page.url()).toBe(`${baseURL}/`);
});

test('copy button writes the install command to the clipboard', async ({ page, context }) => {
  test.skip(
    test.info().project.name !== 'desktop-chrome',
    'clipboard permissions are Chromium desktop only',
  );
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  const button = page
    .getByRole('main')
    .getByRole('button', { name: /npm install @fieldnotes\/core/ });
  await button.click();
  await expect(button).toContainText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'npm install @fieldnotes/core',
  );
});

test('copy button selects the command when the clipboard refuses', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop-chrome', 'one desktop run covers the fallback');
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied'));
  });
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.goto('/');
  const button = page
    .getByRole('main')
    .getByRole('button', { name: /npm install @fieldnotes\/core/ });
  await button.click();
  await expect
    .poll(() => page.evaluate(() => getSelection()?.toString()))
    .toBe('npm install @fieldnotes/core');
  await expect(button).toContainText('Copy');
  await expect(button).not.toContainText('Copied');
  expect(errors).toEqual([]);
});

test('landing has no axe violations', async ({ page }) => {
  await page.goto('/');
  await expectNoAxeViolations(page);
});

test('landing has no horizontal scroll on a phone', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'phone width only');
  await page.goto('/');
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  // `isMobile` widens `innerWidth` to fit overflowing content, so compare with the device width.
  expect(scrollWidth).toBeLessThanOrEqual(360);
});
