import { expect, it, vi } from 'vitest';
import { SampledInstrumentRegistry } from '../../src/audio/sampled-instrument';
import { hasPendingGrid } from '../../src/sync/operations';
import { getCurrentSessionId, saveSession } from '../../src/sync/session';
import traces from '../../../specs/formal/clients/worker-traces.json';
import { editor } from './editor-fixture';

// Pause only the native loading boundary. The registry decides which caller
// may publish readiness, even when two rooms register the same instrument.
function loading(registry: SampledInstrumentRegistry) {
  registry.register('piano');
  const instrument = registry.get('piano')!;
  let resolve!: (ok: boolean) => void;
  const ready = new Promise<boolean>(done => { resolve = done; });
  vi.spyOn(instrument, 'ensureLoaded').mockReturnValue(ready);
  const result = registry.load('piano');
  return () => {
    resolve(true);
    return result;
  };
}

it('matches Ensemble across a pending load, a missed revision and a room change', async () => {
  const registry = new SampledInstrumentRegistry();
  const first = await editor();
  const owner = () => getCurrentSessionId() === first.id ? 1 : 2;
  const finishOld = loading(registry);
  const observed: object[] = [{ state: { session: owner(), bank: registry.getState('piano') } }];
  const delivery = () => hasPendingGrid(first.id) ? 'pending' : 'idle';
  const phase = (room: typeof first) =>
    room.id === getCurrentSessionId() && room.grid().tracks.length === 1 ? 'ready' : 'applying';
  observed.push({ action: 'Apply', state: { phase: phase(first) } });
  first.start();
  const socket = await first.grant();
  observed.push({ action: 'Grant', state: { socket: first.client.isConnected() ? 'open' : 'opening' } });
  first.edit({ type: 'TOGGLE_STEP', trackId: 't0', step: 0 });
  saveSession(first.grid());
  observed.push({ action: 'Edit', state: { delivery: delivery() } });
  first.receive(await socket.next('step_toggled'));
  first.receive(socket.first); // Delayed revision zero. Leave the recovery response in flight.
  observed.push({ action: 'Gap', state: { recovery: first.sent.some(m => m.type === 'request_snapshot') } });
  expect(await first.flush()).toBe(true);
  const committed = (await first.read()).state.tracks[0].steps[0];
  observed.push({ action: 'Flush', state: { save: committed ? 0 : owner(), delivery: delivery() } });

  first.client.disconnect();
  registry.dispose();
  const next = await editor();
  expect(getCurrentSessionId()).toBe(next.id);
  const finishNew = loading(registry);
  observed.push({ action: 'New', state: { session: owner(), bank: registry.getState('piano') } });
  expect(next.grid().tracks[0].steps[0]).toBe(false);
  observed.push({ action: 'Apply', state: { phase: phase(next) } });
  expect(await finishOld()).toBe(false);
  observed.push({ action: 'Decoded', params: [1], state: { bank: registry.getState('piano') } });
  expect(await finishNew()).toBe(true);
  observed.push({ action: 'Decoded', params: [2], state: { bank: registry.getState('piano') } });
  expect(observed).toEqual(traces.Ensemble);
  registry.dispose();
});
