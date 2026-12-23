import { test, expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { gotoBlank } from './helpers/board';
import { singleFingerDraw } from './helpers/touch';

const SAMPLE = { text: 4, note: 5, shape: 5, extension: 1, arrow: 1, stroke: 1 } as const;

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => window.__playground !== undefined);
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

const count = (page: Page): Promise<number> =>
  page.evaluate(() => window.__playground.viewport.store.count);

const typeCounts = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(() => {
    const counts: Record<string, number> = {};
    for (const el of window.__playground.viewport.store.getAll()) {
      counts[el.type] = (counts[el.type] ?? 0) + 1;
    }
    return counts;
  });

interface SampleHierarchy {
  frame: {
    id: string;
    layerId: string;
    position: { x: number; y: number };
    size: { w: number; h: number };
  };
  children: {
    id: string;
    parentId: string;
    layerId: string;
    shape: string;
    position: { x: number; y: number };
    size: { w: number; h: number };
  }[];
  overlap: {
    parentId?: string;
    layerId: string;
    position: { x: number; y: number };
    size: { w: number; h: number };
  };
}

async function sampleHierarchy(page: Page): Promise<SampleHierarchy> {
  return page.evaluate(() => {
    const elements = window.__playground.viewport.store.getAll();
    const frame = elements.find(
      (element) => element.type === 'extension' && element.extensionType === 'core:frame',
    );
    const frameSize = frame && 'size' in frame ? frame.size : undefined;
    if (!frame || !frameSize) throw new Error('sample frame is missing');
    const children: SampleHierarchy['children'] = [];
    let overlap: SampleHierarchy['overlap'] | undefined;
    for (const element of elements) {
      if (element.type !== 'shape' || !element.size) continue;
      if (element.parentId === frame.id) {
        children.push({
          id: element.id,
          parentId: frame.id,
          layerId: element.layerId,
          shape: element.shape,
          position: element.position,
          size: element.size,
        });
      }
      if (
        element.parentId === undefined &&
        element.position.x === 280 &&
        element.position.y === 748
      ) {
        overlap = {
          layerId: element.layerId,
          position: element.position,
          size: element.size,
        };
      }
    }
    if (!overlap) throw new Error('sample overlap is missing');
    return {
      frame: { id: frame.id, layerId: frame.layerId, position: frame.position, size: frameSize },
      children: children.sort((a, b) => a.position.x - b.position.x),
      overlap,
    };
  });
}

async function expectSample(page: Page): Promise<void> {
  await expect.poll(() => typeCounts(page)).toMatchObject(SAMPLE);
  expect(
    await page.evaluate(() =>
      window.__playground.viewport.layerManager.getLayers().map((l) => l.name),
    ),
  ).toEqual(['Sketch', 'Notes']);
  const hierarchy = await sampleHierarchy(page);
  expect(hierarchy.frame.position).toEqual({ x: 0, y: 680 });
  expect(hierarchy.frame.size).toEqual({ w: 420, h: 220 });
  expect(hierarchy.children).toEqual([
    {
      id: expect.any(String),
      parentId: hierarchy.frame.id,
      layerId: hierarchy.frame.layerId,
      shape: 'rectangle',
      position: { x: 32, y: 736 },
      size: { w: 150, h: 90 },
    },
    {
      id: expect.any(String),
      parentId: hierarchy.frame.id,
      layerId: hierarchy.frame.layerId,
      shape: 'ellipse',
      position: { x: 240, y: 688 },
      size: { w: 140, h: 100 },
    },
  ]);
  expect(new Set(hierarchy.children.map((child) => child.id)).size).toBe(2);
  expect(hierarchy.overlap).toEqual({
    layerId: hierarchy.frame.layerId,
    position: { x: 280, y: 748 },
    size: { w: 110, h: 70 },
  });
}

async function drawStroke(page: Page, testInfo: TestInfo, y = 560): Promise<void> {
  await page.keyboard.press('3');
  const points = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 200 + i * 30, y: y + i * 6 }));
  if (testInfo.project.name === 'ipad') {
    await singleFingerDraw(page, points);
    return;
  }
  const [first, ...rest] = points;
  if (!first) throw new Error('no points');
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const point of rest) await page.mouse.move(point.x, point.y, { steps: 3 });
  await page.mouse.up();
}

async function runMenuItem(page: Page, id: string): Promise<void> {
  await page.locator('[data-chrome="menu"]').getByRole('button', { name: 'Menu' }).click();
  await page.locator(`[data-menu-item="${id}"]`).click();
}

