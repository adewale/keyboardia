import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SampledInstrument, type InstrumentManifest } from './sampled-instrument';
import { ChokeGroupRegistry } from './choke-groups';
import { sampleCache } from './lru-sample-cache';
import {
  FakeAudioContext,
  FakeGainNode,
  makeSampleFetchStub,
} from './__fakes__/FakeWebAudio';
import {
  RELEASE_FLOOR_GAIN,
  RELEASE_TAIL_GUARD_SEC,
} from './note-schedule';
import { schedulerMidiForTargetMidi } from '../../scripts/instrument-quality-matrix';

/**
 * Behavioural tests for SampledInstrument.playNote — the function that
 * turns a scheduled note event into Web Audio calls. Covers the fixes
 * from SAMPLE-AUDIT-2026-06:
 *
 *   P1  scheduled start time honoured (was: source.start() immediately)
 *   P1b sprite offsets honoured again
 *   P2  velocity selects velocity layers (was: never reachable)
 *   P4  sustain loops
 *   P5  choke groups
 *   P6  declick attack, downshift tie-break, manifest gainDb
 */

let instrumentCounter = 0;

interface LoadOptions {
  manifest: Partial<InstrumentManifest> & { samples: InstrumentManifest['samples'] };
  chokeRegistry?: ChokeGroupRegistry;
}

async function loadInstrument({ manifest, chokeRegistry }: LoadOptions, ctx = new FakeAudioContext()) {
  const id = manifest.id ?? `test-instrument-${++instrumentCounter}`;
  const fullManifest: InstrumentManifest = {
    name: 'Test Instrument',
    type: 'sampled',
    releaseTime: 0.5,
    ...manifest,
    id,
  };
  vi.stubGlobal('fetch', makeSampleFetchStub(fullManifest));

  const destination = new FakeGainNode();
  const instrument = new SampledInstrument(id, '/instruments', { chokeRegistry });
  instrument.initialize(ctx.asAudioContext(), destination as unknown as AudioNode);

  const loaded = await instrument.ensureLoaded();
  expect(loaded).toBe(true);
  // Progressive loading: wait for the background batch (including all
  // velocity layers, which share a note) to finish.
  const distinctNotes = [...new Set(fullManifest.samples.map(s => s.note))];
  await vi.waitFor(() => {
    const loadedLayers = distinctNotes.reduce(
      (sum, note) => sum + instrument.getVelocityLayerCount(note),
      0
    );
    expect(loadedLayers).toBe(fullManifest.samples.length);
  });

  return { ctx, destination, instrument };
}

