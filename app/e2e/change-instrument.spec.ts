import { test, expect, getBaseUrl, type Page } from './global-setup';
import { createSessionWithRetry } from './test-utils';

const API_BASE = getBaseUrl();

/**
 * Change Instrument (issue #63) in a real browser.
 *
 * The shared operation, the broadcast contract, and the MCP path are pinned at
 * narrower seams (src/shared/track-instrument.test.ts,
 * test/integration/collaboration-contract.test.ts, and
 * test/integration/mcp-journeys.test.ts). What only a browser can prove is that
 * a person can reach the control, that the picker commits a catalog ID, and
 * that the row they were working on survives the swap intact.
 *
 * The row has no instrument control (specs/PIANO-ROLL-DOCK.md, Control tile).
 * The picker lives in the editor dock's Track pane, behind its Instrument
 * button: on desktop the row's Tools box opens that pane, in landscape the
 * track name does.
 *
 * See specs/CHANGE-INSTRUMENT.md.
 */

function sessionState(stepCount = 16) {
  const steps = Array(128).fill(false);
  steps[0] = true;
  steps[6] = true;

  return {
    tracks: [
      {
        id: 'instrument-track',
        name: 'Ada Lead',
        sampleId: 'kick',
        steps,
        parameterLocks: Array(128).fill(null),
        volume: 1,
        muted: false,
        transpose: 0,
        stepCount,
      },
      {
        id: 'bystander-track',
        name: 'Bystander',
        sampleId: 'snare',
        steps: Array(128).fill(false),
        parameterLocks: Array(128).fill(null),
        volume: 1,
        muted: false,
        transpose: 0,
        stepCount: 16,
      },
    ],
    tempo: 120,
    swing: 0,
    version: 1,
  };
}

/** Desktop: the row's Tools box opens the Track pane, which holds the Instrument button. */
async function openTrackPane(page: Page) {
  await page.locator('[data-dock-tools="instrument-track"]').click();
  await expect(page.getByTestId('editor-dock')).toHaveAttribute('data-pane', 'track');
  return page.getByTestId('dock-change-instrument-instrument-track');
}

