// Bind the finite model traces to externally observed values, including the
// base actually used for the next write and durable reads across eviction.
import { SELF, evictDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { loadSession, saveSessionNow } from '../../src/sync/session';
import { sessionTracksToTracks } from '../../src/types';
import { captureGridEdits, hasPendingGrid } from '../../src/sync/operations';
import type { Session } from '../../src/shared/state';
import traces from '../../../specs/formal/clients/worker-traces.json';
import { editor } from './editor-fixture';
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

async function rejectedCapture() {
  const r = await room();
  const initial = await read(r.url);
  const a = await r.join('A');
  const id = (n: number) => 'G' + 'a'.repeat(24) + '.' + n;
  a.send({ type: 'set_tempo', tempo: null, seq: 2, editId: id(2) });
  await a.next('error');
  const correction = await a.next('snapshot');
  await evictDurableObject(r.stub);
  const restored = await read(r.url);
  const write = async (first: 1 | 3, tempo = 140) => {
    const editIds = first === 1 ? [id(1), id(3)] : [id(3)];
    const response = await SELF.fetch(r.url, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: { ...r.state, tempo }, baseSeq: 0, editIds, writeId: String(first).repeat(24) }),
    });
    const body = await response.json() as { serverSeq: number; writeId?: string; unchanged?: boolean };
    const answer = response.status === 409 ? 'conflict' : body.unchanged ? 'unchanged' : 'accepted';
    return { status: response.status, body, answer };
  };
  const prefix = [
    { state: initial },
    { action: 'Reject', state: { revision: correction.serverSeq, recorded: correction.resolvedEditIds?.includes(id(2)) } },
    { action: 'Wake', state: restored },
  ];
  return { r, a, id, write, prefix };
}

it('matches RejectedCapture for an interior rejection and an adjacent valid capture', async () => {
  const { r, write, prefix } = await rejectedCapture();
  const late = await write(1);
  expect(late.status).toBe(409);
  const afterLate = await read(r.url);
  const fresh = await write(3);
  expect(fresh.status).toBe(200);
  expect([
    ...prefix,
    { action: 'Put', params: [1, 3], state: { late: late.answer, tempo: afterLate.tempo } },
    { action: 'Put', params: [3, 3], state: { fresh: fresh.answer, tempo: (await read(r.url)).tempo } },
  ]).toEqual(traces.RejectedCapture);
});

it('matches RejectedCapture when the valid grid arrives first and its stale copy claims no receipt', async () => {
  const { r, a, id, write, prefix } = await rejectedCapture();
  const fresh = await write(3);
  expect(fresh).toMatchObject({ status: 200, body: { serverSeq: 1, writeId: '3'.repeat(24) } });
  expect((await a.next('snapshot')).resolvedEditIds).toEqual([id(3)]);
  const afterFresh = await read(r.url);
  const late = await write(1);
  expect(late).toMatchObject({ status: 200, body: { serverSeq: 1, unchanged: true } });
  expect(late.body).not.toHaveProperty('writeId');
  expect([
    ...prefix,
    { action: 'Put', params: [3, 3], state: { fresh: fresh.answer, ...afterFresh } },
    { action: 'Put', params: [1, 3], state: { late: late.answer, ...await read(r.url) } },
  ]).toEqual(traces['RejectedCapture.unchanged']);

  // The same stale request cannot change the grid or displace the receipt
  // that lets the successful writer recognize its retry after eviction.
  expect((await write(1, 160)).status).toBe(409);
  await a.barrier();
  expect(a.messages.filter(msg => msg.type === 'snapshot')).toHaveLength(0);
  await evictDurableObject(r.stub);
  expect(await read(r.url)).toEqual({ revision: 1, tempo: 140 });
  expect((await snapshot(a)).resolvedEditIds).toEqual([id(3)]);
  expect(await write(3)).toMatchObject({
    status: 200, body: { serverSeq: 1, writeId: '3'.repeat(24), unchanged: true },
  });
});

type Socket = Awaited<ReturnType<Awaited<ReturnType<typeof room>>['join']>>;

async function snapshot(socket: Socket) {
  socket.send({ type: 'request_snapshot' });
  return socket.next('snapshot');
}

// TLA+ numbers editors and steps from one. Observe every lit step so that
// an unexpected edit outside the two selected cells also fails the trace.
function lit(track: { steps: boolean[] }) {
  return track.steps.flatMap((on, i) => on ? [i + 1] : []);
}

function authors(ids: string[] | undefined, edits: (string | undefined)[]) {
  return ids?.map(id => edits.indexOf(id) + 1).sort();
}

