import { describe, it, expect } from 'vitest';
import {
  nearestSampleNote,
  measureVelocityBlend,
  pairedVelocityWeights,
  selectRoundRobinVariant,
  selectVelocityGroupBlend,
  validatedLoop,
  dbToGain,
} from './sample-selection';

describe('nearestSampleNote', () => {
  it('returns the exact note when sampled', () => {
    expect(nearestSampleNote([36, 48, 60, 72], 60)).toBe(60);
  });

  it('returns the closest note otherwise', () => {
    expect(nearestSampleNote([36, 48, 60, 72], 62)).toBe(60);
    expect(nearestSampleNote([36, 48, 60, 72], 67)).toBe(72);
  });

  it('prefers the HIGHER sample on ties (downward shifts sound better)', () => {
    // 54 is exactly 6 semitones from both 48 and 60.
    expect(nearestSampleNote([48, 60], 54)).toBe(60);
    // 60 is exactly 12 from both 48 and 72.
    expect(nearestSampleNote([48, 72], 60)).toBe(72);
  });

  it('returns undefined for an empty list', () => {
    expect(nearestSampleNote([], 60)).toBeUndefined();
  });
});

describe('velocity crossfades and round robins', () => {
  const layers = [
    { velocityMin: 0, velocityMax: 63, file: 'soft' },
    { velocityMin: 64, velocityMax: 127, file: 'loud' },
  ];

  it('returns one layer outside a crossfade and normalized weights inside it', () => {
    expect(selectVelocityGroupBlend(layers, 20, 8)).toEqual([{ layers: [layers[0]], weight: 1 }]);
    const blend = selectVelocityGroupBlend(layers, 64, 8);
    expect(blend.flatMap(item => item.layers.map(layer => layer.file))).toEqual(['soft', 'loud']);
    expect(blend[0].weight + blend[1].weight).toBeCloseTo(1, 12);
    expect(blend[0].weight).toBeGreaterThan(0);
    expect(blend[1].weight).toBeGreaterThan(0);
  });

  it('selects round robins deterministically by declared index', () => {
    const variants = [
      { ...layers[0], file: 'rr2', roundRobinIndex: 2 },
      { ...layers[0], file: 'rr0', roundRobinIndex: 0 },
      { ...layers[0], file: 'rr1', roundRobinIndex: 1 },
    ];
    expect([0, 1, 2, 3].map(cursor => selectRoundRobinVariant(variants, cursor)?.file))
      .toEqual(['rr0', 'rr1', 'rr2', 'rr0']);
  });
});

describe('validatedLoop', () => {
  it('returns null when looping is not requested', () => {
    expect(validatedLoop({})).toBeNull();
    expect(validatedLoop({ loopStart: 1 })).toBeNull();
  });

  it('returns a loop spec when loop: true', () => {
    expect(validatedLoop({ loop: true, loopStart: 0.8, loopEnd: 3.2 })).toEqual({
      start: 0.8,
      end: 3.2,
    });
  });

  it('defaults start to 0 and leaves end open (= buffer end)', () => {
    expect(validatedLoop({ loop: true })).toEqual({ start: 0 });
  });

  it('rejects inverted or degenerate regions', () => {
    expect(validatedLoop({ loop: true, loopStart: 2, loopEnd: 1 })).toBeNull();
    expect(validatedLoop({ loop: true, loopStart: 2, loopEnd: 2 })).toBeNull();
  });

  it('rejects non-finite or negative bounds', () => {
    expect(validatedLoop({ loop: true, loopStart: -1 })).toBeNull();
    expect(validatedLoop({ loop: true, loopStart: NaN })).toBeNull();
    expect(validatedLoop({ loop: true, loopEnd: Infinity })).toBeNull();
  });

  it('prefers decoded-frame loops and validates them against the actual buffer', () => {
    const sustainLoop = {
      startFrame: 44_100,
      endFrame: 176_400,
      crossfadeFrames: 256,
      direction: 'forward' as const,
    };
    expect(validatedLoop(
      { loop: true, loopStart: 9, loopEnd: 10, sustainLoop },
      { length: 220_500, sampleRate: 44_100 },
    )).toEqual({ start: 1, end: 4, crossfadeFrames: 256, direction: 'forward' });
    expect(validatedLoop(
      { loop: true, sustainLoop: { ...sustainLoop, endFrame: 300_000 } },
      { length: 220_500, sampleRate: 44_100 },
    )).toBeNull();
    expect(validatedLoop({ loop: true, sustainLoop })).toBeNull();
  });

  it('keeps authored loop time stable when decodeAudioData resamples 44.1k assets to 48k', () => {
    expect(validatedLoop({
      loop: true,
      sustainLoop: {
        startFrame: 44_100,
        endFrame: 176_400,
        crossfadeFrames: 441,
        direction: 'forward',
      },
    }, {
      length: 240_000,
      sampleRate: 48_000,
    }, 44_100)).toEqual({
      start: 1,
      end: 4,
      crossfadeFrames: 480,
      direction: 'forward',
    });
  });

  it('requires explicit matching evidence for a zero-frame crossfade', () => {
    const mapping = {
      loop: true,
      sustainLoop: {
        startFrame: 1_000,
        endFrame: 10_000,
        crossfadeFrames: 0,
        direction: 'forward' as const,
      },
    };
    const decoded = { length: 20_000, sampleRate: 44_100 };
    expect(validatedLoop(mapping, decoded, 44_100)).toBeNull();
    expect(validatedLoop(mapping, decoded, 44_100, {
      status: 'legacy-click-free-approved',
      crossfadeFrames: 0,
      note: 'Audited shipped loop.',
    })).toEqual(expect.objectContaining({ crossfadeFrames: 0 }));
  });
});

