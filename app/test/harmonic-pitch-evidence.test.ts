import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { estimateHarmonicPitch } from '../scripts/harmonic-pitch-evidence';
import { estimatePitch, mixToMono } from '../scripts/sample-quality-core';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { requireOfflineAudio } from '../src/test/session-render';

const rate = 44100;

async function recording(path: string) {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const context = new OfflineAudioContext(1, 1, rate);
  const bytes = readFileSync('public/instruments/' + path);
  const pcm = mixToMono(await context.decodeAudioData(Uint8Array.from(bytes).buffer));
  let peak = 0;
  for (const value of pcm) peak = Math.max(peak, Math.abs(value));
  const active = (v: number) => Math.abs(v) > Math.max(10 ** (-70 / 20), peak * 10 ** (-50 / 20));
  return pcm.subarray(pcm.findIndex(active), pcm.findLastIndex(active) + 1);
}

describe('sustained pitch and harmonic evidence', () => {
  it.each([44100, 48000])('measures real detuning of a missing fundamental at %i Hz', sampleRate => {
    const hz = 220 * 2 ** (-32 / 1200);
    const pcm = Float32Array.from({ length: sampleRate }, (_, i) => {
      const phase = 2 * Math.PI * hz * i / sampleRate;
      return (Math.sin(2 * phase) + Math.sin(3 * phase) + Math.sin(5 * phase)) / 3;
    });
    expect(estimateHarmonicPitch(pcm, sampleRate, 57)?.rawCents).toBeCloseTo(-32, 0);
  });

  it('rejects silence, unresolved short notes and octave-only evidence', () => {
    const octave = Float32Array.from({ length: rate }, (_, i) => {
      const phase = 2 * Math.PI * 220 * i / rate;
      return Math.sin(2 * phase) + Math.sin(4 * phase) + Math.sin(6 * phase);
    });
    expect(estimateHarmonicPitch(new Float32Array(rate), rate, 57)).toBeNull();
    expect(estimateHarmonicPitch(octave.subarray(0, 1000), rate, 69)).toBeNull();
    expect(estimateHarmonicPitch(octave, rate, 57)).toBeNull();
    expect(estimateHarmonicPitch(octave, rate, 69)?.rawCents).toBeCloseTo(0, 0);
  });

  it('declines a root that changes pitch during the sustain', () => {
    const pcm = Float32Array.from({ length: rate * 4 }, (_, i) =>
      Math.sin(2 * Math.PI * (i < rate * 1.5 ? 212 : 227) * i / rate));
    expect(estimateHarmonicPitch(pcm, rate, 57)).toBeNull();
  });

  it('resolves a flat piano root despite sharp stretched overtones', async () => {
    const pcm = await recording('piano/F2-ff.mp3');
    expect(estimatePitch(pcm, rate, 41, 0, pcm.length - 1).rawCents).toBeGreaterThan(10);
    const pitch = estimateHarmonicPitch(pcm, rate, 41);
    expect(pitch?.rawCents).toBeLessThan(-4);
    expect(pitch?.rawCents).toBeGreaterThan(-8);
    const windows = trackRoot(pcm, rate, 41);
    expect(windows).toHaveLength(3);
    for (const peak of windows!) expect(Math.abs(peak.cents - pitch!.rawCents!)).toBeLessThan(1);
  });

  it('resolves a low C1 with a dominant octave outside the old lag range', async () => {
    const pcm = await recording('finger-bass/source-0068.m4a');
    expect(estimatePitch(pcm, rate, 24, 0, pcm.length - 1).rawCents).toBeNull();
    expect(estimateHarmonicPitch(pcm, rate, 24)?.rawCents).toBeCloseTo(-26.45, 0);
  });

  it('measures a short pluck before the low-frequency rumble takes over', async () => {
    const pcm = await recording('finger-bass/source-0126.m4a');
    expect(estimatePitch(pcm, rate, 60, 0, pcm.length - 1).rawCents).toBeGreaterThan(400);
    for (const start of [0, Math.floor(pcm.length * 0.1)]) {
      const pitch = estimateHarmonicPitch(pcm, rate, 60, start);
      expect(pitch?.method).toBe('harmonic-voiced');
      expect(pitch?.rawCents).toBeGreaterThan(20);
      expect(pitch?.rawCents).toBeLessThan(25);
    }
  });
});
