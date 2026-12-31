// Only the delivery schedule is controlled. Read the saved outcome through a
// separate Worker GET instead of trusting either a local echo or a 200 response.
import { SELF } from 'cloudflare:test';
import { afterEach, expect, vi } from 'vitest';
import { actionToMessage, MultiplayerConnection } from '../../src/sync/multiplayer';
import {
  loadSession,
  saveSessionNow,
  flushPendingSessionSave,
} from '../../src/sync/session';
import { gridReducer } from '../../src/state/grid';
import { sessionTracksToTracks, type GridAction, type GridState } from '../../src/types';
import type { Session } from '../../src/shared/state';
import { SYNC_CAPABILITIES, type ClientMessage, type ServerMessage } from '../../src/shared/message-types';
import { room } from './socket-fixture';

const local = 'http://localhost';
const clients: MultiplayerConnection[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.disconnect();
  vi.unstubAllGlobals();
});

export async function editor(drop?: 'PUT' | 'PATCH', peer?: { room: Awaited<ReturnType<typeof room>>; id: string }) {
  const r = peer?.room ?? await room();
  const playerId = peer?.id ?? 'me';
  vi.stubGlobal('window', { location: new URL(local), dispatchEvent: () => true });
  vi.stubGlobal('sessionStorage', { getItem: () => playerId });
  const replies: number[] = [];
  const puts: { state: Session['state']; baseSeq?: number; editIds?: string[] }[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (init.method === 'PUT') puts.push(JSON.parse(String(init.body)));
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
    socket = await r.join(playerId, SYNC_CAPABILITIES);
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
    puts,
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
