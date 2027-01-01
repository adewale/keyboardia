import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkKeyBalance, checkLayerCalibration, checkUpperWinds } from '../scripts/check-layer-calibration';
import { planDynamicTransitions, summarizeDynamicTransitions } from '../scripts/render-dynamic-transition';

type Report = Parameters<typeof checkLayerCalibration>[0];

const bank: Parameters<typeof checkLayerCalibration>[2] = {
  id: 'control', name: 'Control', type: 'sampled', releaseTime: .15,
  playableRange: { min: 60, max: 62 }, velocityBlend: 'paired', velocityCrossfade: 0,
  samples: [60, 61, 62].flatMap(note => [
    { note, file: note + '-soft.m4a', velocityMin: 0, velocityMax: 63 },
    { note, file: note + '-loud.m4a', velocityMin: 64, velocityMax: 127 },
  ]),
};

// Two velocities on three successive keys. Isolate one time window so a
// change cannot be rejected solely by the existing whole-note gate.
function fixture(field: 'attackDb' | 'bodyDb', levels: number[]): Report {
  const rows = levels.map((level, key) => ({
    midi: 60 + key, root: 60 + key, split: 63, variant: 0, lowerVariant: 0, upperVariant: 0,
    correlation: .2, minAdjacentCorrelation: .95, minAdjacentCorrelationVelocity: 64,
    angularExcessRadians: 0, levelRatio: 1,
    points: [63, 64].map(velocity => {
      const rmsDb = velocity - 88;
      return {
        velocity, rmsDb, stereoRmsDb: rmsDb, unityDb: rmsDb + 6, centroidHz: 300 + 10 * key,
        peakDbfs: -15, unityPeakDbfs: -9, attackDb: rmsDb, bodyDb: rmsDb, [field]: level + rmsDb,
      };
    }),
  }));
  return {
    instrumentId: 'control', sampleRate: 44_100, rows,
    summary: summarizeDynamicTransitions(rows), velocityBlend: {},
  };
}

it.each(['attackDb', 'bodyDb'] as const)('checks individual %s crossings, worst and mean levels', field => {
  const old = fixture(field, [4, 0, 1]);
  const improved = fixture(field, [2, 0, 1]);
  expect(checkLayerCalibration(old, improved, bank).channels).toContainEqual(expect.objectContaining({
    window: field.slice(0, -2), comparisons: 4, removedStepsAtLeast3Db: 2,
    previousMeanDb: 2.5, currentMeanDb: 1.5,
  }));
  // Fewer total flags, lower mean and lower maximum can still conceal a
  // regression at a specific velocity and key.
  const moved = fixture(field, [0, 0, 1]);
  moved.rows[2].points[0][field] += 2;
  expect(() => checkLayerCalibration(old, moved, bank)).toThrow(/crossed 3 dB between MIDI 61 and 62 at velocity 63/);
  expect(() => checkLayerCalibration(old, fixture(field, [4.1, 0, 0]), bank)).toThrow(/worst step increased/);
  expect(() => checkLayerCalibration(old, fixture(field, [3.9, 0, 2]), bank)).toThrow(/mean step increased/);
});

it('rechecks rendered levels instead of trusting the stored summary', () => {
  const before = fixture('attackDb', [1, 0, 1]);
  const after = structuredClone(before);
  for (const row of after.rows) row.points[1].rmsDb -= 2;
  expect(() => checkLayerCalibration(before, after, bank)).toThrow(/Velocity step or peak/);
});

it('rejects truncated banks and wrong compensation even when the PCM arc and neighboring keys agree', () => {
  const before = fixture('attackDb', [1, 0, 1]);
  for (const row of before.rows) {
    row.points = [62, 63, 64, 65].map((velocity, i) => ({
      ...row.points[0], velocity, rmsDb: -30 + i, stereoRmsDb: -30 + i, unityDb: -24 + i,
    }));
  }
  const paired = { ...bank, velocityCrossfade: 2 };
  const after = structuredClone(before);
  for (const row of after.rows) {
    for (const [i, delta] of [0, .1, .3, .4].entries()) row.points[i].unityDb += delta;
  }
  expect(checkLayerCalibration(before, after, paired).maxRootDriftDb).toBeCloseTo(0, 8);
  for (const row of after.rows) row.points[1].unityDb += .8;
  expect(() => checkLayerCalibration(before, after, paired)).toThrow(/Root calibration drift/);
  before.rows.pop();
  expect(() => checkLayerCalibration(before, before, paired)).toThrow(/Incomplete bank/);
});

it('requires a stereo witness for every WebKit strike even when comparing older baseline reports', () => {
  const before = { ...fixture('bodyDb', [1, 0, 1]), browser: 'webkit' };
  const after = structuredClone(before);
  after.summary.verifiedStereoPairs = 5;
  expect(() => checkLayerCalibration(before, after, bank)).toThrow(/Missing WebKit stereo verification/);
  after.summary.verifiedStereoPairs = 6;
  expect(checkLayerCalibration(before, after, bank).engine).toBe('webkit');
});

