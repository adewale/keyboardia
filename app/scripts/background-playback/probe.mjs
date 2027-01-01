import { audioEngine as engine } from '../../src/audio/engine.ts';
import { scheduler } from '../../src/audio/scheduler.ts';
import { audioMetrics } from '../../src/audio/metrics/audio-metrics.ts';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function measure(started) {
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
  const events = [];
  const mark = event => events.push({
    event, ms: performance.now(), audio: ctx.currentTime,
    visibility: document.visibilityState, state: ctx.state,
  });
  ctx.addEventListener('statechange', () => mark('context'));
  document.addEventListener('visibilitychange', () => mark('visibility'));
  await ctx.audioWorklet.addModule('/scripts/background-playback/meter.js');
  const meter = new AudioWorkletNode(ctx, 'playback-meter', {
    numberOfInputs: 4, numberOfOutputs: 1, outputChannelCount: [1],
  });
  tracks.forEach(({ id }, i) => {
    engine.trackBusManager.getOrCreateBus(id).getOutputNode().connect(meter, 0, i);
  });
  engine.getMasterCaptureTaps().userOutput.connect(meter, 0, 2);
  const marker = ctx.createConstantSource();
  const pulses = ctx.createGain();
  marker.connect(pulses).connect(meter, 0, 3);
  pulses.gain.value = 0;
  marker.start();
  meter.connect(ctx.destination);
  await wait(250);
  const calls = [];
  for (const [method, timeIndex] of [['playSample', 2], ['playSampledInstrument', 3]]) {
    const play = engine[method].bind(engine);
    engine[method] = (...args) => {
      calls.push({ instrument: args[0], when: args[timeIndex], received: ctx.currentTime });
      return play(...args);
    };
  }
  const start = audioMetrics.getSnapshot().implementation;
  mark('start');
  scheduler.start(() => grid);
  const origin = events.at(-1).audio;
  // Pre-scheduled reference bypasses both the sequencer and the audible path.
  for (let i = 0; i < 32; i++) {
    const at = origin + i / 2 + .09;
    pulses.gain.setValueAtTime(.5, at);
    pulses.gain.setValueAtTime(0, at + .012);
  }
  await started();
  while (ctx.currentTime < origin + 15.83) await wait(50);
  scheduler.stop();
  mark('stop');
  const blocks = await new Promise(resolve => {
    meter.port.onmessage = event => resolve(event.data);
    meter.port.postMessage('read');
  });
  const rate = ctx.sampleRate;
  const beats = Array.from({ length: 32 }, (_, index) => {
    const when = origin + index / 2;
    const rows = blocks.filter(([frame]) => frame / rate >= when && frame / rate < when + .17);
    const peaks = [2, 3, 4, 5].map(j => Math.max(0, ...rows.map(row => row[j])));
    return { index, when, peaks };
  });
  const { scheduler: metrics, implementation } = audioMetrics.getSnapshot();
  return { ua: navigator.userAgent, rate, start, implementation, events, calls, beats, metrics, blocks };
}
