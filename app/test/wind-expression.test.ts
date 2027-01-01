import { describe, expect, it } from 'vitest';
import { analyzeWindExpression } from '../scripts/wind-expression';

const rate = 16_000;

// Independent control signals with a 100 ms linear attack, 150 ms of
// padding before the note and 200 ms after it. Integrate instantaneous
// frequency so the specified modulation is in cents, not phase radians.
function tone({
  sampleRate = rate, hz = 440, seconds = 2, driftPerSecond = 0,
  depth = 0, speed = 5.5, tremolo = 0, octave = 0, noise = 0, amplitude = 0.5,
} = {}) {
  let phase = 0;
  let seed = 73;
  return Float32Array.from({ length: Math.round((seconds + 0.35) * sampleRate) }, (_, i) => {
    const t = i / sampleRate - 0.15;
    if (t < 0 || t >= seconds) return 0;
    const modulation = Math.sin(2 * Math.PI * speed * t);
    const cents = depth * modulation + driftPerSecond * t;
    phase += 2 * Math.PI * hz * 2 ** (cents / 1200) / sampleRate;
    const wave = Math.sin(phase) + octave * Math.sin(2 * phase);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const hiss = noise * (2 * seed / 2 ** 32 - 1);
    return Math.min(1, t / 0.1) * (amplitude * (1 + tremolo * modulation) * wave + hiss);
  });
}

