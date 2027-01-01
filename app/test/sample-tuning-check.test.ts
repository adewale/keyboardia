import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { requireOfflineAudio } from '../src/test/session-render';
import { analyzeDecodedSample, analyzeDecodedSampleWithMono } from '../scripts/sample-quality-core';
import { beforeRootTrims } from '../scripts/expression-calibration';
import { renderSampleGain } from './render-sample-gain';
import { limitCorrection, trackRoot } from '../scripts/sample-tuning-spectrum';
import { checkTuning, renderCorrection } from '../scripts/sample-tuning-check';
import takes from '../sample-pipeline/remediation-receipts/take-exchanges.json';

interface Mapping {
  note: number;
  file: string;
  gainDb?: number;
  velocityMin?: number;
  tuneCents?: number;
}

describe.each([44100, 48000])('delivered take exchanges at %i Hz', rate => {
  it.each(takes.exchanges)('$id/$replacement improves all three windows over $previous at matched level', async ({
    id, previous, replacement, previousGainDb,
  }) => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    const folder = join('public/instruments', id);
    const text = readFileSync(join(folder, 'manifest.json'), 'utf8');
    const { bank, trimFor } = beforeRootTrims(id, text);
    const { samples } = JSON.parse(text) as { samples: Mapping[] };
    const selected = samples.filter(s => s.file === replacement);
    expect(selected).toHaveLength(1);
    const { note, gainDb = 0, tuneCents = 0 } = selected[0];
    const observe = async (filename: string, gain: number, cents: number) => {
      const original = await decoder.decodeAudioData(Uint8Array.from(readFileSync(filename)).buffer);
      const rendered = await renderCorrection(original, cents);
      const { mono, metrics } = analyzeDecodedSampleWithMono(
        { instrumentId: id, instrumentName: id, pitched: true, file: filename, note }, rendered,
      );
      const windows = trackRoot(mono, rate, note);
      expect(windows).toHaveLength(3);
      return { windows: windows!, level: metrics.activeRmsDb + gain, pitch: metrics.pitch, rendered };
    };
    const old = await observe(join('sample-pipeline/enrichment/unshipped-delivery', id, previous), previousGainDb, 0);
    const exchanged = bank.samples.find(s => s.file === replacement)!;
    const delivered = await observe(join(folder, replacement), exchanged.gainDb ?? 0, tuneCents);
    expect(Math.abs(delivered.level - old.level)).toBeLessThan(0.1);
    const played = analyzeDecodedSample(
      { instrumentId: id, instrumentName: id, file: replacement, pitched: false, note },
      await renderSampleGain(delivered.rendered, gainDb),
    );
    expect(played.activeRmsDb - delivered.level).toBeCloseTo(trimFor(selected[0]), 3);
    expect(delivered.pitch.confidence).toBeGreaterThanOrEqual(0.65);
    expect(Math.abs(delivered.pitch.rawCents ?? Infinity)).toBeLessThanOrEqual(10);
    for (const [i, { cents }] of delivered.windows.entries()) {
      expect(Math.abs(cents)).toBeLessThan(Math.abs(old.windows[i].cents));
    }
  });

  it('rejects tuning an ambiguous bass attack even when the two native observations agree', async () => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    const bytes = readFileSync('sample-pipeline/enrichment/unshipped-delivery/finger-bass/source-0044.m4a');
    const original = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
    const check = await checkTuning({ id: 'finger-bass', note: 45, original }, 0, false);
    expect(check.rejection).toBe('no common spectral correction');
  });
});

describe.each([44100, 48000])('archived steel pan controls at %i Hz', rate => {
  it.each(['0019', '0020', '0022', '0023', '0025', '0028', '0268'])(
    'rejects a static correction of source-%s', async number => {
      const { OfflineAudioContext } = await requireOfflineAudio();
      const decoder = new OfflineAudioContext(1, 1, rate);
      const file = 'source-' + number + '.m4a';
      const id = 'steel-drums';
      const note = number === '0268' ? 76 : 61;
      const bytes = readFileSync(join('sample-pipeline/remediation-receipts/controls', id, file));
      const original = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
      const check = await checkTuning({ id, note, original }, 0, false);
      expect(check.rejection).toBe('native observations missing, divergent or out of range');
      const { mono, metrics } = analyzeDecodedSampleWithMono(
        { instrumentId: id, instrumentName: id, file, note, pitched: true }, original,
      );
      const windows = trackRoot(mono, rate, note);
      if (number === '0268') {
        expect(windows?.[0].cents).toBeGreaterThan(15);
        expect(windows?.[2].cents).toBeLessThan(0);
        expect(limitCorrection(-17, windows!)).toBeNull();
      } else if (number === '0025' || number === '0028') {
        expect(metrics.pitch.rawCents).toBeGreaterThan(50);
        expect(windows?.every(w => w.cents > 50)).toBe(true);
      } else {
        expect(metrics.pitch.rawCents).toBeLessThan(-10);
        expect(windows).toBeNull();
      }
    },
  );
});
