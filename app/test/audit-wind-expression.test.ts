import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import receipt from '../sample-pipeline/remediation-receipts/sax-roots.json';
import { auditWindRecordings, windCoverage } from '../scripts/audit-wind-expression';
import { requireOfflineAudio } from '../src/test/session-render';
import { mixToMono } from '../scripts/sample-quality-core';
import { analyzeWindExpression } from '../scripts/wind-expression';
import { sha256File } from '../scripts/sample-quality-baseline-core';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

const directory = 'public/instruments/alto-sax';
const file = directory + '/manifest.json';
const manifest: InstrumentManifest = JSON.parse(readFileSync(file, 'utf8'));

it('reconstructs the exact earlier sax bank from the six added pairs and one exchanged soft take', () => {
  expect(receipt.perceptualPreferenceClaimed).toBe(false);
  expect(receipt.license).toBe('CC0-1.0');
  expect(receipt.revision).toBe('a4d756b21d2a573aca0d840cce7e71ba5effd4c6');
  expect(receipt.samples).toHaveLength(12);
  expect(new Set(receipt.samples.map(s => s.sourceSha256)).size).toBe(12);
  expect(sha256File(file)).toBe(receipt.manifestSha256);
  for (const s of receipt.samples) {
    expect(s.source.endsWith('_cnd.wav')).toBe(true);
    expect(sha256File(directory + '/' + s.file)).toBe(s.deliverySha256);
    const soft = s.layer === 'soft';
    expect(manifest.samples).toContainEqual({
      note: s.note, file: s.file, velocityMin: soft ? 0 : 81, velocityMax: soft ? 80 : 127,
    });
  }
  const original = structuredClone(manifest);
  original.samples = original.samples.filter(s => !receipt.samples.some(r => r.file === s.file));
  const swapped = original.samples.find(s => s.file === receipt.replacement.file)!;
  expect(swapped).toMatchObject({ note: 80, velocityMin: 0, velocityMax: 80 });
  swapped.file = receipt.replacement.previousFile;
  original.velocityCrossfade = 8;
  delete original.velocityBlend;
  expect(createHash('sha256').update(JSON.stringify(original, null, 2) + '\n').digest('hex'))
    .toBe(receipt.baseManifestSha256);
  const before = windCoverage(original);
  const after = windCoverage(manifest);
  expect(before.roots).toHaveLength(6);
  expect(after.roots).toEqual([49, 50, 52, 54, 57, 60, 63, 66, 69, 72, 76, 80]);
  expect(after.notes).toHaveLength(37);
  expect(after.meanDistance).toBeLessThan(before.meanDistance * .55);
  expect(after.withinOneSemitone).toBe(32);
  expect(after.maxDistance).toBe(3);
  for (const [i, note] of after.notes.entries()) {
    expect(Math.abs(note.semitones)).toBeLessThanOrEqual(Math.abs(before.notes[i].semitones));
  }
  expect(() => windCoverage({ ...manifest, samples: [] })).toThrow(/MIDI range/);
});

it.each([44100, 48000])('verifies pitch, usable hold and brighter loud takes at %i Hz', async rate => {
  const { recordings, summary, coverage } = await auditWindRecordings(directory, rate);
  expect(summary.files).toBe(24);
  expect(summary.missingPitch).toEqual([]);
  expect(summary.shortestSustainMs).toBeGreaterThan(4800);
  expect(summary.maxMedianErrorCents).toBeLessThan(1);
  expect(summary.maxSpreadCents).toBeLessThan(10);
  for (const s of recordings) {
    expect(s.pitchSettleMs, s.file).toBeLessThanOrEqual(101);
    expect(s.initialRootRelativeDb, s.file).not.toBeNull();
    expect(s.pitchDriftCents, s.file).not.toBeNull();
    expect(s.pitchConfidence, s.file).toBeGreaterThan(.9);
    expect(Math.abs(s.pitchDriftCents!), s.file).toBeLessThan(5);
    expect(s.attackMs, s.file).toBeGreaterThan(0);
    expect(s.attackMs, s.file).toBeLessThan(200);
    expect(s.noiseFraction, s.file).toBeLessThan(.01);
  }
  for (const root of coverage.roots) {
    const pair = recordings.filter(s => s.note === root).sort((a, b) => a.velocityMin - b.velocityMin);
    expect(pair).toHaveLength(2);
    expect(pair[0].spectralCentroidHz).toBeGreaterThan(0);
    expect(pair[1].spectralCentroidHz).toBeGreaterThan(pair[0].spectralCentroidHz!);
  }
});

it.each([44100, 48000])('checks the soft A-flat exchange against the archived take at %i Hz', async rate => {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const context = new OfflineAudioContext(1, 1, rate);
  const compare = async (filename: string) => {
    const buffer = await context.decodeAudioData(Uint8Array.from(readFileSync(filename)).buffer);
    return analyzeWindExpression(mixToMono(buffer), rate, receipt.replacement.note);
  };
  const before = await compare('sample-pipeline/evidence/alto-sax/' + receipt.replacement.previousFile);
  const after = await compare(directory + '/' + receipt.replacement.file);
  expect(after.sustainMs - before.sustainMs).toBeGreaterThan(1400);
  expect(after.pitchSettleMs).toBeLessThan(before.pitchSettleMs!);
  expect(after.pitchSpreadCents).toBeLessThan(before.pitchSpreadCents!);
  expect(after.pitchDriftCents).not.toBeNull();
  expect(Math.abs(after.pitchDriftCents!)).toBeLessThan(Math.abs(before.pitchDriftCents!) / 2);
  expect(after.attackMs).toBeLessThan(65);
});