it('matches SharedSession when two editors toggle one step and the first echo is lost across eviction', async () => {
  const a = await editor();
  const b = await editor(undefined, { room: a, id: 'peer' });
  const editors = [a, b];
  a.start();
  b.start();
  const first = await a.grant();
  const second = await b.grant();
  a.hold();
  b.hold();
  const local = () => editors.map(client => lit(client.grid().tracks[0]));
  const grid = async () => lit((await a.read()).state.tracks[0]);
  const commands = () => editors.map(client => client.sent.find(m => m.type === 'toggle_step'));
  const pending = () => authors(captureGridEdits(a.id), commands().map(m => m?.editId));

  const initial = { grid: await grid(), local: local() };
  const action = { type: 'TOGGLE_STEP', trackId: 't0', step: 0 } as const;
  a.edit(action);
  const one = { local: local(), pending: pending() };
  b.edit(action);
  const both = { local: local(), pending: pending() };
  const [own, peer] = commands();
  expect(own?.seq).toBe(1);
  expect(peer?.seq).toBe(1);
  const ids = [own!.editId, peer!.editId];

  first.send(own);
  await first.next('step_toggled'); // discard this editor's acknowledgement
  const lost = { grid: await grid(), pending: pending() };
  await evictDurableObject(a.stub);
  const wake = await snapshot(first);
  // The peer receives the first broadcast before its own commit.
  b.receive(await second.next('step_toggled'));
  second.send(peer);
  b.receive(await second.next('step_toggled'));
  const committed = { grid: await grid(), local: local(), pending: pending() };
  const grant = await snapshot(first);
  a.receive(grant);
  expect([
    { state: { same: own!.step === peer!.step, ...initial } },
    { action: 'Edit', params: [1], state: one },
    { action: 'Edit', params: [2], state: both },
    { action: 'Deliver', params: [1, false], state: lost },
    { action: 'Wake', state: { grid: lit(wake.state.tracks[0]), receipts: authors(wake.resolvedEditIds, ids) } },
    { action: 'Deliver', params: [2, true], state: committed },
    { action: 'Grant', params: [1], state: { pending: pending(), local: local(), receipts: authors(grant.resolvedEditIds, ids) } },
  ]).toEqual(traces.SharedSession);
});

it('matches ClientOrder when a peer with the same command number wins the first revision', async () => {
  const a = await editor();
  a.start();
  const socket = await a.grant();
  const peer = await a.join('peer');
  a.hold();
  // The model encodes the untouched room tempo as zero.
  const encode = (tempo: number) => tempo === 120 ? 0 : tempo;
  const client = () => ({
    visible: encode(a.grid().tempo), pending: hasPendingGrid(a.id),
    seen: a.client.getMessageOrderingStats().lastServerSeq,
  });
  const readBoth = async () => {
    const saved = await a.read();
    return { room: encode(saved.state.tempo), rev: saved.serverSeq, ...client() };
  };

  const initial = await readBoth();
  a.edit({ type: 'SET_TEMPO', tempo: 138 });
  const held = a.sent.find(m => m.type === 'set_tempo')!;
  expect(held.seq).toBe(1);
  const local = client();
  peer.send({ type: 'set_tempo', tempo: 145, seq: 1 });
  const echo = await socket.next('tempo_changed');
  expect(echo.clientSeq).toBe(held.seq);
  a.receive(echo);
  const remote = await readBoth();
  a.receive(await snapshot(socket));
  const recovered = client();
  socket.send(held);
  a.receive(await socket.next('tempo_changed'));
  expect([
    { state: { kind: 'tempo', ...initial } },
    { action: 'Local', state: local },
    { action: 'Commit', params: [2, true], state: remote },
    { action: 'Grant', state: recovered },
    { action: 'Commit', params: [1, true], state: await readBoth() },
  ]).toEqual(traces.ClientOrder);
});

it('matches SocketRoom when a playing socket is replaced in a full room and the room wakes', async () => {
  const r = await room();
  // Eight fixed peers leave the two seats of the model. Tag each variable
  // socket in its advertised capabilities so the snapshot distinguishes
  // sockets 1 and 2, which use the same player ID.
  const observer = await r.join('fixed');
  for (let i = 1; i < 8; i++) await r.join('fixed' + i);
  function roster(s: Socket['first']) {
    const players = s.players.filter(p => !p.id.startsWith('fixed'));
    expect(s.players).toHaveLength(players.length + 8);
    const socketNumber = (id: string) => Number(players.find(p => p.id === id)?.capabilities?.[0]);
    return {
      live: players.map(p => socketNumber(p.id)).sort(),
      playing: s.playingPlayerIds?.map(socketNumber).sort(),
    };
  }
  const current = async () => roster(await snapshot(observer));
  const trace: unknown[] = [{ state: await current() }];
  async function join(i: number, id: string) {
    trace.push({ action: 'Check', params: [i], state: await current() });
    const socket = await r.join(id, [String(i)]);
    trace.push({ action: 'Grant', params: [i], state: roster(socket.first) });
    return socket;
  }
  async function play(i: number, socket: Socket) {
    socket.send({ type: 'play' });
    await observer.next('playback_started');
    trace.push({ action: 'Play', params: [i], state: await current() });
  }
  const original = await join(1, 'owner');
  await join(3, 'peer');
  await play(1, original);
  const replacement = await join(2, 'owner');
  await play(2, replacement);
  await evictDurableObject(r.stub);
  trace.push({ action: 'Wake', state: await current() });
  expect(trace).toEqual(traces.SocketRoom);
});