beforeEach(() => {
  sampleCache.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const SINGLE_SAMPLE = { samples: [{ note: 60, file: 'C4.mp3' }] };

describe('playNote scheduling (P1)', () => {
  it('renders matrix target coordinates through playbackNote without falling outside the real range', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        playbackNote: 36,
        playableRange: { min: 24, max: 73 },
        samples: [{ note: 36, file: 'kick.mp3' }],
      },
    });
    const schedulerMidi = schedulerMidiForTargetMidi(24, 36);

    const source = instrument.playNote('matrix-min', schedulerMidi, 0, 0.25, 1);

    expect(schedulerMidi).toBe(48);
    expect(source).not.toBeNull();
    expect(ctx.lastSource.playbackRate.value).toBeCloseTo(0.5, 10);
  });

  it('does not try to resume an OfflineAudioContext before rendering', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: SINGLE_SAMPLE });
    ctx.state = 'suspended';
    Object.assign(ctx, { startRendering: vi.fn() });

    instrument.playNote('offline', 60, 0, 0.25, 1);

    expect(ctx.resumeCalls).toBe(0);
  });

  it('starts the source at the scheduled time, not immediately', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: SINGLE_SAMPLE });
    ctx.currentTime = 1.0;

    instrument.playNote('n1', 60, 5.0, 0.25, 1);

    expect(ctx.lastSource.startCalls).toEqual([
      expect.objectContaining({ when: 5.0 }),
    ]);
  });

  it('clamps late notes to currentTime instead of throwing', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: SINGLE_SAMPLE });
    ctx.currentTime = 2.0;

    instrument.playNote('n1', 60, 1.5, 0.25, 1);

    expect(ctx.lastSource.startCalls[0].when).toBe(2.0);
  });

  it('anchors the release envelope to the scheduled start, not the wall clock', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: { ...SINGLE_SAMPLE, releaseTime: 0.8 },
    });
    ctx.currentTime = 0;

    instrument.playNote('n1', 60, 5.0, 0.5, 0.7);

    const gain = ctx.lastGain.gain;
    // Sustain level is held until the note ends at startTime + duration...
    const hold = gain.eventsOfType('setValueAtTime').at(-1)!;
    expect(hold.time).toBe(5.5);
    // ...then released over releaseTime.
    const release = gain.eventsOfType('exponentialRampToValueAtTime')[0];
    expect(release.value).toBe(RELEASE_FLOOR_GAIN);
    expect(release.time).toBeCloseTo(6.3, 10);
    const silence = gain.eventsOfType('linearRampToValueAtTime').at(-1)!;
    expect(silence.value).toBe(0);
    expect(silence.time).toBeCloseTo(6.3 + RELEASE_TAIL_GUARD_SEC, 10);
    // Source stops after the release tail.
    expect(ctx.lastSource.stopCalls[0]).toBeCloseTo(
      6.3 + RELEASE_TAIL_GUARD_SEC,
      10
    );
  });

  it('applies a declick attack ramp from silence at the start time', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: SINGLE_SAMPLE });
    ctx.currentTime = 0;

    instrument.playNote('n1', 60, 5.0, 0.25, 0.9);

    const gain = ctx.lastGain.gain;
    const zero = gain.eventsOfType('setValueAtTime')[0];
    expect(zero.value).toBe(0.0001);
    expect(zero.time).toBe(5.0);
    const attack = gain.eventsOfType('linearRampToValueAtTime')[0];
    expect(attack.value).toBeCloseTo(0.9, 10);
    expect(attack.time).toBeCloseTo(5.003, 10);
  });

  it('uses authored sample attack/release while ignoring decay and sustain', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: { ...SINGLE_SAMPLE, releaseTime: .8 },
    });
    ctx.currentTime = 0;

    instrument.playNote(
      'n1', 60, 5, .25, .9, 127, undefined, 'default',
      { attack: .12, decay: 4, sustain: 0, release: .3 },
    );

    const gain = ctx.lastGain.gain;
    expect(gain.eventsOfType('linearRampToValueAtTime')[0]?.time).toBeCloseTo(5.12, 10);
    expect(gain.eventsOfType('exponentialRampToValueAtTime')[0]?.time).toBeCloseTo(5.55, 10);
  });

  it('releases from the held attack level when the gate closes before attack completes', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: SINGLE_SAMPLE });

    instrument.playNote(
      'n1', 60, 5, .1, .8, 127, undefined, 'default',
      { attack: .5, decay: 0, sustain: 1, release: .2 },
    );

    const ramps = ctx.lastGain.gain.eventsOfType('linearRampToValueAtTime');
    expect(ramps).toHaveLength(2);
    expect(ramps[0]).toMatchObject({ time: 5.1 });
    expect(ramps[0]!.value).toBeCloseTo(.0001 + (.8 - .0001) * .2, 10);
    expect(ramps[1]).toMatchObject({ value: 0, time: 5.1 + .2 + RELEASE_TAIL_GUARD_SEC });
    expect(ctx.lastGain.gain.eventsOfType('setValueAtTime'))
      .not.toContainEqual(expect.objectContaining({ value: .8, time: 5.1 }));
  });

  it('honours a zero release without inserting a hidden 10ms tail', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: SINGLE_SAMPLE });

    instrument.playNote(
      'n1', 60, 5, .25, .8, 127, undefined, 'default',
      { attack: 0, decay: 0, sustain: 1, release: 0 },
    );

    expect(ctx.lastGain.gain.eventsOfType('exponentialRampToValueAtTime')).toHaveLength(0);
    expect(ctx.lastGain.gain.eventsOfType('setValueAtTime'))
      .toContainEqual(expect.objectContaining({ value: .0001, time: 5.25 }));
    expect(ctx.lastSource.stopCalls[0]).toBeCloseTo(5.25 + RELEASE_TAIL_GUARD_SEC, 10);
  });

  it('plays sprite samples from their offset for their duration', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        sprite: 'all.mp3',
        samples: [
          { note: 60, offset: 1.5, duration: 2.0 },
          { note: 72, offset: 4.0, duration: 1.0 },
        ],
      },
    });
    ctx.currentTime = 0;

    instrument.playNote('n1', 60, 3.0, 0.25, 1);

    expect(ctx.lastSource.startCalls[0]).toEqual({
      when: 3.0,
      offset: 1.5,
      duration: 2.0,
    });
  });
});

