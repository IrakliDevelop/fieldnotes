import { test, expect, CanvasPage } from './fixtures/canvas-page';
import type { BrowserContext, Page } from '@playwright/test';
import { singleFingerDraw } from './helpers/touch';

// BroadcastChannel does not cross browser contexts, so each test's own context is its sync room.

interface FogCells {
  bounds: unknown;
  cellSize: number;
  base: string;
  tiles: { x: number; y: number; data: string }[];
}

interface FogStateLike {
  definition: { bounds: unknown; cellSize: number; base: string };
  tiles: { x: number; y: number; data: string }[];
}

function cells(state: FogStateLike | null | undefined): FogCells | null {
  if (!state) return null;
  const { bounds, cellSize, base } = state.definition;
  const tiles = [...state.tiles].sort((a, b) => a.y - b.y || a.x - b.x);
  return { bounds, cellSize, base, tiles };
}

async function fogCells(page: Page): Promise<FogCells | null> {
  const state = await page.evaluate(() => {
    const fog = (window as unknown as Record<string, unknown>).__fieldnotes_fog_manager as {
      getState(): FogStateLike | null;
    };
    return fog.getState();
  });
  return cells(state);
}

async function fogView(page: Page): Promise<string> {
  return page.evaluate(() => {
    const fog = (window as unknown as Record<string, unknown>).__fieldnotes_fog_manager as {
      getViewMode(): string;
    };
    return fog.getViewMode();
  });
}

async function savedFogCells(page: Page): Promise<FogCells | null> {
  const saved = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open('fieldnotes', 1);
        open.onsuccess = () => {
          const get = open.result
            .transaction('state', 'readonly')
            .objectStore('state')
            .get('fieldnotes-autosave');
          get.onsuccess = () => {
            const value: unknown = get.result;
            open.result.close();
            resolve(typeof value === 'string' ? value : '{}');
          };
        };
      }),
  );
  const parsed = JSON.parse(saved) as { extensions?: { fog?: { data?: FogStateLike | null } } };
  return cells(parsed.extensions?.fog?.data);
}

async function openTab(context: BrowserContext): Promise<Page> {
  const tab = new CanvasPage(await context.newPage());
  await tab.goto();
  return tab.page;
}

async function toggleSync(page: Page, on: boolean): Promise<void> {
  await page.click('#sync-toggle');
  await expect(page.locator('#sync-toggle')).toHaveAttribute('aria-pressed', String(on));
}

async function openFogControls(page: Page, view: 'editor' | 'player'): Promise<void> {
  await page.click('#fog-controls summary');
  await page.selectOption('#fog-view', view);
}

async function brush(page: Page, button: '#fog-reveal' | '#fog-hide', from: number, to: number) {
  await page.click(button);
  const box = await page.locator('#canvas > div').boundingBox();
  if (!box) throw new Error('Wrapper not found');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2 + from, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + to, y, { steps: 8 });
  await page.mouse.up();
}

async function addNote(page: Page, id: string): Promise<void> {
  await page.evaluate((noteId) => {
    const viewport = (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
      store: { add(element: unknown): void };
    };
    viewport.store.add({
      id: noteId,
      type: 'note',
      position: { x: 0, y: 0 },
      size: { w: 100, h: 60 },
      index: 'a0',
      version: 1,
      locked: false,
      layerId: 'default-layer',
      text: noteId,
      backgroundColor: '#ffeb3b',
      textColor: '#000000',
    });
  }, id);
}

async function hasElement(page: Page, id: string): Promise<boolean> {
  return page.evaluate(
    (elementId) =>
      (
        (window as unknown as Record<string, unknown>).__fieldnotes_viewport as {
          store: { getById(id: string): unknown };
        }
      ).store.getById(elementId) !== undefined,
    id,
  );
}

