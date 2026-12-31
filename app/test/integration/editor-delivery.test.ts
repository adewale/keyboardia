// Only the delivery schedule is controlled. Read the saved outcome through a
// separate Worker GET instead of trusting either a local echo or a 200 response.
import { evictDurableObject, SELF } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { actionToMessage, MultiplayerConnection } from '../../src/sync/multiplayer';
import {
  loadSession,
  saveSessionNow,
  flushPendingSessionSave,
  updateSessionNameViaApi,
} from '../../src/sync/session';
import { gridReducer } from '../../src/state/grid';
import { sessionTracksToTracks, type GridAction, type GridState } from '../../src/types';
import type { Session } from '../../src/shared/state';
import { SYNC_CAPABILITIES, type ClientMessage, type ServerMessage } from '../../src/shared/message-types';
import { room } from './socket-fixture';

const local = 'http://localhost';
const toggle = { type: 'TOGGLE_STEP', trackId: 't0', step: 0 } as const;
const peerToggle = { type: 'toggle_step', trackId: 't0', step: 0, seq: 1 };
const clients: MultiplayerConnection[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.disconnect();
  vi.unstubAllGlobals();
});

async function editor(drop?: 'PUT' | 'PATCH') {
  const r = await room();
  vi.stubGlobal('window', { location: new URL(local), dispatchEvent: () => true });
  vi.stubGlobal('sessionStorage', { getItem: () => 'me' });
  const replies: number[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const response = await SELF.fetch(local + path, init);
    if (init.method === 'PUT' || init.method === 'PATCH') {
      replies.push(response.status);
      if (drop === init.method && response.ok) {
        drop = undefined;
        await response.text();
        throw new TypeError('fetch failed after commit');
      }
    }
    return response;
  });
  const saved = await loadSession(r.id);
  expect(saved?.id).toBe(r.id);
  let grid: GridState = {
    ...saved!.state,
    tracks: sessionTracksToTracks(saved!.state.tracks),
    isPlaying: false,
    currentStep: 0,
  };
  const dispatch = (action: GridAction) => {
    grid = gridReducer(grid, action);
  };
  const sent: ClientMessage[] = [];
  let socket: Awaited<ReturnType<typeof r.join>>;
  let hold = false;
  const transport = {
    readyState: WebSocket.CONNECTING as number,
    onmessage: null as null | ((event: { data: string }) => void),
    send(data: string) {
      const msg: ClientMessage = JSON.parse(data);
      sent.push(msg);
      if (!hold) socket.send(msg);
    },
    close() {
      this.readyState = WebSocket.CLOSED;
    },
  };
  const client = new MultiplayerConnection(() => transport as unknown as WebSocket);
  clients.push(client);
  function start() {
    client.connect(r.id, dispatch, undefined, undefined, undefined, undefined, undefined, () => grid);
  }
  function receive(m: ServerMessage) {
    transport.onmessage!({ data: JSON.stringify(m) });
  }
  async function grant() {
    socket = await r.join('me', SYNC_CAPABILITIES);
    transport.readyState = WebSocket.OPEN;
    receive(socket.first);
    expect(client.isConnected()).toBe(true);
    return socket;
  }
  function edit(action: GridAction) {
    dispatch(action);
    client.send(actionToMessage(action)!);
  }
  async function read() {
    const response = await SELF.fetch(r.url);
    expect(response.status).toBe(200);
    return response.json() as Promise<Session>;
  }
  return {
    ...r,
    client,
    replies,
    sent,
    start,
    grant,
    read,
    receive,
    edit,
    grid: () => grid,
    hold: () => {
      hold = true;
    },
    save: () => saveSessionNow(r.id, grid),
    flush: () => flushPendingSessionSave(r.id),
  };
}

it.each(['ordinary', 'rename', 'lost PUT', 'lost PATCH'])(
  'keeps the next HTTP edit writable after %s',
  async (scenario) => {
    const a = await editor(scenario === 'lost PUT' ? 'PUT' : scenario === 'lost PATCH' ? 'PATCH' : undefined);
    if (scenario === 'rename' || scenario === 'lost PATCH') {
      expect(await updateSessionNameViaApi(a.id, 'Solo')).toBe(true);
      expect((await a.read()).name).toBe('Solo');
    } else {
      expect(await saveSessionNow(a.id, { ...a.grid(), tempo: 130 })).toBe(true);
      expect((await a.read()).state.tempo).toBe(130);
    }
    const tempo = scenario === 'lost PUT' ? 135 : 133;
    expect(await saveSessionNow(a.id, { ...a.grid(), tempo })).toBe(true);
    expect(await a.flush()).toBe(true);
    expect((await a.read()).state.tempo).toBe(tempo);
    expect(a.replies).toEqual(scenario.startsWith('lost') ? [200, 200, 200] : [200, 200]);
  },
);

