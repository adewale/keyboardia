import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { estimateModalEvidence } from '../scripts/modal-pitch-evidence';
import { estimateModalPitch, mixToMono } from '../scripts/sample-quality-core';
import { checkTuning, renderCorrection } from '../scripts/sample-tuning-check';
import { requireOfflineAudio } from '../src/test/session-render';

const rate = 44100;

function signal(fn: (seconds: number) => number, sampleRate = rate) {
  return Float32Array.from({ length: sampleRate }, (_, i) => fn(i / sampleRate));
}

async function recording(path: string, sampleRate = rate, folder = 'public/instruments') {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const context = new OfflineAudioContext(1, 1, sampleRate);
  const bytes = readFileSync(folder + '/' + path);
  return context.decodeAudioData(Uint8Array.from(bytes).buffer);
}

describe('phase evidence for struck modes', () => {
  it.each([44100, 48000])('measures real detuning below a stronger non-harmonic partial at %i Hz', sampleRate => {
    for (const cents of [-70, -21, 0, 14, 37, 100]) {
      const hz = 440 * 2 ** (cents / 1200);
      const pcm = signal(t => 0.03 * Math.sin(2 * Math.PI * hz * t) + 0.9 * Math.sin(8921 * t), sampleRate);
      const result = estimateModalEvidence(pcm, sampleRate, 69);
      expect(result?.rawCents).toBeCloseTo(cents, 1);
      expect(result?.frequencyHz).toBeCloseTo(hz, 1);
    }
  });

  it('abstains for silence, bad bounds, insufficient cycles, invalid audio and missing roots', () => {
    const pure = signal(t => Math.sin(2 * Math.PI * 440 * t));
    const bad = pure.slice();
    bad[Math.floor(rate * 0.25)] = NaN;
    expect(estimateModalEvidence(new Float32Array(rate), rate, 69)).toBeNull();
    expect(estimateModalEvidence(pure, rate, 69, -1)).toBeNull();
    expect(estimateModalEvidence(pure, rate, 69, 0, pure.length)).toBeNull();
    expect(estimateModalEvidence(pure.slice(0, 4000), rate, 69)).toBeNull();
    expect(estimateModalEvidence(bad, rate, 69)).toBeNull();
    expect(estimateModalEvidence(pure, rate, 57)).toBeNull();
    expect(estimateModalEvidence(pure, rate, 72)).toBeNull();
  });

  it('declines equal competitors and a root that jumps between frames', () => {
    const a = (t: number) => Math.sin(2 * Math.PI * 430 * t);
    const b = (t: number) => Math.sin(2 * Math.PI * 447 * t);
    expect(estimateModalEvidence(signal(t => a(t) + b(t)), rate, 69)).toBeNull();
    expect(estimateModalEvidence(signal(t => t < 0.42 ? a(t) : b(t)), rate, 69)).toBeNull();
  });

  it.each([
    ['vibraphone/F3-mf.mp3', 53], ['vibraphone/F3-ff.mp3', 53],
    ['marimba/F6-pp.mp3', 89], ['marimba/C7-pp.mp3', 96],
  ] as const)('finds the weak root of %s despite rumble or a louder upper resonance', async (path, note) => {
    // Keep the original rumbling marimba takes as weak-root controls.
    const folder = path.startsWith('marimba/') ? 'sample-pipeline/remediation-receipts/controls' : 'public/instruments';
    const original = await recording(path, rate, folder);
    const result = estimateModalPitch(mixToMono(original), rate, note);
    expect(result?.method).toBe('modal-phase');
    expect(Math.abs(result?.rawCents ?? Infinity)).toBeLessThan(5);
    expect(result?.confidence).toBeGreaterThan(0.65);
    for (const cents of [-20, 20]) {
      const altered = mixToMono(await renderCorrection(original, cents));
      const shifted = estimateModalEvidence(altered, rate, note);
      expect(Math.abs((shifted?.rawCents ?? Infinity) - result!.rawCents! - cents)).toBeLessThan(1);
    }
  });

  it.each([
    ['source-0009.m4a', 60, 10.6],
    ['source-0331.m4a', 81, -25.6],
    ['source-0332.m4a', 81, -25.8],
  ] as const)('follows the detuned pan root of %s after the attack', async (file, note, cents) => {
    const pcm = mixToMono(await recording('steel-drums/' + file));
    const late = estimateModalEvidence(pcm, rate, note, Math.floor(pcm.length / 10));
    expect(Math.abs((late?.rawCents ?? Infinity) - cents)).toBeLessThan(1);
  });
});

describe('modal evidence on sharp attacks that settle', () => {
  it('requires a complete octave pair and a stable sustain after the initial bend', () => {
    const frequency = 440 * 2 ** ((62 - 69) / 12);
    // Integrate a 5.5% frequency excess that decays with a 200 ms constant.
    function strike(pair: 'octave' | 'absent' | 'wrong' | 'competing' | 'drifting') {
      return signal(t => {
        const drift = pair === 'drifting' ? 0.04 * t * t : 0;
        const phase = 2 * Math.PI * frequency * (t + 0.011 * (1 - Math.exp(-5 * t)) + drift);
        const ratio = pair === 'wrong' ? 2 * 2 ** (24 / 1200) : 2;
        const upper = pair === 'absent' ? 0 : 0.2 * Math.sin(ratio * phase);
        const rival = pair === 'competing' ? 0.45 * Math.sin(phase * 2 ** (-26 / 1200)) : 0;
        return (0.45 * Math.sin(phase) + upper + rival) * Math.exp(-4 * t);
      });
    }
    const stable = estimateModalEvidence(strike('octave'), rate, 62);
    expect(stable?.method).toBe('modal-settling');
    expect(stable?.rawCents).toBeGreaterThan(6);
    expect(stable?.rawCents).toBeLessThan(10);
    for (const condition of ['absent', 'wrong', 'competing', 'drifting'] as const) {
      expect(estimateModalEvidence(strike(condition), rate, 62), condition).toBeNull();
    }
  });

  it.each([
    ['source-0039.m4a', -9.32, 44100], ['source-0039.m4a', -9.32, 48000],
    ['source-0176.m4a', -7.81, 44100], ['source-0176.m4a', -7.81, 48000],
  ] as const)('verifies D4 %s shifted %f cents at %i Hz', async (file, correction, sampleRate) => {
    const id = 'steel-drums', note = 62;
    const original = await recording(id + '/' + file, sampleRate);
    const result = await checkTuning({ id, note, original }, sampleRate === 44100 ? 0 : correction, false);
    expect(result.method).toBe('modal-settling');
    expect(result.correction).toBe(correction);
    expect(Math.abs(result.result!)).toBeLessThan(2);
    expect(Math.abs(result.control!)).toBeLessThan(2);
    expect(result.before).toHaveLength(3);
    expect(result.before![0].cents).toBeGreaterThan(10);
    result.before!.forEach(({ cents }, index) => {
      const after = result.after![index].cents;
      expect(Math.abs(after)).toBeLessThan(Math.abs(cents));
      expect(Math.abs(after - cents - correction)).toBeLessThan(1);
    });
  });
});
