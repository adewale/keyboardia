/**
 * Editor dock (specs/PIANO-ROLL-DOCK.md): the per-track pitch panel moves out
 * of the rows into one dock under the grid, inside the same scroller, and its
 * roll is the Notes pane (the Grid view is gone; its scale-lock, key and range
 * coverage lives at the end of this file).
 *
 * jsdom has no layout, so the unit tests pin the state machine and wiring;
 * this spec measures what only a browser can show: the dock pins to the
 * scroller, rows stay contiguous, and the dock's step columns sit on the rows'.
 */

import { test, expect, getBaseUrl, waitForCollaborationReady, type Page } from './global-setup';
import { createSessionWithRetry } from './test-utils';
import { STEP_GEOMETRY, stepToX } from '../src/components/step-geometry';

const API_BASE = getBaseUrl();
const DESKTOP = { width: 1280, height: 800 };

function track(id: string, name: string, sampleId: string, activeSteps: number[] = [0, 4], stepCount = 16) {
  const steps = Array(128).fill(false);
  for (const step of activeSteps) steps[step] = true;
  return {
    id,
    name,
    sampleId,
    steps,
    parameterLocks: Array(128).fill(null),
    volume: 1,
    muted: false,
    soloed: false,
    transpose: 0,
    stepCount,
  };
}

async function openSession(page: Page, request: Parameters<typeof createSessionWithRetry>[0], tracks: unknown[]) {
  await page.setViewportSize(DESKTOP);
  const { id } = await createSessionWithRetry(request, { tracks, tempo: 120, swing: 0, version: 1 });
  await page.goto(`${API_BASE}/s/${id}`);
  await expect(page.locator('[data-testid="grid"]')).toBeVisible({ timeout: 10000 });
  await waitForCollaborationReady(page);
  await expect(page.locator('.track-row-wrapper')).toHaveCount(tracks.length, { timeout: 5000 });
}

const row = (page: Page, name: string) => page.locator('.track-row-wrapper', {
  has: page.locator('.track-name', { hasText: name }),
});
const pitchToggle = (page: Page, name: string) => row(page, name).locator('.expand-toggle');
const dock = (page: Page) => page.getByTestId('editor-dock');
const paneChip = (page: Page, name: string) => dock(page)
  .getByRole('group', { name: 'Dock pane' })
  .getByRole('button', { name, exact: true });
const tools = (page: Page) => dock(page).locator('.dock-tools');
/** The body's details: the Track pane's, or a drum track's Step. */
const details = (page: Page) => dock(page).getByTestId('dock-details');
const stepPicker = (page: Page) => tools(page).getByRole('combobox', { name: 'Selected step' });

async function expectDocked(page: Page, name: string) {
  await expect(dock(page)).toHaveClass(/\bopen\b/);
  await expect(page.locator('.track-row-wrapper.docked')).toHaveCount(1);
  await expect(row(page, name)).toHaveClass(/\bdocked\b/);
  await expect(page.locator('.expand-toggle.expanded')).toHaveCount(1);
  await expect(pitchToggle(page, name)).toHaveClass(/\bexpanded\b/);
  await expect(dock(page).locator('.dock-track-tab.active')).toHaveText(name);
}

async function expectClosed(page: Page) {
  await expect(dock(page)).not.toHaveClass(/\bopen\b/);
  await expect(dock(page)).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.track-row-wrapper.docked')).toHaveCount(0);
  await expect(page.locator('.expand-toggle.expanded')).toHaveCount(0);
  // The roll unmounts once the dock has collapsed.
  await expect(dock(page).locator('.piano-roll-editor')).toHaveCount(0);
}

async function openRoll(page: Page, name: string) {
  await pitchToggle(page, name).click();
  await expectDocked(page, name);
  await expect(dock(page).locator('.piano-roll-editor')).toBeVisible();
  // The dock grows open over 200ms, clipping the roll until it has, and is
  // then scrolled into view when it hangs below the fold. A forced click on a
  // bar before both have landed goes to whatever is still showing under the
  // dock. Wait for the dock's own transitions to end, then for the scroll.
  await dock(page).evaluate(el => Promise.all(el.getAnimations({ subtree: true })
    .filter(animation => Number.isFinite(animation.effect?.getTiming().iterations))
    .map(animation => animation.finished.catch(() => undefined))));
  await expect.poll(() => dock(page).evaluate(el => el.getBoundingClientRect().bottom <= window.innerHeight + 0.5)).toBe(true);
}

/** Height of the roll's grid viewport, once the detent transition settles. */
const rollHeight = (page: Page) => dock(page).locator('.piano-roll-editor .dock-scroll')
  .evaluate(el => Math.round(el.getBoundingClientRect().height));

/** The Fold tray's two state boxes, in the Notes toolbar. */
const foldChip = (page: Page, name: 'Scale' | 'Used') => tools(page)
  .getByRole('group', { name: 'Fold' }).getByRole('button', { name, exact: true });

/**
 * A locked scale folds the roll to the scale's rows by default. Pressing
 * the fold that is on unfolds, back to all 97 chromatic rows.
 */
async function unfoldRoll(page: Page) {
  for (const name of ['Scale', 'Used'] as const) {
    if (await foldChip(page, name).getAttribute('aria-pressed') === 'true') await foldChip(page, name).click();
  }
  await expect(dock(page).locator('.piano-roll-editor .grid .row')).toHaveCount(97);
}

/** Click the roll at a step and pitch, scrolling that pitch row into view first. */
async function clickRoll(page: Page, step: number, midi: number) {
  // The row is found in the document, so this holds at any zoom and fold.
  const pitchRow = dock(page).locator(`.piano-roll-editor .grid .row[data-midi="${midi}"]`);
  // The roll scrolls smoothly (PianoRollEditor.css), and opening the dock
  // smooth-scrolls the page to it: jump instead, then measure only once the
  // grid has stopped moving, or the click lands a row off.
  await pitchRow.evaluate((element) => {
    const scroller = element.closest('.dock-scroll') as HTMLElement;
    scroller.scrollTo({ top: (element as HTMLElement).offsetTop - 60, behavior: 'instant' });
  });
  const gridLocator = dock(page).locator('.piano-roll-editor .dock-scroll > :first-child');
  let grid = await gridLocator.boundingBox();
  await expect.poll(async () => {
    const previous = grid;
    grid = await gridLocator.boundingBox();
    return !!previous && !!grid && previous.x === grid.x && previous.y === grid.y;
  }, { intervals: [50] }).toBe(true);
  const box = await pitchRow.boundingBox();
  if (!grid || !box) throw new Error('the roll grid and the pitch row must be measurable');
  await page.mouse.click(grid.x + stepToX(step, STEP_GEOMETRY) + 12, box.y + box.height / 2);
}

const threeTracks = [
  track('lead', 'Lead', 'synth:lead'),
  track('kick', 'Kick', 'kick', [0, 8]),
  track('bass', 'Bass', 'synth:bass', [2, 6]),
];