describe('monophonic wind expression', () => {
  it('excludes padding, clicks and a later crescendo, and stops at the first interruption', () => {
    const pcm = tone();
    pcm[7] = 0.8;
    for (let i = rate * 0.6; i < pcm.length; i++) pcm[i] *= 1.8;
    pcm.fill(0, rate * 0.95, rate * 1.1);
    const result = analyzeWindExpression(pcm, rate, 69);
    expect(result.attackMs).toBeCloseTo(80, -1);
    expect(result.sustainMs).toBeCloseTo(710, -1);
    expect(result.initialPitchCents).toBeCloseTo(0, 0);
    expect(result.initialRootRelativeDb).toBe(0);
    expect(result.pitchSettleMs).toBe(0);
    expect(result.pitchSpreadCents).toBeLessThan(1);
    expect(result.pitchConfidence).toBeGreaterThan(0.99);
    expect(result.vibratoRateHz).toBeNull();
  });

  it('separates a strong second harmonic from broadband energy', () => {
    const pure = analyzeWindExpression(tone(), rate, 69);
    const rich = analyzeWindExpression(tone({ octave: 1 }), rate, 69);
    const hiss = analyzeWindExpression(tone({ noise: 0.2 }), rate, 69);
    expect(pure.spectralCentroidHz).toBeCloseTo(440, 0);
    expect(rich.spectralCentroidHz).toBeCloseTo(660, 0);
    expect(rich.pitchMedianCents).toBeCloseTo(0, 0);
    expect(rich.noiseFraction).toBeLessThan(0.0001);
    expect(hiss.noiseFraction).toBeGreaterThan(0.04);
    expect(hiss.pitchConfidence).toBeLessThan(rich.pitchConfidence);
    expect(hiss.vibratoRateHz).toBeNull();
  });

  it('reports a wrong octave without folding it to the expected root', () => {
    const result = analyzeWindExpression(tone({ hz: 880 }), rate, 69);
    expect(result.pitchMedianCents).toBeCloseTo(1200, 0);
    expect(result.initialPitchCents).toBeCloseTo(1200, 0);
  });

  it('reports an overtone in the attack separately from a stable sustain', () => {
    const pcm = tone();
    const attack = tone({ hz: 1320 });
    // The first 80 ms after 10% onset contain only the third harmonic.
    // The 40 ms frame starting at 60 ms straddles the transition.
    pcm.set(attack.subarray(0, rate * 0.24));
    const result = analyzeWindExpression(pcm, rate, 69);
    expect(result.initialPitchCents).toBeCloseTo(1902, 0);
    expect(result.initialRootRelativeDb).toBeLessThan(-40);
    expect(result.pitchSettleMs).toBeGreaterThanOrEqual(60);
    expect(result.pitchSettleMs).toBeLessThanOrEqual(80);
    expect(result.pitchMedianCents).toBeCloseTo(0, 0);
    expect(result.pitchSpreadCents).toBeLessThan(1);
  });

  it('measures a quieter but present fundamental independently of initial pitch', () => {
    const pcm = tone({ octave: 2, amplitude: 0.25 });
    const result = analyzeWindExpression(pcm, rate, 69);
    expect(result.initialRootRelativeDb).toBeCloseTo(-6.02, 1);
    expect(result.initialPitchCents).toBeCloseTo(0, 0);
    expect(result.pitchSettleMs).toBe(0);
  });

  it('does not count a brief octave lock as breath energy', () => {
    const pcm = Float32Array.from({ length: rate * 2 }, (_, i) => {
      const phase = 2 * Math.PI * 440 * i / rate;
      return i < rate * 0.36 ? 0.5 * Math.sin(2 * phase) + 0.1 * Math.sin(phase) : 0.5 * Math.sin(phase);
    });
    const result = analyzeWindExpression(pcm, rate, 69);
    expect(result.initialPitchCents).toBeCloseTo(1200, 0);
    expect(result.pitchMedianCents).toBeCloseTo(0, 0);
    expect(result.pitchConfidence).toBeLessThan(0.9);
    expect(result.noiseFraction).toBeLessThan(0.0001);
  });

  it.each([44_100, 48_000])('separates vibrato and drift at %i Hz', sampleRate => {
    const pcm = tone({ sampleRate, hz: 146.83, depth: 25, driftPerSecond: 12 });
    const result = analyzeWindExpression(pcm, sampleRate, 50);
    expect(result.vibratoRateHz).toBeCloseTo(5.5, 1);
    // Finite observation windows slightly attenuate the modulation.
    expect(result.vibratoDepthCents).toBeGreaterThan(21);
    expect(result.vibratoDepthCents).toBeLessThan(26);
    expect(result.vibratoConfidence).toBeGreaterThan(0.95);
    expect(result.pitchSettleMs).toBeNull();
    expect(result.pitchDriftCents).toBeGreaterThan(21);
    expect(result.pitchDriftCents).toBeLessThan(24);
    expect(result.pitchSpreadCents).toBeGreaterThan(45);
  });

  it('does not confuse partial cycles at the ends of the track with drift', () => {
    const pcm = tone({ seconds: 1, depth: 25 });
    const result = analyzeWindExpression(pcm, rate, 69);
    expect(result.vibratoRateHz).toBeCloseTo(5.5, 1);
    expect(result.pitchDriftCents).toBeCloseTo(0, 0);
  });

  it.each([
    ['short sample', { depth: 25, seconds: 0.25 }],
    ['too few cycles', { depth: 25, seconds: 0.75, speed: 4 }],
    ['subthreshold fluctuation', { depth: 2 }],
    ['slow pitch movement', { depth: 25, speed: 2.5 }],
    ['tremolo', { tremolo: 0.45 }],
    ['linear drift', { driftPerSecond: 15 }],
  ] as const)('withholds a vibrato estimate for %s', (_, settings) => {
    const result = analyzeWindExpression(tone(settings), rate, 69);
    expect(result.pitchConfidence).toBeGreaterThan(0.95);
    expect(result.vibratoRateHz).toBeNull();
    expect(result.vibratoDepthCents).toBeNull();
    expect(result.vibratoConfidence).toBe(0);
  });

  it('abstains on noise and short or missing signals', () => {
    const hiss = tone({ amplitude: 0, noise: 0.6 });
    for (const pcm of [hiss, tone({ seconds: 0.06 }), new Float32Array(rate), new Float32Array(0)]) {
      const result = analyzeWindExpression(pcm, rate, 69);
      expect(result.pitchMedianCents).toBeNull();
      expect(result.pitchConfidence).toBe(0);
      expect(result.initialRootRelativeDb).toBeNull();
      expect(result.pitchSettleMs).toBeNull();
      expect(result.vibratoRateHz).toBeNull();
      expect(result.noiseFraction).toBeNull();
    }
    expect(analyzeWindExpression(hiss, rate, 69).spectralCentroidHz).toBeGreaterThan(3000);
    expect(analyzeWindExpression(new Float32Array(rate), rate, 69)).toMatchObject({
      attackMs: null, sustainMs: 0, spectralCentroidHz: null,
    });
  });

  it('rejects invalid sample rates or unmappable notes', () => {
    const pcm = tone();
    expect(() => analyzeWindExpression(pcm, 0, 69)).toThrow(RangeError);
    expect(() => analyzeWindExpression(pcm, rate, Number.NaN)).toThrow(RangeError);
    expect(() => analyzeWindExpression(pcm, rate, 127)).toThrow(RangeError);
  });
});
