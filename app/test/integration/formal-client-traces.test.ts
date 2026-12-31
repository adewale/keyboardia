// Bind the finite model traces to externally observed values, including the
// base actually used for the next write and durable reads across eviction.
import { SELF, evictDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { loadSession, saveSessionNow } from '../../src/sync/session';
import { sessionTracksToTracks } from '../../src/types';
import type { Session } from '../../src/shared/state';
import traces from '../../../specs/formal/clients/worker-traces.json';
import { room } from './socket-fixture';

afterEach(() => { vi.unstubAllGlobals(); });

async function read(url: string) {
  const response = await SELF.fetch(url);
  expect(response.status).toBe(200);
  const session = await response.json() as Session;
  return { revision: session.serverSeq, tempo: session.state.tempo };
}

it('matches WriteReceipt after eviction between commit and retry', async () => {
  const r = await room();
  const writes: { base: number; revision: number }[] = [];
  let restored: Awaited<ReturnType<typeof read>> | undefined;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const response = await SELF.fetch('http://localhost' + path, init);
    if (init.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      const receipt = await response.clone().json() as { serverSeq: number };
      writes.push({ base: body.baseSeq, revision: receipt.serverSeq });
      if (writes.length === 1) {
        await response.text();
        await evictDurableObject(r.stub);
        restored = await read(r.url);
        throw new TypeError('fetch lost the response');
      }
    }
    return response;
  });
  const loaded = await loadSession(r.id);
  expect(loaded?.id).toBe(r.id);
  const initial = await read(r.url);
  const state = {
    ...loaded!.state, tracks: sessionTracksToTracks(loaded!.state.tracks), currentStep: 0, isPlaying: false,
  };
  expect(await saveSessionNow(r.id, { ...state, tempo: 130 })).toBe(true);
  expect(await saveSessionNow(r.id, { ...state, tempo: 135 })).toBe(true);
  expect(writes).toHaveLength(3);
  const [first, retry, next] = writes;
  expect([
    { state: initial },
    { action: 'Start', params: ['grid'], state: { view: first.base } },
    { action: 'Submit', state: { revision: first.revision } },
    { action: 'Lose', state: { view: retry.base } },
    { action: 'Wake', state: restored },
    { action: 'Reply', state: { view: next.base } },
    { action: 'NextSave', state: await read(r.url) },
  ]).toEqual(traces.WriteReceipt);
});

it('matches RejectedCapture for an interior rejection and an adjacent valid capture', async () => {
  const r = await room();
  const initial = await read(r.url);
  const a = await r.join('A');
  const id = (n: number) => 'G' + 'a'.repeat(24) + '.' + n;
  a.send({ type: 'set_tempo', tempo: null, seq: 2, editId: id(2) });
  await a.next('error');
  const correction = await a.next('snapshot');
  await evictDurableObject(r.stub);
  const restored = await read(r.url);
  const write = async (ids: string[]) => {
    const response = await SELF.fetch(r.url, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: { ...r.state, tempo: 140 }, baseSeq: 0, editIds: ids }),
    });
    return response.status;
  };
  const late = await write([id(1), id(3)]);
  const afterLate = await read(r.url);
  const fresh = await write([id(3)]);
  expect([
    { state: initial },
    { action: 'Reject', state: { revision: correction.serverSeq, recorded: correction.resolvedEditIds?.includes(id(2)) } },
    { action: 'Wake', state: restored },
    { action: 'Put', params: [1, 3], state: { late: late === 409 ? 'conflict' : late, tempo: afterLate.tempo } },
    { action: 'Put', params: [3, 3], state: { fresh: fresh === 200 ? 'accepted' : fresh, tempo: (await read(r.url)).tempo } },
  ]).toEqual(traces.RejectedCapture);
});