// Messages from one sender arrive in order, so an element round trip drains fog ops sent before it.
async function roundTrip(a: Page, b: Page, tag: string): Promise<void> {
  await addNote(a, `${tag}-a`);
  await expect.poll(() => hasElement(b, `${tag}-a`)).toBe(true);
  await addNote(b, `${tag}-b`);
  await expect.poll(() => hasElement(a, `${tag}-b`)).toBe(true);
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

async function syncedTabs(gm: Page, context: BrowserContext): Promise<Page> {
  const player = await openTab(context);
  await toggleSync(gm, true);
  await toggleSync(player, true);
  await openFogControls(player, 'player');
  await openFogControls(gm, 'editor');
  await gm.click('#fog-toggle');
  await brush(gm, '#fog-reveal', -100, 100);
  return player;
}

test.describe('fog sync between demo tabs', () => {
  test('the player tab ends with the revealed and hidden cells of the game master tab', async ({
    canvasPage,
    context,
  }) => {
    const gm = canvasPage.page;
    const player = await syncedTabs(gm, context);
    const revealed = await fogCells(gm);
    await brush(gm, '#fog-hide', 0, 100);

    const final = await fogCells(gm);
    expect(final?.tiles.length).toBeGreaterThan(0);
    expect(final).not.toEqual(revealed);
    await expect.poll(() => fogCells(player)).toEqual(final);
  });

  test('fog hidden while Sync is off stays hidden in both tabs after Sync is back on', async ({
    canvasPage,
    context,
  }) => {
    const gm = canvasPage.page;
    const gmErrors = collectErrors(gm);
    const player = await syncedTabs(gm, context);
    const playerErrors = collectErrors(player);
    const revealed = await fogCells(gm);
    await expect.poll(() => fogCells(player)).toEqual(revealed);

    await toggleSync(gm, false);
    await brush(gm, '#fog-hide', 0, 100);
    const hidden = await fogCells(gm);
    expect(hidden).not.toEqual(revealed);
    await toggleSync(gm, true);

    await expect.poll(() => fogCells(player)).toEqual(hidden);
    await roundTrip(gm, player, 'settled');
    expect(await fogCells(gm)).toEqual(hidden);
    expect(await fogCells(player)).toEqual(hidden);
    expect([...gmErrors, ...playerErrors]).toEqual([]);
  });

  test('Load with Sync on keeps the autosaved fog in both tabs', async ({
    canvasPage,
    context,
  }) => {
    const gm = canvasPage.page;
    const player = await syncedTabs(gm, context);
    const revealed = await fogCells(gm);
    expect(revealed?.tiles.length).toBeGreaterThan(0);
    await expect.poll(() => fogCells(player)).toEqual(revealed);
    await expect.poll(() => savedFogCells(gm), { timeout: 10_000 }).toEqual(revealed);

    const restored = gm.waitForEvent(
      'console',
      (m) => m.text() === 'State restored from auto-save',
    );
    await gm.click('#load');
    await restored;

    await roundTrip(gm, player, 'loaded');
    expect(await fogCells(gm)).toEqual(revealed);
    expect(await fogCells(player)).toEqual(revealed);
  });

  test('a reloaded player tab that turns Sync on again gets the current fog', async ({
    canvasPage,
    context,
  }) => {
    const gm = canvasPage.page;
    const player = await syncedTabs(gm, context);
    const revealed = await fogCells(gm);
    await expect.poll(() => fogCells(player)).toEqual(revealed);
    await expect.poll(() => savedFogCells(gm), { timeout: 10_000 }).toEqual(revealed);

    await player.reload();
    await expect.poll(() => fogCells(player)).toEqual(revealed);
    await openFogControls(player, 'player');
    expect(await fogView(player)).toBe('player');
    await brush(gm, '#fog-hide', 0, 100);
    const hidden = await fogCells(gm);
    expect(hidden).not.toEqual(revealed);
    await toggleSync(player, true);

    await expect.poll(() => fogCells(player)).toEqual(hidden);
    await roundTrip(gm, player, 'rejoined');
    expect(await fogCells(gm)).toEqual(hidden);
    expect(await fogCells(player)).toEqual(hidden);
  });

  test('a reloaded game master tab keeps the autosaved fog and syncs it again', async ({
    canvasPage,
    context,
  }) => {
    const gm = canvasPage.page;
    const player = await syncedTabs(gm, context);
    const revealed = await fogCells(gm);
    await expect.poll(() => fogCells(player)).toEqual(revealed);
    await expect.poll(() => savedFogCells(gm), { timeout: 10_000 }).toEqual(revealed);

    await gm.reload();
    await expect.poll(() => fogCells(gm)).toEqual(revealed);
    expect(await fogView(gm)).toBe('editor');
    await toggleSync(gm, true);
    await roundTrip(gm, player, 'rejoined');
    expect(await fogCells(gm)).toEqual(revealed);
    expect(await fogCells(player)).toEqual(revealed);

    await openFogControls(gm, 'editor');
    await brush(gm, '#fog-hide', 0, 100);
    const hidden = await fogCells(gm);
    expect(hidden).not.toEqual(revealed);
    await expect.poll(() => fogCells(player)).toEqual(hidden);
  });

  test('a tab that gets fog only through Sync draws it in the game master view', async ({
    canvasPage,
    context,
  }) => {
    const gm = canvasPage.page;
    const other = await openTab(context);
    await toggleSync(gm, true);
    await toggleSync(other, true);
    await openFogControls(gm, 'editor');
    await gm.click('#fog-toggle');
    await brush(gm, '#fog-reveal', -100, 100);

    await expect.poll(() => fogCells(other)).toEqual(await fogCells(gm));
    expect(await fogView(other)).toBe('editor');
  });

  test('a touch stroke reveals fog in both tabs', async ({ canvasPage, context }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad', 'touch stroke');
    const gm = canvasPage.page;
    const player = await openTab(context);
    await toggleSync(gm, true);
    await toggleSync(player, true);
    await openFogControls(gm, 'editor');
    await gm.click('#fog-toggle');
    const covered = await fogCells(gm);
    await gm.click('#fog-reveal');
    const box = await gm.locator('#canvas > div').boundingBox();
    if (!box) throw new Error('Wrapper not found');
    const y = box.y + box.height / 2;
    const x = box.x + box.width / 2;
    await singleFingerDraw(
      gm,
      [-100, -50, 0, 50, 100].map((dx) => ({ x: x + dx, y })),
    );

    const revealed = await fogCells(gm);
    expect(revealed?.tiles.length).toBeGreaterThan(0);
    expect(revealed).not.toEqual(covered);
    await expect.poll(() => fogCells(player)).toEqual(revealed);
  });

  test('redo keeps cells hidden that another game master hid after the undo', async ({
    canvasPage,
    context,
  }) => {
    const gm = canvasPage.page;
    const gm2 = await openTab(context);
    await toggleSync(gm, true);
    await toggleSync(gm2, true);
    await openFogControls(gm, 'editor');
    await openFogControls(gm2, 'editor');
    await gm.click('#fog-toggle');
    await brush(gm, '#fog-reveal', -100, 100);
    const revealed = await fogCells(gm);
    await expect.poll(() => fogCells(gm2)).toEqual(revealed);
    await gm.click('#undo');
    const undone = await fogCells(gm);
    expect(undone).not.toEqual(revealed);
    await expect.poll(() => fogCells(gm2)).toEqual(undone);

    await brush(gm2, '#fog-hide', -100, 100);
    // One way only: a note added in gm would clear its redo stack.
    await addNote(gm2, 'hidden');
    await expect.poll(() => hasElement(gm, 'hidden')).toBe(true);
    await gm.click('#redo');
    await expect(gm.locator('#redo')).toBeDisabled();

    await roundTrip(gm, gm2, 'redone');
    expect(await fogCells(gm)).toEqual(undone);
    expect(await fogCells(gm2)).toEqual(undone);
  });
});
