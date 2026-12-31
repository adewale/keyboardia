import { evictDurableObject, runInDurableObject, SELF } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { room } from './socket-fixture';
import type { Session } from '../../src/shared/state';

it('admits exactly one simultaneous claimant to the final slot, including after hibernation', async () => {
  const r = await room();
  const observer = await r.join('owner');
  for (let i = 1; i < 9; i++) await r.join('peer' + i);
  await evictDurableObject(r.stub);
  const replies = await Promise.all(['left', 'right'].map(id =>
    r.stub.fetch(r.url + '?playerId=' + id, { headers: { Upgrade: 'websocket' } })));
  const accepted = replies.filter(response => response.webSocket).map(response => response.webSocket!);
  for (const ws of accepted) ws.accept();
  try {
    expect(replies.map(r => r.status).sort()).toEqual([101, 503]);
    observer.send({ type: 'request_snapshot' });
    const snapshot = await observer.next('snapshot');
    expect(snapshot.players).toHaveLength(10);
    expect(snapshot.players.filter(p => ['left', 'right'].includes(p.id))).toHaveLength(1);
  } finally {
    for (const ws of accepted) ws.close(1000, 'test complete');
  }
});

it('admits a replacement even when full and ignores its predecessor closing late', async () => {
  const r = await room();
  const original = await r.join('owner');
  const peer = await r.join('observer');
  for (let i = 2; i < 10; i++) await r.join('peer' + i);
  original.send({ type: 'play' });
  await peer.next('playback_started');
  const replacement = await r.join('owner');
  expect(replacement.first.players).toHaveLength(10);
  expect(replacement.first.playingPlayerIds).toEqual([]);
  replacement.send({ type: 'play' });
  await peer.next('playback_started');
  await evictDurableObject(r.stub);
  peer.send({ type: 'request_snapshot' });
  const snapshot = await peer.next('snapshot');
  expect(snapshot.players.filter(p => p.id === 'owner')).toHaveLength(1);
  expect(snapshot.playingPlayerIds).toEqual(['owner']);
  replacement.send({ type: 'set_tempo', tempo: 148, seq: 1 });
  expect(await peer.next('tempo_changed')).toMatchObject({ tempo: 148, playerId: 'owner' });
});

it('preserves playback across wake but never revives a displaced player', async () => {
  const r = await room();
  const a = await r.join('A');
  a.send({ type: 'play' });
  await a.next('playback_started');
  await evictDurableObject(r.stub);
  const b = await r.join('B');
  expect(b.first.playingPlayerIds).toEqual(['A']);
  await r.join('A');
  await evictDurableObject(r.stub);
  b.send({ type: 'request_snapshot' });
  const current = await b.next('snapshot');
  expect(current.playingPlayerIds).toEqual([]);
  expect(current.players.map(p => p.id).sort()).toEqual(['A', 'B']);
});

it('retires a failed broadcast once without preventing another peer from receiving the edit', async () => {
  const r = await room();
  const a = await r.join('A');
  await r.join('B');
  const c = await r.join('C');
  await runInDurableObject(r.stub, instance => {
    const sockets = (instance as unknown as { players: Map<WebSocket, { id: string }> }).players;
    const failed = [...sockets].find(([, p]) => p.id === 'B')![0];
    failed.send = () => { throw new Error('injected delivery failure'); };
  });
  a.send({ type: 'set_tempo', tempo: 135, seq: 1 });
  await c.next('tempo_changed');
  await c.barrier();
  expect(c.messages.filter(m => m.type === 'player_left')).toEqual([{ type: 'player_left', playerId: 'B' }]);
  await evictDurableObject(r.stub);
  c.send({ type: 'request_snapshot' });
  expect((await c.next('snapshot')).players.map(p => p.id).sort()).toEqual(['A', 'C']);
});

it('delivers a single winner for simultaneous conflicting conditional replacements', async () => {
  const r = await room();
  const replies = await Promise.all([131, 142].map(tempo =>
    SELF.fetch(r.url, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseSeq: 0, state: { ...r.state, tempo } }),
    })));
  expect(replies.map(q => q.status).sort()).toEqual([200, 409]);
  await evictDurableObject(r.stub);
  const final = await (await SELF.fetch(r.url)).json() as Session;
  expect(final.state.tempo).toBe(replies[0].ok ? 131 : 142);
  expect(final.serverSeq).toBe(1);
});
