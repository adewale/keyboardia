import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkWindSustain, measureWindSustain, windRoots } from '../scripts/check-wind-sustain';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

for (const root of windRoots) {
  it.each([44_100, 48_000])('sustains ' + root.instrument + ' ' + root.note + ' at %i Hz', async rate => {
    const row = await measureWindSustain(root, rate);
    expect(() => checkWindSustain(row)).not.toThrow();
  });
}

it('rejects a loud take that passes the early window but ends after two seconds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wind-hold-'));
  try {
    cpSync('public/instruments/flute', join(dir, 'flute'), { recursive: true });
    const path = join(dir, 'flute/manifest.json');
    const manifest: InstrumentManifest = JSON.parse(readFileSync(path, 'utf8'));
    const take = manifest.samples.find(s => s.note === 96)!;
    take.velocityMax = 76;
    manifest.samples.push({ ...take, velocityMin: 77, velocityMax: 127, startOffset: 0, endOffset: 2 });
    writeFileSync(path, JSON.stringify(manifest));
    const row = await measureWindSustain({ instrument: 'flute', note: 96 }, 44_100, dir);
    expect(row.earlyDbfs).toBeGreaterThan(-70);
    expect(row.lateDbfs).toEqual(Array(8).fill(null));
    expect(() => checkWindSustain(row)).toThrow(/dropped out/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
