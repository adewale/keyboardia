import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { beforeWindDynamics, verifyWindFiles } from '../scripts/wind-dynamics';
import { analyzeWindExpression } from '../scripts/wind-expression';
import { mixToMono } from '../scripts/sample-quality-core';
import { requireOfflineAudio } from '../src/test/session-render';
import { measureVelocityBlend } from '../src/audio/sample-selection';
import type { InstrumentManifest, SampleMapping } from '../src/audio/sampled-instrument';
import catalog from '../sample-lab/catalog.json';
import receipt from '../sample-pipeline/wind-dynamics.json';

function manifest(id: string): InstrumentManifest {
  return JSON.parse(readFileSync('public/instruments/' + id + '/manifest.json', 'utf8'));
}

it('binds the three independently recorded sustains to the licensed source and exact output bytes', () => {
  verifyWindFiles('public/instruments');
  expect(catalog.sources.find(s => s.id === receipt.sourceId)?.license).toMatchObject({
    spdx: 'CC-BY-4.0', scope: 'samples', evidenceRevision: '10.5281/zenodo.3685367',
  });
  expect(receipt.perceptualPreferenceClaimed).toBe(false);
  const takes = receipt.banks.flatMap(b => b.samples);
  expect(new Set(takes.map(t => t.sourceSha256)).size).toBe(3);
  expect(new Set(takes.map(t => t.deliverySha256)).size).toBe(3);
  expect(takes.map(t => [t.note, t.source])).toEqual([
    [96, 'Winds/Flute/ordinario/Fl-ord-C7-mf-N-N.wav'],
    [74, 'Brass/Horn/ordinario/Hn-ord-D5-ff-N-N.wav'],
    [77, 'Brass/Horn/ordinario/Hn-ord-F5-ff-N-N.wav'],
  ]);
});

for (const revision of receipt.banks) {
  it('recovers the exact previous ' + revision.id + ' takes and rejects a duplicate layer', () => {
    const bank = manifest(revision.id);
    delete bank.keyBalanceDb;
    delete bank.velocityBalanceDb;
    const changed = structuredClone(bank);
    const pair = changed.samples.filter(s => s.note === revision.samples[0].note);
    pair[1].file = pair[0].file;
    expect(() => beforeWindDynamics(changed)).toThrow(/Unexpected upper wind/);
    beforeWindDynamics(bank);
    for (const { note } of revision.samples) {
      expect(bank.samples.filter(s => s.note === note)).toHaveLength(1);
    }
  });

  for (const { note, file } of revision.samples) {
    it.each([44_100, 48_000])('measures an independent sustained upper take at MIDI ' + note + ' and %i Hz', async rate => {
      const { OfflineAudioContext } = await requireOfflineAudio();
      const decoder = new OfflineAudioContext(1, 1, rate);
      const layers = manifest(revision.id).samples.filter(s => s.note === note);
      expect(layers).toHaveLength(2);
      expect(layers[1].file).toBe(file);
      async function decode(s: SampleMapping) {
        const bytes = readFileSync('public/instruments/' + revision.id + '/' + s.file);
        const buffer = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
        return { buffer, offset: 0, gainDb: s.gainDb ?? 0 };
      }
      const [old, added] = await Promise.all(layers.map(decode));
      const pair = measureVelocityBlend(old, added, 'paired')!;
      expect(Math.abs(pair.correlation)).toBeLessThan(.95);
      expect(pair.levelRatio).toBeGreaterThan(1);
      const wind = analyzeWindExpression(mixToMono(added.buffer), rate, note);
      expect(wind.sustainMs).toBeGreaterThan(3750);
      expect(wind.pitchConfidence).toBeGreaterThan(.98);
      expect(Math.abs(wind.pitchMedianCents ?? Infinity)).toBeLessThan(3);
      expect(wind.pitchSettleMs ?? Infinity).toBeLessThan(80);
      expect(wind.vibratoDepthCents).toBeNull();
      if (note === 96) expect(Math.abs(wind.pitchDriftCents ?? Infinity)).toBeLessThan(1);
    });
  }
}
