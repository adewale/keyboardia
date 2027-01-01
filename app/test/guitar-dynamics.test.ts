import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { beforeGuitarDynamics } from '../scripts/guitar-dynamics';
import { requireOfflineAudio } from '../src/test/session-render';
import { compensatedSampleStartOffset, hasCodecPriming, measureDecodedLeadingSilenceSeconds } from '../src/audio/sample-onset';
import { measureVelocityBlend, selectVelocityGroupBlend } from '../src/audio/sample-selection';
import type { InstrumentManifest, SampleMapping } from '../src/audio/sampled-instrument';
import receipt from '../sample-pipeline/guitar-dynamics.json';

function bank(): InstrumentManifest {
  const manifest = JSON.parse(readFileSync('public/instruments/acoustic-guitar/manifest.json', 'utf8'));
  // Key balance operates downstream of the take selector. The expression
  // receipt checks that separate edit against the pre-balance manifest.
  delete manifest.keyBalanceDb;
  return manifest;
}

it('keeps every Martin take from velocity 40 through 127 and uses real soft takes below the blend', () => {
  const current = bank();
  const prior = structuredClone(current);
  beforeGuitarDynamics(prior);
  expect(receipt.samples).toHaveLength(15);
  expect(new Set(receipt.samples.map(row => row.sourceSha256)).size).toBe(15);
  expect(receipt.modeled.sourceSha256).toBe(receipt.samples.find(row => row.note === 40)?.deliverySha256);
  for (const take of receipt.samples) {
    expect(take.source).toMatch(/^INSGuitarSteel_String(LowE|A|D|G|B|HighE)_Vel01_[A-G]s?[2-5]_01\.wav$/);
  }
  for (const original of prior.samples) {
    const pair = current.samples.filter(s => s.note === original.note)
      .map(s => ({ ...s, velocityMin: s.velocityMin!, velocityMax: s.velocityMax! }));
    const at = (v: number) => selectVelocityGroupBlend(pair, v, current.velocityCrossfade);
    const soft = 'soft-' + original.note + '.mp3';
    for (const velocity of [1, 7]) {
      expect(at(velocity)).toMatchObject([{ layers: [{ file: soft }], weight: 1 }]);
    }
    for (const velocity of [8, 23, 24, 39]) {
      expect(at(velocity).map(row => row.layers[0].file)).toEqual([soft, original.file]);
    }
    for (const velocity of [40, 90, 127]) {
      expect(at(velocity)).toMatchObject([{ layers: [original], weight: 1 }]);
    }
  }
});

it('rejects a second copy of a Martin take labelled as a soft recording', () => {
  const manifest = bank();
  const original = manifest.samples.find(s => s.note === 40 && s.velocityMax === 127)!;
  const soft = manifest.samples.find(s => s.note === 40 && s.velocityMin === 0)!;
  soft.file = original.file;
  expect(() => beforeGuitarDynamics(manifest)).toThrow(/dynamics manifest/);
});

it.each([44100, 48000])('measures a quieter, distinct waveform at every soft guitar root at %i Hz', async rate => {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const decoder = new OfflineAudioContext(1, 1, rate);
  const { samples } = bank();
  async function decode(sample: SampleMapping) {
    const bytes = readFileSync('public/instruments/acoustic-guitar/' + sample.file);
    const buffer = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
    const adapt = hasCodecPriming(sample.file);
    const offset = compensatedSampleStartOffset(
      sample.startOffset, adapt ? measureDecodedLeadingSilenceSeconds(buffer) : 0, adapt,
    );
    return { buffer, offset, gainDb: sample.gainDb ?? 0, tuneCents: sample.tuneCents };
  }
  for (const soft of samples.filter(s => s.velocityMin === 0)) {
    const original = samples.find(s => s.note === soft.note && s.velocityMax === 127)!;
    const pair = measureVelocityBlend(await decode(soft), await decode(original), 'paired')!;
    expect(pair.levelRatio, soft.file).toBeGreaterThan(1);
    // A mere gain change or polarity reversal has absolute correlation one.
    expect(Math.abs(pair.correlation), soft.file).toBeLessThan(.9);
  }
});