it('rejects stale flute measurements even when their full plan, curve and summaries agree', () => {
  const flute = JSON.parse(readFileSync('public/instruments/flute/manifest.json', 'utf8'));
  const rows = planDynamicTransitions(flute).map(({ first, ids, ...sweep }) => ({
    ...sweep, correlation: .2, minAdjacentCorrelation: .95, minAdjacentCorrelationVelocity: first + 1,
    angularExcessRadians: 0, levelRatio: 1,
    points: ids.map((_, index) => {
      const velocity = first + index;
      const rmsDb = velocity / 4 - 60;
      return {
        velocity, rmsDb, stereoRmsDb: rmsDb, unityDb: rmsDb + 6, centroidHz: 300 + sweep.midi,
        peakDbfs: rmsDb + 10, unityPeakDbfs: rmsDb + 16, attackDb: rmsDb, bodyDb: rmsDb,
      };
    }),
  }));
  const stale = {
    instrumentId: 'flute', sampleRate: 44_100, rows,
    summary: summarizeDynamicTransitions(rows), velocityBlend: {},
  };
  expect(() => checkLayerCalibration(stale, stale, flute)).toThrow(/Endpoint gain mismatch for flute/);
});

it('rejects an unchanged report even if no jump or peak got worse', () => {
  const source = fixture('bodyDb', [0, 0, 0]);
  const calibrated = { ...bank, keyBalanceDb: { 61: [-1, -1] as [number, number] } };
  for (const row of source.rows) {
    for (const point of row.points) point.moments = [.5, .5, .5, .5, 0, 0, 1, 1];
  }
  expect(() => checkKeyBalance(source, source, calibrated)).toThrow(/Key balance mismatch.*MIDI 61/);
  source.rows[0].points[0].moments = [.1, .9];
  expect(() => checkKeyBalance(source, source, calibrated)).toThrow(/Missing ramp measurements/);
});

it('predicts the ramp at both endpoints and rejects invalid energy moments', () => {
  const before = fixture('bodyDb', [0, 1, 0]);
  for (const row of before.rows) {
    for (const point of row.points) point.moments = [0, 0, 0, 0, 0, 0, 1, 1];
  }
  const after = structuredClone(before);
  for (const point of after.rows[1].points) point.bodyDb! -= 1;
  const calibrated = { ...bank, keyBalanceDb: { 61: [0, -1] as [number, number] } };
  expect(checkKeyBalance(before, after, calibrated).verified).toBe(6);
  before.rows[1].points[0].moments![7] = .5;
  expect(() => checkKeyBalance(before, after, calibrated)).toThrow(/Invalid ramp measurements/);
});

it('checks the root and key envelope together, including the total energy limit', () => {
  const before = fixture('bodyDb', [0, 1, 0]);
  for (const row of before.rows) {
    for (const p of row.points) p.moments = [0, 0, 0, 0, 0, 0, 1, 1];
  }
  const after = structuredClone(before);
  for (const p of after.rows[1].points) p.bodyDb! -= 1;
  const calibrated = {
    ...bank, keyBalanceDb: { 61: [0, -.25] as [number, number] },
    velocityBalanceDb: { splits: [], roots: { 61: [0, -.75] } },
  };
  expect(checkKeyBalance(before, after, calibrated).verified).toBe(6);
  calibrated.velocityBalanceDb.roots[61] = [-.5, 0];
  expect(() => checkKeyBalance(before, after, calibrated)).toThrow(/Key balance mismatch/);
  for (const rows of after.rows) for (const p of rows.points) {
    p.rmsDb -= 3;
    p.stereoRmsDb -= 3;
  }
  expect(() => checkKeyBalance(before, after, calibrated)).toThrow(/Excess whole-note correction/);
});

it('requires all 127 velocities on both sides of a new upper wind layer', () => {
  const flute = JSON.parse(readFileSync('public/instruments/flute/manifest.json', 'utf8'));
  const report = { ...fixture('bodyDb', [0, 0, 0]), instrumentId: 'flute' };
  expect(() => checkUpperWinds(report, report, flute)).toThrow(/complete upper wind/);

  // An old single take has no fade. A new take must cover the requested
  // fade as well as velocities 1 and 127, even if the old notes were clean.
  const dense = structuredClone(report);
  dense.summary = { ...dense.summary, fullVelocity: true };
  for (const [index, row] of dense.rows.entries()) {
    row.midi = index + 94;
    row.root = index === 0 ? 93 : 96;
    row.split = null;
    row.points = Array.from({ length: 127 }, (_, i) => ({ ...row.points[0], velocity: i + 1 }));
    if (index === 0) row.fade = { first: 64, last: 89, excessRadians: 0, minOutsideCorrelation: 1 };
  }
  expect(() => checkUpperWinds(dense, dense, flute)).toThrow(/Incorrect fade coverage.*95/);
  const partial = structuredClone(dense);
  partial.rows[2].points.shift();
  expect(() => checkUpperWinds(partial, dense, flute)).toThrow(/Unexpected sweep.*96/);
  partial.rows.pop();
  expect(() => checkUpperWinds(partial, dense, flute)).toThrow(/Incomplete bank coverage/);
});
