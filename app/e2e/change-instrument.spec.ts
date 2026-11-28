import { test, expect, getBaseUrl, type Page } from './global-setup';
import { createSessionWithRetry } from './test-utils';

const API_BASE = getBaseUrl();

/**
 * Change Instrument (issue #63) has no control in the browser.
 *
 * By maintainer decision (specs/PIANO-ROLL-DOCK.md, Decisions, 28 November
 * 2026) neither the row nor the editor dock changes a track's instrument: the
 * dock's Track pane shows it as information. The operation itself is still
 * part of the session protocol, for a collaborator's client and for agents,
 * and is pinned at those seams (src/shared/track-instrument.test.ts,
 * test/integration/collaboration-contract.test.ts and
 * test/integration/mcp-journeys.test.ts).
 *
 * What a browser can prove is the absence: no control on the row, in the
 * dock or in landscape, in an editable session as well as a published one.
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

const LANDSCAPE = { width: 844, height: 390 };

/** Everything that could change an instrument: a named control, or a picker of instruments. */
async function expectNoInstrumentControl(page: Page) {
  await expect(page.locator('.step-sequencer').getByRole('button', { name: /instrument/i })).toHaveCount(0);
  await expect(page.locator('.track-row-wrapper .sample-picker, #editor-dock .sample-picker')).toHaveCount(0);
  await expect(page.locator('.instrument-panel-container')).toHaveCount(0);
}

test.describe('Change instrument', () => {
  test('offers no instrument control on the row, in the dock or in landscape @blocking', async ({ page, request }) => {
    const { id } = await createSessionWithRetry(request, sessionState());
    await page.goto(`${API_BASE}/s/${id}`);
    await expect(page.locator('[data-testid="grid"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.track-row').first()).toBeVisible({ timeout: 5000 });
    await expectNoInstrumentControl(page);

    // The Track pane names the instrument and its catalogue ID, as information.
    await page.locator('[data-dock-tools="instrument-track"]').click();
    const dock = page.getByTestId('editor-dock');
    await expect(dock).toHaveAttribute('data-pane', 'track');
    await expect(dock.getByTestId('dock-instrument-name')).toHaveText('Kick');
    await expect(dock.getByTestId('dock-details')).toContainText('drums · kick');
    await expectNoInstrumentControl(page);
    // The track is still what it was: nothing here could have changed it.
    await expect(page.locator('.track-row-wrapper').first().locator('.track-name')).toHaveText('Ada Lead');
    await expect(page.locator('.track-row-wrapper').first().locator('.step-cell.active')).toHaveCount(2);

    // Landscape: the editor's Track pane says the same and offers no more.
    await page.setViewportSize(LANDSCAPE);
    // The open editor covers the sequencer, which is hidden behind it.
    await expect(page.locator('.step-sequencer')).toHaveAttribute('data-orientation', 'landscape');
    await expect(dock).toHaveClass(/\bopen\b/);
    await expect(dock.getByTestId('dock-instrument-name')).toHaveText('Kick');
    await expectNoInstrumentControl(page);
  });

  test('offers no instrument control on a published session @blocking', async ({ page, request }) => {
    const { id } = await createSessionWithRetry(request, sessionState());
    const publishResponse = await request.post(`${API_BASE}/api/sessions/${id}/publish`);
    expect(publishResponse.status()).toBe(201);
    const published = await publishResponse.json();

    await page.goto(`${API_BASE}/s/${published.id}`);
    await expect(page.locator('[data-testid="grid"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.track-row').first()).toBeVisible({ timeout: 5000 });

    // A published session can only be listened to: its Track pane opens and
    // shows the instrument, as it does in a session that can be edited.
    await page.locator('[data-dock-tools="instrument-track"]').click();
    const dock = page.getByTestId('editor-dock');
    await expect(dock).toHaveAttribute('data-pane', 'track');
    await expect(dock.getByTestId('dock-instrument-name')).toHaveText('Kick');
    await expectNoInstrumentControl(page);
  });
});