describe('dbToGain', () => {
  it('is identity at 0 dB', () => {
    expect(dbToGain(0)).toBe(1);
  });

  it('matches the 20·log10 convention', () => {
    expect(dbToGain(-6)).toBeCloseTo(0.501, 2);
    expect(dbToGain(6)).toBeCloseTo(1.995, 2);
  });

  it('is total: non-finite input is treated as 0 dB', () => {
    expect(dbToGain(NaN)).toBe(1);
    expect(dbToGain(Infinity)).toBe(1);
  });

  it('clamps malformed runtime gain to the manifest ±24 dB contract', () => {
    expect(dbToGain(200)).toBeCloseTo(dbToGain(24), 12);
    expect(dbToGain(-200)).toBeCloseTo(dbToGain(-24), 12);
  });
});

describe('paired velocity measurements', () => {
  function take(at: number, left: number, right: number) {
    const channels = [left, right].map(amplitude => {
      const pcm = new Float32Array(64);
      pcm[at] = amplitude;
      return pcm;
    });
    return {
      buffer: {
        length: 64,
        numberOfChannels: 2,
        sampleRate: 1000,
        getChannelData: (channel: number) => channels[channel],
      },
      gainDb: 0,
    };
  }

  it('accounts for onset, tuning and layer trims on short stereo notes without changing PCM', () => {
    const soft = take(20, .75, .25);
    // 1.05× playback puts the pulse at frame 20 after removing three
    // frames of decoder padding. The unison control stays one frame late.
    const loud = { ...take(24, .125, .375), offset: .003, gainDb: 20 * Math.log10(2) };
    expect(measureVelocityBlend(soft, loud)).toBeUndefined();
    expect(measureVelocityBlend(soft, loud, 'paired')?.correlation).toBe(0);
    const calibrated = measureVelocityBlend(soft, { ...loud, tuneCents: 1200 * Math.log2(1.05) }, 'paired');
    expect(calibrated?.correlation).toBeCloseTo(1, 8);
    expect(calibrated?.levelRatio).toBeCloseTo(1, 8);
    expect(loud.buffer.getChannelData(1)[24]).toBe(.375);
    expect(soft.buffer.getChannelData(0)[20]).toBe(.75);
  });

  it('refuses to amplify a silent mono fold, missing frames, and invalid signals', () => {
    const a = take(0, 1, 1);
    for (const b of [take(0, 1, -1), take(0, NaN, 1), { ...a, offset: .064 }, { ...a, tuneCents: NaN }]) {
      expect(measureVelocityBlend(a, b, 'paired')).toBeUndefined();
    }
  });

  it('checks the silence floor after both instrument and layer gains for quiet hits', () => {
    const ghost = take(20, .006, .006);
    const hit = take(21, .02, .02);
    expect(measureVelocityBlend(ghost, hit, 'paired')).toBeUndefined();
    expect(measureVelocityBlend(ghost, hit, 'paired', 2)?.levelRatio).toBeCloseTo(.02 / .006);
    expect(measureVelocityBlend({ ...ghost, gainDb: -6 }, hit, 'paired', 2)).toBeUndefined();
  });

  it('reuses independent aligned windows within a load batch and bounds their storage', () => {
    const soft = take(20, .5, 1);
    const loud = take(20, .75, .75);
    const windows = new Map<ReturnType<typeof take>, Float32Array>();
    const pair = measureVelocityBlend(soft, loud, 'paired', 1, windows);
    expect(pair).toEqual({ correlation: 1, levelRatio: 1 });
    // Starting the first source can detach the original AudioBuffer data.
    const first = soft.buffer.getChannelData(0);
    structuredClone(first, { transfer: [first.buffer] });
    expect(measureVelocityBlend(soft, take(20, 1, .5), 'paired', 1, windows)).toEqual(pair);
    for (let i = 0; i < 18; i++) measureVelocityBlend(take(i, 1, .5), loud, 'paired', 1, windows);
    expect(windows.size).toBeLessThanOrEqual(16);
    expect(windows.has(soft)).toBe(false);
  });

  it('limits the influence of the louder take while preserving dB targets and solo levels', () => {
    const pair = { correlation: 0, levelRatio: 9 };
    const [a, b] = pairedVelocityWeights(pair, .5);
    expect(a / b).toBeCloseTo(3, 10);
    expect(Math.hypot(a, 9 * b)).toBeCloseTo(3, 10);
    expect(pairedVelocityWeights(pair, 0)).toEqual([1, 0]);
    expect(pairedVelocityWeights(pair, 1)).toEqual([0, 1]);
    expect(pairedVelocityWeights({ correlation: -.5, levelRatio: 16 }, .2)
      .every(value => value > 0 && value <= 2)).toBe(true);
  });

  it('preserves a consistent phase throughout an aligned blend', () => {
    const pair = { correlation: 1, levelRatio: 1 };
    expect(pairedVelocityWeights(pair, .25)).toEqual([.75, .25]);
    expect(pairedVelocityWeights(pair, .75)).toEqual([.25, .75]);
    expect(pairedVelocityWeights({ ...pair, correlation: -.5 }, .5)).toEqual([1, 1]);
    // A contradictory cycle among alternate takes cannot remove the gain cap.
    expect(pairedVelocityWeights({ ...pair, correlation: -1 }, .5)).toEqual([1, 1]);
    expect(pairedVelocityWeights(pair, 0)).toEqual([1, 0]);
    expect(pairedVelocityWeights(pair, 1)).toEqual([0, 1]);
  });
});
