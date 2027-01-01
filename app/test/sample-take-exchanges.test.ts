import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { verifyCuratedDelivery } from '../scripts/sample-take-exchanges';

const roots: string[] = [];
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'keyboardia-exchange-'));
  roots.push(root);
  const id = 'steel-drums';
  const delivery = path.join(root, 'public/instruments', id);
  const archive = path.join(root, 'sample-pipeline/enrichment/unshipped-delivery', id);
  const recipes = path.join(root, 'sample-pipeline/enrichment/recipes');
  const receipts = path.join(root, 'sample-pipeline/remediation-receipts');
  const controls = path.join(receipts, 'controls', id);
  for (const directory of [delivery, archive, recipes, controls]) fs.mkdirSync(directory, { recursive: true });
  const previous = 'one.m4a', replacement = 'two.m4a', retained = 'three.m4a';
  const outputs = [previous, replacement, retained].map(file => {
    fs.writeFileSync(path.join(file === previous ? archive : delivery, file), file);
    return { file, sha256: digest(file) };
  });
  const curation = {
    id, manifestSha256: 'original', after: { files: 2, mappings: 2 },
    shipped: [outputs[0], outputs[2]], unshipped: [outputs[1]],
  };
  const receipt = {
    version: 1, sourceCommit: 'ed91af6d13a961605b733d9069e0e4ae3335425c',
    exchanges: [{ id, previous, replacement, previousGainDb: 0 }],
  };
  const sourceRevision = 'a'.repeat(40);
  const sources = outputs.map(({ file }, i) => ({ id: 'id-' + i, path: i + '.flac', sha256: digest('master-' + file) }));
  const recipe = outputs.map(({ file }, index) => ({
    sourceId: sources[index].id, output: file, rootMidi: 60, velocity: { min: 0, max: 40 }, articulation: 'sustain',
    roundRobin: { group: 'soft', index, count: 3 },
  }));
  const samples = [replacement, retained].map((file, roundRobinIndex) => ({
    file, note: 60, velocityMin: 0, velocityMax: 40, articulation: 'sustain', roundRobinGroup: 'soft', roundRobinIndex,
  }));
  fs.renameSync(path.join(delivery, retained), path.join(controls, retained));
  fs.writeFileSync(path.join(delivery, retained), 'rebuilt');
  const rebuilds = {
    version: 1, sourceCommit: 'dfe42eb38b58e897be3f842280bcca6b0a03f29f', sourceRevision,
    samples: [{
      file: retained, source: sources[2].path, sourceSha256: sources[2].sha256,
      controlSha256: outputs[2].sha256, deliverySha256: digest('rebuilt'),
    }],
  };
  const verify = () => {
    fs.writeFileSync(path.join(recipes, id + '.json'), JSON.stringify({ sourceRevision, sources, mapping: { samples: recipe } }));
    fs.writeFileSync(path.join(receipts, 'steel-pan-rebuilds.json'), JSON.stringify(rebuilds));
    verifyCuratedDelivery(curation, samples, outputs, root, receipt);
  };
  return { curation, samples, recipe, verify, delivery, archive, previous, replacement, retained, receipt, outputs,
    rebuilds, controls, sources };
}