test.describe('Piano roll dock', () => {
  test('is closed on load and opens from a row\'s Notes box', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await expectClosed(page);

    await pitchToggle(page, 'Lead').click();
    await expectDocked(page, 'Lead');
    // The roll is the Notes pane; there is no other view to choose.
    await expect(dock(page).locator('.dock-body .piano-roll-editor')).toBeVisible();
    await expect(dock(page).getByRole('button', { name: /^(Grid|Piano Roll)$/ })).toHaveCount(0);
    // No pitch panel is left in any row.
    await expect(page.locator('.track-row-wrapper .piano-roll-editor')).toHaveCount(0);

    // The docked row is marked by its tile alone: a lifted surface, the name
    // in the accent text colour and the Notes box filled light. No outline
    // runs round the row or its cells, and the identity chip is unchanged.
    const look = (name: string) => row(page, name).evaluate(wrapper => {
      const style = (selector: string) => getComputedStyle(wrapper.querySelector(selector)!);
      return {
        rowShadow: style('.track-row').boxShadow,
        tile: style('.track-left').backgroundColor,
        tileShadow: style('.track-left').boxShadow,
        name: style('.track-name').color,
        notes: style('.expand-toggle').backgroundColor,
        chip: style('.track-drag-handle').backgroundColor,
      };
    });
    // The box's fill fades in over 150ms.
    await expect.poll(async () => (await look('Lead')).notes).toBe('rgb(230, 230, 230)');
    const [docked, other] = await Promise.all([look('Lead'), look('Bass')]);
    expect(docked.rowShadow).toBe('none');
    expect(docked.tileShadow).not.toContain('inset');
    expect(docked.tile).toBe('rgb(42, 42, 42)');
    expect(other.tile).toBe('rgb(30, 30, 30)');
    expect(docked.name).toBe('rgb(255, 138, 101)');
    expect(other.name).not.toBe(docked.name);
    expect(docked.notes).toBe('rgb(230, 230, 230)');
    expect(other.notes).toBe('rgba(0, 0, 0, 0)');
    await expect(pitchToggle(page, 'Lead')).toHaveAttribute('aria-pressed', 'true');
    // Each chip keeps its own category colour, docked or not.
    await pitchToggle(page, 'Lead').click();
    await expectClosed(page);
    expect((await look('Lead')).chip).toBe(docked.chip);
  });

  test('measures the control tile on the tall lattice', async ({ page, request }) => {
    // Lead runs to a second page, so the page gap can be measured.
    await openSession(page, request, [
      track('lead', 'Lead', 'synth:lead', [0, 4], 32),
      track('kick', 'Kick', 'kick', [0, 8]),
      track('bass', 'Bass', 'synth:bass', [2, 6]),
    ]);

    const tile = await row(page, 'Lead').evaluate(wrapper => {
      const left = wrapper.querySelector('.track-left')!.getBoundingClientRect();
      const box = (selector: string) => {
        const rect = wrapper.querySelector(selector)!.getBoundingClientRect();
        return [rect.x - left.x, rect.y - left.y, rect.width, rect.height].map(value => Math.round(value * 10) / 10);
      };
      return {
        size: [left.width, left.height],
        chip: box('.track-drag-handle'),
        name: box('.track-name'),
        notes: box('.expand-toggle'),
        lane: box('.velocity-toggle'),
        tools: box('.tools-toggle'),
        mute: box('.mute-button'),
        solo: box('.solo-button'),
        transpose: box('.track-transpose-chip'),
        steps: box('.track-steps-chip'),
        copy: box('.track-action-tray > button:nth-child(1)'),
        clear: box('.track-action-tray > button:nth-child(2)'),
        del: box('.track-action-tray > button:nth-child(3)'),
        cell: box('.step-cell'),
        pageTwo: box('.step-cell:nth-child(17)'),
      };
    });
    // 231 = 6 x 39 - 3, two 24px lines 2px apart in a 50px row.
    expect(tile.size).toEqual([231, 50]);
    expect(tile.chip).toEqual([0, 0, 6, 50]);
    expect(tile.name).toEqual([14, 0, 130, 24]);
    expect(tile.notes).toEqual([152, 0, 24, 24]);
    expect(tile.lane).toEqual([176, 0, 24, 24]);
    expect(tile.tools).toEqual([200, 0, 24, 24]);
    expect(tile.mute).toEqual([14, 26, 36, 24]);
    expect(tile.solo).toEqual([50, 26, 36, 24]);
    expect(tile.transpose).toEqual([100, 26, 24, 24]);
    expect(tile.steps).toEqual([124, 26, 24, 24]);
    expect(tile.copy).toEqual([152, 26, 24, 24]);
    expect(tile.clear).toEqual([176, 26, 24, 24]);
    // Delete: a 3px gap, then a 21px chip, so the tray still ends at x224.
    expect(tile.del).toEqual([203, 26, 21, 24]);
    // Cells fill the row; step 1 starts 8px after the tile, and page two
    // follows sixteen 39px pitches and the 8px page gap.
    expect(tile.cell).toEqual([239, 0, 36, 50]);
    expect(tile.pageTwo).toEqual([239 + 16 * 39 + 8, 0, 36, 50]);

    // Rows sit on a 53px pitch.
    const tops = await page.locator('.track-row-wrapper').evaluateAll(rows => rows.map(r => r.getBoundingClientRect().top));
    expect(tops[1] - tops[0]).toBeCloseTo(53, 1);
    expect(tops[2] - tops[1]).toBeCloseTo(53, 1);

    // A drum row keeps the same shape: Notes and transpose stay, disabled.
    await expect(pitchToggle(page, 'Kick')).toBeDisabled();
    await expect(row(page, 'Kick').locator('.track-transpose-chip')).toBeDisabled();
    await expect(row(page, 'Kick').locator('.track-transpose-chip')).toHaveText('\u2014');
    await expect(row(page, 'Kick').locator('.tools-toggle')).toBeEnabled();

    // Delete is red on hover only; at rest it is the tray's own grey.
    const del = row(page, 'Lead').getByRole('button', { name: 'Delete Lead track' });
    const delColour = () => del.evaluate(el => getComputedStyle(el).color);
    const atRest = await delColour();
    await del.hover();
    await expect.poll(delColour).toBe('rgb(255, 123, 123)');
    expect(atRest).not.toBe('rgb(255, 123, 123)');
  });

  test('switches track from another row toggle and from a dock tab', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await pitchToggle(page, 'Lead').click();
    await expectDocked(page, 'Lead');

    await pitchToggle(page, 'Bass').click();
    await expectDocked(page, 'Bass');

    // Tabs list every track: Step and Track apply to drums too.
    await expect(dock(page).locator('.dock-track-tab')).toHaveText(['Lead', 'Kick', 'Bass']);
    await dock(page).locator('.dock-track-tab', { hasText: 'Lead' }).click();
    await expectDocked(page, 'Lead');
    await expect(dock(page).locator('.dock-body .piano-roll-editor')).toBeVisible();
  });

  test('closes from the docked row toggle, the close button, and Escape inside the dock', async ({ page, request }) => {
    await openSession(page, request, threeTracks);

    await pitchToggle(page, 'Lead').click();
    await expectDocked(page, 'Lead');
    await pitchToggle(page, 'Lead').click();
    await expectClosed(page);

    await pitchToggle(page, 'Bass').click();
    await expectDocked(page, 'Bass');
    await dock(page).getByRole('button', { name: 'Close pitch editor' }).click();
    await expectClosed(page);
    // Focus returns to the row the dock was editing.
    await expect(pitchToggle(page, 'Bass')).toBeFocused();

    await pitchToggle(page, 'Lead').click();
    await expectDocked(page, 'Lead');
    await dock(page).getByRole('group', { name: 'Dock pane' }).getByRole('button', { name: 'Notes' }).focus();
    await page.keyboard.press('Escape');
    await expectClosed(page);
  });

  test('keeps rows contiguous and the dock columns on the row columns', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await pitchToggle(page, 'Lead').click();
    await expectDocked(page, 'Lead');
    await expect(dock(page).locator('.piano-roll-editor .note').first()).toBeVisible();

    const layout = await page.evaluate(() => {
      const inner = document.querySelector('.tracks-inner')!;
      const children = Array.from(inner.children);
      const wrappers = children.filter(child => child.classList.contains('track-row-wrapper'));
      const gaps = wrappers.slice(1).map((wrapper, index) =>
        wrapper.getBoundingClientRect().top - wrappers[index].getBoundingClientRect().bottom);
      const between = wrappers.slice(0, -1).map(wrapper =>
        wrapper.nextElementSibling?.classList.contains('track-row-wrapper') ?? false);
      return {
        lastIsDock: children[children.length - 1]?.id === 'editor-dock',
        // The loop ruler row comes first, then the rows, then the dock.
        dockAfterRows: children.indexOf(document.getElementById('editor-dock')!)
          === children.indexOf(wrappers[wrappers.length - 1]) + 1,
        between,
        gaps,
      };
    });
    expect(layout.lastIsDock).toBe(true);
    expect(layout.dockAfterRows).toBe(true);
    // Nothing but rows between rows, and no panel-sized gap either.
    expect(layout.between.every(Boolean)).toBe(true);
    for (const gap of layout.gaps) expect(gap).toBeLessThanOrEqual(4);

    // The roll shares the rows' horizontal scroller and step pitch.
    const rowCells = row(page, 'Lead').locator('.step-cell');
    const grid = dock(page).locator('.piano-roll-editor .dock-scroll > :first-child');
    for (const step of [0, 4, 8]) {
      const [rowBox, gridBox] = await Promise.all([rowCells.nth(step).boundingBox(), grid.boundingBox()]);
      expect(rowBox).not.toBeNull();
      expect(gridBox).not.toBeNull();
      expect(Math.abs(rowBox!.x - (gridBox!.x + stepToX(step, STEP_GEOMETRY)))).toBeLessThan(1);
    }
  });

  test('pins to the bottom of the track scroller while tracks scroll above it', async ({ page, request }) => {
    const many = Array.from({ length: 14 }, (_, index) => index % 2 === 0
      ? track(`lead-${index}`, `Lead ${index}`, 'synth:lead')
      : track(`kick-${index}`, `Kick ${index}`, 'kick'));
    await openSession(page, request, many);

    const tracks = page.locator('.tracks');
    const scroll = await tracks.evaluate(el => ({
      overflowY: getComputedStyle(el).overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scroll.overflowY).toBe('auto');
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);

    await pitchToggle(page, 'Lead 0').click();
    await expectDocked(page, 'Lead 0');
    await expect(dock(page).locator('.piano-roll-editor')).toBeVisible();

    // Wait for the open transition, then compare the dock's bottom edge with
    // the scroller's visible bottom edge (its padding box, above the scrollbar).
    await expect.poll(async () => {
      const [dockBox, edge] = await Promise.all([
        dock(page).boundingBox(),
        tracks.evaluate(el => el.getBoundingClientRect().top + el.clientTop + el.clientHeight),
      ]);
      return dockBox ? Math.abs(dockBox.y + dockBox.height - edge) : Infinity;
    }).toBeLessThanOrEqual(1);

    // The header stays within the scroller's visible width.
    const [head, scroller] = await Promise.all([
      dock(page).locator('.dock-head').boundingBox(),
      tracks.boundingBox(),
    ]);
    expect(head!.x).toBeGreaterThanOrEqual(scroller!.x - 1);
    expect(head!.x + head!.width).toBeLessThanOrEqual(scroller!.x + scroller!.width + 1);

    // The loop ruler pins to the top of the same scroller while rows pass under it.
    await tracks.evaluate(el => { el.scrollTop = 200; });
    await expect.poll(() => tracks.evaluate(el => el.scrollTop)).toBe(200);
    const [rulerTop, scrollerTop] = await Promise.all([
      page.locator('.ruler-row').evaluate(el => el.getBoundingClientRect().top),
      tracks.evaluate(el => el.getBoundingClientRect().top + el.clientTop),
    ]);
    expect(Math.abs(rulerTop - scrollerTop)).toBeLessThanOrEqual(1);
  });

  test('the name never docks; Tools does, and the row\'s own Delete closes the dock', async ({ page, request }) => {
    await openSession(page, request, threeTracks);

    // The name previews the instrument once the 200ms rename window has
    // passed. Give it that window and more: the dock must still be closed.
    await row(page, 'Bass').locator('.track-name').click();
    await page.waitForTimeout(400);
    await expectClosed(page);

    // Tools opens the Track pane and fills only the Tools box.
    await row(page, 'Bass').locator('.tools-toggle').click();
    await expect(dock(page)).toHaveClass(/\bopen\b/);
    await expect(dock(page)).toHaveAttribute('data-pane', 'track');
    await expect(dock(page).locator('.dock-track-tab.active')).toHaveText('Bass');
    await expect(row(page, 'Bass')).toHaveClass(/\bdocked\b/);
    await expect(row(page, 'Bass').locator('.tools-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(pitchToggle(page, 'Bass')).toHaveAttribute('aria-pressed', 'false');
    // The transpose and step-count chips lead to the same pane.
    await row(page, 'Lead').locator('.track-steps-chip').click();
    await expect(dock(page).locator('.dock-track-tab.active')).toHaveText('Lead');
    await expect(dock(page)).toHaveAttribute('data-pane', 'track');
    await row(page, 'Bass').locator('.track-transpose-chip').click();
    await expect(dock(page).locator('.dock-track-tab.active')).toHaveText('Bass');

    // Every row carries its own actions, named for the track, and the Track
    // pane repeats them for the docked track.
    for (const name of ['Lead', 'Kick', 'Bass']) {
      await expect(row(page, name).getByRole('button', { name: `Copy ${name}` })).toBeVisible();
      await expect(row(page, name).getByRole('button', { name: `Clear ${name} pattern` })).toBeVisible();
      await expect(row(page, name).getByRole('button', { name: `Delete ${name} track` })).toBeVisible();
    }
    await expect(tools(page).getByRole('button', { name: 'Delete' })).toBeVisible();

    // Deleting the docked track from its row closes the dock.
    await row(page, 'Bass').getByRole('button', { name: 'Delete Bass track' }).click();
    await expect(page.locator('.track-row-wrapper')).toHaveCount(2);
    await expectClosed(page);
    await expect(row(page, 'Bass')).toHaveCount(0);
  });

  test('copies from one row and pastes into another without opening the dock', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    const active = (name: string) => row(page, name).locator('.step-cell.active')
      .evaluateAll(cells => cells.map(cell => cell.getAttribute('data-step-index')));
    expect(await active('Kick')).toEqual(['0', '8']);
    // The copy status line is a live region that shows nothing at rest.
    const status = page.getByTestId('copy-status');
    await expect(status).toHaveAttribute('role', 'status');
    await expect(status).toBeHidden();
    // Measured in the document, so a page scroll is not mistaken for a shift.
    const gridTop = () => page.locator('.tracks').evaluate(el => el.getBoundingClientRect().top + window.scrollY);
    const restingTop = await gridTop();

    await row(page, 'Bass').getByRole('button', { name: 'Copy Bass' }).click();
    await expect(row(page, 'Bass').getByRole('button', { name: 'Copying Bass' })).toHaveAttribute('aria-pressed', 'true');
    await expect(status).toHaveText('Copying Bass. Press Paste on another row; Copy again or Esc cancels.');
    // It appears without moving the grid, and inside the sequencer's width.
    expect(await gridTop()).toBe(restingTop);
    await expect(status).toBeInViewport({ ratio: 1 });
    // Every other row now offers Paste in Copy's place.
    await expect(row(page, 'Lead').getByRole('button', { name: 'Paste into Lead' })).toBeVisible();
    await expect(row(page, 'Lead').getByRole('button', { name: 'Copy Lead' })).toHaveCount(0);
    await row(page, 'Kick').getByRole('button', { name: 'Paste into Kick' }).click();

    await expect.poll(() => active('Kick')).toEqual(['2', '6']);
    await expect(status).toHaveText('Pasted Bass into Kick.');
    // The paste ended copy mode and never opened the dock.
    await expect(row(page, 'Kick').getByRole('button', { name: 'Copy Kick' })).toBeVisible();
    await expect(row(page, 'Bass').getByRole('button', { name: 'Copy Bass' })).toHaveAttribute('aria-pressed', 'false');
    await expectClosed(page);

    // Copy pressed again on the source cancels, and Clear empties its own row.
    await row(page, 'Lead').getByRole('button', { name: 'Copy Lead' }).click();
    await row(page, 'Lead').getByRole('button', { name: 'Copying Lead' }).click();
    await expect(row(page, 'Kick').getByRole('button', { name: 'Copy Kick' })).toBeVisible();
    await expect(status).toHaveText('Copy cancelled.');
    // Escape cancels a pending copy the same way.
    await row(page, 'Lead').getByRole('button', { name: 'Copy Lead' }).click();
    await expect(status).toHaveText(/^Copying Lead\./);
    await page.keyboard.press('Escape');
    await expect(status).toHaveText('Copy cancelled.');
    await expect(row(page, 'Lead').getByRole('button', { name: 'Copy Lead' })).toHaveAttribute('aria-pressed', 'false');
    expect(await gridTop()).toBe(restingTop);
    await row(page, 'Lead').getByRole('button', { name: 'Clear Lead pattern' }).click();
    await expect(row(page, 'Lead').locator('.step-cell.active')).toHaveCount(0);
    await expect(row(page, 'Lead').getByRole('button', { name: 'Copy Lead' })).toBeDisabled();
    expect(await active('Bass')).toEqual(['2', '6']);
  });

  test('measures the dock: 48px header and toolbar, 24px status strip, everything from x14', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await openRoll(page, 'Lead');

    const measure = () => page.evaluate(() => {
      const dockEl = document.getElementById('editor-dock')!;
      const columnLeft = document.querySelector('.track-left')!.getBoundingClientRect().left;
      const height = (selector: string) => dockEl.querySelector(selector)!.getBoundingClientRect().height;
      const left = (selector: string) =>
        Math.round((dockEl.querySelector(selector)!.getBoundingClientRect().left - columnLeft) * 10) / 10;
      return {
        total: dockEl.getBoundingClientRect().height,
        head: height('.dock-head'),
        tools: height('.dock-tools'),
        body: height('.piano-roll-editor .dock-scroll'),
        status: height('.dock-status'),
        tabs: left('.dock-track-tabs'),
        toolbar: left('.dock-pane > *'),
        keys: left('.keycol'),
        leftPanel: dockEl.querySelector('.piano-roll-editor__left')!.getBoundingClientRect().width,
        statusText: left('.dock-status > *'),
        name: Math.round((document.querySelector('.track-name')!.getBoundingClientRect().left - columnLeft) * 10) / 10,
      };
    });
    // 48 + 48 + 252 + 24 and the 1px top border.
    expect(await measure()).toEqual({
      total: 373, head: 48, tools: 48, body: 252, status: 24,
      tabs: 14, toolbar: 14, keys: 14, leftPanel: 231, statusText: 14, name: 14,
    });

    // Tall: only the body changes.
    await dock(page).getByRole('button', { name: 'Tall' }).click();
    await expect.poll(async () => (await measure()).body).toBe(432);
    expect(await measure()).toMatchObject({ total: 553, head: 48, tools: 48, status: 24 });
    await dock(page).getByRole('button', { name: 'Compact' }).click();
    await expect.poll(async () => (await measure()).total).toBe(373);

    // A pane switch never changes the dock's height: the strip keeps its
    // place, and its sentence belongs to Notes.
    await expect(dock(page).locator('.dock-status').getByRole('status')).toBeVisible();
    await paneChip(page, 'Step').click();
    await expect(dock(page)).toHaveAttribute('data-pane', 'step');
    expect((await measure()).status).toBe(24);
    await expect(dock(page).locator('.dock-status').getByRole('status')).toHaveCount(0);
    await paneChip(page, 'Notes').click();
  });

  test('draws the dock in the tile\'s three button classes', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await openRoll(page, 'Lead');
    const style = (locator: ReturnType<typeof dock>) => locator.evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        background: computed.backgroundColor,
        colour: computed.color,
        border: `${computed.borderTopWidth} ${computed.borderTopStyle} ${computed.borderTopColor}`,
        height: el.getBoundingClientRect().height,
        radius: computed.borderTopLeftRadius,
      };
    });
    const tab = (name: string) => dock(page).locator('.dock-track-tab', { hasText: name });

    // State: a hollow box with a 1px #555 outline that fills light when on.
    await expect.poll(async () => (await style(tab('Lead'))).background).toBe('rgb(230, 230, 230)');
    expect(await style(tab('Lead'))).toMatchObject({ colour: 'rgb(18, 18, 18)', height: 32, radius: '4px' });
    expect(await style(tab('Bass'))).toMatchObject({
      background: 'rgba(0, 0, 0, 0)', border: '1px solid rgb(85, 85, 85)', height: 32,
    });
    await expect.poll(async () => (await style(paneChip(page, 'Notes'))).background).toBe('rgb(230, 230, 230)');
    expect(await style(paneChip(page, 'Step'))).toMatchObject({ background: 'rgba(0, 0, 0, 0)', height: 32 });
    // The pane tabs are one segmented tray: they touch.
    const [notesBox, stepBox] = await Promise.all([paneChip(page, 'Notes').boundingBox(), paneChip(page, 'Step').boundingBox()]);
    expect(stepBox!.x).toBeCloseTo(notesBox!.x + notesBox!.width, 1);
    // A shown ghost is a state box that is on.
    const ghost = dock(page).getByRole('group', { name: 'Ghost notes' }).getByRole('button', { name: 'Bass' });
    await expect(ghost).toHaveAttribute('aria-pressed', 'true');
    expect((await style(ghost)).background).toBe('rgb(230, 230, 230)');

    // Each tab carries the track's identity chip, 6 x 16px in its category
    // colour, whether the tab is selected or not.
    const chip = (name: string) => tab(name).locator('.dock-tick').evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { size: [rect.width, rect.height], colour: getComputedStyle(el).backgroundColor };
    });
    const leadChip = await chip('Lead');
    expect(leadChip.size).toEqual([6, 16]);
    await tab('Bass').click();
    await expect(tab('Bass')).toHaveClass(/\bactive\b/);
    expect(await chip('Lead')).toEqual(leadChip);
    await tab('Lead').click();

    // Command: a solid #3a3a3a chip with no outline.
    for (const command of [dock(page).getByRole('button', { name: 'Tall' }), dock(page).getByRole('button', { name: 'Close pitch editor' })]) {
      expect(await style(command)).toMatchObject({ background: 'rgb(58, 58, 58)', height: 32, radius: '4px' });
      expect((await style(command)).border).toMatch(/^0px /);
    }
    await paneChip(page, 'Track').click();
    const actions = tools(page).getByRole('group', { name: 'Pattern' }).getByRole('button');
    for (const name of ['Copy', 'Clear', 'Delete']) {
      const action = actions.filter({ hasText: name });
      expect(await style(action)).toMatchObject({ background: 'rgb(58, 58, 58)', height: 32 });
      expect((await style(action)).border).toMatch(/^0px /);
    }
    // Delete stands 3px apart from Clear, as in the row tile.
    const [clearBox, deleteBox] = await Promise.all([
      actions.filter({ hasText: 'Clear' }).boundingBox(), actions.filter({ hasText: 'Delete' }).boundingBox(),
    ]);
    expect(deleteBox!.x - (clearBox!.x + clearBox!.width)).toBeCloseTo(3, 1);
  });

  test('opening brings the whole dock into view when it would hang below the fold', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await pitchToggle(page, 'Lead').click();
    await expectDocked(page, 'Lead');
    // The open dock is taller than the room under the three rows, so the page
    // has to scroll to show it. It scrolls once the dock has finished growing,
    // so the dock's bottom edge lands on the viewport's, not a few pixels
    // under it.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect.poll(() => dock(page).evaluate(el => Math.round(el.getBoundingClientRect().bottom * 10) / 10))
      .toBeLessThanOrEqual(DESKTOP.height);
    // Fully grown: the roll's compact body and the header above it are both in view.
    await expect.poll(() => rollHeight(page)).toBe(252);
    await expect(dock(page).locator('.dock-head')).toBeInViewport({ ratio: 1 });
  });

  test('renders the piano roll editor and toggles its detent', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await openRoll(page, 'Lead');

    const roll = dock(page).locator('.piano-roll-editor');
    await expect(roll).not.toHaveClass(/piano-roll-editor--tall/);
    await expect(dock(page).locator('.piano-roll-editor .note')).toHaveCount(2);
    await expect.poll(() => rollHeight(page)).toBe(252);

    const tall = dock(page).getByRole('button', { name: 'Tall' });
    await expect(tall).toHaveAttribute('aria-pressed', 'false');
    await tall.click();
    await expect(roll).toHaveClass(/piano-roll-editor--tall/);
    await expect.poll(() => rollHeight(page)).toBe(432);
    const compact = dock(page).getByRole('button', { name: 'Compact' });
    await expect(compact).toHaveAttribute('aria-pressed', 'true');

    // The roll's grid is the dock's only vertical scroller.
    const scrollers = await dock(page).evaluate(el => Array.from(el.querySelectorAll('*'))
      .filter(node => ['auto', 'scroll'].includes(getComputedStyle(node).overflowY))
      .map(node => node.getAttribute('class')));
    expect(scrollers).toEqual(['dock-scroll']);

    await compact.click();
    await expect(roll).not.toHaveClass(/piano-roll-editor--tall/);
    await expect.poll(() => rollHeight(page)).toBe(252);
  });

  test('a tall dock keeps its header inside the scroller on a short viewport', async ({ page, request }) => {
    const many = Array.from({ length: 12 }, (_, index) => index % 2 === 0
      ? track(`lead-${index}`, `Lead ${index}`, 'synth:lead')
      : track(`kick-${index}`, `Kick ${index}`, 'kick'));
    await openSession(page, request, many);
    await page.setViewportSize({ width: 1280, height: 560 });
    await openRoll(page, 'Lead 0');
    await dock(page).getByRole('button', { name: 'Tall' }).click();
    await expect(dock(page).locator('.piano-roll-editor')).toHaveClass(/piano-roll-editor--tall/);

    // The scroller is shorter than header + 432px, so the grid is clamped.
    await expect.poll(() => rollHeight(page)).toBeLessThan(432);
    const tracks = page.locator('.tracks');
    await expect.poll(async () => {
      const [head, top] = await Promise.all([
        dock(page).locator('.dock-head').boundingBox(),
        tracks.evaluate(el => el.getBoundingClientRect().top + el.clientTop),
      ]);
      return head ? head.y - top : -Infinity;
    }).toBeGreaterThanOrEqual(-1);
  });

  test('a ghost chip shows and hides the other melodic track as ghost bars', async ({ page, request }) => {
    const tracks = [
      track('lead', 'Lead', 'synth:lead'),
      track('kick', 'Kick', 'kick', [0, 8]),
      track('bass', 'Bass', 'synth:bass', [2, 6]),
      track('pad', 'Pad', 'synth:pad', [1]),
      track('keys', 'Keys', 'synth:rhodes', [3, 5, 7]),
    ];
    await openSession(page, request, tracks);
    await openRoll(page, 'Lead');

    const chips = dock(page).getByRole('group', { name: 'Ghost notes' }).getByRole('button');
    await expect(chips).toHaveText(['Bass', 'Pad', 'Keys']);
    // The two nearest melodic tracks show by default; Keys is further away.
    await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(chips.nth(1)).toHaveAttribute('aria-pressed', 'true');
    await expect(chips.nth(2)).toHaveAttribute('aria-pressed', 'false');
    const ghosts = (id?: string) => dock(page).locator(id ? `.gnote[data-ghost-track="${id}"]` : '.gnote');
    await expect(ghosts('bass')).toHaveCount(2);
    await expect(ghosts('pad')).toHaveCount(1);
    await expect(ghosts()).toHaveCount(3);

    await chips.nth(0).click();
    await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'false');
    await expect(ghosts('bass')).toHaveCount(0);
    await expect(ghosts()).toHaveCount(1);

    await chips.nth(2).click();
    await expect(ghosts('keys')).toHaveCount(3);
    await expect(ghosts()).toHaveCount(4);

    // Ghosts wear their track's category colour as a solid 1px outline over a
    // faint fill of it. Dashed is kept for a lock on a step that is off.
    const ghost = await ghosts('pad').first().evaluate((el) => {
      const style = getComputedStyle(el);
      return { border: `${style.borderTopWidth} ${style.borderTopStyle}`, outline: style.borderTopColor, fill: style.backgroundColor };
    });
    expect(ghost.border).toBe('1px solid');
    // --color-pads is the green #2ecc71.
    expect(ghost.outline).toBe('rgb(46, 204, 113)');
    expect(ghost.fill).not.toBe('rgba(0, 0, 0, 0)');
    expect(ghost.fill).not.toBe(ghost.outline);
  });

  test('keeps the roll columns on the row columns and the keyboard pinned while scrolling', async ({ page, request }) => {
    const wide = [
      track('lead', 'Lead', 'synth:lead', [0, 4, 8, 40], 64),
      track('kick', 'Kick', 'kick', [0, 8], 64),
    ];
    await openSession(page, request, wide);
    await openRoll(page, 'Lead');

    const tracks = page.locator('.tracks');
    const canScroll = await tracks.evaluate(el => el.scrollWidth > el.clientWidth);
    expect(canScroll).toBe(true);

    const leadCells = row(page, 'Lead').locator('.step-cell');
    const kickCells = row(page, 'Kick').locator('.step-cell');
    const note = (start: number) => dock(page).locator(`.piano-roll-editor .note[data-start="${start}"]`);

    const expectAligned = async () => {
      for (const step of [0, 4, 8]) {
        const [leadBox, kickBox, noteBox] = await Promise.all([
          leadCells.nth(step).boundingBox(),
          kickCells.nth(step).boundingBox(),
          note(step).boundingBox(),
        ]);
        expect(leadBox, `lead step ${step} should be measurable`).not.toBeNull();
        expect(kickBox, `kick step ${step} should be measurable`).not.toBeNull();
        expect(noteBox, `dock note ${step} should be measurable`).not.toBeNull();
        if (!leadBox || !kickBox || !noteBox) throw new Error(`step ${step} must exist in rows and dock`);
        expect(Math.abs(leadBox.x - kickBox.x)).toBeLessThan(3);
        expect(Math.abs(leadBox.x - noteBox.x)).toBeLessThan(3);
      }
    };

    await expectAligned();
    const left = dock(page).locator('.piano-roll-editor__left');
    const head = dock(page).locator('.dock-head');
    const [leftBefore, headBefore] = await Promise.all([left.boundingBox(), head.boundingBox()]);

    await tracks.evaluate(el => { el.scrollLeft = 300; });
    await expect.poll(() => tracks.evaluate(el => el.scrollLeft)).toBe(300);

    await expectAligned();
    // The keyboard column and the dock header are sticky-left: they stay put.
    const [leftAfter, headAfter] = await Promise.all([left.boundingBox(), head.boundingBox()]);
    expect(Math.abs(leftAfter!.x - leftBefore!.x)).toBeLessThan(1);
    expect(Math.abs(headAfter!.x - headBefore!.x)).toBeLessThan(1);
  });

  test('puts the loop ruler on the step pitch: page 2 is step 17 in the rows and the dock', async ({ page, request }) => {
    // Three pages, so two page gaps: page 2 starts at step 17, page 3 at step 33.
    const wide = [
      track('lead', 'Lead', 'synth:lead', [0, 16, 32], 48),
      track('kick', 'Kick', 'kick', [0, 8], 48),
    ];
    await openSession(page, request, wide);
    await openRoll(page, 'Lead');

    const tracks = page.locator('.tracks');
    const ruler = page.locator('.loop-ruler');
    const pageMarker = (step: number) => ruler.locator(`.ruler-marker.page[data-step="${step}"]`);
    await expect(pageMarker(16).locator('.marker-label')).toHaveText('2');
    await expect(pageMarker(32).locator('.marker-label')).toHaveText('3');
    await expect(ruler.locator('.ruler-marker.beat[data-step="4"] .marker-label')).toHaveText('1.2');
    await expect(ruler.locator('.ruler-marker.beat[data-step="28"] .marker-label')).toHaveText('2.4');

    // The ruler is the first row inside the scroller, not a strip above it.
    const placement = await page.evaluate(() => {
      const inner = document.querySelector('.tracks-inner')!;
      return inner.firstElementChild?.classList.contains('ruler-row') ?? false;
    });
    expect(placement).toBe(true);
    // And it starts at the scroller's top edge. The rows sit in an inline-flex
    // box, whose baseline alignment once pushed them 2.25px down so every cell
    // landed on a quarter pixel.
    const rulerOffset = await page.evaluate(() => {
      const scroller = document.querySelector('.tracks')!;
      const rulerRow = document.querySelector('.ruler-row')!;
      return rulerRow.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    });
    expect(rulerOffset).toBe(0);

    const dockGrid = dock(page).locator('.piano-roll-editor .dock-scroll > :first-child');
    const expectPagesAligned = async () => {
      for (const step of [16, 32]) {
        const [markerBox, cellBox, noteBox, gridBox] = await Promise.all([
          pageMarker(step).boundingBox(),
          row(page, 'Lead').locator('.step-cell').nth(step).boundingBox(),
          dock(page).locator(`.piano-roll-editor .note[data-start="${step}"]`).boundingBox(),
          dockGrid.boundingBox(),
        ]);
        if (!markerBox || !cellBox || !noteBox || !gridBox) throw new Error(`step ${step + 1} must be measurable everywhere`);
        // The rows keep their page gap; the ruler and the roll honour it.
        expect(Math.abs(markerBox.x - cellBox.x), `ruler page mark at step ${step + 1}`).toBeLessThan(1);
        expect(Math.abs(markerBox.x - noteBox.x), `roll note at step ${step + 1}`).toBeLessThan(1);
        // The roll's column for this step: step pitches plus one page gap per page.
        expect(Math.abs(markerBox.x - (gridBox.x + stepToX(step, STEP_GEOMETRY))), `roll column ${step + 1}`).toBeLessThan(1);
      }
      // The page gap is really there in the rows: 8px more than the 3px cell gap.
      const [last, first] = await Promise.all([
        row(page, 'Lead').locator('.step-cell').nth(15).boundingBox(),
        row(page, 'Lead').locator('.step-cell').nth(16).boundingBox(),
      ]);
      expect(Math.round(first!.x - (last!.x + last!.width))).toBe(3 + 8);
    };
    await expectPagesAligned();

    // The velocity lane sits on the same columns: bar 17 (after the first
    // page gap) and bar 33 (after the second) start where their cells start.
    await row(page, 'Lead').locator('.velocity-toggle').click();
    const lane = row(page, 'Lead').locator('.velocity-lane');
    for (const step of [0, 16, 32]) {
      const bar = lane.locator(`.velocity-step[data-step="${step}"] .velocity-bar`);
      await expect(bar).toBeVisible();
      const [barBox, cellBox] = await Promise.all([
        bar.boundingBox(),
        row(page, 'Lead').locator('.step-cell').nth(step).boundingBox(),
      ]);
      expect(Math.abs(barBox!.x - cellBox!.x), `velocity bar ${step + 1}`).toBeLessThan(1);
      expect(Math.abs(barBox!.width - cellBox!.width), `velocity bar ${step + 1} width`).toBeLessThan(1);
    }
    const [laneLast, rowLast] = await Promise.all([
      lane.locator('.velocity-step[data-step="47"]').boundingBox(),
      row(page, 'Lead').locator('.step-cell').nth(47).boundingBox(),
    ]);
    expect(Math.abs(laneLast!.x - rowLast!.x), 'velocity step 48').toBeLessThan(1);
    await row(page, 'Lead').locator('.velocity-toggle').click();

    // The strip ends where the last cell ends.
    const [rulerBox, lastCell, firstCell] = await Promise.all([
      ruler.boundingBox(),
      row(page, 'Lead').locator('.step-cell').nth(47).boundingBox(),
      row(page, 'Lead').locator('.step-cell').nth(0).boundingBox(),
    ]);
    expect(Math.abs(rulerBox!.x - firstCell!.x)).toBeLessThan(1);
    expect(Math.abs(rulerBox!.x + rulerBox!.width - (lastCell!.x + lastCell!.width))).toBeLessThan(1);

    // Dragging steps 17-20 sets a region whose edges are those cells' edges.
    const y = rulerBox!.y + rulerBox!.height / 2;
    const cellX = async (step: number) => (await row(page, 'Lead').locator('.step-cell').nth(step).boundingBox())!;
    const [from, to] = [await cellX(16), await cellX(19)];
    await page.mouse.move(from.x + 10, y);
    await page.mouse.down();
    await page.mouse.move(to.x + 10, y, { steps: 4 });
    await page.mouse.up();
    await expect(ruler).toHaveClass(/\bhas-loop\b/);
    await expect(ruler).toHaveAttribute('title', 'Loop: steps 17-20 (double-click to clear)');
    const regionBox = await ruler.locator('.loop-region').boundingBox();
    expect(Math.abs(regionBox!.x - from.x)).toBeLessThan(1);
    expect(Math.abs(regionBox!.x + regionBox!.width - (to.x + to.width))).toBeLessThan(1);

    // Horizontal scroll moves the strip with the cells; the spacer stays pinned.
    const spacer = page.locator('.ruler-spacer');
    const spacerBefore = await spacer.boundingBox();
    await tracks.evaluate(el => { el.scrollLeft = 200; });
    await expect.poll(() => tracks.evaluate(el => el.scrollLeft)).toBe(200);
    await expectPagesAligned();
    const spacerAfter = await spacer.boundingBox();
    expect(Math.abs(spacerAfter!.x - spacerBefore!.x)).toBeLessThan(1);

    await ruler.dblclick({ position: { x: 700, y: 12 } });
    await expect(ruler).not.toHaveClass(/\bhas-loop\b/);
  });
});