describe('velocity layers (P2)', () => {
  const THREE_LAYERS = {
    samples: [
      { note: 60, file: 'C4-pp.mp3', velocityMin: 0, velocityMax: 50 },
      { note: 60, file: 'C4-mf.mp3', velocityMin: 51, velocityMax: 100 },
      { note: 60, file: 'C4-ff.mp3', velocityMin: 101, velocityMax: 127 },
    ],
  };

  it('selects the pp layer for low velocity', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: THREE_LAYERS });
    instrument.playNote('n1', 60, 0, 0.25, 1, 30);
    expect(ctx.lastSource.buffer?.label).toBe('C4-pp.mp3');
  });

  it('selects the ff layer for maximum velocity', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: THREE_LAYERS });
    instrument.playNote('n1', 60, 0, 0.25, 1, 127);
    expect(ctx.lastSource.buffer?.label).toBe('C4-ff.mp3');
  });

  it('retains the full-velocity fallback when no layer input is given', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: THREE_LAYERS });
    instrument.playNote('n1', 60, 0, 0.25, 1);
    expect(ctx.lastSource.buffer?.label).toBe('C4-ff.mp3');
  });
});

describe('sample-specific playback metadata (pipeline stages 5-6)', () => {
  it('applies sample gain once in addition to the instrument trim', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        ...SINGLE_SAMPLE,
        gainDb: -6,
        samples: [{ note: 60, file: 'C4.mp3', gainDb: -6 }],
      },
    });

    instrument.playNote('n1', 60, 0, 0.25, 1);

    const attack = ctx.lastGain.gain.eventsOfType('linearRampToValueAtTime')[0];
    expect(attack.value).toBeCloseTo(Math.pow(10, -12 / 20), 5);
  });

  it('applies tuning cents and bounded playback offsets non-destructively', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        samples: [{
          note: 60,
          file: 'C4.mp3',
          tuneCents: -50,
          startOffset: 0.1,
          endOffset: 1.0,
        }],
      },
    });

    instrument.playNote('n1', 60, 2, 0.25, 1);

    expect(ctx.lastSource.playbackRate.value).toBeCloseTo(2 ** (-50 / 1200), 10);
    expect(ctx.lastSource.startCalls[0]).toEqual({ when: 2, offset: 0.1, duration: 0.9 });
  });

  it('uses a manifest-wide codec-delay trim unless a sample overrides it', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        startOffset: 0.048,
        samples: [{ note: 60, file: 'C4.m4a' }],
      },
    });

    instrument.playNote('n1', 60, 2, 0.25, 1);

    expect(ctx.lastSource.startCalls[0]).toEqual({ when: 2, offset: 0.048 });
  });

  it('adapts short decoder priming for percussion without clipping the attack', async () => {
    const id = '808-kick';
    const fullManifest: InstrumentManifest = {
      id,
      name: '808 Kick',
      type: 'sampled',
      releaseTime: 0.5,
      playbackNote: 36,
      samples: [{ note: 36, file: 'kick.mp3' }],
    };
    vi.stubGlobal('fetch', makeSampleFetchStub(fullManifest));
    const ctx = new FakeAudioContext();
    ctx.decodeAudioData = async () => {
      const buffer = ctx.createBuffer(1, 48_000, 48_000);
      buffer.getChannelData(0)[624] = 0.9; // 13 ms decoder priming
      return buffer;
    };
    const instrument = new SampledInstrument(id);
    instrument.initialize(ctx.asAudioContext(), new FakeGainNode() as unknown as AudioNode);
    expect(await instrument.ensureLoaded()).toBe(true);

    instrument.playNote('kick', 60, 2, 0.25, 1);

    expect(ctx.lastSource.startCalls[0].offset).toBeCloseTo(0.008, 8);
  });

  it.each([
    ['G4.mp3', 1208, 968],
    ['G4.mp3', 7, 0],
    ['G4.wav', 1208, 0],
    ['G4.mp3', 2400, 0],
  ] as const)('adapts only measured priming on pitched %s with %i quiet frames', async (file, onset, trim) => {
    const id = 'french-horn';
    vi.stubGlobal('fetch', makeSampleFetchStub({
      id, name: 'French Horn', type: 'sampled', releaseTime: 0.6, samples: [{ note: 67, file }],
    }));
    const ctx = new FakeAudioContext();
    ctx.decodeAudioData = async () => {
      const buffer = ctx.createBuffer(1, 48000, 48000);
      buffer.getChannelData(0)[onset] = 0.9;
      return buffer;
    };
    const instrument = new SampledInstrument(id);
    instrument.initialize(ctx.asAudioContext(), new FakeGainNode() as unknown as AudioNode);
    expect(await instrument.ensureLoaded()).toBe(true);
    instrument.playNote('horn', 67, 2, 0.25, 1);
    expect(ctx.lastSource.startCalls[0].offset ?? 0).toBeCloseTo(trim / 48000, 8);
  });

  it('uses a provenance-backed AAC ceiling only when this decoder exposes delay', async () => {
    const id = 'alto-sax';
    const fullManifest: InstrumentManifest = {
      id,
      name: 'Alto Sax',
      type: 'sampled',
      releaseTime: 0.4,
      maxAdaptiveCodecDelay: 0.06,
      samples: [{ note: 50, file: 'D3-soft.m4a' }],
    };
    vi.stubGlobal('fetch', makeSampleFetchStub(fullManifest));
    const ctx = new FakeAudioContext();
    ctx.decodeAudioData = async () => {
      const buffer = ctx.createBuffer(1, 48_000, 48_000);
      buffer.getChannelData(0)[2_344] = 0.9; // 48.83 ms in Node's AAC timeline
      return buffer;
    };
    const instrument = new SampledInstrument(id);
    instrument.initialize(ctx.asAudioContext(), new FakeGainNode() as unknown as AudioNode);
    expect(await instrument.ensureLoaded()).toBe(true);

    instrument.playNote('sax', 50, 2, 0.25, 1);

    expect(ctx.lastSource.startCalls[0].offset).toBeCloseTo(2_344 / 48_000 - 0.005, 8);
  });
});

