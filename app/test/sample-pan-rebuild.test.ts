import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { requireOfflineAudio } from '../src/test/session-render';
import { compensatedSampleStartOffset, measureDecodedLeadingSilenceSeconds } from '../src/audio/sample-onset';
import { stabilizePan } from '../scripts/sample-pan-rebuild';
import { analyzeDecodedSampleWithMono, classifySampleIssues, estimateModalPitch } from '../scripts/sample-quality-core';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import receipt from '../sample-pipeline/remediation-receipts/steel-pan-rebuilds.json';
import manifest from '../public/instruments/steel-drums/manifest.json';

function energyTime(pcm: Float32Array, fraction: number) {
  let remaining = fraction * pcm.reduce((sum, x) => sum + x * x, 0);
  return pcm.findIndex(x => (remaining -= x * x) <= 0);
}

describe('steel pan band correction', () => {
  it('keeps the attack and will not invent a missing mode or trust a wrong octave', () => {
    const rate = 44100;
    const root = 440 * 2 ** ((61 - 69) / 12);
    const strike = (base: number, upper: number) => Float32Array.from({ length: rate * 2 }, (_, index) => {
      const angle = 2 * Math.PI * root * Math.floor(index / 2) / rate;
      return 0.4 * Math.cos(base * angle) + 0.25 * Math.sin(upper * angle);
    });
    expect(() => stabilizePan(strike(3, 2), 61)).toThrow(/Missing pan root/);
    expect(() => stabilizePan(strike(1, 2.08), 61)).toThrow(/octave/);
    const original = strike(1.03, 2);
    const rendered = stabilizePan(original, 61);
    expect(rendered.slice(0, 1058)).toEqual(original.slice(0, 1058));
    const mono = rendered.filter((_, i) => i % 2 === 0);
    const windows = trackRoot(mono, rate, 61);
    expect(windows).toHaveLength(3);
    for (const { cents } of windows!) {
      expect(cents).toBeGreaterThan(2);
      expect(cents).toBeLessThan(4);
    }
  });
});

describe.each([44100, 48000])('rebuilt pan recordings at %i Hz', rate => {
  it.each(receipt.samples)('$file keeps its level, strike, stereo image and decay while the root settles', async ({ file }) => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    const { note } = manifest.samples.find(s => s.file === file)!;
    async function analyze(prefix: string) {
      const bytes = readFileSync(join(prefix, manifest.id, file));
      const buffer = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
      const onset = measureDecodedLeadingSilenceSeconds(buffer);
      const start = compensatedSampleStartOffset(undefined, onset, true) ?? 0;
      return analyzeDecodedSampleWithMono({
        instrumentId: manifest.id, instrumentName: manifest.name, note, file,
        pitched: true, playbackStartOffsetMs: start * 1000,
      }, buffer);
    }
    const old = await analyze('sample-pipeline/remediation-receipts/controls');
    const current = await analyze('public/instruments');
    const { metrics: m, mono } = current;
    expect(classifySampleIssues(old.metrics).map(issue => issue.code)).toEqual(['PITCH_DEVIATION']);
    expect(classifySampleIssues(m)).toEqual([]);
    expect(m.channels).toBe(2);
    expect(m.durationSec).toBe(old.metrics.durationSec);
    expect(Math.abs(m.rmsDb - old.metrics.rmsDb)).toBeLessThan(0.1);
    expect(Math.abs(m.peakDb - old.metrics.peakDb)).toBeLessThan(0.3);
    expect(Math.abs(m.stereo!.correlation - old.metrics.stereo!.correlation)).toBeLessThan(0.02);
    expect(Math.abs(m.spectral.centroidHz! / old.metrics.spectral.centroidHz! - 1)).toBeLessThan(0.05);
    // Energy percentiles are stable when a quiet tail crosses the onset
    // detector's threshold at slightly different samples in the two decodes.
    for (const fraction of [0.01, 0.9, 0.99]) {
      const deltaMs = 1000 * Math.abs(energyTime(mono, fraction) - energyTime(old.mono, fraction)) / rate;
      expect(deltaMs).toBeLessThan(fraction === 0.01 ? 1 : 10);
    }
    const start = Math.round(m.activeStartMs! * rate / 1000);
    const end = Math.round(m.activeEndMs! * rate / 1000);
    for (const offset of [0, 0.1]) {
      const pitch = estimateModalPitch(mono, rate, note, start + Math.floor((end - start) * offset), end);
      expect(pitch?.confidence).toBeGreaterThanOrEqual(0.65);
      expect(Math.abs(pitch?.rawCents ?? Infinity)).toBeLessThan(5);
    }
    const peaks = trackRoot(mono, rate, note);
    expect(peaks).toHaveLength(3);
    for (const p of peaks!) expect(Math.abs(p.cents)).toBeLessThan(5);
    // A long FFT alone can miss a competing mode in the decay.
    const width = Math.round(0.3 * rate);
    for (let i = start; i + width <= end; i += width / 2) {
      const local = trackRoot(mono.subarray(i, i + width), rate, note);
      expect(local).toHaveLength(3);
      for (const p of local!) expect(Math.abs(p.cents)).toBeLessThan(10);
    }
    const octave = trackRoot(mono, rate, note + 12);
    const previous = trackRoot(old.mono, rate, note + 12);
    expect(octave).toHaveLength(3);
    expect(previous).toHaveLength(3);
    for (const [i, p] of octave!.entries()) expect(Math.abs(p.cents - previous![i].cents)).toBeLessThan(1);
  });
});
