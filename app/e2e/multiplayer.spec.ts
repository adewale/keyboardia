/**
 * Multiplayer E2E Tests
 *
 * Tests real-time collaboration between multiple browser contexts.
 * Each test creates independent browser sessions that connect
 * to the same Keyboardia session via WebSocket.
 *
 * Uses Playwright best practices with proper waits.
 *
 * Note: These tests require a real backend for WebSocket sync, so the whole
 * file skips under USE_MOCK_API. Once past that guard a backend is expected to
 * be present — an unreachable backend fails these tests rather than skipping
 * them, so a dead backend cannot produce a green run.
 *
 * @see specs/research/PLAYWRIGHT-TESTING.md
 */

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { parseMidi } from 'midi-file';
import type { Session } from '../src/shared/state';
import { BrowserContext, Page, type WebSocketRoute } from '@playwright/test';
import { test, expect, getBaseUrl, waitForAppReady, useMockAPI, waitForCollaborationReady } from './global-setup';
import { createSessionWithRetry } from './test-utils';
import { joinPair } from './session-delivery';
import { createE2EContext } from './browser-context';

// Multiplayer tests require real backend - WebSocket sync cannot be mocked
// across multiple browser contexts (each context has independent route mocks)
test.skip(useMockAPI, 'Multiplayer tests require real backend with WebSocket sync');

const baseUrl = getBaseUrl();

function drumKeys(bytes: Buffer): number[] {
  const notes = parseMidi(bytes).tracks.flatMap(events => events.flatMap(event =>
    event.type === 'noteOn' && event.velocity > 0 ? [event.noteNumber] : []));
  return [...new Set(notes)].sort((a, b) => a - b);
}

async function measureMix(page: Page): Promise<number[]> {
  const play = page.getByTestId('play-button');
  await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Stop');
  return page.evaluate(async () => {
    type Engine = {
      getAudioContext(): AudioContext;
      trackBusManager: { getOrCreateBus(id: string): { getOutputNode(): AudioNode } };
    };
    const engine = (window as unknown as { __audioEngine__: Engine }).__audioEngine__;
    const context = engine.getAudioContext();
    const taps = ['kick', 'snare'].map(id => {
      const output = engine.trackBusManager.getOrCreateBus(id).getOutputNode();
      const analyser = context.createAnalyser();
      analyser.fftSize = 32768;
      output.connect(analyser);
      return { output, analyser };
    });
    try {
      // Capture at least one 250ms pulse on the audio clock, even under load.
      const end = context.currentTime + 0.5;
      while (context.currentTime < end) await new Promise(resolve => setTimeout(resolve, 20));
      return taps.map(({ analyser }) => {
        const data = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(data);
        return data.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
      });
    } finally {
      for (const { output, analyser } of taps) output.disconnect(analyser);
    }
  });
}

