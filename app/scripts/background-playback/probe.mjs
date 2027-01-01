import { audioEngine as engine } from '../../src/audio/engine.ts';
import { SCHEDULE_AHEAD_SEC } from '../../src/audio/scheduler-types.ts';
import { scheduler } from '../../src/audio/scheduler.ts';
import { audioMetrics } from '../../src/audio/metrics/audio-metrics.ts';
import { captureBlocks } from './assess.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function measure(started, trace = {}) {
  const tracks = ['kick', 'sampled:acoustic-snare'].map((sampleId, index) => ({
    id: 'probe-' + index, name: sampleId, sampleId, transpose: 0,
    steps: Array.from({ length: 128 }, (_, i) => i % 4 === 0),
    stepCount: 16, parameterLocks: Array.from({ length: 128 }, () => ({ volume: 94 / 127 })),
    volume: .8, pan: 0, muted: false, soloed: false, swing: 0,
  }));
  const grid = { tempo: 120, swing: 0, tracks };
  if (!await engine.prepareForPlayback(tracks)) throw Error('Engine unavailable');
  engine.syncGridAudioState(grid);
  if (!engine.isSampledInstrumentReady('acoustic-snare')) throw Error('Snare unavailable');
  const ctx = engine.getAudioContext();
  if (ctx.state !== 'running') throw Error('Context ' + ctx.state);
  const events = [], lifecycle = [], calls = [];
  const session = () => {
    try { return navigator.audioSession?.type ?? null; } catch { return 'unavailable'; }
  };
  const stamp = event => {
    const { scheduler: stats, implementation } = audioMetrics.getSnapshot();
    return {
      event, visibility: document.visibilityState, state: ctx.state, step: scheduler.getCurrentStep(),
      audioSessionType: session(), implementation, scheduler: stats,
      // Snapshot collection includes voice counts and percentiles. Finish
      // that observer work before starting the 60 ms beat-zero budget.
      ms: performance.now(), audio: ctx.currentTime,
    };
  };
  const mark = event => events.push(stamp(event));
  const rate = ctx.sampleRate;
  Object.assign(trace, { ua: navigator.userAgent, rate, lookahead: SCHEDULE_AHEAD_SEC, events, lifecycle, calls });
  for (const type of ['pagehide', 'pageshow', 'blur', 'focus', 'freeze', 'resume']) {
    window.addEventListener(type, () => lifecycle.push(stamp(type)), true);
  }
  ctx.addEventListener('statechange', () => mark('context'));
  document.addEventListener('visibilitychange', () => mark('visibility'));
  await ctx.audioWorklet.addModule('/scripts/background-playback/meter.js');
  const meter = new AudioWorkletNode(ctx, 'playback-meter', {
    numberOfInputs: 5, numberOfOutputs: 1, outputChannelCount: [1],
  });
  tracks.forEach(({ id }, i) => {
    engine.trackBusManager.getOrCreateBus(id).getOutputNode().connect(meter, 0, i);
  });
  engine.getMasterCaptureTaps().userOutput.connect(meter, 0, 2);
  // Prepare the entire reference before measuring startup. Enqueuing 64
  // gain automation events here on WebKit can itself delay beat zero.
  const pulse = ctx.createBuffer(1, Math.round(rate / 2), rate);
  pulse.getChannelData(0).fill(.5, 0, Math.round(rate * .012));
  const marker = ctx.createBufferSource();
  marker.buffer = pulse;
  marker.loop = true;
  marker.connect(meter, 0, 3);
  // The worklet's currentFrame can repeat even as the signal advances.
  // Encode a separate sample index on a silent tap using exact binary
  // fractions. Start on a block boundary before the transport starts.
  const encoded = ctx.createBuffer(1, rate * 18, rate);
  const data = encoded.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (i + 1) / 4194304;
  const clock = ctx.createBufferSource();
  clock.buffer = encoded;
  clock.connect(meter, 0, 4);
  meter.connect(ctx.destination);
  trace.clockStart = Math.ceil((ctx.currentTime + .08) * rate / 128) * 128;
  clock.start(trace.clockStart / rate);
  await wait(250);
  for (const [method, timeIndex] of [['playSample', 2], ['playSampledInstrument', 3]]) {
    const play = engine[method].bind(engine);
    engine[method] = (...args) => {
      calls.push({ instrument: args[0], when: args[timeIndex], received: ctx.currentTime, step: scheduler.getCurrentStep() });
      return play(...args);
    };
  }
  const observerStart = ctx.currentTime;
  mark('start');
  trace.start = events[0].implementation;
  const origin = events.at(-1).audio;
  // Arm the silent reference before the first synchronous voice dispatch.
  // If start() stalls past 102 ms, scheduling afterwards loses pulse zero
  // even when the audio clock ran uninterrupted.
  marker.start(origin + .09);
  try {
    const schedulerStart = ctx.currentTime;
    scheduler.start(() => grid);
    trace.startup = { observerStart, referenceStart: origin, schedulerStart, schedulerReturn: ctx.currentTime };
    await started();
    // Finish the final 170 ms measurement but stop before the next
    // downbeat enters the 150 ms lookahead at t=15.85.
    while (ctx.currentTime < origin + 15.70) {
      if (performance.now() - events[0].ms > 25000) throw Error('Audio clock stalled');
      await wait(20);
    }
  } finally {
    scheduler.stop();
  }
  mark('stop');
  const raw = await new Promise(resolve => {
    meter.port.onmessage = event => resolve(event.data);
    meter.port.postMessage('read');
  });
  const { blocks, setupBlocks } = captureBlocks(raw, trace.clockStart);
  const beats = Array.from({ length: 32 }, (_, index) => {
    const when = origin + index / 2;
    const rows = blocks.filter(([frame]) => frame / rate >= when && frame / rate < when + .17);
    const peaks = [2, 3, 4, 5].map(j => Math.max(0, ...rows.map(row => row[j])));
    return { index, when, peaks };
  });
  const { scheduler: metrics, implementation } = audioMetrics.getSnapshot();
  meter.disconnect();
  marker.stop();
  clock.stop();
  return Object.assign(trace, { implementation, beats, metrics, setupBlocks, blocks });
}
