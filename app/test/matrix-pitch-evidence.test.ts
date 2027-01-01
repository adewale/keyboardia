import { describe, expect, it } from 'vitest';
import { matrixPitch, observeBass } from '../scripts/matrix-pitch-evidence';
import { estimateAbsolutePitch } from '../scripts/sample-quality-core';
import { midiToFrequency } from '../src/audio/instrument-ranges';
import { createSynthesizedSamples, selectTonalOctave } from '../src/audio/samples';
import { FakeAudioContext } from '../src/audio/__fakes__/FakeWebAudio';
import { mulberry32 } from '../src/test/seeded-random';

const rate = 44_100;
function tone(fundamental: number, partials: number[]) {
  return Float32Array.from({ length: rate }, (_, i) =>
    partials.reduce((v,h) => v + Math.sin(2 * Math.PI * i * h * fundamental / rate), 0) / partials.length);
}

describe('dry matrix pitch evidence', () => {
  it.each([
    ['chord', [1, 2 ** (3/12), 2 ** (7/12)]],
    ['synth:hoover', [1, 2 ** (-1160/1200)]],
    ['synth:organphase', [1, 0.5]],
    ['advanced:sub-bass', [1, 0.5]],
    ['tone:duo-lead', [1, 1.5]],
    ['synth:wobble', [1, 2, 3]],
    ['sampled:kalimba', [1]],
    ['sampled:vibraphone', [0.125, 1.3675, 2.5, 3.21875]],
  ] as const)('measures %s independently of the expected MIDI note', (id, ratios) => {
    const bar = id === 'sampled:vibraphone';
    const pcm = tone(220, [...ratios]);
    if (bar) {
      const bending = tone(220, [ratios[1]!]);
      for (let i = 0; i < pcm.length; i++) pcm[i] += bending[i];
    }
    const midi = bar ? 21 : 57;
    for (const shift of [0, -12, 1]) {
      const result = matrixPitch(id, pcm, rate, midi + shift, 0, pcm.length - 1);
      expect(result?.confidence).toBeGreaterThanOrEqual(0.8);
      expect(Math.abs(result!.rawCents! + shift * 100)).toBeLessThan(2);
    }
  });

  it.each([44100, 48000])('corroborates a noisy pan mode without using the target at %i Hz', sampleRate => {
    const strike = (octave: number) => {
      const rng = mulberry32(234);
      return Float32Array.from({ length: sampleRate * 0.8 }, (_, i) => {
        const t = 2 * Math.PI * i / sampleRate;
        return 0.25 * (Math.sin(t * 494) + octave * Math.sin(t * 990)
          + 0.18 * Math.sin(t * 367) + 0.8 * (2 * rng() - 1));
      });
    };
    const pcm = strike(0.72);
    const last = pcm.length - 1;
    const baseline = estimateAbsolutePitch(pcm, sampleRate, 71, 0, last);
    expect(baseline.confidence).toBeLessThan(0.8);
    for (const shift of [-12, -1, 0, 1, 12]) {
      const result = matrixPitch('sampled:steel-drums', pcm, sampleRate, 71 + shift, 0, last);
      expect(result?.confidence).toBeGreaterThanOrEqual(0.8);
      expect(Math.abs(result!.rawCents! + shift * 100)).toBeLessThan(1);
    }
    const isolated = strike(0);
    const control = estimateAbsolutePitch(isolated, sampleRate, 71, 0, last);
    expect(control.confidence).toBeLessThan(0.8);
    expect(matrixPitch('sampled:steel-drums', isolated, sampleRate, 71, 0, last)).toEqual(control);
    expect(matrixPitch('sampled:flute', pcm, sampleRate, 71, 0, last)).toEqual(baseline);
  });

  it('retains the observed octave when a lower fundamental has a louder second harmonic', () => {
    const pcm = tone(110, [1]).map((v, i) => v * 0.2
      + 0.25 * Math.sin(2 * Math.PI * 220 * i / rate)
      + 0.07 * Math.sin(2 * Math.PI * 440 * i / rate));
    for (const id of ['synth:wobble', 'synth:stab', 'advanced:wobble-bass', 'sampled:kalimba', 'sampled:vibraphone']) {
      const result = matrixPitch(id, pcm, rate, 57, 0, rate-1);
      expect(result!.confidence).toBeGreaterThanOrEqual(0.8);
      expect(result!.rawCents).toBeCloseTo(-1200, 0);
    }
  });

  it('does not manufacture missing voices or infer pitch from broadband noise', () => {
    const onlyRoot = tone(220, [1]);
    const rng = mulberry32(234);
    const noise = onlyRoot.map(() => rng() - 0.5);
    for (const id of ['chord', 'tone:duo-lead', 'synth:organphase', 'synth:hoover', 'advanced:sub-bass']) {
      expect(matrixPitch(id, onlyRoot, rate, 57, 0, rate-1)).toBeNull();
      expect(matrixPitch(id, noise, rate, 57, 0, rate-1)).toBeNull();
    }
    expect(observeBass(noise, rate)).toBeNull();
    expect(observeBass(tone(40, [2, 4]), rate)).toBeNull();
    expect(observeBass(tone(40, [2, 4, 6]), rate)?.hz).toBeCloseTo(80, 1);
    expect(observeBass(tone(40, [4, 5, 6, 7]), rate)?.hz).toBeCloseTo(40, 1);
  });

  it('selects and caches actual octave roots, leaving drums and user buffers alone', async () => {
    const ctx = new FakeAudioContext().asAudioContext();
    const samples = await createSynthesizedSamples(ctx, mulberry32(13));
    for (const id of ['bass', 'subbass', 'lead', 'pluck', 'pad', 'chord']) {
      const base = samples.get(id)!.buffer!;
      const seen = new Set<AudioBuffer>();
      for (let shift = -48; shift <= 48; shift++) {
        const {buffer, pitch} = selectTonalOctave(ctx, base, shift);
        seen.add(buffer);
        expect(Math.abs(pitch)).toBeLessThanOrEqual(6);
        expect(selectTonalOctave(ctx, base, shift).buffer).toBe(buffer);
        if (pitch || Math.abs(shift) > 36) continue;
        const pcm = buffer.getChannelData(0);
        const actual = matrixPitch(id, pcm, ctx.sampleRate, 60 + shift, 0, pcm.length - 1);
        expect(Math.abs(actual?.rawCents ?? Infinity), id + ' at ' + midiToFrequency(60 + shift)).toBeLessThan(10);
      }
      expect(seen.size).toBe(9);
      expect(selectTonalOctave(ctx, base, 0).buffer).toBe(base);
    }
    for (const buffer of [samples.get('kick')!.buffer!, ctx.createBuffer(1, 32, rate)]) {
      const actual = selectTonalOctave(ctx, buffer, 24);
      expect(actual.buffer).toBe(buffer);
      expect(actual.pitch).toBe(24);
    }
  });
});
