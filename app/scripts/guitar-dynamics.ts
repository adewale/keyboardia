import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import receipt from '../sample-pipeline/guitar-dynamics.json';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

function digest(bank: InstrumentManifest) {
  return createHash('sha256').update(JSON.stringify(bank, null, 2) + '\n').digest('hex');
}

/** Undo only the soft dynamics so older checks still verify the exact Martin bank. */
export function beforeGuitarDynamics(bank: InstrumentManifest): void {
  assert.equal(bank.id, receipt.id);
  assert.equal(digest(bank), receipt.manifestSha256, 'Unexpected guitar dynamics manifest');
  assert.equal(bank.velocityBlend, 'paired');
  assert.equal(bank.velocityCrossfade, receipt.width);
  const soft = [receipt.modeled, ...receipt.samples];
  const roots = new Set(soft.map(row => row.note));
  assert.equal(roots.size, soft.length);
  assert.equal(bank.samples.length, roots.size * 2);
  const added = new Set(soft.map(row => row.file));
  for (const { note, file } of soft) {
    const pair = bank.samples.filter(row => row.note === note);
    assert.equal(pair.length, 2);
    const lower = pair.find(row => row.file === file);
    const upper = pair.find(row => row.file && !added.has(row.file));
    assert(lower && upper, 'Missing acoustic guitar pair at MIDI ' + note);
    assert.equal(lower.velocityMin, 0);
    assert.equal(lower.velocityMax, receipt.split);
    assert.equal(upper.velocityMin, receipt.split + 1);
    assert.equal(upper.velocityMax, 127);
    delete upper.velocityMin;
    delete upper.velocityMax;
  }
  bank.samples = bank.samples.filter(row => row.file && !added.has(row.file));
  delete bank.velocityCrossfade;
  delete bank.velocityBlend;
  bank.credits = { ...receipt.baseCredits };
  assert.equal(digest(bank), receipt.baseManifestSha256, 'Original Martin manifest mismatch');
}