describe('velocity crossfades and deterministic round robins (pipeline stage 7)', () => {
  it('repairs a crossfade calibrated with the previous root without changing polarity', async () => {
    const ctx = new FakeAudioContext(1000);
    ctx.decodedDuration = .1;
    const decode = ctx.decodeAudioData.bind(ctx);
    ctx.decodeAudioData = async data => {
      const buffer = await decode(data);
      // Root 50 has a 4:1 level ratio. Root 53 has equal, opposite impulses.
      buffer.getChannelData(0)[20] = buffer.label === '50-soft.wav' ? .25 :
        buffer.label === '53-loud.wav' ? -1 : 1;
      return buffer;
    };
    const { instrument } = await loadInstrument({
      manifest: {
        velocityBlend: 'paired',
        velocityCrossfade: 18,
        samples: [50, 53].flatMap(note => [
          { note, file: note + '-soft.wav', velocityMin: 0, velocityMax: 80 },
          { note, file: note + '-loud.wav', velocityMin: 81, velocityMax: 127 },
        ]),
      },
    }, ctx);
    // Inject the observed stale pair after load-time polarity alignment.
    const layers = (note: number) => [...instrument['samples'].get(note)!]
      .sort((a, b) => a.velocityMin - b.velocityMin);
    const [priorSoft, priorLoud] = layers(50);
    const [soft, loud] = layers(53);
    soft.blendCalibration!.set(loud, priorSoft.blendCalibration!.get(priorLoud)!);

    const read = vi.spyOn(soft.buffer, 'getChannelData');
    for (const time of [0, 1]) {
      const from = ctx.createdGains.length;
      instrument.playNote('probe-' + time, 52, time, .25, 1, 80.5);
      const peaks = ctx.createdGains.slice(from).map(node =>
        node.gain.eventsOfType('linearRampToValueAtTime')[0]?.value ?? node.gain.value);
      expect(peaks).toEqual([.5, .5, -1]);
      if (time === 0) expect(read).toHaveBeenCalled();
      else expect(read).not.toHaveBeenCalled();
      read.mockClear();
    }
    read.mockRestore();
  });

  it('uses the exact RR pair on both sides of a middle layer and leaves single takes alone', async () => {
    const ctx = new FakeAudioContext(1000);
    ctx.decodedDuration = .1;
    const decode = ctx.decodeAudioData.bind(ctx);
    ctx.decodeAudioData = async data => {
      const buffer = await decode(data);
      const frame = buffer.label === 'rr1.wav' ? 21 : 20;
      buffer.getChannelData(0)[frame] = buffer.label === 'high.wav' ? -1 : 1;
      return buffer;
    };
    const mid = { note: 60, velocityMin: 41, velocityMax: 80, roundRobinGroup: 'mid' };
    const { instrument } = await loadInstrument({
      manifest: {
        velocityBlend: 'paired',
        velocityCrossfade: 8,
        samples: [
          { note: 60, file: 'high.wav', velocityMin: 81, velocityMax: 127 },
          { ...mid, file: 'rr1.wav', roundRobinIndex: 1 },
          { note: 60, file: 'low.wav', velocityMin: 0, velocityMax: 40 },
          { ...mid, file: 'rr0.wav', roundRobinIndex: 0 },
          { note: 62, file: 'solo.wav' },
        ],
      },
    }, ctx);
    const play = (note: number, velocity: number) => {
      const from = ctx.createdGains.length;
      instrument.playNote('note-' + from, note, from, .25, 1, velocity);
      return ctx.createdGains.slice(from).map(node =>
        node.gain.eventsOfType('linearRampToValueAtTime')[0]?.value ?? node.gain.value);
    };
    expect(play(60, 40.5)).toEqual([.5, .5]); // coincident
    expect(play(60, 40.5)).toEqual([expect.closeTo(Math.SQRT1_2), expect.closeTo(Math.SQRT1_2)]); // disjoint
    // The high take cancels rr0. Only the high source passes through
    // the polarity inverter and both envelope peaks remain positive.
    expect(play(60, 78.5)).toEqual([.75, .25, -1]);
    expect(ctx.lastSource.buffer?.label).toBe('high.wav');
    expect(ctx.lastSource.connectedTo).toEqual([ctx.lastGain]);
    expect(ctx.lastGain.connectedTo).toEqual([ctx.createdGains.at(-2)]);
    // Even when rr1 is disjoint, the high take must keep the same polarity.
    expect(play(60, 80.5)).toEqual([expect.closeTo(Math.SQRT1_2), expect.closeTo(Math.SQRT1_2), -1]);
    expect(play(60, 82.5)).toEqual([.25, .75, -1]);
    expect(play(60, 127)).toEqual([1, -1]);
    expect(play(62, 40.5)).toEqual([1]);
    expect(ctx.lastSource.buffer?.label).toBe('solo.wav');
  });

  it.each([false, true])('aligns a chain of cancelling layers through solo endpoints (reverse=%s)', async reverse => {
    const ctx = new FakeAudioContext(1000);
    ctx.decodedDuration = .1;
    const decode = ctx.decodeAudioData.bind(ctx);
    ctx.decodeAudioData = async data => {
      const buffer = await decode(data);
      buffer.getChannelData(0)[20] = buffer.label === 'mid.wav' ? -1 : 1;
      return buffer;
    };
    const samples = [
      { note: 70, file: 'soft.wav', velocityMin: 0, velocityMax: 55 },
      { note: 70, file: 'mid.wav', velocityMin: 56, velocityMax: 94 },
      { note: 70, file: 'high.wav', velocityMin: 95, velocityMax: 127 },
    ];
    const { instrument } = await loadInstrument({
      manifest: { velocityBlend: 'paired', velocityCrossfade: 9, samples: reverse ? samples.reverse() : samples },
    }, ctx);
    // Compute the signed impulse as a pair of coincident tracks would hear it.
    // Changing which contribution is inverted at 94/95 used to cancel both.
    const signed = (velocity: number) => {
      const from = ctx.createdSources.length;
      instrument.playNote('v-' + velocity, 70, 0, .65, 1, velocity);
      return ctx.createdSources.slice(from).reduce((sum, source) => {
        const first = source.connectedTo[0] as typeof ctx.lastGain;
        const inverted = first.gain.value === -1;
        const envelope = inverted ? first.connectedTo[0] as typeof ctx.lastGain : first;
        const level = envelope.gain.eventsOfType('linearRampToValueAtTime')[0].value;
        return sum + level * (inverted ? -1 : 1) * source.buffer!.getChannelData(0)[20];
      }, 0);
    };
    for (const v of [1, 55, 56, 80, 94, 95, 127]) expect(signed(v)).toBeCloseTo(1, 8);
  });

  it('crossfades adjacent velocity layers with gains that sum to note volume', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        velocityCrossfade: 8,
        samples: [
          { note: 60, file: 'soft.mp3', velocityMin: 0, velocityMax: 63 },
          { note: 60, file: 'loud.mp3', velocityMin: 64, velocityMax: 127 },
        ],
      },
    });
    const sourceStart = ctx.createdSources.length;
    const gainStart = ctx.createdGains.length;

    instrument.playNote('n1', 60, 0, 0.25, 1, 64);

    const sources = ctx.createdSources.slice(sourceStart);
    const gains = ctx.createdGains.slice(gainStart);
    expect(sources.map(source => source.buffer?.label)).toEqual(['soft.mp3', 'loud.mp3']);
    const attackValues = gains.map(gain => gain.gain.eventsOfType('linearRampToValueAtTime')[0].value);
    expect(attackValues[0] + attackValues[1]).toBeCloseTo(1, 10);
    expect(attackValues.every(value => value > 0 && value < 1)).toBe(true);
  });

  it('selects takes by room position even for voices with different local IDs', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: {
      samples: [0, 1].map(roundRobinIndex => ({
        note: 60, file: `take-${roundRobinIndex}.mp3`, roundRobinGroup: 'pair', roundRobinIndex,
      })),
    } });
    const render = (id: string, selectionKey: string) => {
      instrument.playVoice({ id, selectionKey, time: 0, midiNote: 60, mode: 'gate' });
      return ctx.lastSource.buffer?.label;
    };
    const first = render('peer-1', 'step-128');
    expect(render('peer-2', 'step-128')).toBe(first);
    expect(render('peer-3', 'step-129')).not.toBe(first);
    expect(instrument.getActiveVoiceCount()).toBe(3);
  });

  it('cycles round robins before repeating', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        samples: [
          { note: 60, file: 'rr2.mp3', roundRobinGroup: 'hit', roundRobinIndex: 2 },
          { note: 60, file: 'rr0.mp3', roundRobinGroup: 'hit', roundRobinIndex: 0 },
          { note: 60, file: 'rr1.mp3', roundRobinGroup: 'hit', roundRobinIndex: 1 },
        ],
      },
    });
    const start = ctx.createdSources.length;
    for (let i = 0; i < 4; i++) instrument.playNote(`n${i}`, 60, i, 0.25, 1);
    expect(ctx.createdSources.slice(start).map(source => source.buffer?.label))
      .toEqual(['rr0.mp3', 'rr1.mp3', 'rr2.mp3', 'rr0.mp3']);
  });
});

