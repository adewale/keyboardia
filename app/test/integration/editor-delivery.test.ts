import { evictDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { saveSessionNow, updateSessionNameViaApi } from '../../src/sync/session';
import { editor } from './editor-fixture';

const toggle = { type: 'TOGGLE_STEP', trackId: 't0', step: 0 } as const;
const peerToggle = { type: 'toggle_step', trackId: 't0', step: 0, seq: 1 };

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
