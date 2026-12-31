// Real browser, socket and Worker. Routes only delay or drop specific frames.
// Each assertion reads both UIs and fetches the room independently.
import type { APIRequestContext, Page, Response, WebSocketRoute } from '@playwright/test';
import { expect, getBaseUrl, waitForCollaborationReady } from './global-setup';
import type { Session } from '../src/shared/state';

const within = { timeout: 12_000 };
const grid = (bits: string, tempo = 120) => ({ bits, tempo });

async function editor(page: Page, id: string, errors: string[]) {
  const api = getBaseUrl() + '/api/sessions/' + id;
  const sockets: WebSocketRoute[] = [];
  const held: Array<() => void> = [];
  const saveResponses: Response[] = [];
  let saving = 0;
  let reconnect: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let hold = false;
  let drop = false;
  let snapshots = 0;
  let dropped = 0;
  page.on('pageerror', error => errors.push(error.message));
  // Only accelerate browser timers. Sockets, HTTP and storage still run normally.
  await page.clock.install();
  page.on('request', request => {
    if (request.url() === api && request.method() === 'PUT') saving++;
  });
  page.on('response', response => {
    if (response.url() === api && response.request().method() === 'PUT') {
      saveResponses.push(response);
      saving--;
    }
  });
  await page.routeWebSocket(/\/api\/sessions\/[^/]+\/ws(?:\?.*)?$/, async client => {
    if (reconnect) await reconnect.promise;
    const server = client.connectToServer();
    sockets.push(client);
    client.onMessage(raw => {
      if (hold && JSON.parse(String(raw)).type === 'toggle_step') held.push(() => server.send(raw));
      else server.send(raw);
    });
    server.onMessage(raw => {
      const { type } = JSON.parse(String(raw));
      if (drop && type === 'step_toggled') {
        dropped++;
        drop = false;
        return;
      }
      if (type === 'snapshot') snapshots++;
      client.send(raw);
    });
  });
  await page.goto(getBaseUrl() + '/s/' + id);
  await waitForCollaborationReady(page);
  await expect(page.locator('.track-row')).toHaveCount(1);
  expect(snapshots).toBeGreaterThan(0);
  return {
    page, saveResponses,
    get saves() { return saveResponses.map(response => response.status()); },
    async runAutosave() {
      await page.clock.fastForward(5_250);
      // Allow the browser to start any PUT triggered by the debounce timer.
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())));
      await expect.poll(() => saving, within).toBe(0);
    },
    get snapshots() { return snapshots; },
    async holdToggle(index: number) {
      hold = true;
      await page.locator('.track-row .step-cell').nth(index).click();
      await expect.poll(() => held.length, within).toBe(1);
    },
    release() {
      hold = false;
      for (const send of held.splice(0)) send();
    },
    click: (index: number) => page.locator('.track-row .step-cell').nth(index).click(),
    async dropEcho() {
      drop = true;
      await page.locator('.track-row .step-cell').first().click();
      await expect.poll(() => dropped, within).toBe(1);
    },
    async disconnect() {
      reconnect = Promise.withResolvers<void>();
      const generation = sockets.length;
      await sockets[generation - 1].close({ code: 1011, reason: 'test disconnect' });
      return async () => {
        reconnect?.resolve();
        reconnect = undefined;
        await expect.poll(() => sockets.length, within).toBeGreaterThan(generation);
        await waitForCollaborationReady(page);
      };
    },
    view: () => page.evaluate(() => ({
      bits: Array.from(document.querySelectorAll('.track-row .step-cell')).slice(0, 6)
        .map(cell => Number(cell.classList.contains('active'))).join(''),
      tempo: Number(document.querySelector<HTMLInputElement>('#tempo')?.value),
    })),
  };
}

export async function joinPair(left: Page, right: Page, id: string, request: APIRequestContext) {
  const errors: string[] = [];
  const url = getBaseUrl() + '/api/sessions/' + id;
  const [a, b] = await Promise.all([editor(left, id, errors), editor(right, id, errors)]);
  async function read(): Promise<Session> {
    const response = await request.get(url);
    expect(response.status()).toBe(200);
    return response.json();
  }
  async function agree(goal: ReturnType<typeof grid>, revision: number) {
    await expect.poll(async () => {
      const [first, second, { state, serverSeq }] = await Promise.all([a.view(), b.view(), read()]);
      const room = grid(state.tracks[0].steps.slice(0, 6).map(Number).join(''), state.tempo);
      return { first, second, room, serverSeq };
    }, within).toEqual({ first: goal, second: goal, room: goal, serverSeq: revision });
    expect(errors).toEqual([]);
  }
  await agree(grid('000000'), 0);
  return {
    a, b, url, read,
    async verify(bits: string, revision: number, tempo = 120) {
      const goal = grid(bits, tempo);
      await agree(goal, revision);
      // A stale trailing save can undo a correct initial view five seconds later.
      await Promise.all([a.runAutosave(), b.runAutosave()]);
      await agree(goal, revision);
    },
  };
}
