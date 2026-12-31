import { SELF, evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { room, track } from './socket-fixture';
import type { Session } from '../../src/shared/state';

const editor = 'a'.repeat(24);
const grid = 'G' + editor + '.1';
const title = 'N' + editor + '.1';
const toggle = { type: 'toggle_step', trackId: 't0', step: 0, seq: 1, editId: grid };
type Room = Awaited<ReturnType<typeof room>>;
const read = async (r: Room) => (await SELF.fetch(r.url)).json() as Promise<Session>;
async function write(r: Room, body: unknown, status = 200, method = 'PUT') {
  const res = await SELF.fetch(r.url, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  expect(res.status).toBe(status);
  return res.json();
}

it('deduplicates a socket edit across eviction, privately and at its committed revision', async () => {
  const r = await room();
  const a = await r.join('A');
  const b = await r.join('B');
  a.send(toggle);
  expect(await b.next('step_toggled')).toMatchObject({ seq: 1, clientSeq: 1, editId: grid });
  await evictDurableObject(r.stub);
  a.send({ ...toggle, seq: 2 });
  await a.barrier();
  await b.barrier();
  expect(b.messages.filter(m => m.type === 'step_toggled' || m.type === 'snapshot')).toEqual([]);
  expect(a.messages.find(m => m.type === 'snapshot')).toMatchObject({ serverSeq: 1, resolvedEditIds: [grid] });
  expect((await read(r)).state.tracks[0].steps[0]).toBe(true);
});

it('persists a PUT receipt and preserves newer peer edits when its socket delivery arrives late', async () => {
  const r = await room();
  const a = await r.join('A');
  const b = await r.join('B');
  r.state.tracks[0].steps[0] = true;
  expect(await write(r, { state: r.state, baseSeq: 0, editIds: [grid], writeId: editor }))
    .toMatchObject({ serverSeq: 1, writeId: editor });
  expect(await b.next('snapshot')).toMatchObject({ playerId: 'B', serverSeq: 1, resolvedEditIds: [grid] });
  b.send({ type: 'set_tempo', tempo: 140, seq: 1 });
  await b.next('tempo_changed');
  await evictDurableObject(r.stub);
  a.send(toggle);
  await a.barrier();
  const final = await read(r);
  expect(final.serverSeq).toBe(2);
  expect(final.state.tempo).toBe(140);
  expect(final.state.tracks[0].steps[0]).toBe(true);
});

it('only the exact matching retry can claim the previous committed PUT', async () => {
  const r = await room();
  const put = { state: { ...r.state, tempo: 131 }, baseSeq: 0, writeId: editor };
  await write(r, put);
  await evictDurableObject(r.stub);
  expect(await write(r, put)).toMatchObject({ serverSeq: 1, unchanged: true, writeId: editor });
  expect(await write(r, { ...put, writeId: 'b'.repeat(24), editIds: [grid] })).not.toHaveProperty('writeId');
  const a = await r.join('A');
  expect(a.first.resolvedEditIds).toEqual([]);
  await write(r, { ...put, state: { ...r.state, tempo: 141 } }, 409);
  expect((await read(r)).state.tempo).toBe(131);
});

it('resolves two cancelling toggles without crediting a title or advancing the revision', async () => {
  const r = await room();
  const last = 'G' + editor + '.2';
  await write(r, { state: r.state, baseSeq: 0, editIds: [title] }, 400);
  expect(await write(r, { state: r.state, baseSeq: 0, editIds: [grid, last] }))
    .toMatchObject({ unchanged: true, serverSeq: 0 });
  await evictDurableObject(r.stub);
  const a = await r.join('A');
  expect(a.first.resolvedEditIds).toEqual([last]);
  a.send(toggle);
  await a.barrier();
  expect((await read(r)).serverSeq).toBe(0);
});

it('recovers a lost name reply after eviction without rebroadcasting or accepting a foreign request', async () => {
  const r = await room();
  const a = await r.join('A');
  const patch = { name: 'New', baseSeq: 0, editId: title };
  expect(await write(r, patch, 200, 'PATCH')).toMatchObject({ serverSeq: 1 });
  await a.next('session_name_changed');
  await evictDurableObject(r.stub);
  expect(await write(r, patch, 200, 'PATCH')).toMatchObject({ serverSeq: 1 });
  await write(r, { ...patch, editId: 'N' + 'c'.repeat(24) + '.1' }, 409, 'PATCH');
  await a.barrier();
  expect(a.messages.filter(m => m.type === 'session_name_changed')).toEqual([]);
  expect((await r.join('B')).first).toMatchObject({ sessionName: 'New', serverSeq: 1 });
});

it.each([0, null, -1, '1'])('checks an explicit revision %j on PATCH', async baseSeq => {
  const r = await room();
  await write(r, { name: 'First' }, 200, 'PATCH');
  await write(r, { name: 'Wrong', baseSeq }, baseSeq === 0 ? 409 : 400, 'PATCH');
  expect((await read(r)).name).toBe('First');
});

it.each([{ state: null }, { state: {} }, { name: false }, { name: 'No', state: null },
  { name: 'No', editId: 'bad', baseSeq: 0 }, { name: 'No', editId: grid, baseSeq: 0 }])('rejects malformed PATCH at the room boundary for %j', async body => {
  const r = await room();
  const res = await r.stub.fetch(r.url, { method: 'PATCH', body: JSON.stringify(body) });
  expect(res.status).toBe(400);
  expect((await read(r)).name).toBeNull();
});

it('treats lock key order as immaterial but preserves real differences in an inactive cell', async () => {
  const r = await room();
  r.state.tracks[0].parameterLocks[88] = { volume: 0.8, pitch: 2 };
  await write(r, { baseSeq: 0, state: r.state });
  r.state.tracks[0].parameterLocks[88] = { pitch: 2, volume: 0.8 };
  expect(await write(r, { baseSeq: 0, state: r.state })).toMatchObject({ unchanged: true, serverSeq: 1 });
  r.state.tracks[0].parameterLocks[88].pitch = 3;
  await write(r, { baseSeq: 0, state: r.state }, 409);
});

it('fences a rejected range across wake while accepting later commands at the same base', async () => {
  const r = await room();
  const a = await r.join('A');
  const editId = 'G' + editor + '.2';
  a.send({ type: 'set_tempo', tempo: null, seq: 2, editId });
  await a.barrier();
  expect(a.messages[0]).toMatchObject({ type: 'error', editId, clientSeq: 2 });
  expect(a.messages[1]).toMatchObject({ type: 'snapshot', serverSeq: 0, resolvedEditIds: [editId] });
  await evictDurableObject(r.stub);
  const freshId = 'G' + editor + '.3';
  const put = { baseSeq: 0, state: { ...r.state, tempo: 140 } };
  await write(r, { ...put, editIds: [grid, freshId] }, 409);
  expect((await read(r)).state.tempo).toBe(120);
  await write(r, { ...put, editIds: [freshId] });
  expect((await read(r)).state.tempo).toBe(140);
});

it('keeps local mix settings private on both live and REST track additions', async () => {
  const r = await room();
  const a = await r.join('A');
  const b = await r.join('B');
  a.send({ type: 'add_track', track: { ...track(1), muted: true, soloed: true }, seq: 1 });
  expect((await b.next('track_added')).track).toMatchObject({ muted: false, soloed: false });
  r.state.tracks.push({ ...track(2), muted: true, soloed: true });
  await write(r, { state: r.state });
  expect((await read(r)).state.tracks[1]).toMatchObject({ muted: false, soloed: false });
});

it('rejects a move onto the same track without erasing the source', async () => {
  const r = await room();
  const a = await r.join('A');
  a.send({ ...toggle, editId: undefined });
  await a.next('step_toggled');
  a.send({ type: 'move_sequence', fromTrackId: 't0', toTrackId: 't0', seq: 2 });
  await a.barrier();
  expect((await read(r)).state.tracks[0].steps[0]).toBe(true);
  expect(a.messages[0]).toMatchObject({ type: 'error', clientSeq: 2 });
});

it('answers a duplicate clear and reconciles an invalidated batch lock', async () => {
  const r = await room();
  const a = await r.join('A');
  a.send({ type: 'batch_clear_steps', trackId: 't0', steps: [0], seq: 1 });
  a.send({ type: 'batch_set_parameter_locks', trackId: 't0', locks: [{ step: 0, lock: { pitch: 2 } }], seq: 2 });
  await a.barrier();
  expect(a.messages).toMatchObject([
    { type: 'steps_cleared', steps: [], clientSeq: 1 },
    { type: 'error', clientSeq: 2 },
    { type: 'snapshot', serverSeq: 1 },
  ]);
});

it.each([1, 2])('retires a failed private response on frame %i even after wake', async frame => {
  const r = await room();
  const a = await r.join('A');
  const b = await r.join('B');
  a.send({ type: 'play' });
  await b.next('playback_started');
  await runInDurableObject(r.stub, instance => {
    const sockets = (instance as unknown as { players: Map<WebSocket, { id: string }> }).players;
    const ws = [...sockets].find(([, p]) => p.id === 'A')![0];
    const send = ws.send.bind(ws);
    let sent = 0;
    ws.send = data => {
      if (++sent === frame) throw new Error('injected private send failure');
      send(data);
    };
  });
  a.send({ ...toggle, trackId: 'missing' });
  await b.next('player_left');
  await evictDurableObject(r.stub);
  const first = (await r.join('C')).first;
  expect(first.players.map(p => p.id)).toEqual(['B', 'C']);
  expect(first.playingPlayerIds).toEqual([]);
});

it('merges only the surviving selected cells with peer lock fields and corrects the sender', async () => {
  const r = await room();
  const a = await r.join('A');
  const b = await r.join('B');
  b.send({ ...toggle, editId: undefined });
  b.send({ type: 'set_parameter_lock', trackId: 't0', step: 0, lock: { volume: 0.5 }, seq: 2 });
  await a.next('parameter_lock_set');
  a.send({
    type: 'batch_set_parameter_locks', trackId: 't0', seq: 1, editId: grid,
    locks: [{ step: 0, lock: { pitch: 3 } }, { step: 1, lock: { pitch: 4 } }],
  });
  await a.barrier();
  expect(a.messages.find(m => m.type === 'parameter_locks_batch_set')).toMatchObject({
    clientSeq: 1, editId: grid, locks: [{ step: 0, lock: { volume: 0.5, pitch: 3 } }],
  });
  const correction = a.messages.find(m => m.type === 'snapshot');
  expect(correction?.state.tracks[0].parameterLocks.slice(0, 2)).toEqual([{ volume: 0.5, pitch: 3 }, null]);
  expect(correction?.resolvedEditIds).toEqual([grid]);
  b.send({ ...toggle, editId: undefined, seq: 3 });
  await b.barrier();
  expect((await read(r)).state.tracks[0].parameterLocks[0]).toBeNull();
});

it('preserves a typed duration for an old writer and honors an explicit clear by a current writer', async () => {
  const r = await room();
  const typed = { attackDuration: { unit: 'seconds', value: 0.2 } } as const;
  r.state.tracks[0].parameterLocks[33] = typed;
  await write(r, { state: r.state });
  r.state.tracks[0].parameterLocks[33] = null;
  await write(r, { state: r.state });
  const preserved = await read(r);
  expect(preserved.state.tracks[0].parameterLocks[33]).toEqual(typed);
  await write(r, { state: r.state, baseSeq: preserved.serverSeq, envelopeV2: true });
  expect((await read(r)).state.tracks[0].parameterLocks[33]).toBeNull();
});

it('does not let private mix frames mutate the room or the room revision', async () => {
  const r = await room();
  const a = await r.join('A');
  const b = await r.join('B');
  a.send({ type: 'mute_track', trackId: 't0', muted: true });
  a.send({ type: 'solo_track', trackId: 't0', soloed: true });
  await a.barrier();
  await b.barrier();
  expect(b.messages).toEqual([]);
  const current = await read(r);
  expect(current.state.tracks[0]).toMatchObject({ muted: false, soloed: false });
  expect(current.serverSeq).toBe(0);
});
