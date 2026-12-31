import { coverageAdditions } from './sample-modeled-roots';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import recordedExchanges from '../sample-pipeline/remediation-receipts/take-exchanges.json';
import type { ManifestSamplePlan, SampleRecipe } from './sample-pipeline-core';

interface Recording { file: string; sha256: string }
export interface CuratedInstrument {
  manifestSha256: string;
  id: string;
  after: { files: number; mappings: number };
  shipped: Recording[];
  unshipped: Recording[];
}

const tonalLibraries = new Set(['steel-drums', 'finger-bass']);

function verifyTonalGroups(
  id: string, samples: ManifestSamplePlan[], recipe: SampleRecipe, previousByReplacement: Map<string, string>,
): void {
  // Curation retains up to two takes per layer and renumbers their indices.
  // One file can legitimately participate in more than one velocity layer.
  const groups = new Map<string, Set<string>>();
  for (const { rootMidi, velocity, articulation, roundRobin, output } of recipe.mapping.samples) {
    const group = roundRobin?.group ?? `${id}-${rootMidi}:${velocity.min}-${velocity.max}:${articulation}`;
    const key = JSON.stringify([rootMidi, velocity.min, velocity.max, articulation, group]);
    const files = groups.get(key) ?? new Set<string>();
    files.add(output);
    groups.set(key, files);
  }
  const selected = new Map<string, Set<string>>();
  const slots = new Set<string>();
  for (const { note, velocityMin, velocityMax, articulation, roundRobinGroup, roundRobinIndex, file } of samples) {
    const key = JSON.stringify([note, velocityMin, velocityMax, articulation, roundRobinGroup]);
    const candidates = groups.get(key);
    assert(candidates && candidates.has(file), `${id}/${file}: mapping outside recipe group ${key}`);
    const previous = previousByReplacement.get(file);
    assert(!previous || candidates.has(previous), `${id}/${file}: take exchange crosses recipe groups`);
    const files = selected.get(key) ?? new Set<string>();
    assert(!files.has(file), `${id}/${file}: duplicate take in ${key}`);
    files.add(file);
    selected.set(key, files);
    const slot = `${key}:${roundRobinIndex}`;
    assert((roundRobinIndex === 0 || roundRobinIndex === 1) && !slots.has(slot), `${id}: invalid round-robin slot ${slot}`);
    slots.add(slot);
  }
  for (const [key, files] of groups) {
    assert(selected.get(key)?.size === Math.min(files.size, 2) && slots.has(`${key}:0`), `${id}: incomplete curated group ${key}`);
  }
}

function verifyDirectory(directory: string, expected: Map<string, string>, production: boolean): void {
  const entries = fs.existsSync(directory) ? fs.readdirSync(directory, { withFileTypes: true }) : [];
  const recordings = entries.filter(entry => !production || entry.name !== 'manifest.json');
  assert(recordings.length === expected.size, `${directory}: delivery count mismatch`);
  for (const entry of recordings) {
    const filename = path.join(directory, entry.name);
    assert(entry.isFile() && expected.has(entry.name), `${filename}: unaccounted delivery`);
    const actual = createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
    assert(actual === expected.get(entry.name), `${filename}: delivery hash mismatch`);
  }
}

// A rebuild retains the original mapping and recording. Only its encoded
// delivery changes. The old AAC must still match promotion and curation.
function verifyPanRebuilds(
  root: string, recipe: SampleRecipe, delivery: Map<string, string>,
  exchanged: Set<string>, outputs: Recording[],
): void {
  const receipts = path.join(root, 'sample-pipeline/remediation-receipts');
  const rebuilds = JSON.parse(fs.readFileSync(path.join(receipts, 'steel-pan-rebuilds.json'), 'utf8')) as {
    version: number;
    sourceCommit: string;
    sourceRevision: string;
    samples: {
      file: string; source: string; sourceSha256: string; controlSha256: string; deliverySha256: string;
    }[];
  };
  assert(rebuilds.version === 1 && rebuilds.sourceCommit === 'dfe42eb38b58e897be3f842280bcca6b0a03f29f'
    && rebuilds.sourceRevision === recipe.sourceRevision && rebuilds.samples.length > 0,
  'Invalid steel pan rebuild receipt');
  const controls = new Map<string, string>();
  const knownHashes = new Set(outputs.map(output => output.sha256));
  for (const { file, source, sourceSha256, controlSha256, deliverySha256 } of rebuilds.samples) {
    assert(delivery.has(file) && !exchanged.has(file) && !controls.has(file) && delivery.get(file) === controlSha256,
      `${file}: invalid or repeated rebuild control`);
    const master = recipe.sources.find(entry => entry.path === source);
    const mappings = recipe.mapping.samples.filter(entry => entry.output === file);
    assert(master && master.sha256 === sourceSha256 && mappings.length > 0 &&
      mappings.every(row => row.sourceId === master.id), `${file}: rebuild does not match the recipe source`);
    assert(/^[a-f0-9]{64}$/.test(deliverySha256) && !knownHashes.has(deliverySha256),
      `${file}: invalid or reused rebuilt delivery`);
    controls.set(file, controlSha256);
    knownHashes.add(deliverySha256);
    delivery.set(file, deliverySha256);
  }
  verifyDirectory(path.join(receipts, 'controls/steel-drums'), controls, false);
}

