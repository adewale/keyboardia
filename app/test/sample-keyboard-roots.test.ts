import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import manifest from '../public/instruments/piano/manifest.json';
import recipe from '../sample-pipeline/piano-roots.json';
import { verifyPianoRoots } from '../scripts/sample-keyboard-roots';
import { analyzeDecodedSampleWithMono, classifySampleIssues } from '../scripts/sample-quality-core';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { getInstrumentRange, getPitchShiftAmount } from '../src/audio/instrument-ranges';
import { conditionSample } from '../src/audio/sample-conditioning';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { requireOfflineAudio } from '../src/test/session-render';

describe('University of Iowa Steinway extensions', () => {
  it('reduces every outer shift while retaining all three dynamics on all 49 notes', () => {
    verifyPianoRoots();
    expect(new Set(recipe.samples.map(s => s.outputSha256)).size).toBe(6);
    const { min, max } = manifest.playableRange;
    const id = 'sampled:piano';
    expect(getInstrumentRange(id)).toMatchObject({ minMidi: 30, maxMidi: 78 });
    expect([min, max]).toEqual([30, 78]);
    const previous = [36, 41, 48, 53, 60, 65, 72];
    for (const [lo, hi] of [[0, 50], [51, 100], [101, 127]]) {
      const roots = manifest.samples
        .filter(s => s.velocityMin === lo && s.velocityMax === hi)
        .map(s => s.note);
      expect(roots).toEqual([33, ...previous, 75]);
      const improved: number[] = [];
      for (let note = min; note <= max; note++) {
        const old = Math.abs(nearestSampleNote(previous, note)! - note);
        const current = Math.abs(nearestSampleNote(roots, note)! - note);
        expect(getPitchShiftAmount(note, id)).toBe(current);
        expect(current).toBeLessThanOrEqual(Math.min(old, 3));
        if (current < old) improved.push(note);
      }
      expect(improved).toEqual([30, 31, 32, 33, 34, 74, 75, 76, 77, 78]);
    }
  });

  describe.each([44100, 48000])('at %i Hz', rate => {
    it.each(recipe.samples)('$file matches the adjacent layer and resolves its own root', async ({ file, note }) => {
      const { OfflineAudioContext } = await requireOfflineAudio();
      const decoder = new OfflineAudioContext(1, 1, rate);
      async function measure(mapping: (typeof manifest.samples)[number]) {
        const bytes = readFileSync('public/instruments/piano/' + mapping.file);
        const buffer = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
        conditionSample(buffer, mapping.conditioning);
        return analyzeDecodedSampleWithMono({
          instrumentId: manifest.id, instrumentName: manifest.name, file: mapping.file,
          note: mapping.note, pitched: true, playbackGainDb: mapping.gainDb ?? 0,
        }, buffer);
      }
      const mapping = manifest.samples.find(s => s.file === file)!;
      const neighbor = manifest.samples.find(s => s.note === (note === 33 ? 36 : 72)
        && s.velocityMin === mapping.velocityMin && s.velocityMax === mapping.velocityMax)!;
      const { metrics: old } = await measure(neighbor);
      const { metrics: m, mono } = await measure(mapping);
      expect(classifySampleIssues(m)).toEqual([]);
      expect(m.durationSec).toBe(old.durationSec);
      expect(m.channels).toBe(2);
      expect(m.peakDb).toBeLessThan(-3);
      expect(m.leadingSilenceMs).toBeLessThan(3);
      expect(m.stereo?.correlation).toBeGreaterThan(0.15);
      expect(Math.abs(m.activeRmsDb + m.playbackGainDb - old.activeRmsDb - old.playbackGainDb)).toBeLessThan(0.1);
      expect(m.pitch.confidence).toBeGreaterThan(0.9);
      expect(Math.abs(m.pitch.rawCents ?? Infinity)).toBeLessThan(5);
      // A1's inharmonic string partials sit above the fundamental. Check
      // the actual root separately from the aggregate pitch estimate.
      const windows = trackRoot(mono, rate, note);
      expect(windows).toHaveLength(3);
      for (const peak of windows!) expect(Math.abs(peak.cents)).toBeLessThan(10);
    });
  });
});