test.describe('Change instrument', () => {
  test('replaces a track sound while keeping its pattern, name, and position @blocking', async ({ page, request }) => {
    const { id } = await createSessionWithRetry(request, sessionState());
    await page.goto(`${API_BASE}/s/${id}`);
    await expect(page.locator('[data-testid="grid"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.track-row').first()).toBeVisible({ timeout: 5000 });

    // No instrument control in the row itself.
    await expect(page.locator('.track-row-wrapper').getByRole('button', { name: /instrument/i })).toHaveCount(0);
    const toggle = await openTrackPane(page);
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // The picker is generated from the canonical catalog — the same catalog
    // that fills Add Track and the MCP instrument enum.
    const picker = page.locator('#dock-instrument-picker .sample-picker');
    await expect(picker.getByText('Change Instrument')).toBeVisible();
    // The picker is in the dock's Track pane, not between rows.
    const dock = page.getByTestId('editor-dock');
    await expect(dock).toHaveAttribute('data-pane', 'track');
    await expect(page.locator('.track-row-wrapper .sample-picker')).toHaveCount(0);
    await expect(picker.getByTestId('set-instrument-kick'))
      .toHaveAttribute('aria-current', 'true');

    const row = page.locator('.track-row-wrapper').first();
    await expect(row.locator('.step-cell.active')).toHaveCount(2);

    await picker.getByTestId('set-instrument-sampled:808-kick').click();

    // Committing closes the picker so the result is visible.
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    // The custom name survives: this is instrument replacement, not renaming.
    await expect(row.locator('.track-name')).toHaveText('Ada Lead');
    // The pattern survives.
    await expect(row.locator('.step-cell.active')).toHaveCount(2);
    // The track keeps its place in the list.
    await expect(page.locator('.track-row-wrapper').nth(1).locator('.track-name'))
      .toHaveText('Bystander');

    // Re-opening reflects the new instrument, which is what a person checks
    // when they want to know what a track is playing now.
    await toggle.click();
    await expect(picker.getByTestId('set-instrument-sampled:808-kick'))
      .toHaveAttribute('aria-current', 'true');
    await expect(picker.getByTestId('set-instrument-kick'))
      .not.toHaveAttribute('aria-current', 'true');
  });

  test('offers no instrument control on a published session @blocking', async ({ page, request }) => {
    const { id } = await createSessionWithRetry(request, sessionState());
    const publishResponse = await request.post(`${API_BASE}/api/sessions/${id}/publish`);
    expect(publishResponse.status()).toBe(201);
    const published = await publishResponse.json();

    await page.goto(`${API_BASE}/s/${published.id}`);
    await expect(page.locator('[data-testid="grid"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.track-row').first()).toBeVisible({ timeout: 5000 });

    // A published session can only be listened to: its Track pane opens, and
    // shows the instrument as a readout with no control to change it.
    await page.locator('[data-dock-tools="instrument-track"]').click();
    const dock = page.getByTestId('editor-dock');
    await expect(dock).toHaveAttribute('data-pane', 'track');
    await expect(dock.locator('.dock-tool-readout')).toBeVisible();
    await expect(page.getByTestId('dock-change-instrument-instrument-track')).toHaveCount(0);
    await expect(page.locator('#dock-instrument-picker')).toHaveCount(0);
    await expect(page.locator('.instrument-panel-container')).toHaveCount(0);
  });

  test('restores keyboard focus after choosing an instrument @blocking', async ({ page, request }) => {
    const { id } = await createSessionWithRetry(request, sessionState());
    await page.goto(`${API_BASE}/s/${id}`);
    await expect(page.locator('.track-row').first()).toBeVisible({ timeout: 10000 });

    const toggle = await openTrackPane(page);
    await toggle.click();
    const option = page.getByTestId('set-instrument-sampled:808-kick');
    await option.focus();
    await page.keyboard.press('Enter');

    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('keeps the picker inside the viewport after scrolling a long pattern @blocking', async ({ page, request }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    const { id } = await createSessionWithRetry(request, sessionState(128));
    await page.goto(`${API_BASE}/s/${id}`);
    await expect(page.locator('.track-row').first()).toBeVisible({ timeout: 10000 });

    const tracks = page.locator('.tracks');
    await tracks.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
    // The tile is sticky, so its Tools box is still on screen.
    const toggle = await openTrackPane(page);
    await expect(toggle).toBeVisible();
    await toggle.click();

    const picker = page.locator('#dock-instrument-picker .sample-picker');
    await expect(picker.getByRole('button', { name: 'Drums' })).toBeVisible();
    await expect.poll(async () => {
      const box = await picker.boundingBox();
      const tracksBox = await tracks.boundingBox();
      return !!box && !!tracksBox
        && box.x >= tracksBox.x
        && box.x + box.width <= tracksBox.x + tracksBox.width + 1;
    }).toBe(true);
    const box = await picker.boundingBox();
    const tracksBox = await tracks.boundingBox();
    expect(box).not.toBeNull();
    expect(tracksBox).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(tracksBox!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(tracksBox!.x + tracksBox!.width + 1);
  });

  test('keeps the dock picker and its focus when rotating to landscape @blocking', async ({ page, request }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    const { id } = await createSessionWithRetry(request, sessionState());
    await page.goto(`${API_BASE}/s/${id}`);
    await expect(page.locator('.track-row').first()).toBeVisible({ timeout: 10000 });
    const toggle = await openTrackPane(page);
    await toggle.click();
    const option = page.getByTestId('set-instrument-sampled:808-kick');
    await option.focus();

    // Landscape keeps the dock (as a bottom dock), its Track pane and the
    // picker, so focus stays where it was.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator('.step-sequencer')).toHaveAttribute('data-orientation', 'landscape');
    await expect(page.locator('#dock-instrument-picker .sample-picker')).toBeVisible();
    await expect(option).toBeFocused();
  });

  test('shows and dismisses the picker in modern mobile landscape @blocking', async ({ page, request }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    const { id } = await createSessionWithRetry(request, sessionState());
    await page.goto(`${API_BASE}/s/${id}`);
    const trackName = page.locator('.track-name').first();
    await expect(trackName).toBeVisible({ timeout: 10000 });

    // The name opens the dock's Track pane; its Instrument control opens the
    // picker in place of the roll.
    await trackName.focus();
    await page.keyboard.press('Enter');
    const sound = page.getByTestId('dock-change-instrument-instrument-track');
    await expect(sound).toBeVisible();
    await sound.click();

    const picker = page.locator('#dock-instrument-picker .sample-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('button', { name: 'Drums' })).toBeVisible();
    const [pickerBox, dockBox] = await Promise.all([
      picker.boundingBox(),
      page.getByTestId('editor-dock').boundingBox(),
    ]);
    expect(pickerBox!.x).toBeGreaterThanOrEqual(dockBox!.x - 1);
    expect(pickerBox!.x + pickerBox!.width).toBeLessThanOrEqual(dockBox!.x + dockBox!.width + 1);

    // Escape inside the dock closes it (this drum track has no Notes pane)
    // and hands focus back to the row.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-dock')).not.toHaveClass(/\bopen\b/);
    await expect(picker).toHaveCount(0);
    await expect(page.locator('.track-drawer')).toHaveCount(0);
    await expect(trackName).toBeFocused();
  });
});
