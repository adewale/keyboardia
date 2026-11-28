/**
 * Landscape Mobile Alignment E2E Tests
 *
 * A landscape row is one 216px line in production's order
 * (specs/PIANO-ROLL-DOCK.md, Mobile): M and S at 44px, then the name at
 * 112px, with 4px gaps and 4px of padding either side, in a 48px row. Cells
 * are 36 x 44px on the desktop's 39px step pitch. The desktop tile is 231px
 * and two lines. These tests measure both, their alignment with the step
 * cells, and the step pitch the landscape dock shares.
 *
 * Run with: npx playwright test e2e/landscape-alignment.spec.ts
 */

import { test, expect, waitForAppReady, useMockAPI, Page } from './global-setup';

// Mobile landscape viewports
const LANDSCAPE_VIEWPORT = { width: 667, height: 375 }; // iPhone SE landscape

// Modern device landscape viewports (width > 768px)
const IPHONE_14_LANDSCAPE = { width: 844, height: 390 }; // iPhone 14
const IPHONE_15_PRO_MAX_LANDSCAPE = { width: 932, height: 430 }; // iPhone 15 Pro Max
const GALAXY_S24_LANDSCAPE = { width: 915, height: 412 }; // Samsung Galaxy S24

/**
 * Helper to add a track by clicking a sample button
 */
async function addTrack(page: Page, instrumentName: RegExp = /808 Kick/) {
  // The offline Vite backend has no WebSocket. Full-stack runs wait for the
  // authoritative snapshot so a late LOAD_STATE cannot overwrite the edit.
  if (!useMockAPI) {
    await page.locator('.connection-status--connected').waitFor({
      state: 'visible',
      timeout: 10000
    });
  }

  // Click the instrument button by name
  const sampleBtn = page.getByRole('button', { name: instrumentName }).first();
  await expect(sampleBtn).toBeVisible({ timeout: 5000 });
  await sampleBtn.click();

  // Wait for track row to appear
  await page.locator('.track-row').first().waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(200); // Small delay for DOM to settle
}

const DESKTOP_VIEWPORT = { width: 1280, height: 800 };
const LANDSCAPE_COLUMN_WIDTH = 216;
const DESKTOP_COLUMN_WIDTH = 231;
const TOLERANCE = 2;

type Box = { x: number; y: number; width: number; height: number };

const centreY = (box: Box) => box.y + box.height / 2;

async function boxOf(locator: ReturnType<Page['locator']>): Promise<Box> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error('Element has no layout box');
  return box;
}