it('matches SaveRace for a lost PUT, a stale PUT, and both delayed socket edits', async () => {
  const r = await room();
  const a = await r.join('first');
  const b = await r.join('second');
  const ids = ['a', 'b'].map(letter => 'G' + letter.repeat(24) + '.1');
  async function saved() {
    const response = await SELF.fetch(r.url);
    expect(response.status).toBe(200);
    return response.json() as Promise<Session>;
  }
  async function persisted() {
    const session = await saved();
    return { rev: session.serverSeq, grid: lit(session.state.tracks[0]) };
  }
  async function capture(step: number) {
    const { state, serverSeq } = await saved();
    state.tracks[0].steps[step] = true;
    return { state, baseSeq: serverSeq, editIds: [ids[step]] };
  }
  const put = (body: Awaited<ReturnType<typeof capture>>) => SELF.fetch(r.url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const command = (step: number) => ({ type: 'toggle_step', trackId: 't0', step, seq: 1, editId: ids[step] });

  const initial = await persisted();
  const first = await capture(0);
  const second = await capture(1);
  expect((await put(first)).status).toBe(200);
  await a.next('snapshot'); // the first writer loses both reply and snapshot
  const committed = await persisted();
  const conflict = await put(second);
  expect(conflict.status).toBe(409);
  const failed = conflict.ok ? [] : [2];
  const stale = { ...await persisted(), failed: [...failed] };
  b.send(command(1));
  expect((await b.next('step_toggled')).editId).toBe(ids[1]);
  const restored = await persisted();
  // Although writer 1 committed previously, its old body omits writer 2.
  // A stale full replacement must conflict. The original socket command
  // can still be acknowledged without applying the toggle again.
  const retry = await put(first);
  expect(retry.status).toBe(409);
  if (!retry.ok) failed.push(1);
  const rejected = { ...await persisted(), failed: failed.sort() };
  a.send(command(0));
  const duplicate = await a.next('snapshot');
  expect([
    { state: initial },
    { action: 'Capture', params: [1], state: {
      captured: { 1: lit(first.state.tracks[0]), '...': 0 }, base: { 1: first.baseSeq, '...': 0 },
    } },
    { action: 'Capture', params: [2], state: {
      captured: [first, second].map(item => lit(item.state.tracks[0])), base: [first.baseSeq, second.baseSeq],
    } },
    { action: 'Write', params: [1, 'put', false], state: committed },
    { action: 'Write', params: [2, 'put', true], state: stale },
    { action: 'Write', params: [2, 'ws', true], state: restored },
    { action: 'Write', params: [1, 'put', true], state: rejected },
    { action: 'Write', params: [1, 'ws', true], state: { ...await persisted(), written: authors(duplicate.resolvedEditIds, ids) } },
  ]).toEqual(traces.SaveRace);
});

it('matches SaveReplay when an autosave and peer tempo change precede the socket grant', async () => {
  const a = await editor();
  const b = await a.join('peer');
  const roomView = async () => {
    const saved = await a.read();
    return { rev: saved.serverSeq, note: saved.state.tracks[0].steps[0] };
  };
  const visible = () => a.grid().tracks[0].steps[0];

  const initial = await roomView();
  a.start();
  a.edit({ type: 'TOGGLE_STEP', trackId: 't0', step: 0 });
  const toggled = visible();
  expect(await a.save()).toBe(true);
  const [capture] = a.puts;
  const committed = await roomView();
  b.send({ type: 'set_tempo', tempo: 145, seq: 1 });
  expect((await b.next('tempo_changed')).tempo).toBe(145);
  const changed = await roomView();
  const socket = await a.grant();
  expect(capture.editIds).toHaveLength(1);
  const grant = {
    visible: visible(),
    sent: a.sent.filter(msg => msg.type === 'toggle_step').length,
    receipt: socket.first.resolvedEditIds?.includes(capture.editIds![0]),
  };
  await socket.barrier();
  expect(await a.save()).toBe(true);
  expect((await a.read()).state.tempo).toBe(145);
  expect([
    { state: initial },
    { action: 'Toggle', state: { visible: toggled } },
    { action: 'Capture', state: { visible: capture.state.tracks[0].steps[0], rev: capture.baseSeq } },
    { action: 'Put', state: committed },
    { action: 'Peer', params: ['tempo'], state: changed },
    { action: 'Grant', state: grant },
    { action: 'Save', state: await roomView() },
  ]).toEqual(traces.SaveReplay);
});