/** Validate every relocation and rebuild without rewriting either historical receipt. */
export function verifyCuratedDelivery(
  curation: CuratedInstrument, samples: ManifestSamplePlan[], outputs: Recording[],
  root = process.cwd(), receipt = recordedExchanges,
): void {
  const { id, shipped, unshipped, after } = curation;
  // Only the parent recordings participated in the historic SFZ curation.
  // New roots have their own hash-bound receipt and must also exist on disk.
  const extensions = coverageAdditions(id).filter(row => samples.some(s => s.file === row.file));
  samples = samples.filter(s => !extensions.some(row => row.file === s.file));
  const enrichment = path.join(root, 'sample-pipeline/enrichment');
  const hashes = new Map(outputs.map(({ file, sha256 }) => [file, sha256]));
  assert(hashes.size === outputs.length, `${id}: duplicate promotion output`);
  const curated = new Set<string>();
  for (const { file, sha256 } of [...shipped, ...unshipped]) {
    assert(!curated.has(file) && hashes.get(file) === sha256, `${id}/${file}: curation differs from promotion`);
    curated.add(file);
  }
  assert(curated.size === hashes.size, `${id}: unaccounted promotion output`);
  assert(shipped.length === after.files && samples.length === after.mappings, `${id}: curated coverage mismatch`);

  const delivery = new Map(shipped.map(({ file, sha256 }) => [file, sha256]));
  const archive = new Map(unshipped.map(({ file, sha256 }) => [file, sha256]));
  const previousByReplacement = new Map<string, string>();
  const exchanged = new Set<string>();
  assert(receipt.version === 1 && receipt.sourceCommit === 'ed91af6d13a961605b733d9069e0e4ae3335425c',
    'Invalid take exchange receipt');
  for (const exchange of receipt.exchanges) {
    assert(tonalLibraries.has(exchange.id), `${exchange.id}: unsupported take exchange`);
    if (exchange.id !== id) continue;
    const { previous, replacement } = exchange;
    const oldHash = delivery.get(previous);
    const newHash = archive.get(replacement);
    assert(oldHash && newHash && !exchanged.has(previous) && !exchanged.has(replacement) && Number.isFinite(exchange.previousGainDb),
      `${id}: invalid or repeated exchange ${previous} -> ${replacement}`);
    exchanged.add(previous);
    exchanged.add(replacement);
    delivery.delete(previous);
    archive.delete(replacement);
    archive.set(previous, oldHash);
    delivery.set(replacement, newHash);
    previousByReplacement.set(replacement, previous);
  }
  const mapped = new Set(samples.map(sample => sample.file));
  assert(mapped.size === delivery.size && [...mapped].every(file => delivery.has(file)), `${id}: manifest does not match approved takes`);
  if (tonalLibraries.has(id)) {
    const recipe = JSON.parse(fs.readFileSync(path.join(enrichment, 'recipes', `${id}.json`), 'utf8')) as SampleRecipe;
    verifyTonalGroups(id, samples, recipe, previousByReplacement);
    if (id === 'steel-drums') verifyPanRebuilds(root, recipe, delivery, exchanged, outputs);
  }
  for (const {file, deliverySha256} of extensions) {
    assert(!delivery.has(file), id + ': modeled file replaces a curated delivery');
    delivery.set(file, deliverySha256);
  }
  verifyDirectory(path.join(root, 'public/instruments', id), delivery, true);
  verifyDirectory(path.join(enrichment, 'unshipped-delivery', id), archive, false);
}