describe('nearest-sample tie-break (P6)', () => {
  it('prefers shifting DOWN from the higher sample when equidistant', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        samples: [
          { note: 55, file: 'G3.mp3' },
          { note: 65, file: 'F4.mp3' },
        ],
      },
    });

    instrument.playNote('n1', 60, 0, 0.25, 1);

    expect(ctx.lastSource.buffer?.label).toBe('F4.mp3');
    expect(ctx.lastSource.playbackRate.value).toBeCloseTo(
      Math.pow(2, -5 / 12),
      10
    );
  });
});

describe('sustain loops (P4)', () => {
  const LOOPED = {
    samples: [{ note: 60, file: 'C4.mp3', loop: true, loopStart: 0.8, loopEnd: 3.2 }],
  };

  it('enables looping for notes with a duration', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: LOOPED });
    instrument.playNote('n1', 60, 0, 2.0, 1);
    expect(ctx.lastSource.loop).toBe(true);
    expect(ctx.lastSource.loopStart).toBe(0.8);
    expect(ctx.lastSource.loopEnd).toBe(3.2);
  });

  it('does NOT loop sustained notes with no duration (nothing would ever stop them)', async () => {
    const { ctx, instrument } = await loadInstrument({ manifest: LOOPED });
    instrument.playNote('n1', 60, 0, undefined, 1);
    expect(ctx.lastSource.loop).toBe(false);
  });

  it('ignores invalid loop regions instead of producing garbage playback', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        samples: [{ note: 60, file: 'C4.mp3', loop: true, loopStart: 3, loopEnd: 1 }],
      },
    });
    instrument.playNote('n1', 60, 0, 2.0, 1);
    expect(ctx.lastSource.loop).toBe(false);
  });
});

