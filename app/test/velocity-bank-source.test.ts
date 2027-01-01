import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { deliveredVelocitySource, verifyRenderedSource } from '../scripts/check-layer-calibration';
import { measureDynamicTransitions } from '../scripts/sample-dynamic-transition';
import { snapshotVelocityBank } from '../scripts/velocity-bank-source';

it('hashes the actual served bytes and rejects a replaced take even when the manifest is unchanged', async () => {
  const id = '808-hihat-closed';
  const directory = mkdtempSync(join(tmpdir(), 'velocity-evidence-'));
  try {
    cpSync(join('public/instruments', id), directory, { recursive: true });
    const path = join(directory, 'hihat.mp3');
    const bytes = readFileSync(path);
    const { manifest, assets } = snapshotVelocityBank(id, directory);
    const report = await measureDynamicTransitions(id, 44_100, directory, 73);
    expect(report.source.assetsSha256).toEqual({ 'hihat.mp3': createHash('sha256').update(bytes).digest('hex') });
    const expected = deliveredVelocitySource(manifest, false, directory);
    verifyRenderedSource(JSON.parse(JSON.stringify(report)), expected);
    expect(() => verifyRenderedSource({ instrumentId: id }, expected)).toThrow(/Missing or stale rendered manifest/);
    writeFileSync(path, 'replaced');
    expect(assets.get('/instruments/' + id + '/hihat.mp3')).toEqual(bytes);
    const replaced = deliveredVelocitySource(manifest, false, directory);
    expect(() => verifyRenderedSource(report, replaced)).toThrow(/stale rendered assets/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([['flute', 94], ['french-horn', 70]] as const)(
  'accepts only the scoped %s manifest with the current calibration and all recordings', (id, min) => {
    const folder = join('public/instruments', id);
    const { manifest, source } = snapshotVelocityBank(id, folder);
    const expected = deliveredVelocitySource(manifest, true);
    expect(() => verifyRenderedSource({ instrumentId: id, source }, expected)).toThrow(/stale rendered manifest/);
    const directory = mkdtempSync(join(tmpdir(), 'upper-wind-evidence-'));
    try {
      cpSync(folder, directory, { recursive: true });
      const candidate = structuredClone(manifest);
      candidate.playableRange!.min = min;
      const check = () => {
        writeFileSync(join(directory, 'manifest.json'), JSON.stringify(candidate));
        const { source } = snapshotVelocityBank(id, directory);
        verifyRenderedSource({ instrumentId: id, source }, expected);
      };
      check();
      candidate.keyBalanceDb![min] = [-.32, -.1, -.1465];
      expect(check).toThrow(/stale rendered manifest/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
