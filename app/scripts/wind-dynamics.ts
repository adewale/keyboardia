import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import receipt from '../sample-pipeline/wind-dynamics.json';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';
import { sha256File } from './sample-quality-baseline-core';

function digest(bank: InstrumentManifest) {
  return createHash('sha256').update(JSON.stringify(bank, null, 2) + '\n').digest('hex');
}

/** Restore just the VSCO takes so earlier calibration receipts retain their exact meaning. */
export function beforeWindDynamics(bank: InstrumentManifest) {
  const revision = receipt.banks.find(r => r.id === bank.id);
  if (!revision) return;
  assert.equal(digest(bank), revision.manifestSha256, 'Unexpected upper wind dynamics manifest');
  assert.equal(bank.credits?.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
  assert(bank.credits?.changes && bank.credits.attribution && bank.credits.license.includes('CC BY 4.0'));
  for (const { note, file, lowerTrimDb, velocityMin, gainDb } of revision.samples) {
    const layers = bank.samples.filter(s => s.note === note);
    assert.equal(layers.length, 2, 'Expected two wind takes at MIDI ' + note);
    const [low, high] = layers;
    assert.equal(low.velocityMin, 0);
    assert.equal(low.velocityMax, velocityMin - 1);
    assert.deepEqual(high, { note, file, velocityMin, velocityMax: 127, gainDb });
    assert(low.gainDb !== undefined && Math.abs(lowerTrimDb) < 3);
    low.gainDb = Number((low.gainDb - lowerTrimDb).toFixed(3));
    delete low.velocityMin;
    delete low.velocityMax;
    bank.samples.splice(bank.samples.indexOf(high), 1);
  }
  bank.credits = { ...revision.baseCredits };
  assert.equal(digest(bank), revision.baseManifestSha256, 'Original wind samples changed');
}

export function verifyWindFiles(root: string) {
  assert.equal(sha256File('sample-pipeline/rights/tinysol-6.0.md'), receipt.rightsSha256);
  for (const { id, samples } of receipt.banks) {
    for (const sample of samples) {
      assert.equal(sha256File(join(root, id, sample.file)), sample.deliverySha256, sample.file);
    }
  }
}
