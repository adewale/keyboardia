import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { beforeRootTrims } from '../scripts/expression-calibration';
import guitar from '../sample-pipeline/guitar-dynamics.json';
import receipt from '../sample-pipeline/remediation-receipts/modeled-roots.json';
import { verifyModeledRoots } from '../scripts/sample-modeled-roots';
import { sha256File } from '../scripts/sample-quality-baseline-core';
import { analyzeDecodedSampleWithMono, classifySampleIssues } from '../scripts/sample-quality-core';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { hasCodecPriming, compensatedSampleStartOffset, measureDecodedLeadingSilenceSeconds } from '../src/audio/sample-onset';
import { requireOfflineAudio } from '../src/test/session-render';

const modeled = [...receipt.samples, guitar.modeled];

interface Mapping {
  file: string;
  note: number;
  velocityMin?: number;
  velocityMax?: number;
  articulation?: string;
  roundRobinIndex?: number;
  roundRobinGroup?: string;
  gainDb?: number;
  tuneCents?: number;
}

function manifest(id: string) {
  const file = path.join('public/instruments', id, 'manifest.json');
  return JSON.parse(readFileSync(file, 'utf8')) as {
    samples: Mapping[];
    maxAdaptiveCodecDelay?: number;
  };
}

// Compare the same part of each strike regardless of decoder priming or
// compacted silence at the end. This interval covers the body and early decay.
function energySpan(pcm: Float32Array) {
  const total = pcm.reduce((sum, value) => sum + value ** 2, 0);
  function frame(fraction: number) {
    let remaining = total * fraction;
    return pcm.findIndex(value => (remaining -= value ** 2) <= 0);
  }
  return frame(0.95) - frame(0.10);
}

it('preserves every velocity and round-robin slot at each new root', () => {
  verifyModeledRoots();
  expect(receipt.samples).toHaveLength(33);
  expect(modeled).toHaveLength(34);
  const hashes = new Set(modeled.map(row => row.sourceSha256));
  expect(hashes.size).toBe(34);
  for (const row of modeled) {
    const { id, file, note, source, sourceNote } = row;
    const { samples } = manifest(id);
    const current = samples.filter(s => s.note === note);
    const previous = samples.filter(s => s.note === sourceNote);
    const group = modeled.filter(s => s.id === id && s.note === note);
    expect(group.map(s => s.source).sort()).toEqual(previous.map(s => s.file).sort());
    expect(group.map(s => s.file).sort()).toEqual(current.map(s => s.file).sort());
    const donor = previous.find(s => s.file === source)!;
    const root = current.find(s => s.file === file)!;
    expect(root.tuneCents).toBeUndefined();
    expect(root.velocityMin).toBe(donor.velocityMin);
    expect(root.velocityMax).toBe(donor.velocityMax);
    expect(root.articulation).toBe(donor.articulation);
    expect(root.roundRobinIndex).toBe(donor.roundRobinIndex);
    expect(root.roundRobinGroup).toBe(donor.roundRobinGroup?.replace(`-${sourceNote}-`, `-${note}-`));
    expect(sha256File(path.join('public/instruments', id, source))).toBe(row.sourceSha256);
    const hash = sha256File(path.join('public/instruments', id, file));
    expect(hash).toBe(row.deliverySha256);
    expect(hashes.has(hash)).toBe(false);
    hashes.add(hash);
  }
});

describe.each([44100, 48000])('spectral extensions at %i Hz', rate => {
  it.each(modeled)('$id/$file preserves the strike at its new pitch', async row => {
    const { id, note, file, source } = row;
    const { samples, maxAdaptiveCodecDelay } = manifest(id);
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    async function measure(mapping: Mapping) {
      const bytes = readFileSync(path.join('public/instruments', id, mapping.file));
      const decoded = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
      const adapt = hasCodecPriming(mapping.file);
      const start = compensatedSampleStartOffset(
        undefined, adapt ? measureDecodedLeadingSilenceSeconds(decoded) : 0, adapt, maxAdaptiveCodecDelay,
      );
      return analyzeDecodedSampleWithMono({
        instrumentId: id, instrumentName: id, file: mapping.file, note: mapping.note,
        pitched: true, playbackStartOffsetMs: (start ?? 0) * 1000, playbackGainDb: mapping.gainDb ?? 0,
      }, decoded);
    }

    const donor = samples.find(s => s.file === source && s.note === row.sourceNote)!;
    const { metrics: old, mono: original } = await measure(donor);
    const target = samples.find(s => s.file === file && s.note === note)!;
    const { metrics: m, mono } = await measure(target);
    expect(classifySampleIssues(m)).toEqual([]);
    expect(m.channels).toBe(old.channels);
    expect(m.channels).toBe(row.channels);
    // The modeled strike must still match its donor within 0.1 dB before
    // any independently verified key and velocity adjustments are applied.
    const { trimFor } = beforeRootTrims(id, readFileSync(path.join('public/instruments', id, 'manifest.json'), 'utf8'));
    const deliveredDelta = m.rmsDb + m.playbackGainDb - old.rmsDb - old.playbackGainDb;
    expect(Math.abs(deliveredDelta - (trimFor(target) - trimFor(donor)))).toBeLessThan(0.1);
    if (old.channels === 2) {
      expect(Math.abs(m.stereo!.correlation - old.stereo!.correlation)).toBeLessThan(0.05);
    }
    expect(m.pitch.confidence).toBeGreaterThan(0.65);
    expect(Math.abs(m.pitch.rawCents ?? Infinity)).toBeLessThan(5);
    const peaks = trackRoot(mono, rate, note);
    expect(peaks).toHaveLength(3);
    for (const peak of peaks!) expect(Math.abs(peak.cents)).toBeLessThan(5);

    const originalSpan = energySpan(original);
    expect(originalSpan).toBeGreaterThan(0);
    const shift = note - donor.note + (donor.tuneCents ?? 0) / 100;
    const resampledSpan = originalSpan / 2 ** (shift / 12);
    const modeledSpan = energySpan(mono);
    expect(Math.abs(modeledSpan / originalSpan - 1)).toBeLessThan(0.05);
    expect(Math.abs(modeledSpan - originalSpan)).toBeLessThan(Math.abs(resampledSpan - originalSpan));
  });
});
