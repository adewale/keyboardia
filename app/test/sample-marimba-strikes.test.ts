import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import recipe from '../sample-pipeline/marimba-strikes.json';
import { lowBandFraction, verifyMarimbaStrikes } from '../scripts/sample-marimba-strikes';
import { analyzeDecodedSampleWithMono, classifySampleIssues } from '../scripts/sample-quality-core';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { rmsDb } from '../src/test/audio-measures';
import { requireOfflineAudio } from '../src/test/session-render';

it('binds the original and filtered marimba deliveries', () => {
  verifyMarimbaStrikes();
  expect(recipe.samples.map(r => r.note).sort()).toEqual([89, 96]);
  expect(() => lowBandFraction(new Float32Array(2048), 44100)).toThrow(/Unmeasurable/);
});

describe.each([44100, 48000])('soft marimba strikes at %i Hz', rate => {
  it.each(recipe.samples)('$file removes rumble without changing strike level or pitch', async ({ file, note }) => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    async function measure(folder: string) {
      const bytes = readFileSync(folder + '/marimba/' + file);
      const buffer = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
      return analyzeDecodedSampleWithMono({
        instrumentId: 'marimba', instrumentName: 'Marimba', file, note, pitched: true,
      }, buffer);
    }
    const old = await measure('sample-pipeline/remediation-receipts/controls');
    const { mono, metrics } = await measure('public/instruments');
    expect(lowBandFraction(old.mono, rate)).toBeGreaterThan(0.9);
    expect(lowBandFraction(mono, rate)).toBeLessThan(0.03);
    const attack = (samples: Float32Array) => rmsDb(samples.subarray(0, rate / 10));
    expect(Math.abs(attack(old.mono) - attack(mono))).toBeLessThan(0.5);
    expect(classifySampleIssues(metrics)).toEqual([]);
    expect(metrics.stereo?.correlation).toBeGreaterThan(0.35);
    expect(metrics.leadingSilenceMs).toBeLessThan(1);
    expect(metrics.pitch.confidence).toBeGreaterThan(0.75);
    expect(Math.abs(metrics.pitch.rawCents ?? Infinity)).toBeLessThan(3);
    const windows = trackRoot(mono, rate, note);
    expect(windows).toHaveLength(3);
    for (const peak of windows!) expect(Math.abs(peak.cents)).toBeLessThan(3);
  });
});
