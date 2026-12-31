import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { verifyCuratedDelivery } from '../scripts/sample-take-exchanges';

const roots: string[] = [];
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
  for (const directory of [delivery, archive, recipes]) fs.mkdirSync(directory, { recursive: true });
  const previous = 'one.m4a', replacement = 'two.m4a', retained = 'three.m4a';
  const outputs = [previous, replacement, retained].map(file => {
    fs.writeFileSync(path.join(file === previous ? archive : delivery, file), file);
    return { file, sha256: createHash('sha256').update(file).digest('hex') };
  });
  const curation = {
    id, manifestSha256: 'original', after: { files: 2, mappings: 2 },
    shipped: [outputs[0], outputs[2]], unshipped: [outputs[1]],
  };
  const receipt = {
    version: 1, sourceCommit: 'ed91af6d13a961605b733d9069e0e4ae3335425c',
    exchanges: [{ id, previous, replacement, previousGainDb: 0 }],
  };
  const recipe = outputs.map(({ file }, index) => ({
    output: file, rootMidi: 60, velocity: { min: 0, max: 40 }, articulation: 'sustain',
    roundRobin: { group: 'soft', index, count: 3 },
  }));
  const samples = [replacement, retained].map((file, roundRobinIndex) => ({
    file, note: 60, velocityMin: 0, velocityMax: 40, articulation: 'sustain', roundRobinGroup: 'soft', roundRobinIndex,
  }));
  const verify = () => {
    fs.writeFileSync(path.join(recipes, id + '.json'), JSON.stringify({ mapping: { samples: recipe } }));
    verifyCuratedDelivery(curation, samples, outputs, root, receipt);
  };
  return { curation, samples, recipe, verify, delivery, archive, previous, replacement, retained, receipt, outputs };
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
