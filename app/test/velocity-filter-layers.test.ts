import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';
import { playbackProbes } from '../scripts/simulate-velocity-filter';
import { verifyFilterLayers } from '../scripts/velocity-filter-layers';

const id = 'acoustic-guitar';
const directory = join('public/instruments', id);
function guitar(): InstrumentManifest {
  return JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
}

it('checks both source sets and every playable note at all 127 velocities', () => {
  const bank = guitar();
  const delivered = structuredClone(bank);
  verifyFilterLayers(id, bank, directory);
  expect(bank).toEqual(delivered);
});

it('refuses a different layered bank even when its velocity bands match the guitar', () => {
  const bank = { ...guitar(), id: 'kalimba' };
  expect(() => verifyFilterLayers(bank.id, bank, directory)).toThrow(/2 recorded velocity zones/);
});

it('rejects a mislabeled source or a changed blend even at an unprobed root', () => {
  const swapped = guitar();
  const pair = swapped.samples.filter(s => s.note === 43);
  [pair[0].file, pair[1].file] = [pair[1].file, pair[0].file];
  expect(() => verifyFilterLayers(id, swapped, directory)).toThrow(/guitar dynamics manifest/);
  const widened = { ...guitar(), velocityCrossfade: 34 };
  expect(() => verifyFilterLayers(id, widened, directory)).toThrow(/guitar dynamics manifest/);
});

it.each(['E2.wav', 'modeled-37-E2.mp3', 'soft-40.mp3'])('rejects a changed recording under the same filename %s', file => {
  const dir = mkdtempSync(join(tmpdir(), 'calibration-'));
  try {
    cpSync(directory, dir, { recursive: true });
    writeFileSync(join(dir, file), 'wrong recording');
    expect(() => verifyFilterLayers(id, guitar(), dir)).toThrow('Changed guitar take ' + file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('probes the unblended Martin at v40 independent of manifest ordering and fails closed on a blend', () => {
  const bank = guitar();
  bank.samples.reverse();
  const probes = playbackProbes(bank);
  expect(probes[0].file).toBe('modeled-37-E2.mp3');
  expect(probes.every(p => p.mapping.velocityMin === 24 && !p.file.startsWith('soft-'))).toBe(true);
  bank.velocityCrossfade = 34;
  expect(() => playbackProbes(bank)).toThrow(/one unblended take/);
});
