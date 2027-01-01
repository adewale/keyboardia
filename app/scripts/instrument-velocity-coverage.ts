import path from 'node:path';
import { sha256File } from './sample-quality-baseline-core';

export const VELOCITY_LAYER_TARGETS: Readonly<Record<string, number>> = Object.freeze({
  'acoustic-kick': 3,
  'acoustic-snare': 3,
  'acoustic-hihat-closed': 3,
  'acoustic-hihat-open': 3,
  'acoustic-ride': 3,
  'acoustic-crash': 3,
  'brushes-snare': 3,
  piano: 2,
  vibraphone: 2,
  marimba: 2,
  kalimba: 2,
  'steel-drums': 2,
  'acoustic-guitar': 2,
  'clean-guitar': 2,
  'finger-bass': 2,
  'slap-bass': 2,
  'alto-sax': 2,
  flute: 2,
  clarinet: 3,
  'french-horn': 2,
  'string-section': 2,
});

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

interface Mapping {
  note: number;
  file: string;
  velocityMin?: number;
  velocityMax?: number;
  articulation?: string;
  roundRobinGroup?: string;
}

/**
 * Count the default voice's distinct sets of recordings. A velocity band
 * can select several round robins, and adjacent bands can point to exactly
 * the same takes (even in a different order). Neither adds a new dynamic.
 * Byte identity catches aliases, not independent proof of performance.
 */
export function measureVelocityCoverage(
  manifest: { id: string; samples: readonly Mapping[] },
  root: string,
) {
  if (!manifest.samples.length || !/^[a-z0-9-]+$/.test(manifest.id)) {
    throw new Error('Invalid sampled instrument for velocity coverage');
  }
  const directory = path.resolve(root, manifest.id);
  const hashes = new Map<string, string>();
  const takes: number[] = [];
  let reusedVelocityBands = 0;
  // SampledInstrument first chooses the nearest root with the requested
  // articulation. Fall back to the first articulation at each root only
  // when the entire bank lacks a default articulation.
  const preferred = manifest.samples.filter(s => (s.articulation ?? 'default') === 'default');
  const available = preferred.length ? preferred : manifest.samples;
  const roots = [...new Set(available.map(sample => sample.note))].sort((a, b) => a - b);
  const layers = roots.map(note => {
    const mappings = available.filter(sample => sample.note === note);
    const articulation = mappings[0].articulation ?? 'default';
    const bands = new Map<number, { max: number; group?: string; files: Set<string> }>();
    for (const row of mappings) {
      if ((row.articulation ?? 'default') !== articulation) continue;
      const min = row.velocityMin ?? 0;
      const max = row.velocityMax ?? 127;
      const band = bands.get(min) ?? { max, group: row.roundRobinGroup, files: new Set<string>() };
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < Math.max(min, 1)
          || max > 127 || band.max !== max || row.roundRobinGroup !== band.group) {
        throw new Error(`Invalid velocity band for ${manifest.id} MIDI ${note}`);
      }
      if (!hashes.has(row.file)) {
        const filename = path.resolve(directory, row.file);
        if (!filename.startsWith(directory + path.sep)) throw new Error('Invalid sample path ' + row.file);
        hashes.set(row.file, sha256File(filename));
      }
      band.files.add(hashes.get(row.file)!);
      bands.set(min, band);
    }
    const unique = new Set<string>();
    let next = 1;
    for (const [min, band] of [...bands.entries()].sort(([a], [b]) => a - b)) {
      if (Math.max(min, 1) !== next) throw new Error(`Gap or overlap for ${manifest.id} MIDI ${note}`);
      next = band.max + 1;
      const identity = [...band.files].sort().join(',');
      if (!unique.has(identity)) takes.push(band.files.size);
      unique.add(identity);
    }
    if (next !== 128) throw new Error(`Incomplete velocity map for ${manifest.id} MIDI ${note}`);
    reusedVelocityBands += bands.size - unique.size;
    return unique.size;
  });
  const target = VELOCITY_LAYER_TARGETS[manifest.id] ?? 0;
  return {
    target,
    roots,
    rootCount: roots.length,
    minLayers: Math.min(...layers),
    maxLayers: Math.max(...layers),
    medianVelocityLayers: median(layers),
    medianRoundRobins: median(takes),
    underTargetRoots: roots.filter((_, index) => layers[index] < target),
    reusedVelocityBands,
  };
}