test.describe('Piano roll dock: Step and Track panes', () => {
  test('Shift+click on a bar opens the Step pane and marks its column; Track keeps the roll\'s place', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await openRoll(page, 'Lead');
    await expect(paneChip(page, 'Notes')).toHaveAttribute('aria-pressed', 'true');

    // Bars take no pointer events (one hit layer computes step and pitch), so
    // click through the bar at its position.
    await dock(page).locator('.piano-roll-editor .note[data-start="4"]').click({ modifiers: ['Shift'], force: true });
    await expect(dock(page)).toHaveAttribute('data-pane', 'step');
    await expect(stepPicker(page)).toHaveValue('4');
    await expect(dock(page).locator('.piano-roll-editor .sel-col')).toBeVisible();
    // The row cell carries the same selection.
    await expect(row(page, 'Lead').locator('.step-cell').nth(4)).toHaveClass(/\bselected\b/);

    // The picker moves to any step, active or not, without leaving the pane.
    await stepPicker(page).selectOption({ value: '6' });
    await expect(row(page, 'Lead').locator('.step-cell').nth(6)).toHaveClass(/\bselected\b/);
    await expect(tools(page).getByRole('button', { name: 'Activate' })).toBeVisible();
    await tools(page).getByRole('button', { name: 'Activate' }).click();
    await expect(row(page, 'Lead').locator('.step-cell').nth(6)).toHaveClass(/\bactive\b/);
    await expect(tools(page).getByRole('button', { name: 'Deactivate' })).toBeVisible();

    // Track's details take the body. The roll stays mounted under them, out
    // of sight and reach, and comes back where it was: same height, same scroll.
    const scroller = dock(page).locator('.piano-roll-editor .dock-scroll');
    const before = await Promise.all([dock(page).boundingBox(), scroller.evaluate(el => el.scrollTop)]);
    await paneChip(page, 'Track').click();
    await expect(details(page)).toBeVisible();
    await expect(dock(page).locator('.piano-roll-editor')).toBeHidden();
    await expect(dock(page).locator('.dock-roll')).toHaveAttribute('inert', '');
    await expect(row(page, 'Lead').locator('.step-cell.selected')).toHaveCount(0);
    expect((await dock(page).boundingBox())!.height).toBeCloseTo(before[0]!.height, 1);
    await paneChip(page, 'Notes').click();
    await expect(dock(page).locator('.piano-roll-editor')).toBeVisible();
    expect(await scroller.evaluate(el => el.scrollTop)).toBe(before[1]);
    expect((await dock(page).boundingBox())!.height).toBeCloseTo(before[0]!.height, 1);
  });

  test('a drum track docks from Shift+click with Step, no Notes and no roll', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await row(page, 'Kick').locator('.step-cell').nth(8).click({ modifiers: ['Shift'] });

    await expect(dock(page)).toHaveClass(/\bopen\b/);
    await expect(dock(page).locator('.dock-track-tab.active')).toHaveText('Kick');
    await expect(dock(page)).toHaveAttribute('data-pane', 'step');
    await expect(paneChip(page, 'Notes')).toBeDisabled();
    await expect(details(page).locator('.dock-no-pitch')).toContainText('A drum hit has no notes to draw');
    // The body keeps the compact roll's height, so a drum's dock is no shorter.
    expect((await details(page).boundingBox())!.height).toBeCloseTo(252, 0);
    await expect(dock(page).locator('.piano-roll-editor')).toHaveCount(0);
    // A drum row keeps its Notes box in place, disabled.
    await expect(row(page, 'Kick').locator('.expand-toggle')).toBeDisabled();

    await paneChip(page, 'Track').click();
    await expect(tools(page).getByText('Transpose')).toHaveCount(0);
    await details(page).getByRole('button', { name: 'Rotate pattern right' }).click();
    await expect(row(page, 'Kick').locator('.step-cell.active')).toHaveCount(2);
    await expect(row(page, 'Kick').locator('.step-cell').nth(1)).toHaveClass(/\bactive\b/);
    await expect(row(page, 'Kick').locator('.step-cell').nth(9)).toHaveClass(/\bactive\b/);
  });

  test('the Track pane holds the row controls and stays on screen while the grid scrolls', async ({ page, request }) => {
    const wide = [
      track('lead', 'Lead', 'synth:lead', [0, 4, 8, 40], 64),
      track('bell', 'Bell', 'tone:fm-bell', [2], 64),
    ];
    await openSession(page, request, wide);
    await pitchToggle(page, 'Lead').click();
    await expectDocked(page, 'Lead');
    await paneChip(page, 'Track').click();

    // The toolbar: Transpose, View, State, Pattern and Name, on one 48px line.
    await expect(tools(page).locator('.dock-tool-label')).toHaveText(['Transpose', 'View', 'State', 'Pattern', 'Name']);
    expect((await tools(page).boundingBox())!.height).toBe(48);
    await expect(tools(page).getByRole('group', { name: 'Pattern' }).getByRole('button')).toHaveText(['Copy', 'Clear', 'Delete']);
    // Each acts on the docked track's row.
    await expect(tools(page).getByTestId('dock-transpose-value')).toHaveText('+0');
    await tools(page).getByRole('button', { name: 'Transpose up a semitone' }).click();
    await expect(tools(page).getByTestId('dock-transpose-value')).toHaveText('+1');
    await expect(page.getByTestId('track-transpose-lead')).toHaveText('+1');
    await tools(page).getByRole('button', { name: 'Mute Lead' }).click();
    await expect(tools(page).getByRole('button', { name: 'Mute Lead' })).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 'Lead').locator('.mute-button')).toHaveClass(/\bactive\b/);
    await tools(page).getByRole('button', { name: 'Velocity lane' }).click();
    await expect(tools(page).getByRole('button', { name: 'Velocity lane' })).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 'Lead').locator('.velocity-toggle')).toHaveAttribute('aria-expanded', 'true');
    await tools(page).getByRole('button', { name: 'Velocity lane' }).click();
    await expect(row(page, 'Lead').locator('.velocity-toggle')).toHaveAttribute('aria-expanded', 'false');

    // The body: the instrument, step count and pattern tools.
    // The track is named Lead; its instrument is the catalogue's Classic.
    await expect(details(page).getByTestId('dock-instrument-name')).toHaveText('Classic');
    await expect(details(page).locator('.step-count-trigger')).toBeVisible();
    // The instrument is information: nothing in the dock changes it.
    await expect(dock(page).getByRole('button', { name: /instrument|change/i })).toHaveCount(0);
    await expect(dock(page).locator('.sample-picker')).toHaveCount(0);
    await expect(details(page).locator('.pattern-tools-panel')).toBeVisible();
    // FM parameters only for an FM track.
    await expect(details(page).locator('.fm-slider')).toHaveCount(0);
    await dock(page).locator('.dock-track-tab', { hasText: 'Bell' }).click();
    await expect(details(page).locator('.fm-slider')).toHaveCount(2);
    // No panel opened between the rows.
    await expect(page.locator('.track-row-wrapper .pattern-tools-panel, .track-row-wrapper .fm-controls-panel')).toHaveCount(0);

    // The toolbar is sticky-left and sized to the scroller, like the header.
    const tracks = page.locator('.tracks');
    const before = await tools(page).boundingBox();
    await tracks.evaluate(el => { el.scrollLeft = 400; });
    await expect.poll(() => tracks.evaluate(el => el.scrollLeft)).toBe(400);
    const [after, scroller] = await Promise.all([tools(page).boundingBox(), tracks.boundingBox()]);
    expect(Math.abs(after!.x - before!.x)).toBeLessThan(1);
    expect(after!.x).toBeGreaterThanOrEqual(scroller!.x - 1);
    expect(after!.x + after!.width).toBeLessThanOrEqual(scroller!.x + scroller!.width + 1);
    // So are the details: they stay over the visible width, not the grid's.
    const detailsBox = await details(page).boundingBox();
    expect(Math.abs(detailsBox!.x - after!.x)).toBeLessThan(1);
    expect(Math.abs(detailsBox!.width - after!.width)).toBeLessThan(1);

    // Rename closes the dock and edits the name on the row.
    await tools(page).getByRole('button', { name: 'Rename' }).click();
    await expectClosed(page);
    await expect(page.locator('.track-name-input')).toBeFocused();
    await expect(page.locator('.track-name-input')).toHaveValue('Bell');
  });

  test('the step-count control in the Track pane changes the docked track', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await pitchToggle(page, 'Bass').click();
    await expectDocked(page, 'Bass');
    await paneChip(page, 'Track').click();

    await expect(details(page).getByTestId('dock-step-length')).toHaveText('1 bar');
    await details(page).locator('.step-count-trigger').click();
    // Issue #118: a step is a sixteenth, so each count is named by its length.
    const menu = page.getByRole('listbox');
    await expect(menu.locator('.dropdown-category-label')).toHaveText(['Standard', 'Groups of 3', 'Odd lengths']);
    await expect(menu.getByRole('option', { name: /^12\b/ })).toContainText('3/4');
    await expect(menu.getByRole('option', { name: /^5\b/ })).toContainText('5/16');
    await expect(menu).not.toContainText(/triplet|-let|trap/i);
    await page.getByRole('option', { name: /^32\b/ }).click();
    await expect(details(page).getByTestId('dock-step-length')).toHaveText('2 bars');
    await expect(row(page, 'Bass').locator('.step-cell')).toHaveCount(32);
    await expect(row(page, 'Lead').locator('.step-cell')).toHaveCount(16);
  });

  test('a published session shows the panes read-only', async ({ page, request }) => {
    await page.setViewportSize(DESKTOP);
    const { id } = await createSessionWithRetry(request, { tracks: threeTracks, tempo: 120, swing: 0, version: 1 });
    const published = await request.post(`${API_BASE}/api/sessions/${id}/publish`);
    expect(published.status()).toBe(201);
    const { id: publishedId } = await published.json();
    await page.goto(`${API_BASE}/s/${publishedId}`);
    await expect(page.locator('.track-row-wrapper')).toHaveCount(3, { timeout: 10000 });

    await pitchToggle(page, 'Lead').click();
    await expect(dock(page)).toHaveClass(/\bread-only\b/);
    await paneChip(page, 'Track').click();
    const controls = dock(page).locator('.dock-tools button, .dock-details button, .dock-details input');
    expect(await controls.count()).toBeGreaterThan(10);
    for (const control of await controls.all()) await expect(control).toBeDisabled();
    // The instrument is a readout, as it is in a session that can be edited.
    await expect(details(page).getByTestId('dock-instrument-name')).toHaveText('Classic');

    await paneChip(page, 'Step').click();
    await expect(tools(page).locator('.dock-pane-hint')).toBeVisible();
  });

  test('rows brought into view stop clear of the loop ruler and the pinned dock', async ({ page, request }) => {
    const many = Array.from({ length: 10 }, (_, index) => index % 2 === 0
      ? track(`lead-${index}`, `Lead ${index}`, 'synth:lead')
      : track(`kick-${index}`, `Kick ${index}`, 'kick'));
    await openSession(page, request, many);
    await openRoll(page, 'Lead 0');
    const edges = (name: string) => page.evaluate((rowName) => {
      const rect = (element: Element) => element.getBoundingClientRect();
      const wrapper = [...document.querySelectorAll('.track-row-wrapper')]
        .find(candidate => candidate.querySelector('.track-name')?.textContent === rowName)!;
      return {
        row: [rect(wrapper).top, rect(wrapper).bottom],
        rulerBottom: rect(document.querySelector('.ruler-row')!).bottom,
        dockTop: rect(document.querySelector('#editor-dock')!).top,
      };
    }, name);

    // Keyboard focus on the last row: it is scrolled above the dock, not under it.
    await row(page, 'Kick 9').locator('.mute-button').focus();
    await expect.poll(async () => { const at = await edges('Kick 9'); return at.dockTop - at.row[1]; }).toBeGreaterThanOrEqual(0);
    // And back on the first: below the loop ruler, not behind it.
    await row(page, 'Lead 0').locator('.mute-button').focus();
    await expect.poll(async () => { const at = await edges('Lead 0'); return at.row[0] - at.rulerBottom; }).toBeGreaterThanOrEqual(0);
    await expect.poll(async () => { const at = await edges('Lead 0'); return at.dockTop - at.row[1]; }).toBeGreaterThanOrEqual(0);
  });

  test('every pane\'s toolbar is one 48px line; Notes holds insertion volume and the loop as numbers', async ({ page, request }) => {
    await openSession(page, request, threeTracks);
    await openRoll(page, 'Lead');
    await unfoldRoll(page);
    await expect(tools(page).locator('.dock-tool-label')).toHaveText(['Ghosts', 'Insertion volume', 'View', 'Fold', 'Loop']);
    const toolbarHeights: number[] = [];
    for (const pane of ['Notes', 'Step', 'Track', 'Notes']) {
      await paneChip(page, pane).click();
      toolbarHeights.push((await tools(page).boundingBox())!.height);
    }
    expect(toolbarHeights).toEqual([48, 48, 48, 48]);

    // Insertion volume: a new note takes it, and its row cell shows the level.
    await tools(page).getByRole('slider', { name: 'Insertion volume' }).fill('50');
    // G4 is in the session's scale (C minor pentatonic), so the lock does not move it.
    await clickRoll(page, 10, 67);
    await expect(dock(page).locator('.piano-roll-editor .note[data-start="10"]')).toHaveAttribute('data-midi', '67');
    expect(await row(page, 'Lead').locator('.step-cell').nth(10).evaluate(el => el.style.getPropertyValue('--note-velocity'))).toBe('0.5');

    // The loop as numbers: the ruler and the roll show the same region.
    const start = tools(page).getByRole('spinbutton', { name: 'Loop start' });
    const end = tools(page).getByRole('spinbutton', { name: 'Loop end' });
    await expect(tools(page).getByRole('button', { name: 'Clear loop' })).toBeDisabled();
    await start.fill('5');
    await start.press('Enter');
    await end.fill('8');
    await end.press('Tab');
    await expect(page.locator('.loop-ruler')).toHaveClass(/\bhas-loop\b/);
    await expect(dock(page).locator('.piano-roll-editor .loop-shade')).toHaveCount(2);
    await expect(start).toHaveValue('5');
    await expect(end).toHaveValue('8');
    // An end before the start is held to the two-step minimum.
    await end.fill('2');
    await end.press('Enter');
    await expect(end).toHaveValue('6');
    await tools(page).getByRole('button', { name: 'Clear loop' }).click();
    await expect(page.locator('.loop-ruler')).not.toHaveClass(/\bhas-loop\b/);
    await expect(start).toHaveValue('1');
    await expect(end).toHaveValue('16');
  });

  test('the keyboard cursor edits the roll, and its keys reach nothing else', async ({ page, request }) => {
    await openSession(page, request, [
      track('lead', 'Lead', 'synth:lead', [0, 4], 64),
      track('kick', 'Kick', 'kick', [0, 8]),
    ]);
    await openRoll(page, 'Lead');
    await unfoldRoll(page);
    const hit = dock(page).locator('.piano-roll-editor .hit');
    const cursor = dock(page).getByTestId('roll-cursor');
    await hit.focus();
    await expect(cursor).toHaveAttribute('data-step', '0');
    await expect(cursor).toHaveAttribute('data-midi', '60');

    // Arrows move it; the status strip says where it is.
    await page.keyboard.press('ArrowRight');
    for (let semitone = 0; semitone < 3; semitone += 1) await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('dock-status')).toContainText('Lead · Step 2 · D#4 · empty');
    // Enter places a note there (D#4 is in the session's scale); Enter again silences it.
    await page.keyboard.press('Enter');
    await expect(dock(page).locator('.piano-roll-editor .note[data-start="1"]')).toHaveAttribute('data-midi', '63');
    await page.keyboard.press('Enter');
    await expect(dock(page).locator('.piano-roll-editor .note[data-start="1"]')).toHaveCount(0);

    // Space plays the pitch and Delete erases a note: neither starts the
    // transport nor deletes a track.
    await page.keyboard.press('Home');
    for (let semitone = 0; semitone < 3; semitone += 1) await page.keyboard.press('ArrowDown');
    await page.keyboard.press(' ');
    await page.keyboard.press('Delete');
    await expect(dock(page).locator('.piano-roll-editor .note[data-start="0"]')).toHaveCount(0);
    await expect(page.locator('.track-row-wrapper')).toHaveCount(2);
    await expect(page.locator('.step-cell.playing')).toHaveCount(0);
    await expect(row(page, 'Lead').locator('.step-cell.active')).toHaveCount(1);

    // End reveals the last step inside the scroller, clear of the key column.
    await page.keyboard.press('End');
    await expect(cursor).toHaveAttribute('data-step', '63');
    await expect.poll(async () => {
      const [mark, scroller] = await Promise.all([cursor.boundingBox(), page.locator('.tracks').boundingBox()]);
      return mark!.x + mark!.width <= scroller!.x + scroller!.width + 0.5;
    }).toBe(true);
    await page.keyboard.press('Home');
    await expect.poll(async () => {
      const [mark, keys] = await Promise.all([cursor.boundingBox(), dock(page).locator('.piano-roll-editor__left').boundingBox()]);
      return mark!.x - (keys!.x + keys!.width);
    }).toBeGreaterThanOrEqual(0);

    // Shift+Enter discloses the step.
    await page.keyboard.press('Shift+Enter');
    await expect(dock(page)).toHaveAttribute('data-pane', 'step');
    await expect(stepPicker(page)).toHaveValue('0');
  });

  test('text shares a centre line: the ruler, the folded keys and every toolbar', async ({ page, request }) => {
    const lead = track('lead', 'Lead', 'synth:lead', [0, 1, 4]);
    lead.parameterLocks[1] = { tie: true };
    await openSession(page, request, [lead, track('kick', 'Kick', 'kick', [0, 8]), track('bass', 'Bass', 'synth:bass', [2, 6])]);
    /** The vertical centre of an element's own text, in px from the top of the page. */
    const textCentre = (selector: string) => page.locator(selector).first().evaluate((element) => {
      const node = [...element.childNodes].find(child => child.nodeType === Node.TEXT_NODE && child.textContent!.trim())!;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });

    // "Loop" is on the bar numbers' line, not the middle of its taller box.
    expect(Math.abs(await textCentre('.ruler-spacer') - await textCentre('.ruler-marker.page .marker-label'))).toBeLessThanOrEqual(1);

    // Folded, a key's name and the label of a bar on its row share the row's centre.
    await openRoll(page, 'Lead');
    await expect(dock(page).locator('.piano-roll-editor--folded')).toBeVisible();
    const [keyLabel, barLabel] = await Promise.all([
      textCentre('.piano-roll-editor .key.folded[data-midi="60"] .lbl'),
      textCentre('.piano-roll-editor .note[data-start="0"]'),
    ]);
    expect(Math.abs(keyLabel - barLabel)).toBeLessThanOrEqual(0.5);

    // Every text run and icon on a toolbar line sits on that line's centre,
    // in every pane, and so do the header's and the status strip's.
    const spread = (selector: string) => dock(page).locator(selector).evaluate((line) => {
      const centres: number[] = [];
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement!;
        if (!node.textContent!.trim() || parent.closest('select')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.height > 0) centres.push(rect.top + rect.height / 2);
      }
      for (const icon of line.querySelectorAll('svg')) {
        const rect = icon.getBoundingClientRect();
        if (rect.height > 0) centres.push(rect.top + rect.height / 2);
      }
      return { count: centres.length, spread: Math.max(...centres) - Math.min(...centres) };
    });
    // The lock controls slide in when the Step pane shows them: measure at rest.
    const settled = () => dock(page).evaluate(el => Promise.all(el.getAnimations({ subtree: true })
      .filter(animation => Number.isFinite(animation.effect?.getTiming().iterations))
      .map(animation => animation.finished.catch(() => undefined))));
    for (const pane of ['Notes', 'Step', 'Track']) {
      await paneChip(page, pane).click();
      if (pane === 'Step') await stepPicker(page).selectOption({ value: '1' });
      await settled();
      const line = await spread('.dock-pane');
      expect(line.count, pane).toBeGreaterThan(4);
      expect(line.spread, pane).toBeLessThanOrEqual(1);
    }
    expect((await spread('.dock-head')).spread).toBeLessThanOrEqual(1);
    await paneChip(page, 'Notes').click();
    expect((await spread('.dock-status')).spread).toBeLessThanOrEqual(1);
  });

  test('Tall and Compact refit the comparison to the body they leave', async ({ page, request }) => {
    // An octave: 13 pitches and two rows of padding either side is 17 rows.
    const lead = track('lead', 'Lead', 'synth:lead', [0, 4]);
    lead.parameterLocks[4] = { pitch: 12 };
    await openSession(page, request, [lead, track('bass', 'Bass', 'synth:bass', [2, 6])]);
    await openRoll(page, 'Lead');
    await unfoldRoll(page);
    const rowHeight = () => dock(page).locator('.piano-roll-editor')
      .evaluate(el => parseFloat(el.style.getPropertyValue('--pitch-row-height')));
    // 17 rows of 18px do not fit the compact body, so the roll opened tall, unsqueezed.
    await expect.poll(() => rollHeight(page)).toBe(432);
    expect(await rowHeight()).toBe(18);

    // A detent change is a Fit event: once the body has settled, the 17 rows
    // share whatever height it has, fractionally.
    await dock(page).getByRole('button', { name: 'Compact' }).click();
    await expect.poll(() => rollHeight(page)).toBe(252);
    await expect.poll(rowHeight).toBeCloseTo(252 / 17, 3);
    await dock(page).getByRole('button', { name: 'Tall' }).click();
    await expect.poll(() => rollHeight(page)).toBe(432);
    await expect.poll(rowHeight).toBeCloseTo(432 / 17, 3);
    // A manual zoom then holds: 25.4px steps down to the 24px stop.
    await tools(page).getByRole('button', { name: 'Zoom out' }).click();
    expect(await rowHeight()).toBe(24);
    await expect(page.getByTestId('dock-status')).toContainText('Showing Lead at 24px per row.');
  });
});