test.describe('Multiplayer real-time sync', () => {
  let context1: BrowserContext;
  let context2: BrowserContext;
  let page1: Page;
  let page2: Page;
  let sessionId: string;

  test.beforeEach(async ({ browser, browserName, request }) => {
    // Create a fresh session for each test
    // This file already skips wholesale under USE_MOCK_API (see top), so by the
    // time we get here a real backend is expected. A session that still fails to
    // create after createSessionWithRetry's retries means the backend is broken
    // — that is a failure, not a reason to skip. The previous version caught the
    // error, called test.skip(true, 'Backend unavailable'), and every test in
    // the file then skipped itself again on `if (!sessionId)`, so a dead backend
    // produced an all-green run.
    const data = await createSessionWithRetry(request, {
      tracks: [
        {
          id: 'mp-test-track',
          name: 'Test',
          sampleId: 'kick',
          steps: Array(128).fill(false),
          parameterLocks: Array(128).fill(null),
          volume: 1,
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
    sessionId = data.id;
    expect(sessionId, 'backend returned a session with no id').toBeTruthy();

    // Create two independent browser contexts (simulating two users)
    context1 = await createE2EContext(browser, browserName);
    context2 = await createE2EContext(browser, browserName);
    page1 = await context1.newPage();
    page2 = await context2.newPage();
  });

  test.afterEach(async () => {
    await context1?.close();
    await context2?.close();
  });

  test('two clients can connect to the same session', async () => {
    // Both clients navigate to the session
    await Promise.all([
      page1.goto(`${baseUrl}/s/${sessionId}`),
      page2.goto(`${baseUrl}/s/${sessionId}`),
    ]);

    // Wait for both to load using proper waits
    await Promise.all([
      waitForAppReady(page1),
      waitForAppReady(page2),
    ]);

    // Both should show the track
    const trackRows1 = page1.locator('.track-row');
    const trackRows2 = page2.locator('.track-row');

    await expect(trackRows1).toHaveCount(1, { timeout: 10000 });
    await expect(trackRows2).toHaveCount(1, { timeout: 10000 });
  });

  test('step toggle syncs between clients', async () => {
    // Load both clients using proper waits
    await page1.goto(`${baseUrl}/s/${sessionId}`);
    await waitForAppReady(page1);

    await page2.goto(`${baseUrl}/s/${sessionId}`);
    await waitForAppReady(page2);

    // Find the first step cell in client 1
    const step0Client1 = page1.locator('.step-cell').first();
    const step0Client2 = page2.locator('.step-cell').first();

    // Verify both are visible
    await expect(step0Client1).toBeVisible({ timeout: 5000 });
    await expect(step0Client2).toBeVisible({ timeout: 5000 });

    // Verify both start as inactive
    await expect(step0Client1).not.toHaveClass(/active/);
    await expect(step0Client2).not.toHaveClass(/active/);

    // Click step 0 on client 1
    await step0Client1.click();

    // Verify client 1 shows it active (using web-first assertion)
    await expect(step0Client1).toHaveClass(/active/);

    // Verify client 2 received the update
    await expect(step0Client2).toHaveClass(/active/, { timeout: 5000 });

    console.log('[TEST] Step toggle synced successfully between clients');
  });

  test('tempo change syncs between clients', async () => {
    // Load both clients using proper waits
    await page1.goto(`${baseUrl}/s/${sessionId}`);
    await waitForAppReady(page1);

    await page2.goto(`${baseUrl}/s/${sessionId}`);
    await waitForAppReady(page2);

    // Use the visible desktop range controls. `.transport-value` belongs to
    // the mobile-only TransportBar and is intentionally hidden in this project.
    const tempoControl1 = page1.locator('#tempo');
    const tempoControl2 = page2.locator('#tempo');
    await expect(tempoControl1).toBeVisible({ timeout: 5000 });
    await expect(tempoControl2).toBeVisible({ timeout: 5000 });
    await expect(tempoControl1).toHaveValue('120');
    await expect(tempoControl2).toHaveValue('120');

    // A keyboard step fires the same React change path as pointer input while
    // keeping the expected value deterministic.
    await tempoControl1.press('ArrowUp');
    await expect(tempoControl1).toHaveValue('121');
    await expect(tempoControl2).toHaveValue('121', { timeout: 5000 });

    console.log('[TEST] Tempo change synced successfully between clients');
  });

  test('MCP swing matches the slider live and after reload', async () => {
    const client = new Client({ name: 'swing-control', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', baseUrl)));
    const range = page1.locator('#swing');
    const checkSwing = async (swing: number) => {
      await expect(page1.locator('#swing + .swing-value')).toHaveText(`${swing}%`);
      await expect(range).toHaveValue(String(swing));
    };
    try {
      await page1.goto(`${baseUrl}/s/${sessionId}`);
      await waitForCollaborationReady(page1);
      for (const swing of [62.5, 0.1]) {
        const result = await client.callTool({
          name: 'edit_session', arguments: { session_id: sessionId, edit: { operation: 'set_swing', swing } },
        });
        expect(result.structuredContent).toMatchObject({ swing });
        await checkSwing(swing);
        await page1.reload();
        await waitForCollaborationReady(page1);
        await checkSwing(swing);
      }
      // The browser still authors whole percentages.
      await range.press('ArrowUp');
      await checkSwing(1);
      await expect.poll(async () => {
        const result = await client.callTool({ name: 'get_session', arguments: { session_id: sessionId } });
        return result.structuredContent?.swing;
      }).toBe(1);
    } finally {
      await client.close();
    }
  });

  test('pan reaches the engine after a local edit, remote sync, and reload', async ({ browserName }) => {
    test.skip(
      browserName === 'webkit',
      'Headless WebKit cannot reliably create the real-audio track bus; Chromium owns this engine contract.',
    );
    await Promise.all([
      page1.goto(`${baseUrl}/s/${sessionId}`),
      page2.goto(`${baseUrl}/s/${sessionId}`),
    ]);
    await Promise.all([waitForAppReady(page1), waitForAppReady(page2)]);

    // Create a lazy bus in each page so the dev inspection hook observes the
    // actual engine boundary, not only React state.
    await page1.locator('.step-cell').first().click();
    await expect(page2.locator('.step-cell').first()).toHaveClass(/active/, { timeout: 5000 });
    await Promise.all([
      page1.getByRole('button', { name: 'Play' }).first().click(),
      page2.getByRole('button', { name: 'Play' }).first().click(),
    ]);
    await page1.waitForTimeout(300);

    await Promise.all([
      page1.getByRole('button', { name: 'Open mixer' }).click(),
      page2.getByRole('button', { name: 'Open mixer' }).click(),
    ]);
    const pan1 = page1.getByRole('slider', { name: 'Test pan' });
    const pan2 = page2.getByRole('slider', { name: 'Test pan' });
    await pan1.fill('-20');
    await expect(pan2).toHaveValue('-20', { timeout: 5000 });

    for (const page of [page1, page2]) {
      await expect.poll(() => page.evaluate(() =>
        window.__audioEngine__?.getTrackPan('mp-test-track')
      )).toBe(-0.2);
    }

    await page2.waitForTimeout(500);
    await page2.reload();
    await waitForAppReady(page2);
    await page2.getByRole('button', { name: 'Play' }).first().click();
    await page2.getByRole('button', { name: 'Open mixer' }).click();
    await expect(page2.getByRole('slider', { name: 'Test pan' })).toHaveValue('-20');
    await expect.poll(() => page2.evaluate(() =>
      window.__audioEngine__?.getTrackPan('mp-test-track')
    )).toBe(-0.2);
  });

  test('scale unlock syncs to the other client and survives reload', async () => {
    await Promise.all([
      page1.goto(`${baseUrl}/s/${sessionId}`),
      page2.goto(`${baseUrl}/s/${sessionId}`),
    ]);
    await Promise.all([waitForAppReady(page1), waitForAppReady(page2)]);

    const selector1 = page1.locator('.scale-selector');
    const selector2 = page2.locator('.scale-selector');
    await expect(selector1).toHaveClass(/locked/);
    await expect(selector2).toHaveClass(/locked/);

    await page1.locator('.scale-lock-btn').click();
    await expect(selector1).not.toHaveClass(/locked/);
    await expect(selector2).not.toHaveClass(/locked/, { timeout: 5000 });

    await page2.reload();
    await waitForAppReady(page2);
    await expect(page2.locator('.scale-selector')).not.toHaveClass(/locked/);
  });

  test('mute/solo remain local (do not sync)', async ({ page: fresh, request, browserName }) => {
    const api = `${baseUrl}/api/sessions/${sessionId}`;
    const tracks = ['kick', 'snare'].map(sampleId => ({
      id: sampleId, sampleId, name: sampleId,
      steps: Array.from({ length: 128 }, (_, step) => step < 16 && step % 2 === 0),
      parameterLocks: Array(128).fill(null),
      volume: 1, pan: 0, muted: false, soloed: false, transpose: 0, stepCount: 16,
    }));
    const initial = await request.put(api, { data: { state: { tracks, tempo: 120, swing: 0, version: 1 } } });
    expect(initial.status()).toBe(200);
    const { serverSeq } = await initial.json();

    // Deliver one shared step through the debounced PUT alone. An ordinary
    // WebSocket echo would let the test pass without ever replacing the room.
    let dropped = 0;
    await page1.clock.install();
    await page1.routeWebSocket(/\/api\/sessions\/[^/]+\/ws/, socket => {
      const server = socket.connectToServer();
      socket.onMessage(raw => {
        if (JSON.parse(String(raw)).type === 'toggle_step') dropped++;
        else server.send(raw);
      });
    });
    await page1.addInitScript(() => {
      // Exercise the browser download path without opening a native file picker.
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    });
    const join = async (page: Page) => {
      await page.goto(`${baseUrl}/s/${sessionId}`);
      await waitForCollaborationReady(page);
      await expect(page.locator('.track-row')).toHaveCount(2);
    };
    const sharedStep = (page: Page) => page.locator('.track-row').first().locator('.step-cell').nth(1);
    const checkMix = async (page: Page, isolated: boolean) => {
      const rows = page.locator('.track-row');
      for (const button of [rows.first().locator('.mute-button'), rows.last().locator('.solo-button')]) {
        await expect(button).toBeVisible();
        await expect(button).toHaveAttribute('aria-pressed', String(isolated));
        if (isolated) await expect(button).toHaveClass(/\bactive\b/);
        else await expect(button).not.toHaveClass(/\bactive\b/);
      }
      await expect(rows.first().locator('.solo-button')).toHaveAttribute('aria-pressed', 'false');
      await expect(rows.last().locator('.mute-button')).toHaveAttribute('aria-pressed', 'false');
    };
    await Promise.all([join(page1), join(page2)]);
    await expect(sharedStep(page2)).not.toHaveClass(/active/);
    await page1.locator('.track-row .mute-button').first().click();
    await page1.locator('.track-row .solo-button').last().click();
    await checkMix(page1, true);

    const saved = page1.waitForResponse(response => response.url() === api
      && response.request().method() === 'PUT' && response.request().postDataJSON().state.tracks[0].steps[1]);
    await sharedStep(page1).click();
    await expect(sharedStep(page1)).toHaveClass(/active/);
    // Advance only the originating browser's debounce. The request, session
    // storage, acknowledgement and WebSocket snapshot are all real.
    await page1.clock.fastForward(5_250);
    const put = await saved;
    expect(dropped).toBe(1);
    expect(put.status()).toBe(200);
    expect(await put.json()).toMatchObject({ serverSeq: serverSeq + 1, trackCount: 2 });
    await expect(sharedStep(page2)).toHaveClass(/active/);

    const read = await request.get(api);
    expect(read.status()).toBe(200);
    const room: Session = await read.json();
    tracks[0].steps[1] = true;
    expect(room.serverSeq).toBe(serverSeq + 1);
    expect(room.state.tracks).toMatchObject(tracks);

    // The third context has no previous mix to preserve on a snapshot.
    await join(fresh);
    await expect(sharedStep(fresh)).toHaveClass(/active/);
    await Promise.all([checkMix(page1, true), checkMix(page2, false), checkMix(fresh, false)]);

    const download = page1.waitForEvent('download');
    await page1.getByRole('button', { name: 'Export MIDI' }).click();
    const stream = await (await download).createReadStream();
    const bytes: Buffer[] = [];
    for await (const chunk of stream) bytes.push(Buffer.from(chunk));
    expect(drumKeys(Buffer.concat(bytes))).toEqual([38]);

    const client = new Client({ name: 'mix-ownership', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', baseUrl)));
    try {
      const exportKeys = async (id: string) => {
        const result = await client.callTool({ name: 'export_midi', arguments: { session_id: id } });
        expect(result.isError).not.toBe(true);
        return drumKeys(Buffer.from(result.structuredContent?.data as string, 'base64'));
      };
      expect(await exportKeys(sessionId)).toEqual([36, 38]);

      // A stored legacy mix is distinct from a listener's new choices.
      // Saving an unrelated edit must not silently clear either stored flag.
      const legacyTracks = tracks.map(track => ({
        ...track, muted: track.id === 'kick', soloed: track.id === 'snare',
      }));
      const legacy = await createSessionWithRetry(request, { ...room.state, tracks: legacyTracks });
      const url = `${baseUrl}/api/sessions/${legacy.id}`;
      const update = await request.put(url, { data: { state: { ...room.state, tempo: 125 } } });
      expect(update.status()).toBe(200);
      const restored = await request.get(url);
      expect(restored.status()).toBe(200);
      expect((await restored.json()).state).toMatchObject({ tempo: 125, tracks: legacyTracks });
      expect(await exportKeys(legacy.id)).toEqual([38]);
    } finally {
      await client.close();
    }

    // Chromium owns real-time audio. Both browser engines check the same
    // three UIs, persisted room, browser export and stateless Worker export.
    if (browserName === 'chromium') {
      const peaks = await Promise.all([page1, page2, fresh].map(measureMix));
      console.log('Post-fader kick/snare peaks for origin, peer and fresh listener', peaks);
      for (const [, snare] of peaks) expect(snare).toBeGreaterThan(1e-4);
      expect(peaks[0][0]).toBeLessThan(1e-4);
      expect(peaks[1][0]).toBeGreaterThan(1e-4);
      expect(peaks[2][0]).toBeGreaterThan(1e-4);
    }
  });

  test('add track syncs to other client', async () => {
    // Load both clients using proper waits
    await page1.goto(`${baseUrl}/s/${sessionId}`);
    await waitForAppReady(page1);

    await page2.goto(`${baseUrl}/s/${sessionId}`);
    await waitForAppReady(page2);

    // Verify both start with 1 track
    const trackRows1Before = page1.locator('.track-row');
    const trackRows2Before = page2.locator('.track-row');
    await expect(trackRows1Before).toHaveCount(1, { timeout: 5000 });
    await expect(trackRows2Before).toHaveCount(1, { timeout: 5000 });

    // Find an instrument button to add a track
    const addTrackButton = page1.locator('.instrument-btn, .sample-button').first();
    if (!(await addTrackButton.isVisible({ timeout: 2000 }).catch(() => false))) {
      // Try expanding drums category
      const drumsCategory = page1.locator('.category-header:has-text("Drums")');
      if (await drumsCategory.isVisible()) {
        await drumsCategory.click();
      }
    }

    // Click to add a track
    const instrumentBtn = page1.locator('.instrument-btn, .sample-button').first();
    await expect(instrumentBtn).toBeVisible({ timeout: 5000 });
    await instrumentBtn.click();

    // Verify client 1 now has 2 tracks
    const trackRows1After = page1.locator('.track-row');
    await expect(trackRows1After).toHaveCount(2, { timeout: 5000 });

    // Verify client 2 received the new track
    const trackRows2After = page2.locator('.track-row');
    await expect(trackRows2After).toHaveCount(2, { timeout: 5000 });
  });

  test.describe('Delivery order', () => {
    for (const step of [0, 1]) {
      test(step === 0 ? 'two editors cancel a toggle on the same step' : 'different steps survive concurrent toggles', async ({ request }) => {
        const { a, b, read, verify } = await joinPair(page1, page2, sessionId, request);
        await Promise.all([a.holdToggle(0), b.holdToggle(step)]);
        // Prove the edits actually overlap. A sequential run can produce
        // the same final grid without exercising either pending projection.
        await expect.poll(async () => [(await a.view()).bits, (await b.view()).bits])
          .toEqual(['100000', step === 0 ? '100000' : '010000']);
        expect((await read()).serverSeq).toBe(0);
        a.release();
        b.release();
        await verify(step === 0 ? '000000' : '110000', 2);
      });
    }

    test('a missing acknowledgement does not hide a peer tempo change', async ({ request }) => {
      const { a, b, read, verify } = await joinPair(page1, page2, sessionId, request);
      const initial = a.snapshots;
      await a.dropEcho();
      await expect.poll(async () => (await read()).state.tracks[0].steps[0]).toBe(true);
      await b.page.locator('#tempo').press('ArrowUp');
      await expect.poll(() => a.snapshots).toBeGreaterThan(initial);
      await verify('100000', 2, 121);
    });

    test('a returning editor sees the peer edit and can add a note', async ({ request }) => {
      const { a, b, read, verify } = await joinPair(page1, page2, sessionId, request);
      const reconnected = await a.disconnect();
      try {
        await b.click(1);
        await expect.poll(async () => (await read()).state.tracks[0].steps[1]).toBe(true);
      } finally {
        await reconnected();
      }
      await expect.poll(a.view).toEqual({ bits: '010000', tempo: 120 });
      await a.click(0);
      await verify('110000', 2);
    });

    test('only one conditional tempo replacement wins', async ({ request }) => {
      const { a, b, url, read, verify } = await joinPair(page1, page2, sessionId, request);
      const initial = await read();
      const results = await Promise.all([a, b].map(({ page }, i) => page.evaluate(async args => {
        const response = await fetch(args.url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            state: { ...args.initial.state, tempo: 130 + args.i },
            baseSeq: args.initial.serverSeq, writeId: String(args.i).repeat(24), envelopeV2: true,
          }),
        });
        return response.status;
      }, { url, initial, i })));
      expect([...results].sort()).toEqual([200, 409]);
      await verify('000000', 1, 130 + results.indexOf(200));
    });

    test('an autosave that beats its socket toggle commits once', async ({ request }) => {
      const { a, verify } = await joinPair(page1, page2, sessionId, request);
      const initial = a.snapshots;
      await a.holdToggle(0);
      await a.runAutosave();
      await expect.poll(() => a.saves, { timeout: 12_000 }).toContain(200);
      // The PUT itself broadcasts a snapshot. Wait for it before testing
      // that the delayed command gets a separate acknowledgement.
      await expect.poll(() => a.snapshots).toBeGreaterThan(initial);
      const before = a.snapshots;
      a.release();
      await expect.poll(() => a.snapshots).toBeGreaterThan(before);
      await verify('100000', 1);
    });

    test('equal autosave data cannot claim another editor’s toggle', async ({ request }) => {
      const { a, b, read, verify } = await joinPair(page1, page2, sessionId, request);
      await a.holdToggle(0);
      await b.click(0);
      await expect.poll(async () => (await read()).serverSeq).toBe(1);
      await a.runAutosave();
      await expect.poll(() => a.saves, { timeout: 12_000 }).toContain(200);
      const response = a.saveResponses[0];
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON().baseSeq).toBe(0);
      expect(await response.json()).toEqual({ id: sessionId, unchanged: true, serverSeq: 1 });
      a.release();
      await verify('000000', 2);
    });

    test('both notes survive when autosaves race ahead of socket edits', async ({ request }) => {
      const { a, b, url, verify } = await joinPair(page1, page2, sessionId, request);
      // First collect both requests at revision zero. Otherwise the faster
      // save may replace the second editor's snapshot before its timer fires.
      const gate = Promise.withResolvers<void>();
      const writers = new Set<Page>();
      for (const { page } of [a, b]) {
        await page.route(url, async route => {
          if (route.request().method() !== 'PUT') return route.continue();
          writers.add(page);
          if (writers.size === 2) gate.resolve();
          await gate.promise;
          await route.continue();
        });
      }
      try {
        await Promise.all([a.holdToggle(0), b.holdToggle(1)]);
        await Promise.all([a.runAutosave(), b.runAutosave()]);
        await expect.poll(() => [a.saves[0], b.saves[0]].sort(), { timeout: 12_000 }).toEqual([200, 409]);
      } finally {
        gate.resolve();
      }
      a.release();
      b.release();
      await verify('110000', 2);
    });

    for (const action of ['New', 'Remix']) {
      test(`a failed ${action} keeps the original room editable`, async ({ request }) => {
        const { a, b, url, verify } = await joinPair(page1, page2, sessionId, request);
        const target = action === 'New' ? baseUrl + '/api/sessions' : url + '/remix';
        const blocked = Promise.withResolvers<void>();
        // Keep the real room running. Refuse only the request for a new room.
        await page1.route(target, async route => {
          await blocked.promise;
          await route.fulfill({ status: 409, json: { error: 'Could not create the destination' } });
        });
        const button = page1.locator(action === 'New' ? '.session-controls .new-btn' : '.session-controls .remix-btn');
        try {
          const pending = page1.waitForRequest(target);
          await button.click();
          expect((await pending).method()).toBe('POST');
          await expect(button).toBeDisabled();
          await a.click(0);
          await expect.poll(b.view).toEqual({ bits: '100000', tempo: 120 });
        } finally {
          blocked.resolve();
        }
        await expect(page1.getByText('Could not switch sessions.', { exact: false })).toBeVisible();
        await expect(button).toBeEnabled();
        expect(new URL(page1.url()).pathname).toBe('/s/' + sessionId);
        await b.click(1);
        await verify('110000', 2);
      });
    }
  });
});

test.describe('Multiplayer connection resilience', () => {
  test('client reconnects after brief disconnection', async ({ browser, browserName, request }) => {
    // A real backend is guaranteed here (the file skips under USE_MOCK_API), so
    // a failure to create the session is a backend failure, not a skip.
    const result = await createSessionWithRetry(request, {
      tracks: [
        {
          id: 'reconnect-test',
          name: 'Test',
          sampleId: 'kick',
          steps: Array(128).fill(false),
          parameterLocks: Array(128).fill(null),
          volume: 1,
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
    const sessionId = result.id;

    const context = await createE2EContext(browser, browserName);
    const routedSockets: Array<{ client: WebSocketRoute; server: WebSocketRoute }> = [];
    await context.routeWebSocket(/\/api\/sessions\/[^/]+\/ws(?:\?.*)?$/, (client) => {
      routedSockets.push({ client, server: client.connectToServer() });
    });
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/s/${sessionId}`);
      await waitForAppReady(page);
      await expect(page.locator('.connection-status--connected')).toBeVisible();

      await expect.poll(() => routedSockets.length).toBeGreaterThan(0);
      const socketCount = routedSockets.length;
      const initialSocket = routedSockets[socketCount - 1];
      if (!initialSocket) throw new Error('Test did not observe the collaboration WebSocket');

      // Close the routed browser side with an abnormal code. Playwright makes
      // delivery of the close event deterministic while the app still handles
      // it through the production client's abnormal-close reconnection path.
      await initialSocket.client.close({ code: 1011, reason: 'test disconnect' });
      await expect.poll(() => routedSockets.length, { timeout: 10_000 })
        .toBeGreaterThan(socketCount);

      await expect(page.locator('.connection-status--connected')).toBeVisible({ timeout: 10_000 });

      // Mutate only after the reconnection signal is observable; otherwise a
      // local optimistic update could make a broken reconnect look healthy.
      const step0 = page.locator('.step-cell').first();
      await expect(step0).toBeVisible({ timeout: 5000 });
      await step0.click();
      await expect(step0).toHaveClass(/active/, { timeout: 5000 });
      await expect.poll(async () => {
        const stored = await request.get(`${baseUrl}/api/sessions/${sessionId}`);
        if (!stored.ok()) return null;
        return (await stored.json()).state.tracks[0].steps[0];
      }, { timeout: 12_000 }).toBe(true);
    } finally {
      await context.close();
    }
  });
});

test.describe('Multiplayer input validation', () => {
  test('invalid tempo values are rejected by the HTTP boundary', async ({ request }) => {
    const response = await request.post(`${baseUrl}/api/sessions`, {
      data: {
        tracks: [],
        tempo: 999,
        swing: 0,
        version: 1,
      },
    });
    expect(response.status()).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: 'Validation failed',
      details: expect.arrayContaining([expect.stringContaining('Tempo')]),
    });
  });
});
