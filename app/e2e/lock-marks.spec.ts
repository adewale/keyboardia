import { test, expect, useMockAPI, waitForCollaborationReady } from './global-setup';
import { createSessionWithRetry } from './test-utils';
import { CELL_GAP, STEP_GEOMETRY, cellWidth as geometryCellWidth } from '../src/components/step-geometry';

/**
 * Lock marks in the step cells (specs/PIANO-ROLL-DOCK.md, Shared colour,
 * state and typography contract).
 *
 * A cell carries its parameter lock as marks: its level (volume), a pitch
 * badge, a tie that fuses it with the cell before, an envelope fold, and a
 * dashed border for a lock kept on a step that is off. Each mark lives inside
 * its own cell (StepCell.tsx, step-marks.ts), so none can drift off its
 * column the way the old SVG contour overlay did. What a browser has to show:
 *
 * - the rows' rendered step pitch matches the shared step geometry
 *   (step-geometry.ts) that the loop ruler and the dock's roll are placed on;
 * - the level, the badge, the fused tie shape, the fold and the dashed border
 *   as they are painted, and nothing drawn over or under the row.
 */

test.describe('Lock marks', () => {
  test.beforeEach(async ({ page }) => {
    // Desktop: 36px cells on a 39px pitch, 50px high.
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('CSS dimensions match JavaScript constants (CRITICAL regression test)', async ({
    page,
    request,
  }) => {
    // The rows, the loop ruler and the roll all place themselves with
    // step-geometry.ts; this checks the CSS still renders that geometry.
    //
    // Seed the state this assertion needs directly. Going through the landing
    // page and instrument picker made an unrelated session-creation click part
    // of this CSS contract and occasionally left WebKit on the landing page.
    const { id: sessionId } = await createSessionWithRetry(request, {
      tracks: [
        {
          id: 'css-dimensions-track',
          name: 'CSS Dimensions',
          sampleId: 'sampled:808-kick',
          steps: Array(128).fill(false),
          parameterLocks: Array(128).fill(null),
          volume: 0.7,
          pan: 0,
          muted: false,
          transpose: 0,
          stepCount: 16,
        },
      ],
      tempo: 120,
      swing: 0,
      version: 1,
    });
    await page.goto(`/s/${sessionId}`);

    // Wait for the seeded track to finish loading and synchronizing.
    await waitForCollaborationReady(page);

    // Wait for track row and step cells to appear (may take a moment for track to render)
    await expect(page.locator('.track-row')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.step-cell').first()).toBeVisible({ timeout: 5000 });

    // Get computed styles for step cell and steps container
    const dimensions = await page.evaluate(() => {
      // Find a step cell
      const stepCell = document.querySelector('.step-cell');
      if (!stepCell) return null;

      const cellStyle = getComputedStyle(stepCell);
      const cellWidth = parseFloat(cellStyle.width);

      // Find steps container
      const stepsContainer = document.querySelector('.steps');
      if (!stepsContainer) return { cellWidth, gap: 0 };

      const containerStyle = getComputedStyle(stepsContainer);
      const gap = parseFloat(containerStyle.gap) || 0;

      return { cellWidth, gap };
    });

    if (!dimensions) {
      throw new Error('Could not find step cell elements - test setup failed');
    }

    const { cellWidth, gap } = dimensions;
    const totalCellWidth = cellWidth + gap;

    console.log(`CSS dimensions: cellWidth=${cellWidth}px, gap=${gap}px, total=${totalCellWidth}px`);

    // CRITICAL ASSERTION: the rendered pitch is the shared step geometry's.
    expect(cellWidth).toBe(geometryCellWidth(STEP_GEOMETRY));
    expect(gap).toBe(CELL_GAP);
    expect(totalCellWidth).toBe(STEP_GEOMETRY.stepPitch);
  });

  test('cells paint their level, badge, tie, fold and kept lock, and nothing is drawn under the row', async ({
    page,
    request,
  }) => {
    test.skip(useMockAPI, 'Rendered lock fixture requires the Worker-backed session path');
    // Steps 1-3 are one held note at +7 and half volume. Step 5 is a quiet
    // note, step 7 has an envelope-only lock, step 9 is a full note, step 11
    // is off but keeps a pitch lock, and steps 16-17 tie across the page gap.
    const steps = Array(128).fill(false);
    for (const step of [0, 1, 2, 4, 6, 8, 15, 16]) steps[step] = true;
    const parameterLocks: Array<Record<string, unknown> | null> = Array(128).fill(null);
    parameterLocks[0] = { pitch: 7, volume: 0.5 };
    parameterLocks[1] = { tie: true, pitch: 12 };
    parameterLocks[2] = { tie: true };
    parameterLocks[4] = { volume: 0.3 };
    parameterLocks[6] = { attack: 0.2 };
    parameterLocks[10] = { pitch: -12 };
    parameterLocks[16] = { tie: true };
    const { id: sessionId } = await createSessionWithRetry(request, {
      tracks: [
        {
          id: 'track-1',
          name: 'Lock Marks',
          sampleId: 'synth:lead',
          steps,
          parameterLocks,
          volume: 0.7,
          muted: false,
          transpose: 0,
          stepCount: 32,
        },
      ],
      tempo: 120,
      swing: 0,
      version: 1,
    });
    await page.goto(`/s/${sessionId}`);
    await waitForCollaborationReady(page);

    const row = page.locator('.track-row').first();
    await expect(row).toBeVisible({ timeout: 10000 });
    const cells = row.locator('.step-cell');
    await expect(cells).toHaveCount(32);
    const cell = (step: number) => cells.nth(step);
    const boxOf = async (locator: ReturnType<typeof cell>) => {
      const box = await locator.boundingBox();
      if (!box) throw new Error('mark must be measurable');
      return box;
    };

    // Level: the accent reaches exactly the volume's height inside the cell,
    // with the dim tint above. A full note is one flat accent colour.
    const fill = (step: number) => cell(step).evaluate((element) => {
      const style = getComputedStyle(element);
      return { image: style.backgroundImage, level: style.getPropertyValue('--note-velocity').trim() };
    });
    expect((await fill(8)).level).toBe('1');
    expect((await fill(4)).level).toBe('0.3');
    expect((await fill(4)).image).toMatch(/^linear-gradient\(to top, rgb\(232, 90, 48\) 30%, .+ 0(px|%)?\)$/);
    expect((await fill(8)).image).toMatch(/^linear-gradient\(to top, rgb\(232, 90, 48\) 100%, .+ 0(px|%)?\)$/);

    // Pitch: a badge on the note's first cell only, inside that cell.
    await expect(row.locator('[data-testid="step-pitch-badge"]')).toHaveText(['↑7', '↓12']);
    const [badge, first] = await Promise.all([boxOf(cell(0).locator('[data-testid="step-pitch-badge"]')), boxOf(cell(0))]);
    expect(badge.x).toBeGreaterThanOrEqual(first.x);
    expect(badge.x + badge.width).toBeLessThanOrEqual(first.x + first.width + 0.5);
    expect(badge.y).toBeGreaterThanOrEqual(first.y);
    expect(badge.y + badge.height).toBeLessThanOrEqual(first.y + first.height);
    // The tied continuation stores +12, which playback ignores: no badge.
    await expect(cell(1).locator('[data-testid="step-pitch-badge"]')).toHaveCount(0);

    // Tie: one fused shape. Each bridge fills the gutter exactly, from the
    // previous cell's right edge to its own cell's left edge, at full height,
    // and the three cells share the attack's level.
    for (const step of [1, 2]) {
      const [bridge, own, previous] = await Promise.all([
        boxOf(cell(step).locator('[data-testid="step-tie-bridge"]')), boxOf(cell(step)), boxOf(cell(step - 1)),
      ]);
      expect(bridge.x).toBeCloseTo(previous.x + previous.width, 1);
      expect(bridge.x + bridge.width).toBeCloseTo(own.x, 1);
      expect(bridge.width).toBeCloseTo(CELL_GAP, 1);
      expect(bridge.y).toBeCloseTo(own.y, 1);
      expect(bridge.height).toBeCloseTo(own.height, 1);
    }
    expect(await Promise.all([0, 1, 2].map(async step => (await fill(step)).level))).toEqual(['0.5', '0.5', '0.5']);
    // The facing borders are gone, so nothing divides the shape.
    const edges = (step: number) => cell(step).evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.borderLeftWidth, style.borderRightWidth];
    });
    expect(await edges(0)).toEqual(['3px', '0px']); // a beat start keeps its left edge
    expect(await edges(1)).toEqual(['0px', '0px']);
    expect(await edges(2)).toEqual(['0px', '2px']);
    // Across a page boundary the bridge spans the page gap too.
    const [pageBridge, pageOwn, pagePrevious] = await Promise.all([
      boxOf(cell(16).locator('[data-testid="step-tie-bridge"]')), boxOf(cell(16)), boxOf(cell(15)),
    ]);
    expect(pageBridge.width).toBeCloseTo(CELL_GAP + STEP_GEOMETRY.pageGap, 1);
    expect(pageBridge.x).toBeCloseTo(pagePrevious.x + pagePrevious.width, 1);
    expect(pageBridge.x + pageBridge.width).toBeCloseTo(pageOwn.x, 1);

    // Envelope only: a fold in the cell's corner; no other cell has one.
    await expect(row.locator('[data-testid="step-envelope-fold"]')).toHaveCount(1);
    await expect(cell(6).locator('[data-testid="step-envelope-fold"]')).toBeVisible();

    // A lock kept on a step that is off: dashed, its badge dimmed.
    await expect(cell(10)).not.toHaveClass(/\bactive\b/);
    await expect(cell(10)).toHaveCSS('border-top-style', 'dashed');
    await expect(cell(10).locator('[data-testid="step-pitch-badge"]')).toHaveCSS('opacity', '0.55');
    await expect(cell(9)).toHaveCSS('border-top-style', 'solid');

    // The old encodings are gone, and nothing else is drawn in or under the row.
    await expect(page.locator('.pitch-contour, .contour-dot, .contour-line, .step-contour, .lock-badge, .velocity-fill')).toHaveCount(0);
    await expect(row.locator('.steps > :not(.step-cell)')).toHaveCount(0);
  });
});
