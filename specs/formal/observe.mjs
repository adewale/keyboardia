// Exercise production classes in process. Only the asynchronous input is
// controlled here. Read the externally observable state after each operation.
import { AudioRuntimeReadiness } from '../../app/src/audio/audio-runtime-readiness.ts';
import { FakeAudioContext, FakeGainNode, makeSampleFetchStub } from '../../app/src/audio/__fakes__/FakeWebAudio.ts';
import { LRUSampleCache, sampleCache } from '../../app/src/audio/lru-sample-cache.ts';
import { SampledInstrument, SampledInstrumentRegistry } from '../../app/src/audio/sampled-instrument.ts';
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
// A real load, background failure and retry, with deterministic audio bytes.
const originalFetch = globalThis.fetch;
try {
  const instrument = new SampledInstrument('partial');
  instrument.initialize(new FakeAudioContext(), new FakeGainNode());
  const log = record('SampleLoad', () => {
    const phase = instrument.getLoadState();
    const primary = instrument.isReady();
    return {
      primary, extra: instrument.getSampleNotes().includes(72),
      phase: phase === 'complete' ? 'full' :
        phase === 'priority-ready' || (phase === 'loading' && primary) ? 'ready' : phase,
    };
  });
  const reply = Promise.withResolvers();
  const serve = makeSampleFetchStub({
    name: 'partial', priorityNotes: [60],
    samples: [{ note: 60, file: 'main.wav' }, { note: 72, file: 'rest.wav' }],
  });
  globalThis.fetch = url => url.endsWith('rest.wav') ? reply.promise : serve(url);
  const pending = instrument.ensureLoaded();
  log('Load');
  await pending;
  log('Decode', 'main');
  reply.resolve(new Response(null, {status: 503}));
  await instrument.waitForBackgroundLoad();
  log('Fail');
  globalThis.fetch = serve;
  const retry = instrument.ensureLoaded();
  log('Retry');
  await retry;
  log('Decode', 'rest');
  instrument.dispose();
} finally {
  globalThis.fetch = originalFetch;
  sampleCache.clear();
}

// Hold both native decodes. The first bank finishes after a replacement
// registers with the same ID. Follow the byte label to the scheduled source.
try {
  const context = new FakeAudioContext();
  const registry = new SampledInstrumentRegistry();
  const runtime = new AudioRuntimeReadiness();
  const decode = context.decodeAudioData.bind(context);
  function loadBank(name) {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    context.decodeAudioData = async bytes => {
      started.resolve();
      await release.promise;
      return decode(bytes);
    };
    globalThis.fetch = makeSampleFetchStub({ name, samples: [{ note: 60, file: name + '.wav' }] });
    registry.initialize(context, new FakeGainNode());
    registry.register('bank');
    const result = registry.load('bank');
    return { started: started.promise, release: release.resolve, result };
  }
  const previous = loadBank('1');
  await previous.started;
  const log = record('BankHandoff', () => ({
    bank: registry.get('bank').isReady() ? Number(registry.get('bank').getName()) : 0,
    cached: sampleCache.keys().map(key => Number(key.split(':')[1][0])),
    runtime: Number(runtime.getState().instruments?.[0] ?? 0),
    playing: Number(context.createdSources[0]?.buffer?.label?.[0] ?? 0),
  }));
  registry.dispose();
  const current = loadBank('2');
  await current.started;
  log('Swap');
  previous.release();
  await previous.result;
  log('Decode', 1);
  current.release();
  await current.result;
  log('Decode', 2);
  const generation = runtime.beginStart();
  runtime.markBaseReady(generation);
  log('Play');
  runtime.beginPreparing(generation, [registry.get('bank').getName()]);
  log('Prepare');
  runtime.markReady(generation);
  registry.get('bank').playNote('voice', 60, 0);
  log('Ready');
  registry.dispose();
} finally {
  globalThis.fetch = originalFetch;
  sampleCache.clear();
}
console.log(JSON.stringify(traces));