// 'state' is IndexedDBAdapter's default store name (packages/core/src/core/storage).
const stored = (page: Page, key = 'scene:whiteboard'): Promise<string | null> =>
  page.evaluate(async (key) => {
    const dbs = await indexedDB.databases();
    // Opening a DB the app has not created yet would create it without the store.
    if (!dbs.some((db) => db.name === 'fieldnotes-playground')) return null;
    return new Promise<string | null>((resolve, reject) => {
      const req = indexedDB.open('fieldnotes-playground');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const get = db.transaction('state', 'readonly').objectStore('state').get(key);
        get.onsuccess = () => {
          db.close();
          resolve(typeof get.result === 'string' ? get.result : null);
        };
        get.onerror = () => reject(get.error);
      };
    });
  }, key);

// Needs the DB and its 'state' store, which the app creates on its first load.
const store = (page: Page, text: string, key = 'scene:whiteboard'): Promise<void> =>
  page.evaluate(
    ([text, key]) =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('fieldnotes-playground');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const tx = req.result.transaction('state', 'readwrite');
          tx.objectStore('state').put(text, key);
          tx.oncomplete = () => {
            req.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    [text, key] as const,
  );

const ids = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    window.__playground.viewport.store
      .getAll()
      .map((el) => el.id)
      .sort(),
  );

// Toasts expire after 3 s, so log every one shown instead of sampling the zone.
async function logToasts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log: string[] = [];
    Object.assign(window, { toastLog: log });
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('toast')) {
            log.push(node.textContent ?? '');
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

const toasts = (page: Page): Promise<string[]> =>
  page.evaluate(() => Reflect.get(window, 'toastLog') as string[]);

async function switchAndBack(page: Page): Promise<void> {
  const topRight = page.locator('[data-chrome="top-right"]');
  for (const [id, label] of [
    ['tabletop', 'Tabletop'],
    ['whiteboard', 'Whiteboard'],
  ] as const) {
    await topRight.getByRole('button', { name: label, exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__playground.sceneId)).toBe(id);
  }
}

test('first visit loads the sample', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(() => window.__playground.sceneId)).toBe('whiteboard');
  await expectSample(page);
});

test('edits survive reload', async ({ page }, testInfo) => {
  await open(page);
  await expectSample(page);
  const before = await count(page);
  await drawStroke(page, testInfo);
  await expect.poll(() => count(page)).toBe(before + 1);
  const ids = await page.evaluate(() =>
    window.__playground.viewport.store.getAll().map((el) => el.id),
  );
  const hierarchy = await sampleHierarchy(page);

  await expect
    .poll(async () => {
      const json = await stored(page);
      return json !== null && ids.every((id) => json.includes(id));
    })
    .toBe(true);

  await page.reload();
  await page.waitForFunction(() => window.__playground !== undefined);
  await expect.poll(() => count(page)).toBe(before + 1);
  expect(await sampleHierarchy(page)).toEqual(hierarchy);
});

test('Reset is one undo step', async ({ page }, testInfo) => {
  await open(page);
  await expectSample(page);
  const before = await count(page);
  await drawStroke(page, testInfo);
  await expect.poll(() => count(page)).toBe(before + 1);

  await runMenuItem(page, 'reset-board');
  await expectSample(page);
  await expect.poll(() => count(page)).toBe(before);

  await page.keyboard.press('Control+z');
  await expect.poll(() => count(page)).toBe(before + 1);
});

