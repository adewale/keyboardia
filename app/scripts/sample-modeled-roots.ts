import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import sax from '../sample-pipeline/remediation-receipts/sax-roots.json';
import coverage from '../sample-pipeline/remediation-receipts/coverage.json';
import modeled from '../sample-pipeline/remediation-receipts/modeled-roots.json';
import dynamics from '../sample-pipeline/remediation-receipts/recorded-dynamics.json';
import guitar from '../sample-pipeline/guitar-dynamics.json';
import piano from '../sample-pipeline/piano-roots.json';
import { sha256File } from './sample-quality-baseline-core';
import { beforeExpression, verifyExpressionCalibration } from './expression-calibration';

export function beforeCoverage(id: string, manifestSha256: string): string {
  manifestSha256 = beforeExpression(id, manifestSha256);
  const entry = id === sax.id ? sax : coverage.instruments.find(i => i.id === id);
  if (!entry) return manifestSha256;
  assert.equal(entry.manifestSha256, manifestSha256, id + ': unrecorded coverage change');
  return entry.baseManifestSha256;
}

export function coverageAdditions(id: string) {
  if (id === sax.id) return sax.samples;
  if (id === guitar.id) return [
    ...modeled.samples.filter(row => row.id === id),
    ...guitar.samples,
    guitar.modeled,
  ];
  if (id === 'piano') return piano.samples.map(({file, note, outputSha256}) =>
    ({file, note, deliverySha256: outputSha256}));
  return dynamics.libraries.find(i => i.id === id)?.deliveries ?? modeled.samples.filter(i => i.id === id);
}

/** Bind both sides of the coverage change independently of older calibration,
 * curation, and listening decisions. No added file can stand in for a donor. */
export function verifyModeledRoots(): void {
  verifyExpressionCalibration();
  assert(coverage.version === 1 && coverage.sourceCommit === '2b8814698d4155f818c2c5e3792d341b5cc4cec9');
  assert(modeled.version === 1 && modeled.sourceCommit === coverage.sourceCommit);
  assert(dynamics.version === 1 && dynamics.sourceCommit === coverage.sourceCommit);
  const ids = new Set([...modeled.samples, ...dynamics.libraries].map(s => s.id).concat(piano.instrument));
  assert.equal(ids.size, coverage.instruments.length);
  assert(sax.version === 1 && sax.id === 'alto-sax' && !ids.has(sax.id) && !sax.perceptualPreferenceClaimed);
  ids.add(sax.id);
  const wind = { id: sax.id, added: sax.samples.map(s => s.file).sort() };
  const seen = new Set<string>();
  for (const { id, added } of [...coverage.instruments, wind]) {
    assert(ids.delete(id), id + ': duplicate or unknown coverage receipt');
    const directory = path.resolve('public/instruments', id);
    const manifestPath = path.join(directory, 'manifest.json');
    beforeCoverage(id, sha256File(manifestPath));
    const { samples } = JSON.parse(readFileSync(manifestPath, 'utf-8')) as {
      samples: { note: number; file: string }[];
    };
    const additions = coverageAdditions(id);
    // The original coverage receipt predates the guitar's soft layer.
    // Keep that historical roster intact and check the later additions too.
    const expected = id === guitar.id
      ? [...added, ...guitar.samples.map(row => row.file), guitar.modeled.file].sort()
      : added;
    assert.deepEqual(additions.map(s => s.file).sort(), expected, id + ': coverage roster mismatch');
    for (const { note, file, deliverySha256 } of additions) {
      assert.equal(path.basename(file), file);
      assert(!seen.has(deliverySha256), id + ': repeated delivery ' + file);
      seen.add(deliverySha256);
      assert.equal(sha256File(path.join(directory, file)), deliverySha256, id + '/' + file);
      assert.equal(samples.filter(s => s.note === note && s.file === file).length, 1, id + ': wrong root ' + file);
    }
    for (const {source, sourceNote, sourceSha256} of [...modeled.samples, guitar.modeled].filter(s => s.id === id)) {
      assert(!added.includes(source) && samples.some(s => s.note === sourceNote && s.file === source),
        id + ': missing original recording ' + source);
      assert.equal(sha256File(path.join(directory, source)), sourceSha256);
    }
  }
}