test.describe('Landscape Mobile Alignment', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(LANDSCAPE_VIEWPORT);
    await page.goto('/');
    await waitForAppReady(page);
  });

  test('the landscape control column is one 216px line: M, S, then the name', async ({ page }) => {
    await addTrack(page);

    await expect(page.locator('.step-sequencer')).toHaveAttribute('data-orientation', 'landscape');
    const row = page.locator('.track-row').first();
    const column = await boxOf(row.locator('.track-left'));
    const name = await boxOf(row.locator('.track-name'));
    const mute = await boxOf(row.locator('.mute-button'));
    const solo = await boxOf(row.locator('.solo-button'));
    const cell = await boxOf(row.locator('.step-cell').first());

    expect(column.width).toBeCloseTo(LANDSCAPE_COLUMN_WIDTH, 0);
    expect(column.height).toBeCloseTo(48, 0);
    // 4 | M 44 | 4 | S 44 | 4 | name 112 | 4
    expect(mute.x - column.x).toBeCloseTo(4, 0);
    expect(solo.x - column.x).toBeCloseTo(52, 0);
    expect(name.x - column.x).toBeCloseTo(100, 0);
    expect(name.width).toBeCloseTo(112, 0);
    expect(column.x + column.width - (name.x + name.width)).toBeCloseTo(4, 0);
    // One line: all three share a centre, which is the step cells' centre.
    for (const box of [mute, solo, name]) {
      expect(Math.abs(centreY(box) - centreY(cell))).toBeLessThanOrEqual(TOLERANCE);
    }
    expect(Math.abs(centreY(column) - centreY(cell))).toBeLessThanOrEqual(TOLERANCE);

    // The row carries no views, values or actions: they are in the editor.
    for (const selector of ['.track-view-tray', '.track-value-tray', '.track-action-tray']) {
      await expect(row.locator(selector)).toBeHidden();
    }
    await expect(row.locator('.velocity-toggle')).toBeHidden();
  });

  test('cells are 36 x 44px on the desktop step pitch, 8px after the column', async ({ page }) => {
    await addTrack(page);

    // The landscape dock's roll uses the one step geometry (36px cells on a
    // 39px pitch, step edge 8px after the column), so the rows must too.
    const row = page.locator('.track-row').first();
    const column = await boxOf(row.locator('.track-left'));
    const first = await boxOf(row.locator('.step-cell').nth(0));
    const second = await boxOf(row.locator('.step-cell').nth(1));
    expect(first.width).toBeCloseTo(36, 0);
    expect(first.height).toBeCloseTo(44, 0);
    expect(second.x - first.x).toBeCloseTo(39, 0);
    expect(first.x - (column.x + column.width)).toBeCloseTo(8, 0);
  });

  test('all track rows should have consistent vertical alignment', async ({ page }) => {
    await addTrack(page, /808 Kick/);
    await addTrack(page, /808 Snare/);
    await addTrack(page, /808 Clap/);

    const trackRows = page.locator('.track-row');
    await expect(trackRows).toHaveCount(3, { timeout: 5000 });

    const nameEdges: number[] = [];
    const rowTops: number[] = [];
    for (let i = 0; i < 3; i++) {
      const trackRow = trackRows.nth(i);
      const column = await boxOf(trackRow.locator('.track-left'));
      const cell = await boxOf(trackRow.locator('.step-cell').first());
      const name = await boxOf(trackRow.locator('.track-name'));
      expect(Math.abs(centreY(column) - centreY(cell))).toBeLessThanOrEqual(TOLERANCE);
      nameEdges.push(name.x);
      rowTops.push(column.y);
    }
    expect(Math.max(...nameEdges) - Math.min(...nameEdges)).toBeLessThanOrEqual(0.5);
    // 48px rows on a 50px pitch.
    expect(rowTops[1] - rowTops[0]).toBeCloseTo(50, 0);
    expect(rowTops[2] - rowTops[1]).toBeCloseTo(50, 0);
  });

  test('each row scrolls its own steps on a phone wider than 768px', async ({ page, request }) => {
    // Two pages of steps do not fit beside the 216px column on any phone.
    const steps = Array(128).fill(false);
    steps[0] = true;
    const response = await request.post('/api/sessions', {
      data: {
        tracks: ['a', 'b'].map(id => ({
          id, name: `Track ${id}`, sampleId: 'kick', steps, parameterLocks: Array(128).fill(null),
          volume: 1, muted: false, soloed: false, transpose: 0, stepCount: 32,
        })),
        tempo: 120, swing: 0, version: 1,
      },
    });
    expect(response.ok()).toBe(true);
    const { id } = await response.json();
    await page.setViewportSize(IPHONE_14_LANDSCAPE);
    await page.goto(`/s/${id}`);
    await waitForAppReady(page);
    await expect(page.locator('.track-row')).toHaveCount(2);

    const rows = page.locator('.track-row');
    const first = rows.nth(0).locator('.steps');
    const second = rows.nth(1).locator('.steps');
    // The row is as wide as the scroller, so its steps overflow inside it.
    const [rowBox, tracksBox] = await Promise.all([rows.nth(0).boundingBox(), page.locator('.tracks').boundingBox()]);
    expect(rowBox!.width).toBeLessThanOrEqual(tracksBox!.width + 0.5);
    expect(await first.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);

    await first.evaluate(el => { el.scrollLeft = 120; });
    await expect.poll(() => first.evaluate(el => el.scrollLeft)).toBe(120);
    // The other row and the page stay where they were.
    expect(await second.evaluate(el => el.scrollLeft)).toBe(0);
    expect(await page.locator('.tracks').evaluate(el => el.scrollLeft)).toBe(0);
  });

  test('M/S buttons are 44px touch targets', async ({ page }) => {
    await addTrack(page);

    const trackRow = page.locator('.track-row').first();
    for (const selector of ['.mute-button', '.solo-button']) {
      const box = await boxOf(trackRow.locator(selector));
      expect(box.height).toBeCloseTo(44, 0);
      expect(box.width).toBeCloseTo(44, 0);
    }
  });
});