describe('manifest gainDb (P6)', () => {
  it('scales the note gain by the manifest trim', async () => {
    const { ctx, instrument } = await loadInstrument({
      manifest: { ...SINGLE_SAMPLE, gainDb: -6 },
    });

    instrument.playNote('n1', 60, 0, 0.25, 1);

    const attack = ctx.lastGain.gain.eventsOfType('linearRampToValueAtTime')[0];
    expect(attack.value).toBeCloseTo(Math.pow(10, -6 / 20), 5);
  });
});

describe('choke groups (P5)', () => {
  it('a closed-hat hit chokes a ringing open hat across instruments', async () => {
    const registry = new ChokeGroupRegistry();
    const open = await loadInstrument({
      manifest: {
        id: 'test-open-hat',
        chokeGroup: 'hihat',
        samples: [{ note: 46, file: 'open.mp3' }],
      },
      chokeRegistry: registry,
    });
    const closed = await loadInstrument({
      manifest: {
        id: 'test-closed-hat',
        chokeGroup: 'hihat',
        samples: [{ note: 42, file: 'closed.mp3' }],
      },
      chokeRegistry: registry,
    });

    open.instrument.playNote('n1', 46, 1.0, 4.0, 1);
    const openSource = open.ctx.lastSource;
    const openGain = open.ctx.lastGain;

    closed.instrument.playNote('n2', 42, 2.0, 0.25, 1);

    // The open hat fades out at the closed hat's start time and stops.
    const fade = openGain.gain.eventsOfType('setTargetAtTime')[0];
    expect(fade).toBeDefined();
    expect(fade.value).toBe(0);
    expect(fade.time).toBe(2.0);
    expect(openSource.stopCalls.length).toBeGreaterThan(0);
  });

  it('a naturally-ended note is never choked retroactively', async () => {
    const registry = new ChokeGroupRegistry();
    const { ctx, instrument } = await loadInstrument({
      manifest: {
        id: 'test-hat-ended',
        chokeGroup: 'hihat',
        samples: [{ note: 42, file: 'closed.mp3' }],
      },
      chokeRegistry: registry,
    });

    instrument.playNote('n1', 42, 1.0, 0.25, 1);
    const first = ctx.lastSource;
    first.fireEnded();

    instrument.playNote('n2', 42, 2.0, 0.25, 1);
    expect(first.stopCalls.filter(t => t >= 2.0)).toHaveLength(0);
  });

  it('instruments without a chokeGroup never enter the registry', async () => {
    const registry = new ChokeGroupRegistry();
    const { instrument } = await loadInstrument({
      manifest: { id: 'test-no-choke', samples: [{ note: 60, file: 'C4.mp3' }] },
      chokeRegistry: registry,
    });
    instrument.playNote('n1', 60, 1.0, 0.25, 1);
    expect(registry.activeCount('hihat')).toBe(0);
  });
});