test('IndexedDB failure falls back', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    indexedDB.open = () => {
      throw new Error('blocked');
    };
    // Toasts expire after 3 s, so log every one shown instead of sampling the zone.
    const log: string[] = [];
    Object.assign(window, { toastLog: log });
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('toast')) {
            log.push(node.textContent ?? '');
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await open(page);
  await expectSample(page);
  const before = await count(page);
  await drawStroke(page, testInfo, 520);
  await drawStroke(page, testInfo, 600);
  await expect.poll(() => count(page)).toBe(before + 2);
  // Wait past AutoSave's 1 s debounce so a failing save would have had its chance to toast.
  await page.waitForTimeout(1500);

  const toasts = await page.evaluate(() =>
    (Reflect.get(window, 'toastLog') as string[]).filter((t) =>
      t.includes('Saving is unavailable'),
    ),
  );
  expect(toasts).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('Save then Open board round-trips', async ({ page }, testInfo) => {
  await open(page);
  await expectSample(page);
  const saved = await count(page);

  const downloading = page.waitForEvent('download');
  await runMenuItem(page, 'save-board');
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('fieldnotes-whiteboard.fieldnotes');
  const path = testInfo.outputPath('board.fieldnotes');
  await download.saveAs(path);

  await drawStroke(page, testInfo);
  await expect.poll(() => count(page)).toBe(saved + 1);

  const choosing = page.waitForEvent('filechooser');
  await runMenuItem(page, 'open-board');
  await (await choosing).setFiles(path);
  await expect.poll(() => count(page)).toBe(saved);
});

for (const [item, file] of [
  ['export-png-scene', 'board.png'],
  ['export-svg-scene', 'board.svg'],
] as const) {
  test(`${item} reopens as the board`, async ({ page }, testInfo) => {
    await open(page);
    await expectSample(page);
    const saved = await count(page);

    const downloading = page.waitForEvent('download');
    await runMenuItem(page, item);
    const path = testInfo.outputPath(file);
    await (await downloading).saveAs(path);

    await drawStroke(page, testInfo);
    await expect.poll(() => count(page)).toBe(saved + 1);

    const choosing = page.waitForEvent('filechooser');
    await runMenuItem(page, 'open-board');
    await (await choosing).setFiles(path);
    await expect.poll(() => count(page)).toBe(saved);
  });
}

test('a dropped image uploads as a data URL so it survives reload', async ({ page }) => {
  await gotoBlank(page);
  // No Node types here, so build the file in the page instead of from a buffer.
  await page.locator('#stage > *').evaluate(async (wrapper) => {
    const png = await (
      await fetch(
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      )
    ).blob();
    const transfer = new DataTransfer();
    transfer.items.add(new File([png], 'dot.png', { type: 'image/png' }));
    const { left, top } = wrapper.getBoundingClientRect();
    const init = { dataTransfer: transfer, clientX: left + 200, clientY: top + 200 };
    wrapper.dispatchEvent(new DragEvent('dragover', { ...init, cancelable: true }));
    wrapper.dispatchEvent(new DragEvent('drop', { ...init, cancelable: true }));
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__playground.viewport.store
          .getAll()
          .flatMap((el) => (el.type === 'image' ? [el.src.slice(0, 15)] : [])),
      ),
    )
    .toEqual(['data:image/png;']);
});

test('Export PNG and SVG download non-empty files', async ({ page }) => {
  // The tsconfig has no Node types, so read the downloaded blobs in the page instead of from disk.
  await page.addInitScript(() => {
    const blobs: Blob[] = [];
    Object.assign(window, { exportedBlobs: blobs });
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      if (blob instanceof Blob) blobs.push(blob);
      return create(blob);
    };
  });
  await open(page);
  await expectSample(page);
  const lastBlob = (): Promise<{ size: number; text: string }> =>
    page.evaluate(async () => {
      const blob = (Reflect.get(window, 'exportedBlobs') as Blob[]).at(-1);
      return { size: blob?.size ?? 0, text: (await blob?.text()) ?? '' };
    });

  const png = page.waitForEvent('download');
  await runMenuItem(page, 'export-png');
  expect((await png).suggestedFilename()).toBe('fieldnotes-whiteboard.png');
  expect((await lastBlob()).size).toBeGreaterThan(0);

  const svg = page.waitForEvent('download');
  await runMenuItem(page, 'export-svg');
  expect((await svg).suggestedFilename()).toBe('fieldnotes-whiteboard.svg');
  const { size, text } = await lastBlob();
  expect(size).toBeGreaterThan(0);
  expect(text.startsWith('<svg')).toBe(true);
});

test('menu items follow the scene and close on outside click', async ({ page }) => {
  await open(page);
  const menu = page.locator('[data-chrome="menu"]');
  const button = menu.getByRole('button', { name: 'Menu' });
  const ids = [
    'open-board',
    'save-board',
    'export-png',
    'export-svg',
    'export-png-scene',
    'export-svg-scene',
    'load-sample',
    'reset-board',
  ];

  await button.click();
  for (const id of ids) await expect(page.locator(`[data-menu-item="${id}"]`)).toHaveCount(1);
  await page.keyboard.press('Escape');

  const topRight = page.locator('[data-chrome="top-right"]');
  for (const [id, label] of [
    ['tabletop', 'Tabletop'],
    ['whiteboard', 'Whiteboard'],
  ] as const) {
    await topRight.getByRole('button', { name: label, exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__playground.sceneId)).toBe(id);
  }

  await button.click();
  for (const id of ids) await expect(page.locator(`[data-menu-item="${id}"]`)).toHaveCount(1);
  await page.mouse.click(700, 500);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-menu-item]')).toHaveCount(0);
});

