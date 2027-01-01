import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import dynamics from '../sample-pipeline/guitar-dynamics.json';
import martin from '../sample-pipeline/remediation-receipts/acoustic-guitar.json';
import modeled from '../sample-pipeline/remediation-receipts/modeled-roots.json';
import type { InstrumentManifest, SampleMapping } from '../src/audio/sampled-instrument';
import { nearestSampleNote, selectVelocityGroupBlend } from '../src/audio/sample-selection';
import { VELOCITY_FILTER_PROBE_VELOCITY } from '../src/audio/velocity-sample-filter';
import { beforeGuitarDynamics } from './guitar-dynamics';

export const calibratedFilterBanks = ['acoustic-guitar', 'hammond-organ', 'kalimba'] as const;

/** Resolve the same default-articulation root and velocity groups as the sampler. */
export function filterProbeLayers(
  manifest: { samples: SampleMapping[]; velocityCrossfade?: number },
  midi: number,
  velocity: number,
) {
  const samples = manifest.samples.filter(s => (s.articulation ?? 'default') === 'default');
  const root = nearestSampleNote(samples.map(s => s.note), midi);
  const layers = samples.filter(s => s.note === root).map(s => ({
    ...s, velocityMin: s.velocityMin ?? 0, velocityMax: s.velocityMax ?? 127,
  }));
  return selectVelocityGroupBlend(layers, velocity, manifest.velocityCrossfade);
}

/** A calibrated strike must still play the exact recording the anchor was solved against. */
export function verifyFilterLayers(id: string, bank: InstrumentManifest, directory: string) {
  assert.equal(bank.id, id, 'Wrong calibration manifest');
  if (id !== 'acoustic-guitar') {
    const zones = new Set(bank.samples.map(s => (s.velocityMin ?? 0) + '-' + (s.velocityMax ?? 127)));
    assert.equal(zones.size, 1, id + ': calibrated despite ' + zones.size + ' recorded velocity zones');
    return;
  }

  // Reconstruct and verify the pre-layer manifest, including root order, pitch
  // and segment offsets. Key balance is separate from source selection.
  const original = structuredClone(bank);
  delete original.keyBalanceDb;
  beforeGuitarDynamics(original);
  const soft = [dynamics.modeled, ...dynamics.samples];
  const deliveries = [
    ...martin.files.map(row => ({ file: basename(row.deliveryPath), deliverySha256: row.deliverySha256 })),
    ...modeled.samples.filter(s => s.id === id),
    ...soft,
  ];
  const hashes = new Map(deliveries.map(s => [s.file, s.deliverySha256]));
  for (const { file } of bank.samples) {
    assert(file && hashes.has(file), 'Unverified guitar take ' + file);
    const digest = createHash('sha256').update(readFileSync(join(directory, file))).digest('hex');
    assert.equal(digest, hashes.get(file), 'Changed guitar take ' + file);
  }

  assert(bank.playableRange);
  const roots = original.samples.map(s => s.note);
  for (let midi = bank.playableRange.min; midi <= bank.playableRange.max; midi++) {
    const root = nearestSampleNote(roots, midi);
    const upper = original.samples.find(s => s.note === root)?.file;
    const lower = soft.find(s => s.note === root)?.file;
    assert(upper && lower);
    for (let velocity = 1; velocity <= 127; velocity++) {
      const groups = filterProbeLayers(bank, midi, velocity);
      const expected: string[] = velocity >= VELOCITY_FILTER_PROBE_VELOCITY ? [upper]
        : velocity <= 7 ? [lower] : [lower, upper];
      const label = 'Guitar MIDI ' + midi + ' at velocity ' + velocity;
      assert.deepEqual(groups.map(g => g.layers.map(s => s.file)), expected.map(file => [file]), label);
      assert(groups.every(g => g.weight > 0) && groups.reduce((sum, g) => sum + g.weight, 0) === 1, label);
    }
  }
}
