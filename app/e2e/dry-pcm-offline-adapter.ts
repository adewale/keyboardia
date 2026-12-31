/**
 * Chromium offline companion to the isolated real-time AudioWorklet smoke.
 * Separate audio graph per case. The only sink is the production track tap.
 */
import * as Tone from 'tone';
import type { DryPcmMatrixCase } from '../scripts/instrument-quality-matrix';
import { AudioEngine } from '../src/audio/engine';
import { AudioGraphOwner } from '../src/audio/audio-graph-owner';
import { TrackBusManager } from '../src/audio/track-bus-manager';
import { sampledInstrumentRegistry } from '../src/audio/sampled-instrument';
import { createSynthesizedSamples } from '../src/audio/samples';
import { synthEngine } from '../src/audio/synth';
import { isSynthRendererApproved } from '../src/audio/synth-renderer-migration';
import { mulberry32 } from '../src/test/seeded-random';
import pitchWorklet from '../src/audio/worklets/pitch-shift.worklet.ts?worker&url';

// Tone lazily allocates a global noise buffer per colour. Allocate them
// before the first note with a fixed, separate RNG stream so the first
// instrument/worker doesn't consume a different number of random samples.
let noiseReady = false;
function prepareNoise() {
  if (noiseReady) return;
  Math.random = mulberry32(0x4b424941);
  for (const type of ['white', 'pink', 'brown'] as const) {
    new Tone.Noise(type).start(0).dispose();
  }
  noiseReady = true;
}

// The release matrix is pinned to 44.1 kHz. The track dynamics regression
// also sends its unison clap fixture through the very same graph at 48 kHz.
type OfflineCase = Omit<DryPcmMatrixCase, 'sampleRate'> & { sampleRate: 44_100 | 48_000 };
export async function renderOffline(plan: OfflineCase) {
  const { instrumentId, sampleRate } = plan;
  if (!plan.random.locked || plan.random.seed === null) throw Error('Expected a seeded matrix case');
  const frames = Math.round(plan.durationSeconds * sampleRate);
  const context = new OfflineAudioContext(2, frames, sampleRate);
  const audio = context as unknown as AudioContext;
  const clock = new Tone.OfflineContext(context);
  const engine = new AudioEngine();
  const track = 'dry-pcm';
  const master = context.createGain();
  const buses = new TrackBusManager(audio, master);
  // Use the actual per-track engine factories and dispatch. Bypass only
  // AudioEngine.initialize's live device lifecycle and master effect chain.
  const graph = new AudioGraphOwner(audio, engine.getRuntimeState().generation);
  Object.assign(engine, { audioContext: audio, trackBusManager: buses, masterGain: master, audioGraph: graph });
  // Chromium can sum three or more incoming buffers in address order,
  // introducing last-bit differences between identical seed replays.
  // Limit each summing junction to a pair, in event order, before the
  // shared track limiter. No rounding, rescaling or PCM edits.
  const originalConnect = AudioNode.prototype.connect;
  const sums = new Map<AudioNode, AudioNode>();
  AudioNode.prototype.connect = function(this: AudioNode, destination: AudioNode | AudioParam, ...ports: number[]) {
    if (this.context === context && destination instanceof AudioNode && destination.numberOfInputs === 1
      && destination.channelCountMode === 'max' && !(destination instanceof AudioDestinationNode)) {
      const parent = sums.get(destination);
      const branch = parent ? context.createGain() : destination;
      if (parent) Reflect.apply(originalConnect, branch, [parent]);
      sums.set(destination, branch);
      Reflect.apply(originalConnect, this, [branch, ...ports]);
      return destination;
    }
    return Reflect.apply(originalConnect, this, [destination, ...ports]);
  } as typeof originalConnect;
  const [kind, preset] = instrumentId.split(':');
  const original = Math.random;

  try {
    Tone.setContext(clock);
    prepareNoise();
    Math.random = mulberry32(plan.random.seed);
    if (kind === 'sampled') {
      sampledInstrumentRegistry.initialize(audio, master);
      sampledInstrumentRegistry.register(preset, '/instruments');
      if (!await sampledInstrumentRegistry.load(preset)
        || await sampledInstrumentRegistry.get(preset)?.waitForBackgroundLoad() !== 'complete') {
        throw Error('Incomplete instrument ' + instrumentId);
      }
    } else if (kind === 'tone' || kind === 'advanced' || (kind === 'synth' && isSynthRendererApproved(preset))) {
      Object.assign(engine, { toneInitialized: true });
      if (kind === 'tone') await engine.warmToneSynthForTrack(track);
      else await engine.warmAdvancedSynthForTrack(track, kind === 'synth' ? 'native:' + preset : preset);
    } else if (kind === 'synth') {
      synthEngine.initialize(audio, master);
    } else {
      if (plan.notes.some(note => Math.abs(note.midi - 60) > 6)) {
        await context.audioWorklet.addModule(pitchWorklet);
        Object.assign(engine, { pitchShiftLoaded: true });
      }
      Object.assign(engine, { samples: await createSynthesizedSamples(audio) });
    }
    const bus = buses.getOrCreateBus(track);
    if (bus.getVolume() !== 1 || bus.getPan() !== 0 || bus.isMuted()) throw Error('Non-neutral track');
    bus.getOutputNode().connect(context.destination);
    for (const [index, note] of plan.notes.entries()) {
      const time = Math.round(note.startSeconds * sampleRate) / sampleRate;
      const gate = Math.round(note.gateSeconds * sampleRate) / sampleRate;
      const id = 'note-' + index;
      const offset = note.midi - 60;
      if (kind === 'sampled') {
        engine.playSampledInstrument(preset, id, note.midi, time, gate, 1, track, note.velocity);
      } else if (kind === 'tone') {
        engine.playToneSynth(preset as Parameters<AudioEngine['playToneSynth']>[0], offset, time, gate, 1, track, note.velocity);
      } else if (kind === 'advanced') {
        engine.playAdvancedSynth(preset, offset, time, gate, 1, track, note.velocity);
      } else if (kind === 'synth') {
        engine.playSynthNote(id, preset, offset, time, gate, 1, track, note.velocity);
      } else {
        engine.playSample(instrumentId, track, time, gate, offset, 1, note.velocity,
          'quality-matrix-seed-' + plan.random.seed + '-event-' + index);
      }
    }
    const result = await clock.render(false);
    if (result.sampleRate !== sampleRate || result.numberOfChannels !== 2 || result.length !== frames) {
      throw Error('Offline renderer returned invalid geometry');
    }
    const pcm = new Float32Array(frames * 2);
    pcm.set(result.getChannelData(0), 0);
    pcm.set(result.getChannelData(1), frames);
    const bytes = new Uint8Array(pcm.buffer);
    return {
      sampleRate: result.sampleRate, frames: result.length,
      data: (bytes as Uint8Array & { toBase64(): string }).toBase64(),
    };
  } finally {
    AudioNode.prototype.connect = originalConnect;
    Math.random = original;
    engine.dispose();
    clock.dispose();
  }
}