it.each(['delivered', 'missing', 'missing across eviction'])(
  'preserves the next save with an echo %s',
  async (scenario) => {
    const a = await editor();
    a.start();
    const socket = await a.grant();
    const peer = await a.join('peer');
    a.edit(toggle);
    const echo = await socket.next('step_toggled');
    if (scenario === 'delivered') a.receive(echo);
    if (scenario === 'missing across eviction') await evictDurableObject(a.stub);
    peer.send({ type: 'set_tempo', tempo: 140, seq: 1 });
    a.receive(await socket.next('tempo_changed'));
    if (scenario !== 'delivered') a.receive(await socket.next('snapshot'));
    expect(await a.save()).toBe(true);
    const final = await a.read();
    expect(final.state.tracks[0].steps[0]).toBe(true);
    expect(final.state.tempo).toBe(140);
    expect(a.grid().tracks[0].steps[0]).toBe(true);
  },
);

it('keeps the newer name when the earlier local echo is missing', async () => {
  const a = await editor();
  a.start();
  const socket = await a.grant();
  const b = await a.join('peer');
  a.client.send({ type: 'set_session_name', name: 'Older' });
  expect((await socket.next('session_name_changed')).name).toBe('Older');
  b.send({ type: 'set_session_name', name: 'Newer', seq: 1 });
  a.receive(await socket.next('session_name_changed'));
  a.receive(await socket.next('snapshot'));
  expect((await a.read()).name).toBe('Newer');
  expect(a.client.getState().sessionName).toBe('Newer');
});

it.each(['alone', 'after peer', 'after eviction'])(
  'keeps distinct gestures when HTTP overtakes a toggle %s',
  async (scenario) => {
    const a = await editor();
    a.start();
    const socket = await a.grant();
    a.hold();
    a.edit(toggle);
    const held = a.sent.find((m) => m.type === 'toggle_step');
    expect(held).toBeDefined();
    if (scenario === 'after peer') {
      const b = await a.join('peer');
      b.send(peerToggle);
      a.receive(await socket.next('step_toggled'));
    }
    expect(await a.save()).toBe(true);
    if (scenario === 'after eviction') await evictDurableObject(a.stub);
    socket.send(held);
    await socket.barrier();
    for (const msg of socket.messages) a.receive(msg);
    const final = await a.read();
    expect(final.state.tracks[0].steps[0]).toBe(scenario !== 'after peer');
    expect(a.grid().tracks[0].steps[0]).toBe(final.state.tracks[0].steps[0]);
  },
);

it.each(['unchanged', 'peer tempo', 'peer toggle', 'inversion', 'newer tempo'])(
  'reconciles delivery with a pending PUT and %s',
  async (scenario) => {
    const a = await editor();
    const b = await a.join('peer');
    a.start();
    if (scenario === 'newer tempo') a.edit({ type: 'SET_TEMPO', tempo: 138 });
    else if (scenario === 'inversion') a.edit({ type: 'INVERT_PATTERN', trackId: 't0' });
    else a.edit(toggle);
    if (scenario === 'peer toggle') {
      b.send(peerToggle);
      await b.barrier();
    }
    expect(await a.save()).toBe(true);
    if (!['peer toggle', 'unchanged'].includes(scenario)) {
      b.send({ type: 'set_tempo', tempo: 145, seq: 1 });
      await b.barrier();
    }
    const socket = await a.grant();
    await socket.barrier();
    for (const msg of socket.messages) a.receive(msg);
    expect(await a.save()).toBe(true);
    const final = await a.read();
    expect(final.state.tracks[0].steps[0]).toBe(!['peer toggle', 'newer tempo'].includes(scenario));
    expect(a.grid().tracks[0].steps[0]).toBe(final.state.tracks[0].steps[0]);
    if (scenario === 'inversion')
      expect(final.state.tracks[0].steps.slice(0, 16)).toEqual(Array(16).fill(true));
    if (!['peer toggle', 'unchanged'].includes(scenario)) expect(final.state.tempo).toBe(145);
  },
);