test.describe('Desktop tile and landscape line', () => {
  test('the column is 231px on desktop and 216px in landscape, with the cells 8px after it on both', async ({ page }) => {
    await page.setViewportSize(DESKTOP_VIEWPORT);
    await page.goto('/');
    await waitForAppReady(page);
    await addTrack(page);

    const measure = async () => {
      const row = page.locator('.track-row').first();
      const column = await boxOf(row.locator('.track-left'));
      const name = await boxOf(row.locator('.track-name'));
      const cell = await boxOf(row.locator('.step-cell').first());
      return { column, nameOffset: name.x - column.x, cellGap: cell.x - (column.x + column.width), cell };
    };

    await expect(page.locator('.step-sequencer')).toHaveAttribute('data-orientation', 'desktop');
    const desktop = await measure();
    expect(desktop.column.width).toBeCloseTo(DESKTOP_COLUMN_WIDTH, 0);
    expect(desktop.column.height).toBeCloseTo(50, 0);
    // The name starts 8px after the 6px identity chip.
    expect(desktop.nameOffset).toBeCloseTo(14, 0);
    expect(desktop.cellGap).toBeCloseTo(8, 0);
    expect(desktop.cell.width).toBeCloseTo(36, 0);
    expect(desktop.cell.height).toBeCloseTo(50, 0);

    await page.setViewportSize(IPHONE_14_LANDSCAPE);
    await expect(page.locator('.step-sequencer')).toHaveAttribute('data-orientation', 'landscape');
    // Entering landscape plays a short scale-in on the sequencer; measure the
    // settled layout, not a frame of the animation.
    await page.locator('.step-sequencer').evaluate(element =>
      Promise.all(element.getAnimations().map(animation => animation.finished)));
    const landscape = await measure();
    expect(landscape.column.width).toBeCloseTo(LANDSCAPE_COLUMN_WIDTH, 0);
    expect(landscape.column.height).toBeCloseTo(48, 0);
    expect(landscape.cellGap).toBeCloseTo(8, 0);
    expect(landscape.cell.width).toBeCloseTo(36, 0);
    expect(landscape.cell.height).toBeCloseTo(44, 0);
  });
});

test.describe('Modern Device Landscape Alignment', () => {
  // These devices have landscape widths > 768px. Previously CSS media queries
  // missed them, causing misalignment. Now we use data-orientation selectors.

  const modernDevices = [
    { name: 'iPhone 14', viewport: IPHONE_14_LANDSCAPE },
    { name: 'iPhone 15 Pro Max', viewport: IPHONE_15_PRO_MAX_LANDSCAPE },
    { name: 'Samsung Galaxy S24', viewport: GALAXY_S24_LANDSCAPE },
  ];

  for (const device of modernDevices) {
    test(`${device.name}: the control block is 216px and centred on the step grid`, async ({ page }) => {
      await page.setViewportSize(device.viewport);
      await page.goto('/');
      await waitForAppReady(page);
      await addTrack(page);

      const trackRow = page.locator('.track-row').first();
      const column = await boxOf(trackRow.locator('.track-left'));
      const mute = await boxOf(trackRow.locator('.mute-button'));
      const solo = await boxOf(trackRow.locator('.solo-button'));
      const cell = await boxOf(trackRow.locator('.step-cell').first());

      expect(column.width).toBeCloseTo(LANDSCAPE_COLUMN_WIDTH, 0);
      expect(Math.abs(centreY(mute) - centreY(solo))).toBeLessThanOrEqual(TOLERANCE);
      expect(Math.abs(centreY(column) - centreY(cell))).toBeLessThanOrEqual(TOLERANCE);
      expect(cell.width).toBeCloseTo(36, 0);
      expect(cell.height).toBeCloseTo(44, 0);
    });
  }
});
