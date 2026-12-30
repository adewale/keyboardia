// Exercise production classes in process. Only the asynchronous input is
// controlled here. Read the externally observable state after each operation.
import { AudioRuntimeReadiness } from '../../app/src/audio/audio-runtime-readiness.ts';
import { LRUSampleCache } from '../../app/src/audio/lru-sample-cache.ts';
import { SampledInstrumentRegistry } from '../../app/src/audio/sampled-instrument.ts';
import { RecoveryManager } from '../../app/src/sync/RecoveryManager.ts';
import { MutationTracker } from '../../app/src/sync/mutation-tracker.ts';
import { AsyncActionLatch } from '../../app/src/utils/AsyncActionLatch.ts';

const traces = {};
function record(model, project) {
  const observations = traces[model] = [];
  observations.push({ state: project() });
  return (action, ...params) => observations.push({ action, params: params.length ? params : undefined, state: project() });
}

{
  const runtime = new AudioRuntimeReadiness();
  const log = record('Runtime', () => {
    const { status, generation } = runtime.getState();
    return { status, generation };
  });
  const first = runtime.beginStart();
  log('Start');
  runtime.dispose();
  log('Dispose');
  const next = runtime.beginStart();
  log('Start');
  runtime.markBaseReady(first);
  log('Complete', first, true);
  runtime.markBaseReady(next);
  log('Complete', next, true);
  runtime.beginPreparing(next, ['piano']);
  log('Prepare');
  runtime.markReady(next);
  log('Complete', next, true);
}
{
  const cache = new LRUSampleCache({ maxSize: 12, hardLimit: 12 });
  const log = record('CacheGrowth', () => ({
    a: cache.get('a')?.length ?? 0, b: cache.get('b')?.length ?? 0,
    bytes: cache.getMetrics().currentSize / 4,
  }));
  for (const [key, length] of [['a', 1], ['b', 2], ['a', 3]]) {
    cache.set(key, { numberOfChannels: 1, length });
    log('Set', key, length);
  }
}
{
  const registry = new SampledInstrumentRegistry();
  registry.register('bank');
  const log = record('Registry', () => ({ view: registry.getState('bank') }));
  const reply = Promise.withResolvers();
  registry.get('bank').ensureLoaded = () => reply.promise;
  const loading = registry.load('bank');
  log('Load');
  registry.dispose();
  log('Dispose');
  registry.register('bank');
  log('Register');
  reply.resolve(true);
  await loading;
  log('Complete', 1, 'ready');
}
{
  const latch = new AsyncActionLatch();
  let valid = () => false;
  const log = record('ActionLatch', () => ({ active: latch.active, current: valid() }));
  const start = () => {
    const gate = Promise.withResolvers();
    const pending = latch.run(isCurrent => {
      valid = isCurrent;
      return gate.promise;
    });
    log('Run');
    return async () => {
      gate.resolve();
      await pending;
      log('Settle');
    };
  };
  const finish = start();
  latch.cancel();
  log('Cancel');
  await finish();
  await start()();
  latch.cancel();
  log('Cancel');
}
{
  const recovery = new RecoveryManager({ debounceMs: 0 });
  const log = record('Recovery', () => ({ waiting: recovery.isInProgress }));
  log('Gap');
  recovery.request('gap', () => false);
  log('Request', false);
  recovery.request('gap', () => true);
  log('Request', true);
  recovery.reset();
  log('Cut');
}
{
  let sent = false;
  const tracker = new MutationTracker({ enableLogging: false });
  const log = record('Delivery', () => ({
    state: tracker.getMutation(1)?.state ?? (sent ? 'retired' : 'empty'),
  }));
  tracker.trackMutation({ seq: 1, type: 'toggle_step', trackId: 'a', step: 0, sentAt: Date.now(), sentAtServerTime: 0 });
  sent = true;
  log('Send');
  tracker.clearOnSnapshot(1);
  log('Snapshot', 1);
  tracker.confirmMutation(1, 2);
  log('Echo', 2);
  tracker.clearOnSnapshot(1);
  log('Snapshot', 1);
  tracker.clearOnSnapshot(2);
  log('Snapshot', 2);
}
console.log(JSON.stringify(traces));
