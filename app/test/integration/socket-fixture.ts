import { env, SELF } from 'cloudflare:test';
import { afterEach, expect } from 'vitest';
import type { ServerMessage } from '../../src/shared/message-types';
import type { SessionTrack } from '../../src/shared/state';

const sockets = new Set<WebSocket>();
afterEach(() => {
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN) socket.close(1000, 'test complete');
  }
  sockets.clear();
});

export function track(i: number): SessionTrack {
  return {
    id: 't' + i, name: 'Kick', sampleId: 'kick',
    steps: Array(128).fill(false), parameterLocks: Array(128).fill(null),
    volume: 1, transpose: 0, pan: 0, muted: false, soloed: false, stepCount: 16,
  };
}

export async function room(count = 1) {
  const state = { tracks: Array.from({ length: count }, (_, i) => track(i)), tempo: 120, swing: 0, version: 1 };
  const response = await SELF.fetch('http://localhost/api/sessions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
  });
  expect(response.status).toBe(201);
  const { id } = await response.json() as { id: string };
  const url = 'http://localhost/api/sessions/' + id;
  const ns = (env as unknown as { LIVE_SESSIONS: DurableObjectNamespace }).LIVE_SESSIONS;
  const stub = ns.get(ns.idFromName(id));

  async function join(playerId: string, capabilities: readonly string[] = []) {
    const query = new URLSearchParams({ playerId, capabilities: capabilities.join(',') });
    const res = await stub.fetch(url + '?' + query, { headers: { Upgrade: 'websocket' } });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const messages: ServerMessage[] = [];
    sockets.add(ws);
    ws.addEventListener('message', event => { messages.push(JSON.parse(String(event.data))); });
    ws.accept();

    async function next<T extends ServerMessage['type']>(type: T) {
      const find = () => messages.findIndex(m => m.type === type);
      if (find() < 0) {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => { clearTimeout(timer); ws.removeEventListener('message', onMessage); };
          const onMessage = () => { if (find() >= 0) { cleanup(); resolve(); } };
          const timer = setTimeout(() => { cleanup(); reject(new Error('Missing ' + type)); }, 2500);
          ws.addEventListener('message', onMessage);
        });
      }
      return messages.splice(find(), 1)[0] as Extract<ServerMessage, { type: T }>;
    }
    const send = (message: unknown) => ws.send(JSON.stringify(message));
    async function barrier() {
      send({ type: 'clock_sync_request', clientTime: Date.now() });
      await next('clock_sync_response');
    }
    return { ws, send, next, barrier, first: await next('snapshot'), messages };
  }
  return { id, url, stub, state, join };
}
