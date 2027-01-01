import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import manifest from '../public/instruments/kalimba/manifest.json';
import recipe from '../sample-pipeline/kalimba-source.json';
import { beforeRootTrims } from '../scripts/expression-calibration';
import { kalimbaOffset, verifyKalimbaDelivery } from '../scripts/kalimba-sample';
import { estimateModalEvidence } from '../scripts/modal-pitch-evidence';
import { analyzeDecodedSampleWithMono, classifySampleIssues, estimateModalPitch, mixToMono } from '../scripts/sample-quality-core';
import { renderCorrection } from '../scripts/sample-tuning-check';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { requireOfflineAudio } from '../src/test/session-render';

function deviations(pcm: Float32Array, rate: number, note: number) {
  const peaks = trackRoot(pcm, rate, note);
  if (!peaks || peaks.length !== 3) throw new Error(`Unresolved root for MIDI ${note} at ${rate} Hz`);
  return peaks.map(peak => Math.abs(peak.cents));
}

describe('VCSL Kenya kalimba D♯4', () => {
  it('binds both deliveries and limits the rate change to the transient', () => {
    verifyKalimbaDelivery();
    const text = readFileSync('public/instruments/kalimba/manifest.json', 'utf8');
    const { bank, trimFor } = beforeRootTrims(manifest.id, text);
    const original = bank.samples.find(s => s.note === recipe.note)!;
    expect(original).toEqual({ note: 63, file: 'Ds4.mp3', gainDb: -2.65 });
    expect(trimFor(original)).toBe(-.35);
    expect(manifest.samples.find(s => s.note === recipe.note)).toEqual({ ...original, gainDb: -3 });
    expect(kalimbaOffset(0.005)).toBe(recipe.sustainCents);
    expect(kalimbaOffset(0.680)).toBe(recipe.sustainCents);
    let largestStep = 0;
    let largestShift = 0;
    for (let i = 0; i < recipe.frames; i++) {
      const cents = kalimbaOffset(i / 44_100);
      largestStep = Math.max(largestStep, Math.abs(cents - kalimbaOffset((i - 1) / 44_100)));
      largestShift = Math.max(largestShift, Math.abs(cents));
    }
    expect(largestStep).toBeLessThan(0.05);
    expect(largestShift).toBeLessThan(20);
  });

  it.each([44_100, 48_000])('corrects the strike and preserves decay, level and duration at %i Hz', async rate => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    async function measure(file: string) {
      const buffer = await decoder.decodeAudioData(Uint8Array.from(readFileSync(file)).buffer);
      return { buffer, ...analyzeDecodedSampleWithMono({
        instrumentId: manifest.id, instrumentName: manifest.name, note: recipe.note, file: 'Ds4.mp3', pitched: true,
      }, buffer) };
    }
    const before = await measure(recipe.control);
    const after = await measure(recipe.delivery);
    const old = before.metrics;
    const current = after.metrics;
    expect(classifySampleIssues(old).map(issue => issue.code)).toEqual(['PITCH_DEVIATION']);
    expect(classifySampleIssues(current)).toEqual([]);
    expect(current.channels).toBe(2);
    expect(current.durationSec).toBe(old.durationSec);
    expect(Math.abs(current.attackMs! - old.attackMs!)).toBeLessThan(0.1);
    expect(Math.abs(current.activeRmsDb - old.activeRmsDb)).toBeLessThan(0.1);
    expect(Math.abs(current.loudnessKMax! - old.loudnessKMax!)).toBeLessThan(0.1);
    expect(Math.abs(current.spectral.centroidHz! / old.spectral.centroidHz! - 1)).toBeLessThan(0.03);
    expect(current.peakDb).toBeLessThan(old.peakDb);
    for (const start of [0, Math.floor(after.mono.length / 10)]) {
      const pitch = estimateModalPitch(after.mono, rate, recipe.note, start);
      expect(Math.abs(pitch?.rawCents ?? Infinity)).toBeLessThan(2);
      expect(pitch?.confidence).toBeGreaterThan(0.65);
    }
    const phase = estimateModalEvidence(after.mono, rate, recipe.note);
    expect(Math.abs(phase?.rawCents ?? Infinity)).toBeLessThan(2);

    // Full-length measurements miss the old detuned strike. Compare the same
    // sections at all three playback speeds using short, overlapping windows.
    for (const note of [62, 63, 64]) {
      expect(nearestSampleNote(manifest.samples.map(s => s.note), note)).toBe(recipe.note);
      const cents = (note - recipe.note) * 100;
      const framesPerSecond = rate / 2 ** (cents / 1200);
      const original = mixToMono(await renderCorrection(before.buffer, cents));
      const rendered = mixToMono(await renderCorrection(after.buffer, cents));
      expect(Math.max(...deviations(rendered, rate, note))).toBeLessThan(1);
      for (const start of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 1, 2]) {
        const end = start + (start >= 1 ? 1 : 0.2);
        const section = (pcm: Float32Array) => deviations(
          pcm.subarray(start * framesPerSecond, end * framesPerSecond), rate, note,
        );
        const error = Math.max(...section(rendered));
        if (start < 0.4) {
          expect(Math.min(...section(original))).toBeGreaterThan(10);
          expect(error).toBeLessThan(5);
        } else {
          expect(error).toBeLessThan(start >= 1 ? 1 : 10);
        }
      }
    }
  });
});