test('an unreadable saved board falls back to the sample', async ({ page }, testInfo) => {
  const errors = collectErrors(page);
  await logToasts(page);
  await open(page);
  await expectSample(page);
  await store(page, '{"version": "nope"');

  await page.reload();
  await page.waitForFunction(() => window.__playground !== undefined);
  await expectSample(page);
  expect(await stored(page, 'scene:whiteboard:unreadable')).toBe('{"version": "nope"');

  await drawStroke(page, testInfo);
  const edited = await ids(page);
  await expect
    .poll(async () => {
      const json = await stored(page);
      return json !== null && edited.every((id) => json.includes(id));
    })
    .toBe(true);
  expect(await toasts(page)).toContain("Couldn't restore your board. A copy was kept.");
  expect(errors).toEqual([]);
});

test('a board saved by a newer version is never overwritten', async ({ page }, testInfo) => {
  const errors = collectErrors(page);
  await logToasts(page);
  await open(page);
  await expectSample(page);
  const newer = await page.evaluate(() => {
    const state = JSON.parse(window.__playground.viewport.exportJSON()) as { version: number };
    return JSON.stringify({ ...state, version: state.version + 1 });
  });
  await store(page, newer);

  await page.reload();
  await page.waitForFunction(() => window.__playground !== undefined);
  await expectSample(page);
  const before = await count(page);
  await drawStroke(page, testInfo);
  await expect.poll(() => count(page)).toBe(before + 1);
  // Wait past AutoSave's 1 s debounce so a save would have landed.
  await page.waitForTimeout(1500);
  expect(await stored(page)).toBe(newer);
  await switchAndBack(page);
  expect(await stored(page)).toBe(newer);

  expect(await toasts(page)).toContain(
    "This board was saved by a newer version. Changes won't be saved.",
  );
  expect(errors).toEqual([]);
});

test('a corrupt board whose copy cannot be kept is never overwritten', async ({
  page,
}, testInfo) => {
  const errors = collectErrors(page);
  await logToasts(page);
  await open(page);
  await expectSample(page);
  await store(page, '{"kept": "earlier"', 'scene:whiteboard:unreadable');
  await store(page, '{"version": "nope"');

  await page.reload();
  await page.waitForFunction(() => window.__playground !== undefined);
  await expectSample(page);
  const before = await count(page);
  await drawStroke(page, testInfo);
  await expect.poll(() => count(page)).toBe(before + 1);
  // Wait past AutoSave's 1 s debounce so a save would have landed.
  await page.waitForTimeout(1500);
  // The toaster skips a message that is still showing, so let the first one expire.
  await expect(page.locator('[data-chrome="toast"] .toast')).toHaveCount(0);
  await switchAndBack(page);
  expect(await stored(page)).toBe('{"version": "nope"');
  expect(await stored(page, 'scene:whiteboard:unreadable')).toBe('{"kept": "earlier"');

  expect(await toasts(page)).toEqual([
    "Couldn't restore your board. Changes won't be saved.",
    "Couldn't restore your board. Changes won't be saved.",
  ]);
  expect(errors).toEqual([]);
});

test('a board whose read failed once is not overwritten', async ({ page }, testInfo) => {
  await logToasts(page);
  await open(page);
  await expectSample(page);
  await drawStroke(page, testInfo);
  const original = await ids(page);
  await expect
    .poll(async () => {
      const json = await stored(page);
      return json !== null && original.every((id) => json.includes(id));
    })
    .toBe(true);

  // Init scripts run on every navigation, so a sessionStorage flag limits the failure to one read.
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (query: IDBValidKey | IDBKeyRange) {
      if (query === 'scene:whiteboard' && sessionStorage.getItem('fail-read') !== null) {
        sessionStorage.removeItem('fail-read');
        throw new DOMException('read failed', 'UnknownError');
      }
      return get.call(this, query);
    };
  });
  await page.evaluate(() => sessionStorage.setItem('fail-read', '1'));
  await page.reload();
  await page.waitForFunction(() => window.__playground !== undefined);
  await expectSample(page);
  const fallback = await count(page);
  await drawStroke(page, testInfo, 520);
  await expect.poll(() => count(page)).toBe(fallback + 1);
  // Wait past AutoSave's 1 s debounce so a save would have landed.
  await page.waitForTimeout(1500);
  expect(
    (await toasts(page)).filter((t) => t.includes('Saving is unavailable in this browser')),
  ).toHaveLength(1);

  await page.reload();
  await page.waitForFunction(() => window.__playground !== undefined);
  await expect.poll(() => ids(page)).toEqual(original);
});

