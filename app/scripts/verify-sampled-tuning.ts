/**
 * Audit pitched mappings against the actual decoded note. A proposed change
 * must improve both native pitch observations and the tracked root in
 * three independent spectral windows at both 44.1 and 48 kHz. Only qualifying
 * candidates reach --write.
 * Usage from app/ with Node 24
 *   node --import tsx scripts/verify-sampled-tuning.ts [--write] [instrument ...]
 *   node --import tsx scripts/verify-sampled-tuning.ts --verify
 *   node --import tsx scripts/verify-sampled-tuning.ts --expression [instrument ...]
 * The last command re-derives fine adjustments from uncorrected recordings,
 * reporting only candidates that pass all six observations at both rates.
 */
import { beforeCoverage } from './sample-modeled-roots';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OfflineAudioContext } from 'node-web-audio-api';
import expression from '../sample-pipeline/remediation-receipts/expression.json';
import playback from '../sample-pipeline/remediation-receipts/playback-calibrations.json';
import { checkStaccatoCorrection, checkTuning } from './sample-tuning-check';
import takes from '../sample-pipeline/remediation-receipts/take-exchanges.json';

interface Mapping {
  note: number;
  file: string;
  tuneCents?: number;
  velocityMin?: number;
  velocityMax?: number;
  roundRobinIndex?: number;
}
const write = process.argv.includes('--write');
const verify = process.argv.includes('--verify');
const propose = process.argv.includes('--expression');
if (propose && (write || verify)) throw new Error('--expression is a read-only proposal mode');
// Restrict the sustained pitch estimator to banks with harmonic single notes.
const melodic = ['acoustic-guitar', 'clean-guitar', 'finger-bass', 'harp', 'piano',
  'clarinet', 'flute', 'alto-sax', 'french-horn', 'string-section'];
if (write && verify) throw new Error('Cannot rewrite the calibration during verification');
const baseline: Record<string, number> = { 'steel-drums': 86, 'finger-bass': 48, 'acoustic-guitar': 10, 'slap-bass': 2 };
const root = 'public/instruments';
const requested = process.argv.slice(2).filter((arg) => arg !== '--write' && arg !== '--verify' && arg !== '--expression');
const instruments = requested.length
  ? requested
  : propose ? melodic : readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
const primary = new OfflineAudioContext(1, 1, 44100);
const secondary = new OfflineAudioContext(1, 1, 48000);

async function audit(id: string) {
  if (propose && !melodic.includes(id)) throw new Error(id + ' is unsupported for fine adjustment');
  const folder = join(root, id);
  const file = join(folder, 'manifest.json');
  const manifestBytes = readFileSync(file);
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as {
    unpitched?: boolean;
    playbackNote?: number;
    samples: Mapping[];
  };
  const extra = expression.tuning.filter(entry => entry.id === id);
  if (verify && (new Set(extra.map(entry => entry.file)).size !== extra.length ||
    extra.some(entry => !entry.cents || manifest.samples.filter(mapping =>
      mapping.file === entry.file && mapping.note === entry.note && mapping.tuneCents === entry.cents).length !== 1))) {
    throw new Error(id + ' has inconsistent expression tuning receipts');
  }
  const expected = (baseline[id] ?? 0) + extra.length;
  const count = manifest.samples.filter(s => s.tuneCents).length;
  if (verify && count !== expected) throw new Error(id + ' has missing or extra tuning corrections');
  if (verify && count) {
    // The receipt binds file, note, velocity and round-robin identities as well
    // as the exact correction. An equal-count substitution must fail too.
    const approved = playback.instruments.find(entry => entry.id === id);
    if (beforeCoverage(id, createHash('sha256').update(manifestBytes).digest('hex')) !== approved?.manifestSha256) {
      throw new Error(id + ' has an unrecorded calibration manifest');
    }
  }
  if (manifest.unpitched || manifest.playbackNote !== undefined) {
    if (count) throw new Error(id + ' has corrections on an unpitched instrument');
    return;
  }
  let changed = 0;
  let verified = 0;
  for (const mapping of manifest.samples) {
    const { note, file: sampleFile } = mapping;
    const prior = mapping.tuneCents ?? 0;
    if (verify && !prior) continue;
    const exchanged = takes.exchanges.some(entry => entry.id === id && entry.replacement === sampleFile);
    const fine = extra.some(entry => entry.file === sampleFile && entry.note === note);
    if (propose && prior && !fine) continue;
    const expressive = fine || propose;
    const bytes = readFileSync(join(folder, sampleFile));
    async function evaluate(decoder: OfflineAudioContext, cents: number) {
      const original = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
      if (id === 'slap-bass' && cents) return checkStaccatoCorrection({ id, note, original }, cents);
      return checkTuning({ id, note, original }, cents, exchanged, expressive);
    }
    const result = await evaluate(primary, propose ? 0 : prior);
    if (result.correction === undefined) {
      if (prior) console.error(id + '/' + sampleFile + ' at 44100: ' + result.rejection);
      continue;
    }
    const check = await evaluate(secondary, result.correction);
    if (check.correction === undefined) {
      console.error(id + '/' + sampleFile + ' at 48000: ' + check.rejection);
      continue;
    }
    if (prior) verified++;
    else changed++;
    if (write) mapping.tuneCents = result.correction;
    // One recording may serve two distinct velocity layers.
    const { velocityMin, velocityMax, roundRobinIndex } = mapping;
    console.log(JSON.stringify({
      id, file: sampleFile, note, velocityMin, velocityMax, roundRobinIndex, prior, ...result, at48000: check,
    }));
  }
  if (verify && verified !== expected) {
    throw new Error(`${id}: independently verified ${verified}/${expected} delivered mappings`);
  }
  if (write && changed) writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}

async function main() {
  if (verify && !requested.length) {
    for (const id of new Set([...Object.keys(baseline), ...expression.tuning.map(entry => entry.id)])) {
      if (!instruments.includes(id)) throw new Error('Missing calibrated instrument ' + id);
    }
  }
  for (const id of instruments) await audit(id);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
