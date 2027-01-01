import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { planDynamicTransitions, summarizeDynamicTransitions } from '../scripts/render-dynamic-transition';
import { measureDynamicTransitions } from '../scripts/sample-dynamic-transition';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

function bank(id: string): InstrumentManifest {
  return JSON.parse(readFileSync(join('public/instruments', id, 'manifest.json'), 'utf8'));
}

it('keeps a single-layer bypass separate from the band around each velocity boundary', () => {
  const flute = planDynamicTransitions(bank('flute'));
  expect(flute.some(s => s.split === null)).toBe(true);
  expect(flute.some(s => s.split === 76)).toBe(true);
  for (const s of flute) {
    if (s.split === null) expect([s.first, s.ids.length]).toEqual([89, 2]);
  }
  const clarinet = planDynamicTransitions(bank('clarinet'));
  const note = clarinet.filter(s => s.midi === 60);
  expect(note.map(s => s.split)).toEqual([55, 94]);
  expect(new Set(note.flatMap(s => s.ids)).size).toBe(note.flatMap(s => s.ids).length);
  const kick = planDynamicTransitions(bank('acoustic-kick')).filter(s => s.midi === 36 && s.split === 31);
  // The low two bits of the selection hash permit just four of 16 possible combinations.
  expect(kick).toHaveLength(4);
  expect(new Set(kick.map(s => s.upperVariant))).toEqual(new Set([0, 1, 2, 3]));
  expect(new Set(kick.map(s => s.lowerVariant))).toEqual(new Set([0, 1, 2, 3]));
});

it('rejects a velocity gap or overlapping blends instead of comparing contaminated endpoints', () => {
  const manifest = bank('clarinet');
  const middle = manifest.samples.find(s => s.velocityMin === 56)!;
  middle.velocityMin = 58;
  expect(() => planDynamicTransitions(manifest)).toThrow(/isolated/);
  middle.velocityMin = 56;
  middle.velocityMax = 57;
  const last = manifest.samples.find(s => s.note === middle.note && s.velocityMin === 95)!;
  last.velocityMin = 58;
  expect(() => planDynamicTransitions(manifest)).toThrow(/isolated/);
});

it('renders all reachable three-take pairs with fixed takes, stereo and no inter-strike choking', async () => {
  const manifest = bank('acoustic-hihat-open');
  manifest.playableRange = { min: 46, max: 46 };
  // A hard boundary exercises just the two unblended endpoints. An explicit
  // crossfade must reach those same files at each side of the new sweep.
  const directory = mkdtempSync(join(tmpdir(), 'hat-velocity-'));
  try {
    for (const sample of manifest.samples) {
      copyFileSync(join('public/instruments', manifest.id, sample.file!), join(directory, sample.file!));
    }
    const render = async (width: number) => {
      writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ ...manifest, velocityCrossfade: width }));
      return measureDynamicTransitions(manifest.id, 44100, directory);
    };
    const hard = await render(0);
    const crossfade = await render(4);
    expect(hard.summary).toMatchObject({ notes: 1, sweeps: 27, renders: 54 });
    expect(crossfade.summary).toMatchObject({ notes: 1, sweeps: 27, renders: 162 });
    for (const split of [31, 63, 95]) {
      const rows = hard.rows.filter(r => r.split === split);
      expect(rows.map(r => [r.lowerVariant, r.upperVariant])).toEqual([
        [0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [2, 0], [2, 1], [2, 2],
      ]);
      // The same lower recording must render identically regardless of the
      // upper selection, and vice versa. Rotating takes per strike fails here.
      for (const row of rows) {
        const { lowerVariant, upperVariant, points } = row;
        expect(points[0]).toEqual(rows[lowerVariant * 3].points[0]);
        expect(points[1]).toEqual(rows[upperVariant].points[1]);
        const sweep = crossfade.rows.find(r => r.split === split && r.variant === row.variant)!;
        expect(sweep.points[0].unityDb).toBeCloseTo(points[0].unityDb, 4);
        expect(sweep.points.at(-1)!.unityDb).toBeCloseTo(points[1].unityDb, 4);
      }
    }
    const repeated = { ...hard.rows[1], midi: 47, variant: 0 };
    expect(() => summarizeDynamicTransitions([hard.rows[1], repeated])).toThrow(/Repeated PCM across MIDI/);
    const sameOrdinal = { ...repeated, points: repeated.points.map(p => ({ ...p, rmsDb: p.rmsDb + 1 })) };
    expect(summarizeDynamicTransitions([hard.rows[0], sameOrdinal]).maxAdjacentNoteStepDb).toBeNull();
    expect(summarizeDynamicTransitions([hard.rows[1], sameOrdinal]).maxAdjacentNoteStepDb).toBeCloseTo(1);
    expect(crossfade.rows.some(r => r.points.some(p => p.stereoRmsDb > p.rmsDb + .01))).toBe(true);
    expect(crossfade.summary.maxPeakDbfs).toBeLessThan(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
