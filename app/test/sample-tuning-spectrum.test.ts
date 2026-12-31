import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { estimateModalPitch, mixToMono } from '../scripts/sample-quality-core';
import { limitCorrection, trackRoot } from '../scripts/sample-tuning-spectrum';
import { requireOfflineAudio } from '../src/test/session-render';

const rate = 44100;

async function decode(file: string) {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const context = new OfflineAudioContext(1, 1, rate);
  const bytes = readFileSync('public/instruments/' + file);
  return mixToMono(await context.decodeAudioData(Uint8Array.from(bytes).buffer));
}

describe('independent spectral calibration', () => {
  it('declines silence, insufficient cycles and an absent root', () => {
    expect(trackRoot(new Float32Array(rate), rate, 69)).toBeNull();
    const octave = Float32Array.from({ length: rate }, (_, i) => Math.sin(2 * Math.PI * 880 * i / rate));
    expect(trackRoot(octave, rate, 69)).toBeNull();
    expect(trackRoot(octave.slice(0, rate / 12), rate, 81)).toBeNull();
  });

  it('refuses to follow another mode when the original one is gone', () => {
    const pcm = Float32Array.from({ length: 5 * rate }, (_, i) => {
      const cents = i < 1.36 * rate ? -15 : 55;
      return Math.sin(2 * Math.PI * 440 * 2 ** (cents / 1200) * i / rate);
    });
    expect(trackRoot(pcm, rate, 69)).toBeNull();
  });

  it.each(['source-0015.m4a', 'source-0017.m4a'])('tracks both pan modes in %s as their levels cross', async file => {
    const windows = trackRoot(await decode('steel-drums/' + file), rate, 61)!;
    expect(windows).toHaveLength(3);
    expect(windows[0].relativeDb).toBe(0);
    expect(windows[2].strongestCents).toBeGreaterThan(50);
    expect(windows[2].relativeDb).toBeLessThan(-10);
    for (const window of windows) expect(Math.abs(window.cents + 13.4)).toBeLessThan(1);
  });

  it('rejects the bass attack and sustain that would need opposite pitch shifts', async () => {
    const windows = trackRoot(await decode('finger-bass/source-0044.m4a'), rate, 45)!;
    expect(windows[0].cents).toBeGreaterThan(15);
    expect(windows[2].cents).toBeLessThan(-10);
    expect(limitCorrection(12.34, windows)).toBeNull();
  });

  it('limits a bass correction that would overshoot during the attack', async () => {
    const windows = trackRoot(await decode('finger-bass/source-0042.m4a'), rate, 45)!;
    const shift = limitCorrection(20.15, windows)!;
    expect(shift).toBeGreaterThan(17);
    expect(shift).toBeLessThan(19);
    for (const { cents } of windows) expect(Math.abs(cents + shift)).toBeLessThan(Math.abs(cents));
  });

  it.each([
    ['F2-mf.mp3', 41, -9.55], ['F2-ff.mp3', 41, -14.68],
    ['F3-ff.mp3', 53, -10.61], ['F4-ff.mp3', 65, -10.63],
  ] as const)('withholds %s when overtones bias the monophonic estimate', async (file, note, proposed) => {
    const windows = trackRoot(await decode('piano/' + file), rate, note)!;
    expect(windows).toHaveLength(3);
    expect(limitCorrection(proposed, windows)).toBeNull();
  });

  it('recovers the sustained kalimba root when close partials defeat the short observation', async () => {
    const samples = await decode('kalimba/Fs4.mp3');
    const measured = estimateModalPitch(samples, rate, 66);
    expect(Math.abs(measured?.rawCents ?? Infinity)).toBeLessThan(2);
    const windows = trackRoot(samples, rate, 66)!;
    for (const p of windows) expect(Math.abs(p.cents)).toBeLessThan(2);
  });
});