/**
 * Pitch guardrails, moved from the retired chromatic-grid.spec.ts: scale lock
 * constrains new notes but never hides a note, the key's root and fifth are
 * marked, pitches beyond the instrument stay visible and are marked, and a
 * click places a note.
 */
test.describe('Piano roll dock: scale, key and range', () => {
  function pianoTrack(locks: Array<[number, number]>) {
    const steps = Array(128).fill(false);
    const parameterLocks = Array(128).fill(null);
    for (const [step, pitch] of locks) {
      steps[step] = true;
      parameterLocks[step] = { pitch };
    }
    return {
      id: 'piano', name: 'Piano', sampleId: 'sampled:piano', steps, parameterLocks,
      volume: 1, muted: false, soloed: false, transpose: 0, stepCount: 16,
    };
  }

  async function openPianoSession(
    page: Page,
    request: Parameters<typeof createSessionWithRetry>[0],
    locks: Array<[number, number]>,
    scale?: { root: string; scaleId: string; locked: boolean },
  ) {
    await page.setViewportSize(DESKTOP);
    const { id } = await createSessionWithRetry(request, {
      tracks: [pianoTrack(locks)],
      tempo: 120,
      swing: 0,
      ...(scale ? { scale } : {}),
      version: 1,
    });
    await page.goto(`${API_BASE}/s/${id}`);
    await expect(page.locator('.track-row-wrapper')).toHaveCount(1, { timeout: 10000 });
    await waitForCollaborationReady(page);
    await openRoll(page, 'Piano');
  }

  const key = (page: Page, midi: number) => dock(page).locator(`.piano-roll-editor .key[data-midi="${midi}"]`);
  const note = (page: Page, start: number) => dock(page).locator(`.piano-roll-editor .note[data-start="${start}"]`);

  /** A session whose scale lock is off: the roll opens chromatic. */
  const unlocked = { root: 'C', scaleId: 'minor-pentatonic', locked: false };

  test('shows notes at any pitch, key intervals or not (guardrail #1)', async ({ page, request }) => {
    await openPianoSession(page, request, [[0, -8], [1, -9], [2, -10], [3, -11]]);
    for (const [step, pitch] of [[0, -8], [1, -9], [2, -10], [3, -11]]) {
      await expect(note(page, step)).toHaveAttribute('data-midi', String(60 + pitch));
    }
  });

  test('scale lock marks out-of-scale rows, keeps old notes, snaps new ones', async ({ page, request }) => {
    await openPianoSession(page, request, [[0, 0], [1, 1], [2, 3], [3, 7]], {
      root: 'C', scaleId: 'major', locked: true,
    });
    await expect(page.locator('.scale-selector')).toHaveClass(/locked/);
    // The lock folds the roll to the scale by default; unfolded, every row is
    // there and the ones out of the scale are marked.
    await unfoldRoll(page);

    // C# and D# are out of C major: their rows are marked, their notes stay.
    await expect(key(page, 61)).toHaveClass(/\bscale-out\b/);
    await expect(key(page, 63)).toHaveClass(/\bscale-out\b/);
    await expect(key(page, 60)).not.toHaveClass(/\bscale-out\b/);
    await expect(note(page, 1)).toHaveAttribute('data-midi', '61');
    await expect(note(page, 2)).toHaveAttribute('data-midi', '63');

    // Click-to-place: a click on the C# row lands on C, the nearest in-scale pitch.
    await clickRoll(page, 6, 61);
    await expect(note(page, 6)).toHaveAttribute('data-midi', '60');
    await expect(row(page, 'Piano').locator('.step-cell').nth(6)).toHaveClass(/\bactive\b/);

    // Unlocking clears the marks; locking again restores them.
    await page.locator('.scale-lock-btn').click();
    await expect(key(page, 61)).not.toHaveClass(/\bscale-out\b/);
    await page.locator('.scale-lock-btn').click();
    await expect(key(page, 61)).toHaveClass(/\bscale-out\b/);
  });

  test('marks the root and fifth of the session key', async ({ page, request }) => {
    await openPianoSession(page, request, [[0, 0]], { root: 'D', scaleId: 'major', locked: false });
    await expect(key(page, 62)).toHaveClass(/\broot\b/);
    await expect(key(page, 69)).toHaveClass(/\bfifth\b/);
    await expect(key(page, 60)).not.toHaveClass(/\broot\b/);
  });

  test('opens tall on its own when the part does not fit the compact roll, and stays in view', async ({ page, request }) => {
    // MIDI 60 to 80 with two rows of padding each end is 25 rows: 450px at
    // 18px a row, more than the compact 252px. Unlocked, so the roll is
    // chromatic.
    await openPianoSession(page, request, [[0, 20], [1, 0]], unlocked);
    await expect.poll(() => rollHeight(page)).toBe(432);
    await expect(dock(page).getByRole('button', { name: 'Compact' })).toHaveAttribute('aria-pressed', 'true');
    // The whole of the taller dock was brought into view, not the compact one
    // it was for a moment.
    await expect.poll(() => dock(page).evaluate(el => Math.round(el.getBoundingClientRect().bottom * 10) / 10))
      .toBeLessThanOrEqual(DESKTOP.height);
    await expect(dock(page).locator('.dock-head')).toBeInViewport({ ratio: 1 });
    // Both notes are on screen, at the default 18px a row.
    for (const step of [0, 1]) await expect(note(page, step)).toBeInViewport({ ratio: 1 });
    expect(await note(page, 0).evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(14, 1);
    // Nothing lowers it again but the button.
    await paneChip(page, 'Track').click();
    await paneChip(page, 'Notes').click();
    expect(await rollHeight(page)).toBe(432);
  });

  test('shows every pitch a track can sound and takes no note where it cannot reach', async ({ page, request }) => {
    await openPianoSession(page, request, [[0, 0]], unlocked);
    const roll = dock(page).locator('.piano-roll-editor');
    // C0 to C8: 97 rows and keys.
    await expect(roll.locator('.grid .row')).toHaveCount(97);
    await expect(roll.locator('.keycol .key')).toHaveCount(97);
    // At transpose 0 a pitch lock reaches C2 to C6; the rows beyond are marked.
    await expect(roll.locator('.row[data-midi="84"]')).not.toHaveClass(/\bunwritable\b/);
    await expect(roll.locator('.row[data-midi="85"]')).toHaveClass(/\bunwritable\b/);
    await expect(roll.locator('.row.unwritable')).toHaveCount(48);

    // A click out of reach writes nothing; a click on the last row in reach does.
    await clickRoll(page, 3, 90);
    await expect(row(page, 'Piano').locator('.step-cell.active')).toHaveCount(1);
    await clickRoll(page, 3, 84);
    await expect(note(page, 3)).toHaveAttribute('data-midi', '84');
    await expect(row(page, 'Piano').locator('.step-cell').nth(3).locator('[data-testid="step-pitch-badge"]')).toHaveText('↑24');
  });

  test('folds to the scale under the lock and to the pitches in use on request, never hiding a note', async ({ page, request }) => {
    // C4, C#4 (out of C minor pentatonic), G4 and C5.
    await openPianoSession(page, request, [[0, 0], [2, 1], [4, 7], [6, 12]]);
    const roll = dock(page).locator('.piano-roll-editor');
    const rows = roll.locator('.grid .row');
    const shown = () => rows.evaluateAll(els => els.map(el => Number(el.getAttribute('data-midi'))));
    const rowHeights = () => rows.evaluateAll(els => [...new Set(els.map(el => el.getBoundingClientRect().height))]);

    // The lock is on, so the roll opens folded to the scale: its 41 rows and
    // the one row that holds an out-of-scale note.
    await expect(foldChip(page, 'Scale')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(42);
    expect(await shown()).toContain(61);
    await expect(note(page, 2)).toHaveAttribute('data-midi', '61');
    await expect(note(page, 2)).toBeInViewport({ ratio: 1 });
    await expect(dock(page).locator('.dock-status').getByRole('status')).toContainText('folded to the scale (42 rows)');
    // The keyboard is one labelled bar per row, as wide as the key column.
    const [keyBox, column] = await Promise.all([key(page, 60).boundingBox(), roll.locator('.keycol').boundingBox()]);
    expect(keyBox!.width).toBeCloseTo(column!.width, 0);
    await expect(key(page, 60)).toHaveText('C4');

    // Used: four pitches, four rows, as tall as 36px so the cells are square.
    await foldChip(page, 'Used').click();
    await expect(rows).toHaveCount(4);
    expect(await shown()).toEqual([72, 67, 61, 60]);
    await expect.poll(rowHeights).toEqual([36]);
    await expect(foldChip(page, 'Scale')).toHaveAttribute('aria-pressed', 'false');
    for (const step of [0, 2, 4, 6]) await expect(note(page, step)).toBeInViewport({ ratio: 1 });
    // A bar is 14/18 of its row: 28px here.
    expect(await note(page, 0).evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(28, 1);
    // A fold never shrinks the dock: it stays the height it opened at.
    expect(await rollHeight(page)).toBe(252);

    // A click lands on the fold's rows: the second row is G4.
    await clickRoll(page, 9, 67);
    await expect(note(page, 9)).toHaveAttribute('data-midi', '67');

    // Pressing the fold that is on unfolds: all 97 rows at the default 18px.
    await foldChip(page, 'Used').click();
    await expect(rows).toHaveCount(97);
    await expect.poll(rowHeights).toEqual([18]);
    for (const step of [0, 2, 4, 6, 9]) await expect(note(page, step)).toBeVisible();
  });

  test('zooms through its stops around the centre and fits the part fractionally', async ({ page, request }) => {
    await openPianoSession(page, request, [[0, 0], [4, 16]], unlocked);
    const roll = dock(page).locator('.piano-roll-editor');
    const rowHeight = () => roll.locator('.grid .row').first().evaluate(el => el.getBoundingClientRect().height);
    const zoomIn = tools(page).getByRole('button', { name: 'Zoom in' });
    const zoomOut = tools(page).getByRole('button', { name: 'Zoom out' });
    expect(await rowHeight()).toBe(18);

    // The row at the middle of the body stays there through a zoom.
    const centreMidi = () => roll.evaluate((el) => {
      const scroller = el.querySelector('.dock-scroll')!;
      const box = scroller.getBoundingClientRect();
      const rows = Array.from(el.querySelectorAll<HTMLElement>('.grid .row'));
      const middle = box.top + box.height / 2;
      const at = rows.find((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top <= middle && middle < rect.bottom;
      });
      return Number(at?.getAttribute('data-midi'));
    });
    const before = await centreMidi();
    await zoomIn.click();
    await expect.poll(rowHeight).toBe(24);
    expect(Math.abs(await centreMidi() - before)).toBeLessThanOrEqual(1);
    await zoomIn.click();
    await expect.poll(rowHeight).toBe(36);
    await expect(zoomIn).toBeDisabled();

    // Down through the stops: 24, 18, 12, then the overview at 9.
    for (const stop of [24, 18, 12, 9]) {
      await zoomOut.click();
      await expect.poll(rowHeight).toBe(stop);
    }
    await expect(roll).toHaveClass(/piano-roll-editor--overview/);
    // Keys, rows and bars all follow the one height; every row is still there.
    await expect(roll.locator('.grid .row')).toHaveCount(97);
    expect(await key(page, 61).evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(9, 1);
    expect(await note(page, 0).evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(7, 1);

    // Fit comparison: C4 to E5 with two rows of padding is 21 rows, and the
    // body is divided by that without rounding.
    await tools(page).getByRole('button', { name: 'Fit comparison' }).click();
    const body = await rollHeight(page);
    const fitted = Math.min(36, body / 21);
    // The roll sets the exact quotient; layout snaps it to 1/64px.
    await expect.poll(() => roll.evaluate(el => parseFloat((el as HTMLElement).style.getPropertyValue('--pitch-row-height'))))
      .toBeCloseTo(fitted, 4);
    expect(Number.isInteger(fitted)).toBe(false);
    expect(Math.abs(await rowHeight() - fitted)).toBeLessThan(1 / 32);
    for (const step of [0, 4]) await expect(note(page, step)).toBeInViewport({ ratio: 1 });
    await expect(dock(page).locator('.dock-status').getByRole('status')).toContainText('px per row');
  });

  test('keeps a note beyond the instrument visible and marks its row', async ({ page, request }) => {
    // The piano sample plays up to MIDI 78; MIDI 80 is beyond it.
    await openPianoSession(page, request, [[0, 20], [1, 0]]);
    await expect(note(page, 0)).toHaveAttribute('data-midi', '80');
    await expect(key(page, 80)).toHaveClass(/\bout\b/);
    await expect(key(page, 60)).not.toHaveClass(/\bout\b/);
    // The row's cell carries the same warning.
    await expect(row(page, 'Piano').locator('.step-cell').nth(0)).toHaveClass(/out-of-range/);
  });

  test('five clicks on a fresh session stay inside C minor pentatonic', async ({ page, request }) => {
    await openPianoSession(page, request, []);
    await expect(page.locator('.scale-selector')).toHaveClass(/locked/);
    await expect(page.locator('.scale-root-select')).toHaveValue('C');
    await expect(page.locator('.scale-type-select')).toHaveValue('minor-pentatonic');
    // Unfolded, so the clicks can aim at rows outside the scale.
    await unfoldRoll(page);

    const targets: Array<[number, number]> = [[0, 61], [1, 64], [2, 66], [3, 69], [4, 71]];
    for (const [step, midi] of targets) await clickRoll(page, step, midi);
    for (const [step] of targets) {
      const midi = Number(await note(page, step).getAttribute('data-midi'));
      expect([0, 3, 5, 7, 10]).toContain(((midi - 60) % 12 + 12) % 12);
    }
    await expect(row(page, 'Piano').locator('.step-cell.active')).toHaveCount(5);
  });
});
