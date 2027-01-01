import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { SampleMapping } from '../src/audio/sampled-instrument';

const directory = 'public/instruments/acoustic-guitar';
type Take = SampleMapping & { file: string };

function audit(samples: Take[], ...args: string[]) {
  mkdirSync('test-results', { recursive: true });
  const root = mkdtempSync(resolve('test-results/velocity-layers-'));
  try {
    const bank = join(root, directory);
    mkdirSync(bank, { recursive: true });
    writeFileSync(join(bank, 'manifest.json'), JSON.stringify({
      id: 'acoustic-guitar', name: 'Guitar', gainDb: 2, samples,
    }));
    for (const { file } of samples) copyFileSync(join(directory, file), join(bank, file));
    const result = spawnSync(process.execPath, [
      '--import', 'tsx', resolve('scripts/validate-velocity-layers.ts'), ...args,
    ], { cwd: root, encoding: 'utf8' });
    expect(result.signal, result.stderr).toBeNull();
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('retains the raw guitar MIDI 37 inversion but passes the trimmed delivery', () => {
  const samples: Take[] = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')).samples;
  const result = audit(samples.filter(s => s.note === 37), '--strict');
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('Raw source inversions: 1');
  expect(result.stdout).toContain('note 37, default');
  expect(result.stdout).toContain('Delivered inversions: 0');
});

const soft = { note: 60, file: 'E2.wav', velocityMax: 63 };
const loud = { note: 60, file: 'E2.wav', velocityMin: 64 };

it('fails strict mode on an inversion caused by gain alone even if a second articulation would mask it', () => {
  const result = audit([
    soft, { ...loud, gainDb: -2 },
    { ...soft, articulation: 'mute', gainDb: -5 }, { ...loud, articulation: 'mute' },
  ], '--strict', '--fix');
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain('Raw source inversions: 0');
  expect(result.stdout).toContain('Delivered inversions: 1');
  expect(result.stdout).toContain('note 60, default');
  expect(result.stdout).toContain('Suggested order');
});

it('applies the 1 dB tolerance to the round-robin mean and keeps the non-strict diagnostic', () => {
  const result = audit([
    soft, { ...loud, roundRobinIndex: 1, gainDb: -3 }, { ...loud, roundRobinIndex: 2, gainDb: 1 },
    { ...soft, note: 61 }, { ...loud, note: 61, gainDb: -1.01 },
  ]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('Delivered inversions: 1');
  expect(result.stdout).toContain('note 61, default');
  expect(result.stdout).not.toContain('note 60, default');
});
