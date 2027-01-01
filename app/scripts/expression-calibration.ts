import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import receipt from '../sample-pipeline/remediation-receipts/expression.json';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

function hash(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

/** Retain the exact identities that earlier coverage and curation checks approved. */
export function beforeExpression(id: string, delivered: string): string {
  const revision = receipt.instruments.find(item => item.id === id);
  if (!revision) return delivered;
  assert.equal(delivered, revision.manifestSha256, id + ': unrecorded expression change');
  return revision.baseManifestSha256;
}

/** Recover the exact gains used by the earlier codec and take-exchange
 * controls, independently of any subsequent whole-root adjustment. */
export function beforeRootTrims(id: string, text: string, changes = receipt) {
  const revision = changes.instruments.find(entry => entry.id === id);
  if (revision) assert.equal(hash(text), revision.manifestSha256, id + ': delivered manifest mismatch');
  const rootTrims = revision?.rootTrims;
  const bank: InstrumentManifest = JSON.parse(text);
  assert.equal(bank.id, id);
  // Apply one scalar to every take and layer at each root. Rebuilding the
  // previous manifest proves that no quieter layer or alternate was lost.
  if (rootTrims) {
    for (const [note, trim] of Object.entries(rootTrims.byNoteDb)) {
      const matches = bank.samples.filter(s => String(s.note) === note);
      assert(matches.length && Math.abs(trim) > 0 && Math.abs(trim) < 3, id + ': invalid root trim ' + note);
      for (const sample of matches) {
        assert(typeof sample.gainDb === 'number', id + ': missing root trim ' + note);
        const previous = Number((sample.gainDb - trim).toFixed(3));
        if (previous === 0) delete sample.gainDb;
        else sample.gainDb = previous;
      }
    }
    assert.equal(hash(JSON.stringify(bank, null, 2) + '\n'), rootTrims.baseManifestSha256,
      id + ': manifest before root trims mismatch');
  }
  const byNoteDb: Partial<Record<number, number>> = rootTrims?.byNoteDb ?? {};
  return { bank, byNoteDb };
}

/** Replay the changes backwards. A matching final digest alone cannot prove
 * that a velocity edit kept the old files, pitch map and alternate takes. */
export function verifyExpressionCalibration(root = 'public/instruments', changes = receipt) {
  assert.equal(changes.version, 1);
  assert.equal(changes.sourceCommit, '83caf6db0f26f15b5a4a5568ef613113252f7ec5');
  assert.equal(changes.perceptualPreferenceClaimed, false);
  const ids = new Set(changes.instruments.map(item => item.id));
  assert.equal(ids.size, changes.instruments.length);
  assert(changes.tuning.every(entry => ids.has(entry.id)));
  for (const { id, previousWidth, width, gains, baseManifestSha256 } of changes.instruments) {
    assert(/^[a-z0-9-]+$/.test(id));
    const text = readFileSync(join(root, id, 'manifest.json'), 'utf8');
    const { bank } = beforeRootTrims(id, text, changes);
    if (width !== null) {
      assert.equal(bank.velocityBlend, 'paired');
      assert.equal(bank.velocityCrossfade, width);
      delete bank.velocityBlend;
      if (previousWidth === null) delete bank.velocityCrossfade;
      else bank.velocityCrossfade = previousWidth;
    }
    for (const { file, note, velocityMin, previousGainDb, gainDb } of gains) {
      const matches = bank.samples.filter(s => s.file === file && s.note === note && (s.velocityMin ?? 0) === velocityMin);
      assert.equal(matches.length, 1, id + ': ambiguous gain correction ' + file);
      assert.equal(matches[0].gainDb, gainDb);
      if (previousGainDb === null) delete matches[0].gainDb;
      else matches[0].gainDb = previousGainDb;
    }
    for (const { file, note, cents } of changes.tuning.filter(item => item.id === id)) {
      const matches = bank.samples.filter(s => s.file === file && s.note === note);
      assert.equal(matches.length, 1, id + ': ambiguous tuning correction ' + file);
      assert.equal(matches[0].tuneCents, cents);
      delete matches[0].tuneCents;
    }
    assert.equal(hash(JSON.stringify(bank, null, 2) + '\n'), baseManifestSha256, id + ': original manifest mismatch');
  }
}
