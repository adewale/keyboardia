import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyRecordedDynamics } from '../scripts/sample-dynamics';
import receipt from '../sample-pipeline/remediation-receipts/recorded-dynamics.json';
import { analyzeDecodedSampleWithMono, classifySampleIssues } from '../scripts/sample-quality-core';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { hasCodecPriming, compensatedSampleStartOffset, measureDecodedLeadingSilenceSeconds } from '../src/audio/sample-onset';
import { selectVelocityGroupBlend } from '../src/audio/sample-selection';
import { spectralCentroidHz } from '../src/test/audio-measures';
import { requireOfflineAudio } from '../src/test/session-render';

type Mapping = { file: string; note: number; gainDb?: number; velocityMin: number; velocityMax: number };

it('binds both the retained and the new recordings to their delivery and mapping hashes', () => {
  verifyRecordedDynamics();
  const root = mkdtempSync(join(tmpdir(), 'recorded-dynamics-'));
  try {
    const folder = join(root, receipt.libraries[0].id);
    mkdirSync(folder);
    writeFileSync(join(folder, 'manifest.json'), '{}');
    expect(() => verifyRecordedDynamics(root)).toThrow(/Unexpected file.*manifest/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const { id, softMax, retained, deliveries } of receipt.libraries) {
  const directory = join('public/instruments', id);
  const { samples, velocityCrossfade } = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as {
    samples: Mapping[]; velocityCrossfade: number;
  };
  const roots = [...new Set(samples.map(s => s.note))];

  describe(id, () => {
    it('routes every sampled pitch to independent soft and loud recordings', () => {
      expect(roots).toHaveLength({ 'clean-guitar': 8, 'string-section': 15, 'slap-bass': 7 }[id]!);
      expect(retained).toHaveLength({ 'clean-guitar': 4, 'string-section': 15, 'slap-bass': 7 }[id]!);
      for (const note of roots) {
        const pair = samples.filter(s => s.note === note);
        expect(pair).toHaveLength(2);
        expect(pair[0].file).not.toBe(pair[1].file);
        const select = (velocity: number) => selectVelocityGroupBlend(pair, velocity, velocityCrossfade);
        expect(select(40)).toEqual([{ layers: [pair[0]], weight: 1 }]);
        expect(select(90)).toEqual([{ layers: [pair[1]], weight: 1 }]);
        expect(select(softMax)).toHaveLength(2);
        expect(select(softMax + 1)).toHaveLength(2);
      }
      for (const sample of deliveries) {
        const expectedLayer = id === 'string-section'
          ? (sample.layer === 'soft' ? /_v1_1\.wav$/ : /_v[23]_1\.wav$/)
          : (sample.layer === 'soft' ? /_pp?_rr\d\.wav$/ : /_mf_rr\d\.wav$/);
        expect(sample.source).toMatch(expectedLayer);
      }
    });

    describe.each([44_100, 48_000])('%i Hz', rate => {
      it.each(roots)('keeps both dynamics in tune and makes a harder strike brighter and louder at MIDI %i', async note => {
        const { OfflineAudioContext } = await requireOfflineAudio();
        const decoder = new OfflineAudioContext(1, 1, rate);
        async function measure(sample: Mapping) {
          const file = sample.file;
          const data = Uint8Array.from(readFileSync(join(directory, file)));
          const decoded = await decoder.decodeAudioData(data.buffer);
          const start = compensatedSampleStartOffset(undefined, measureDecodedLeadingSilenceSeconds(decoded), hasCodecPriming(file));
          const { metrics: m, mono } = analyzeDecodedSampleWithMono({
            instrumentId: id, instrumentName: id, note, file, pitched: true, playbackStartOffsetMs: (start ?? 0) * 1000,
          }, decoded);
          expect(classifySampleIssues(m), file).toEqual([]);
          const onset = Math.round(m.activeStartMs! * rate / 1000);
          const centroid = spectralCentroidHz(mono.subarray(onset + 0.02 * rate, onset + 0.27 * rate), rate);
          if (id !== 'slap-bass') {
            expect(m.pitch.confidence).toBeGreaterThanOrEqual(0.52);
            expect(Math.abs(m.pitch.rawCents ?? Infinity)).toBeLessThan(10);
          } else if (sample.velocityMin === 0) {
            // These quiet bass performances started as sustains. Keep the
            // short articulation and verify two adjacent string harmonics
            // since low notes have too few cycles to resolve the root.
            const energy = (x: Float32Array) => x.reduce((sum, value) => sum + value ** 2, 0);
            expect(energy(mono.subarray(0, rate * 0.33)) / energy(mono)).toBeGreaterThan(0.99);
            const first = note === 32 ? 5 : note <= 40 ? 4 : note === 48 ? 2 : 1;
            for (const h of [first, first + 1]) {
              const peaks = trackRoot(mono, rate, note - 12 + 12 * Math.log2(h));
              expect(peaks, file + ' harmonic ' + h).toHaveLength(3);
              for (const peak of peaks!) expect(Math.abs(peak.cents)).toBeLessThan(10);
            }
          }
          const gain = sample.gainDb ?? 0;
          return { centroid, rms: m.activeRmsDb + gain, loudness: m.loudnessKMax! + gain };
        }
        const [soft, loud] = samples.filter(s => s.note === note);
        const low = await measure(soft);
        const high = await measure(loud);
        expect(high.rms - low.rms).toBeGreaterThan(1);
        expect(high.loudness - low.loudness).toBeGreaterThan(0.4);
        expect(high.centroid / low.centroid).toBeGreaterThan(1.05);
      });
    });
  });
}
