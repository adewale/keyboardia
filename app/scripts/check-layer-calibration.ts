/**
 * Compare two complete velocity audits across native audio, Chromium and WebKit.
 * Run from app/ with node --import tsx scripts/check-layer-calibration.ts BEFORE AFTER ID...
 * Each root directory contains native/, chromium/ and webkit/ audit outputs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { adjacentNoteSteps, planDynamicTransitions, summarizeDynamicTransitions } from './render-dynamic-transition';
import { checkVelocityBankReport, compareVelocityBankReports } from './velocity-bank';

type Report = Parameters<typeof compareVelocityBankReports>[0];
const windows = ['mono', 'stereo', 'attack', 'body'] as const;
const tolerance = .001; // dB, the existing velocity audit's floating-point allowance

type Manifest = Parameters<typeof planDynamicTransitions>[0];

/** A gain-only adjustment should shift a paired root's unity-level curve
 * by the line between the two endpoint shifts. Filters and resampling
 * can perturb this slightly. A wrong pair can follow a perfect PCM arc
 * while borrowing a different root's level compensation. */
function checkRootCurves(before: Report, after: Report, bank: Manifest) {
  if (bank.id !== after.instrumentId) throw Error('Unexpected bank ' + bank.id);
  const plan = planDynamicTransitions(bank);
  if (plan.length !== after.rows.length) throw Error('Incomplete bank coverage for ' + bank.id);
  const keys = ['root', 'midi', 'split', 'neighborReference', 'variant', 'lowerVariant', 'upperVariant'] as const;
  let maxRootDriftDb = 0;
  for (const [index, expected] of plan.entries()) {
    const row = after.rows[index];
    if (keys.some(key => row[key] !== expected[key])
      || row.points.length !== expected.ids.length
      || row.points.some((p, i) => p.velocity !== expected.first + i)) {
      throw Error('Unexpected sweep for ' + bank.id + ' at MIDI ' + expected.midi);
    }
    if (bank.velocityBlend !== 'paired' || !bank.velocityCrossfade || row.midi !== row.root ||
        row.split === null || row.neighborReference) continue;
    const deltas = row.points.map((p, i) => p.unityDb - before.rows[index].points[i].unityDb);
    const first = deltas[0], last = deltas.at(-1)!;
    for (const [i, { velocity }] of row.points.entries()) {
      const fraction = Math.max(0, Math.min(1, .5 + (velocity - row.split - .5) / bank.velocityCrossfade));
      const drift = Math.abs(deltas[i] - (first + (last - first) * fraction));
      if (!(drift <= .1)) {
        throw Error('Root calibration drift of ' + drift + ' dB for ' + bank.id + ' at MIDI ' + row.midi +
          ', split ' + row.split + ', velocity ' + velocity);
      }
      maxRootDriftDb = Math.max(maxRootDriftDb, drift);
    }
  }
  return maxRootDriftDb;
}

/** Never count a quieter full note as compensation for a new attack or tail jump. */
export function checkLayerCalibration(before: Report, after: Report, bank: Manifest) {
  const comparison = compareVelocityBankReports(before, after);
  const maxRootDriftDb = checkRootCurves(before, after, bank);
  const measure = (report: Report) => {
    const summary = summarizeDynamicTransitions(report.rows);
    checkVelocityBankReport({ ...report, summary });
    const steps = adjacentNoteSteps(report.rows);
    if (!steps.length) throw Error('Expected neighboring-key measurements');
    return steps;
  };
  const previous = measure(before);
  const current = measure(after);
  if (after.browser === 'webkit' &&
      after.summary.verifiedStereoPairs !== after.rows.reduce((n, row) => n + row.points.length, 0)) {
    throw Error('Missing WebKit stereo verification for ' + after.instrumentId);
  }
  const channels = windows.map(window => {
    const metric = comparison[window];
    const label = after.instrumentId + ' ' + after.sampleRate + ' Hz ' + window;
    if (metric.introduced.length) {
      const { fromMidi, toMidi, velocity } = metric.introduced[0];
      throw Error(label + ' crossed 3 dB between MIDI ' + fromMidi + ' and ' + toMidi + ' at velocity ' + velocity);
    }
    const mean = (steps: typeof previous) => metric.comparisons
      ? steps.reduce((sum, step) => sum + (step[`${window}Db`] ?? 0), 0) / metric.comparisons
      : null;
    const previousMeanDb = mean(previous);
    const currentMeanDb = mean(current);
    if ((metric.currentMaxDb ?? 0) > (metric.previousMaxDb ?? 0) + tolerance) {
      throw Error(label + ' worst step increased');
    }
    if ((currentMeanDb ?? 0) > (previousMeanDb ?? 0) + tolerance) {
      throw Error(label + ' mean step increased');
    }
    return { window, ...metric, previousMeanDb, currentMeanDb };
  });
  return {
    instrumentId: after.instrumentId, engine: after.browser ?? 'native', sampleRate: after.sampleRate,
    maxRootDriftDb, peakHeadroomChangeDb: comparison.peakHeadroomChangeDb,
    unityHeadroomChangeDb: comparison.unityHeadroomChangeDb, channels,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, after, ...ids] = process.argv.slice(2);
  if (!before || !after || !ids.length || new Set(ids).size !== ids.length || ids.some(id => !/^[a-z0-9-]+$/.test(id))) {
    throw Error('Expected BEFORE AFTER and one or more unique instrument IDs');
  }
  const reports = [];
  for (const id of ids) {
    const bank: Manifest = JSON.parse(readFileSync(join('public/instruments', id, 'manifest.json'), 'utf8'));
    for (const engine of ['native', 'chromium', 'webkit']) {
      for (const rate of [44100, 48000]) {
        const read = (root: string) => {
          const filename = join(root, engine, id + '-' + rate + '.json');
          const report: Report = JSON.parse(readFileSync(filename, 'utf8'));
          if (report.instrumentId !== id || report.sampleRate !== rate || (report.browser ?? 'native') !== engine) {
            throw Error('Wrong report in ' + filename);
          }
          return report;
        };
        reports.push(checkLayerCalibration(read(before), read(after), bank));
      }
    }
  }
  console.log(JSON.stringify(reports, null, 2));
}
