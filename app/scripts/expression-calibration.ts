import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import receipt from '../sample-pipeline/remediation-receipts/expression.json';
import { getInstrumentName } from '../src/shared/instrument-catalog';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';
import { beforeWindDynamics, verifyWindFiles } from './wind-dynamics';
import { beforeGuitarDynamics } from './guitar-dynamics';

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

type Layer = { note: number; velocityMin?: number; file?: string };

function layerKey(sample: Layer) {
  return sample.note + ':' + (sample.velocityMin ?? 0);
}

/** Recover the exact gains used by the earlier codec and take-exchange
 * controls. Replay each calibration in reverse chronological order. */
export function beforeRootTrims(id: string, text: string, changes = receipt) {
  const revision = changes.instruments.find(entry => entry.id === id);
  if (revision) assert.equal(hash(text), revision.manifestSha256, id + ': delivered manifest mismatch');
  const rootTrims = revision?.rootTrims;
  const layerTrims = revision?.layerTrims;
  const byNoteDb: Partial<Record<number, number>> = rootTrims?.byNoteDb ?? {};
  const byLayerDb: Partial<Record<string, number>> = layerTrims?.byNoteAndVelocityDb ?? {};
  const trimFor = (sample: Layer) => id === 'acoustic-guitar' && sample.file?.startsWith('soft-')
    ? 0 : (byNoteDb[sample.note] ?? 0) + (byLayerDb[layerKey(sample)] ?? 0);
  const bank: InstrumentManifest = JSON.parse(text);
  assert.equal(bank.id, id);
  // The display-name correction must leave every playback parameter intact.
  // Revert it before comparing the pre-key-balance digest.
  if (revision?.previousName) {
    assert.equal(bank.name, getInstrumentName('sampled:' + id));
    bank.name = revision.previousName;
  }
  // Key balance is a playback stage after the sample-level trims. Keep
  // the earlier recipe verifiable down to the exact unmodified bytes.
  if (revision?.beforeKeyBalanceSha256) {
    assert(bank.keyBalanceDb && bank.playableRange && Object.keys(bank.keyBalanceDb).length);
    const { min, max } = bank.playableRange;
    for (const [key, levels] of Object.entries(bank.keyBalanceDb)) {
      assert(Number.isInteger(+key) && String(+key) === key && +key >= min && +key <= max);
      assert(Array.isArray(levels) && (levels.length === 2 || levels.length === 3) && levels.every(Number.isFinite));
      const [initial, body, hard = 0] = levels;
      // Trims and the hard offset are rounded separately to 1/10000 dB.
      // A one-unit rounding remainder is clamped to unity by the voice.
      assert(Math.abs(hard) <= 1.86 && Math.abs(body - initial) <= 2.36 &&
        [initial, body, initial + hard, body + hard].every(n => n > -3 && Math.round(n * 10000) <= 1),
      id + ': invalid key balance at MIDI ' + key);
    }
    if (bank.velocityBalanceDb) {
      const { splits, roots } = bank.velocityBalanceDb;
      const max = bank.samples.map(s => s.velocityMax ?? 127);
      assert.deepEqual(splits, [...new Set(max.filter(n => n < 127))].sort((a, b) => a - b));
      const width = bank.velocityCrossfade ?? 0;
      assert(splits.every((v, i) => width > 0 && (i === 0 || v - splits[i - 1] >= width)));
      assert(Object.keys(roots).length > 0);
      for (const [key, cuts] of Object.entries(roots)) {
        assert(bank.samples.some(sample => String(sample.note) === key));
        assert(Array.isArray(cuts) && cuts.length === 2 * (1 + splits.length));
        assert(cuts.every((cut, i) => Number.isFinite(cut) && cut > -3 && cut <= 0 &&
          (i < 2 || Math.abs(cut - cuts[i - 2]) <= .2 * width + .0001)),
        id + ': invalid velocity balance at root ' + key);
      }
      delete bank.velocityBalanceDb;
    }
    delete bank.keyBalanceDb;
    assert.equal(hash(JSON.stringify(bank, null, 2) + '\n'), revision.beforeKeyBalanceSha256,
      id + ': manifest before key balance mismatch');
  }
  beforeWindDynamics(bank);
  if (id === 'acoustic-guitar') beforeGuitarDynamics(bank);
  // A layer correction is shared by every alternate take at the same root
  // and velocity. The two hashes also protect the complete take and layer map.
  function reverse(kind: 'layer' | 'root', trims: Partial<Record<string, number>>,
    key: (sample: Layer) => string, expected: string) {
    for (const [name, trim] of Object.entries(trims)) {
      const matches = bank.samples.filter(s => key(s) === name);
      assert(typeof trim === 'number' && matches.length && Math.abs(trim) > 0 && Math.abs(trim) < 3,
        id + ': invalid ' + kind + ' trim ' + name);
      for (const sample of matches) {
        assert(typeof sample.gainDb === 'number', id + ': missing ' + kind + ' trim ' + name);
        const previous = Number((sample.gainDb - trim).toFixed(3));
        if (previous === 0) delete sample.gainDb;
        else sample.gainDb = previous;
      }
    }
    assert.equal(hash(JSON.stringify(bank, null, 2) + '\n'), expected, id + ': manifest before ' + kind + ' trims mismatch');
  }
  if (layerTrims) reverse('layer', byLayerDb, layerKey, layerTrims.baseManifestSha256);
  if (rootTrims) reverse('root', byNoteDb, s => String(s.note), rootTrims.baseManifestSha256);
  assert(bank.samples.every(s => Math.abs(trimFor(s)) < 3), id + ': excessive cumulative gain correction');
  return { bank, trimFor };
}

/** Replay the changes backwards. A matching final digest alone cannot prove
 * that a velocity edit kept the old files, pitch map and alternate takes. */
export function verifyExpressionCalibration(root = 'public/instruments', changes = receipt) {
  verifyWindFiles(root);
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
