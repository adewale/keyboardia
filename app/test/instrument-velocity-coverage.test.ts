import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { measureVelocityCoverage } from '../scripts/instrument-velocity-coverage';

it('distinguishes round robins, byte-identical aliases, articulation changes and new dynamic layers', () => {
  const root = mkdtempSync(join(tmpdir(), 'velocity-coverage-'));
  const id = 'kalimba';
  try {
    mkdirSync(join(root, id));
    for (const file of ['a', 'b', 'c']) writeFileSync(join(root, id, file), file);
    writeFileSync(join(root, id, 'renamed'), 'a');
    const samples = [
      { note: 60, file: 'c', articulation: 'staccato' },
      { note: 60, file: 'a', velocityMax: 64, roundRobinGroup: 'soft' },
      { note: 60, file: 'b', velocityMax: 64, roundRobinGroup: 'soft' },
      { note: 60, file: 'b', velocityMin: 65, roundRobinGroup: 'loud' },
      { note: 60, file: 'renamed', velocityMin: 65, roundRobinGroup: 'loud' },
      { note: 62, file: 'a', velocityMin: 1, velocityMax: 64 },
      { note: 62, file: 'c', velocityMin: 65 },
      { note: 63, file: 'c', articulation: 'staccato' },
    ];
    expect(measureVelocityCoverage({ id, samples }, root)).toEqual({
      target: 2, roots: [60, 62], rootCount: 2, minLayers: 1, maxLayers: 2, medianVelocityLayers: 1.5,
      medianRoundRobins: 1, underTargetRoots: [60], reusedVelocityBands: 1,
    });
    const fallback = samples.filter(s => s.articulation);
    expect(measureVelocityCoverage({ id, samples: fallback }, root).roots).toEqual([60, 63]);
    samples[4].file = 'c';
    expect(measureVelocityCoverage({ id, samples }, root)).toMatchObject({
      medianVelocityLayers: 2, medianRoundRobins: 1.5, underTargetRoots: [], reusedVelocityBands: 0,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects unreachable, incomplete and missing mappings', () => {
  const root = 'public/instruments';
  const a = { note: 63, file: 'Ds4.mp3', velocityMax: 64 };
  const measure = (velocityMin: number, file = a.file) =>
    measureVelocityCoverage({ id: 'kalimba', samples: [a, { note: a.note, velocityMin, file }] }, root);
  expect(() => measure(64)).toThrow(/overlap/);
  expect(() => measure(66)).toThrow(/Gap/);
  expect(() => measure(65, 'missing')).toThrow();
  expect(() => measure(65, '../outside')).toThrow(/Invalid sample path/);
});

it('exposes shortfalls hidden by the median and produces the same counts for the delivered banks', () => {
  function bank(id: string) {
    const root = 'public/instruments';
    return measureVelocityCoverage(JSON.parse(readFileSync(join(root, id, 'manifest.json'), 'utf8')), root);
  }
  expect(bank('acoustic-guitar')).toMatchObject({
    rootCount: 16, minLayers: 2, maxLayers: 2, underTargetRoots: [], reusedVelocityBands: 0,
  });
  expect(bank('kalimba').underTargetRoots).toHaveLength(12);
  for (const id of ['flute', 'french-horn']) {
    expect(bank(id)).toMatchObject({ minLayers: 2, maxLayers: 2, underTargetRoots: [], reusedVelocityBands: 0 });
  }
  expect(bank('acoustic-snare')).toMatchObject({ medianVelocityLayers: 4, medianRoundRobins: 4 });
  expect(bank('finger-bass')).toMatchObject({ medianVelocityLayers: 4, medianRoundRobins: 2 });
  expect(bank('steel-drums')).toMatchObject({ minLayers: 4, maxLayers: 5, reusedVelocityBands: 12 });
});