test('switching scenes while the board is loading stays clean', async ({ page }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    // Delay every open's success handler so the first load is still pending when we switch.
    indexedDB.open = (...args: Parameters<IDBFactory['open']>) => {
      const req = open(...args);
      Object.defineProperty(req, 'onsuccess', {
        set(handler: (this: IDBRequest, event: Event) => void) {
          req.addEventListener('success', (event) =>
            setTimeout(() => handler.call(req, event), 500),
          );
        },
      });
      return req;
    };
  });
  await page.goto('/');
  const topRight = page.locator('[data-chrome="top-right"]');
  await topRight.getByRole('button', { name: 'Tabletop', exact: true }).click();
  await topRight.getByRole('button', { name: 'Whiteboard', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.__playground?.sceneId), { timeout: 10000 })
    .toBe('whiteboard');
  await expectSample(page);
  // Let the abandoned loads resolve.
  await page.waitForTimeout(1000);
  expect(await page.locator('#stage > *').count()).toBe(1);
  expect(errors).toEqual([]);
});

test('an edit right before a scene switch is saved', async ({ page }, testInfo) => {
  await open(page);
  await expectSample(page);
  const before = await count(page);
  await drawStroke(page, testInfo);
  await expect.poll(() => count(page)).toBe(before + 1);

  await switchAndBack(page);
  await expect.poll(() => count(page)).toBe(before + 1);
});

test('keyboard Reset board can be undone right away', async ({ page }, testInfo) => {
  await open(page);
  await expectSample(page);
  const before = await count(page);
  await drawStroke(page, testInfo);
  await expect.poll(() => count(page)).toBe(before + 1);

  const button = page.locator('[data-chrome="menu"]').getByRole('button', { name: 'Menu' });
  await button.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-menu-item="reset-board"]').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => count(page)).toBe(before);

  await page.keyboard.press('Control+z');
  await expect.poll(() => count(page)).toBe(before + 1);
});

test('opening an invalid JSON file toasts', async ({ page }) => {
  await open(page);
  await expectSample(page);
  const before = await count(page);
  const choosing = page.waitForEvent('filechooser');
  await runMenuItem(page, 'open-board');
  // No Node types here, so build the file in the page instead of from a buffer.
  await (await choosing).element().evaluate((input) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['{ not json'], 'broken.json', { type: 'application/json' }));
    if (input instanceof HTMLInputElement) input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  });
  await expect(page.locator('[data-chrome="toast"]')).toContainText(
    'No board in that file. Open a .fieldnotes or JSON file, or an export with board data.',
  );
  expect(await count(page)).toBe(before);
});

test('exporting an empty board toasts', async ({ page }) => {
  await gotoBlank(page);
  await runMenuItem(page, 'export-png');
  await expect(page.locator('[data-chrome="toast"]')).toContainText('Nothing to export');
});

test('Escape after a keyboard open returns focus to the menu button', async ({ page }) => {
  await open(page);
  const button = page.locator('[data-chrome="menu"]').getByRole('button', { name: 'Menu' });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toBeFocused();
});

test('Reset restores layer visibility, lock and opacity', async ({ page }) => {
  await open(page);
  await expectSample(page);
  await page.evaluate(() => {
    const { layerManager } = window.__playground.viewport;
    for (const layer of layerManager.getLayers()) {
      layerManager.setLayerOpacity(layer.id, 0.3);
      layerManager.setLayerLocked(layer.id, true);
    }
    const [bottom] = layerManager.getLayers();
    if (bottom) layerManager.setLayerVisible(bottom.id, false);
  });

  await runMenuItem(page, 'reset-board');
  await expectSample(page);
  expect(
    await page.evaluate(() =>
      window.__playground.viewport.layerManager
        .getLayers()
        .map(({ visible, locked, opacity }) => ({ visible, locked, opacity })),
    ),
  ).toEqual([
    { visible: true, locked: false, opacity: 1 },
    { visible: true, locked: false, opacity: 1 },
  ]);
});
