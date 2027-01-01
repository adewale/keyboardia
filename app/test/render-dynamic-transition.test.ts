import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { planDynamicTransitions, summarizeDynamicTransitions, VelocityArc, verifyOfflineChannel } from '../scripts/render-dynamic-transition';
import { measureDynamicTransitions } from '../scripts/sample-dynamic-transition';
import { beforeWindDynamics } from '../scripts/wind-dynamics';
import { checkVelocityBankReport } from '../scripts/velocity-bank';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

function bank(id: string): InstrumentManifest {
  return JSON.parse(readFileSync(join('public/instruments', id, 'manifest.json'), 'utf8'));
}

// Retain the mixed-coverage regression after filling the upper wind layers.
function mixedBank(id: string) {
  const current = bank(id);
  delete current.keyBalanceDb;
  delete current.velocityBalanceDb;
  beforeWindDynamics(current);
  return current;
}

it.each([
  ['flute', 60, 96, 76, 26],
  ['french-horn', 33, 79, 80, 20],
] as const)('sweeps every delivered %s key across both takes', (id, low, high, split, count) => {
  const sweeps = planDynamicTransitions(bank(id));
  expect(sweeps.map(s => s.midi)).toEqual(Array.from({ length: high - low + 1 }, (_, i) => low + i));
  for (const sweep of sweeps) {
    expect(sweep.split).toBe(split);
    expect(sweep.ids).toHaveLength(count);
    expect(sweep.neighborReference).toBeFalsy();
  }
});

it('keeps a single-layer bypass separate from the band around each velocity boundary', () => {
  const flute = planDynamicTransitions(mixedBank('flute'));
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

it.each([
  ['french-horn', 70, 80, 71, 20],
  ['flute', 94, 76, 64, 26],
] as const)('covers %s at the transition from layered to single-layer keys', (id, midi, split, first, count) => {
  const manifest = mixedBank(id);
  const sweeps = planDynamicTransitions(manifest);
  const extra = sweeps.filter(s => s.neighborReference);
  expect(extra).toHaveLength(1);
  expect(extra[0]).toMatchObject({ midi: midi + 1, split, first });
  expect(extra[0].ids).toHaveLength(count);
  const ids = sweeps.flatMap(s => s.ids);
  expect(new Set(ids).size).toBe(ids.length);
  expect(planDynamicTransitions(manifest, midi + 1)).toEqual(sweeps.filter(s => s.midi === midi + 1 && s.split === null));
});

it.each([
  ['french-horn', 70, 67, 74, 20, 7.6, -2.8],
  ['flute', 94, 93, 96, 26, 3.7, -0.65],
] as const)('measures the %s change of register at matched velocities, apart from the bypass', async (
  id, midi, fromRoot, toRoot, count, limit, trim,
) => {
  const manifest = mixedBank(id);
  manifest.playableRange = { min: midi, max: midi + 1 };
  manifest.samples = manifest.samples.filter(s => s.note === fromRoot || s.note === toRoot);
  const directory = mkdtempSync(join(tmpdir(), 'register-step-'));
  try {
    for (const sample of manifest.samples) {
      copyFileSync(join('public/instruments', id, sample.file!), join(directory, sample.file!));
    }
    const render = async (rate: number) => {
      writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
      return measureDynamicTransitions(id, rate, directory);
    };
    const high = manifest.samples.find(s => s.note === toRoot)!;
    const calibrated = high.gainDb!;
    for (const rate of [44100, 48000]) {
      high.gainDb = calibrated;
      const report = await render(rate);
      const { rows, summary, velocityBlend } = report;
      checkVelocityBankReport(report);
      expect(summary).toMatchObject({
        notes: 2, sweeps: 3, referenceSweeps: 1, bypassSweeps: 1, renders: count * 2 + 2,
        adjacentKeyPairs: 1, adjacentNoteComparisons: count,
        worstAdjacentNote: { fromMidi: midi, toMidi: midi + 1, fromRoot, toRoot },
      });
      expect(summary.maxAdjacentNoteStepDb).toBeLessThan(limit);
      expect(summary.maxAdjacentStereoStepDb).toBeLessThan(limit);
      expect(Object.keys(velocityBlend)).toEqual([String(fromRoot)]);
      const partial = rows.filter(row => !row.neighborReference);
      expect(() => checkVelocityBankReport({
        ...report, rows: partial, summary: summarizeDynamicTransitions(partial),
      })).toThrow(/Missing adjacent-key/);

      high.gainDb = calibrated - trim;
      const control = await render(rate);
      expect(control.summary.maxAdjacentNoteStepDb).toBeCloseTo(summary.maxAdjacentNoteStepDb! - trim, 3);
      expect(control.summary.maxAdjacentStereoStepDb).toBeCloseTo(summary.maxAdjacentStereoStepDb! - trim, 3);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
    expect(crossfade.summary.maxAngularExcessRadians).toBeLessThan(.05);
    const summary = { ...crossfade.summary, maxAngularExcessRadians: .05 };
    expect(() => checkVelocityBankReport({ ...crossfade, summary })).toThrow(/Excess velocity arc/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('distinguishes a linear fade from a single delayed source quantum', () => {
  const clean = new VelocityArc();
  const delayed = new VelocityArc();
  const loud = (i: number) => Math.sin(2 * Math.PI * i / 192);
  for (let step = 0; step <= 10; step++) {
    const fraction = step / 10;
    const mix = (gap: boolean) => Float32Array.from({ length: 4096 }, (_, i) => {
      // Only the loud take goes silent for one 128-frame block. Its playhead
      // then resumes from the frame it missed, as observed in WebKit.
      const upper = gap && i >= 640 ? (i < 768 ? 0 : loud(i - 128)) : loud(i);
      return (1 - fraction) * Math.sin(2 * Math.PI * i / 128) + fraction * upper;
    });
    clean.add(90 + step, mix(false));
    delayed.add(90 + step, mix(step === 4));
  }
  expect(clean.metrics().angularExcessRadians).toBeLessThan(1e-6);
  expect(delayed.metrics().correlation).toBe(clean.metrics().correlation);
  expect(delayed.metrics().minAdjacentCorrelation).toBeGreaterThan(0);
  expect(delayed.metrics().angularExcessRadians).toBeGreaterThan(.05);
});

it('rejects the first mismatched frame from the captured WebKit interruption', () => {
  const captured = readFileSync('../docs/webkit-offline/interrupted.f32');
  const samples = Float32Array.from({ length: 31_200 }, (_, i) => captured.readFloatLE(4 * i));
  const expected = Float32Array.from({ length: samples.length }, (_, i) => (i + 1) / 65_536);
  expect(samples[1664]).toBe(expected[1536]);
  expect(() => verifyOfflineChannel(samples, expected, 'marker', 1))
    .toThrow(/marker, channel 1, frame 1536/);
  expect(() => verifyOfflineChannel(expected, samples, 'marker', 0))
    .toThrow(/marker, channel 0, frame 1536/);
  expect(() => verifyOfflineChannel(samples.slice(1), samples, 'short', 0)).toThrow(/length/);
  expected.fill(0, 128, 256);
  expect(() => verifyOfflineChannel(expected, expected.slice(), 'legitimate rest', 1)).not.toThrow();
  expected[1024] = Infinity;
  expect(() => verifyOfflineChannel(expected, expected.slice(), 'overflow', 0)).toThrow(/frame 1024/);
});