describe('curated alternate takes', () => {
  it('preserves both historical selections and permits renumbered round robins', () => {
    const { verify, curation } = fixture();
    const before = structuredClone(curation);
    verify();
    expect(curation).toEqual(before);
  });

  it.each([
    { rootMidi: 61 }, { velocity: { min: 1, max: 40 } }, { velocity: { min: 0, max: 41 } },
    { articulation: 'roll' }, { roundRobin: { group: 'loud', index: 0, count: 3 } },
  ])('rejects an exchange from a different recipe group %j', change => {
    const { verify, recipe } = fixture();
    Object.assign(recipe[0], change);
    expect(verify).toThrow(/crosses recipe groups/);
  });

  it('checks production mapping, not just the two source takes', () => {
    const { verify, samples, previous } = fixture();
    samples[0].note++;
    expect(verify).toThrow(/outside recipe group/);
    samples[0].note--;
    samples[0].roundRobinIndex = 1;
    expect(verify).toThrow(/round-robin slot/);
    samples[0].file = previous;
    expect(verify).toThrow(/manifest does not match/);
  });

  it('rejects repeated, chained, unapproved and misattributed exchanges', () => {
    const { verify, receipt, retained, previous } = fixture();
    const original = receipt.exchanges[0];
    receipt.exchanges.push(original);
    expect(verify).toThrow(/repeated exchange/);
    receipt.exchanges[1] = { ...original, previous: retained, replacement: previous };
    expect(verify).toThrow(/repeated exchange/);
    receipt.exchanges[1] = { ...original, id: 'vibraphone' };
    expect(verify).toThrow(/unsupported take exchange/);
    receipt.exchanges.pop();
    receipt.sourceCommit = '0'.repeat(40);
    expect(verify).toThrow(/Invalid take exchange receipt/);
  });

  it('detects altered curation records and unaccounted original outputs', () => {
    const { verify, curation, outputs } = fixture();
    curation.unshipped[0] = { ...outputs[1], sha256: outputs[0].sha256 };
    expect(verify).toThrow(/curation differs/);
    curation.unshipped.pop();
    expect(verify).toThrow(/unaccounted promotion output/);
  });

  it.each(['archive', 'delivery'] as const)('binds the exact file set and original bytes in %s', location => {
    const data = fixture();
    const directory = data[location];
    fs.writeFileSync(path.join(directory, 'extra.m4a'), 'undeclared');
    expect(data.verify).toThrow(/delivery count mismatch/);
    fs.unlinkSync(path.join(directory, 'extra.m4a'));
    fs.writeFileSync(path.join(directory, location === 'delivery' ? data.replacement : data.previous), 'changed');
    expect(data.verify).toThrow(/delivery hash mismatch/);
  });
});

describe('rebuilt steel pan deliveries', () => {
  it('requires the precise master from the pinned revision, even within a single velocity layer', () => {
    const { verify, rebuilds, sources } = fixture();
    const change = rebuilds.samples[0];
    change.sourceSha256 = sources[1].sha256;
    expect(verify).toThrow(/recipe source/);
    change.source = sources[1].path;
    expect(verify).toThrow(/recipe source/);
    rebuilds.sourceRevision = 'b'.repeat(40);
    expect(verify).toThrow(/Invalid steel pan rebuild receipt/);
  });

  it('rejects duplicate records, repairs of exchanged takes, and an incorrect predecessor', () => {
    const { verify, rebuilds, replacement, outputs } = fixture();
    const change = rebuilds.samples[0];
    rebuilds.samples.push(change);
    expect(verify).toThrow(/repeated rebuild control/);
    rebuilds.samples.pop();
    change.controlSha256 = outputs[1].sha256;
    expect(verify).toThrow(/rebuild control/);
    change.file = replacement;
    expect(verify).toThrow(/rebuild control/);
    rebuilds.sourceCommit = '0'.repeat(40);
    expect(verify).toThrow(/Invalid steel pan rebuild receipt/);
  });

  it('requires an independent new delivery rather than another original output', () => {
    const { verify, outputs, rebuilds } = fixture();
    for (const record of outputs) {
      rebuilds.samples[0].deliverySha256 = record.sha256;
      expect(verify).toThrow(/reused rebuilt delivery/);
    }
  });

  it.each(['controls', 'delivery'] as const)('requires the exact %s bytes for the rebuilt take', location => {
    const data = fixture();
    const file = path.join(data[location], data.retained);
    fs.writeFileSync(file, 'altered');
    expect(data.verify).toThrow(/delivery hash mismatch/);
    fs.unlinkSync(file);
    expect(data.verify).toThrow(/delivery count mismatch/);
  });
});
