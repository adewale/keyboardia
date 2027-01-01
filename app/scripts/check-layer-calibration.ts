/**
 * Compare two complete velocity audits across native audio, Chromium and WebKit.
 * Run from app/ with node --import tsx scripts/check-layer-calibration.ts BEFORE AFTER ID...
 * Add --keys before BEFORE to verify the subsequent key-balance pass.
 * Use --compare to guard all four windows against the immediately preceding
 * calibrated release as well. Only --keys takes an unbalanced reference.
 * Use --upper-winds on the 127-velocity controls for the new sustained layers.
 * --compare and --upper-winds require fresh current reports carrying the
 * rendered manifest and asset digests. Older baselines remain usable.
 * Each root directory contains native/, chromium/ and webkit/ audit outputs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import receipt from '../sample-pipeline/remediation-receipts/expression.json';
import { manifestDigest, snapshotVelocityBank, type VelocityBankSource } from './velocity-bank-source';
import { beforeWindDynamics } from './wind-dynamics';
import { beforeRootTrims } from './expression-calibration';
import { adjacentNoteSteps, planDynamicTransitions, summarizeDynamicTransitions } from './render-dynamic-transition';
import { checkPlayback, compareVelocityBankReports } from './velocity-bank';

type Report = Parameters<typeof compareVelocityBankReports>[0];
const windows = ['mono', 'stereo', 'attack', 'body'] as const;
const tolerance = .001; // dB, the existing velocity audit's floating-point allowance

type Manifest = Parameters<typeof planDynamicTransitions>[0];
type Trims = Readonly<Partial<Record<string, number>>>;

function layerTrims(id: string): Trims | undefined {
  return receipt.instruments.find(entry => entry.id === id)?.layerTrims?.byNoteAndVelocityDb;
}

/** At either unblended endpoint only one recording plays. Every measured
 * level must move by its declared trim, including zero on untouched layers.
 * This also tests repitched keys, reference sweeps and alternate takes. */
function checkEndpoints(before: Report, after: Report, bank: Manifest, trims: Trims) {
  const fields = ['rmsDb', 'stereoRmsDb', 'attackDb', 'bodyDb', 'peakDbfs', 'unityDb', 'unityPeakDbfs'] as const;
  const measured = new Set<string>();
  for (const [index, row] of after.rows.entries()) {
    for (const i of [0, row.points.length - 1]) {
      const current = row.points[i], previous = before.rows[index].points[i];
      const layer = bank.samples.find(s => s.note === row.root && (s.velocityMin ?? 0) <= current.velocity &&
        current.velocity <= (s.velocityMax ?? 127));
      if (!layer) throw Error('Missing endpoint layer for ' + bank.id + ' at MIDI ' + row.midi);
      const key = row.root + ':' + (layer.velocityMin ?? 0);
      const expected = trims[key] ?? 0;
      measured.add(key);
      for (const field of fields) {
        const a = previous[field], b = current[field];
        if (field === 'bodyDb' && a === null && b === null) continue;
        if (a === null || b === null || !(Math.abs(b - a - expected) <= tolerance)) {
          throw Error('Endpoint gain mismatch for ' + bank.id + ' at MIDI ' + row.midi + ', velocity ' +
            current.velocity + ', layer ' + key + ', ' + field + ', expected change ' + expected + ' dB');
        }
      }
    }
  }
  for (const key of Object.keys(trims)) {
    if (!measured.has(key)) throw Error('Unmeasured layer trim for ' + bank.id + ' at ' + key);
  }
}

export function checkPlan(after: Report, bank: Manifest) {
  if (bank.id !== after.instrumentId) throw Error('Unexpected bank ' + bank.id);
  const plan = planDynamicTransitions(bank, undefined, !!after.summary.fullVelocity);
  if (plan.length !== after.rows.length) throw Error('Incomplete bank coverage for ' + bank.id);
  const keys = ['root', 'midi', 'split', 'neighborReference', 'variant', 'lowerVariant', 'upperVariant'] as const;
  for (const [index, expected] of plan.entries()) {
    const row = after.rows[index];
    if (keys.some(key => row[key] !== expected[key])
      || row.points.length !== expected.ids.length
      || row.points.some((p, i) => p.velocity !== expected.first + i)) {
      throw Error('Unexpected sweep for ' + bank.id + ' at MIDI ' + expected.midi);
    }
    if (after.summary.fullVelocity) {
      const lower = bank.samples.find(s => s.note === row.root && (s.velocityMin ?? 0) <= 1)?.velocityMax ?? 127;
      const width = bank.velocityCrossfade ?? 0;
      if (lower === 127 ? row.fade !== undefined
        : row.fade?.first !== Math.floor(lower + .5 - width / 2) || row.fade.last !== Math.ceil(lower + .5 + width / 2)) {
        throw Error('Incorrect fade coverage for ' + bank.id + ' at MIDI ' + row.midi);
      }
    }
  }
}

/** A gain-only adjustment should shift a paired root's unity-level curve
 * by the line between the two endpoint shifts. Filters and resampling
 * can perturb this slightly. A wrong pair can follow a perfect PCM arc
 * while borrowing a different root's level compensation. */
function checkRootCurves(before: Report, after: Report, bank: Manifest) {
  checkPlan(after, bank);
  let maxRootDriftDb = 0;
  for (const [index, row] of after.rows.entries()) {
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
  const trims = layerTrims(bank.id);
  if (trims) checkEndpoints(before, after, bank, trims);
  return maxRootDriftDb;
}

/** Never count a quieter full note as compensation for a new attack or tail jump. */
export function checkLayerCalibration(before: Report, after: Report, bank: Manifest) {
  const maxRootDriftDb = checkRootCurves(before, after, bank);
  return { ...checkWindows(before, after), maxRootDriftDb };
}

export function checkWindows(before: Report, after: Report, control?: 'upper horn') {
  const comparison = compareVelocityBankReports(before, after);
  const measure = (report: Report, historical = false) => {
    const steps = adjacentNoteSteps(report.rows);
    if (!steps.length) throw Error('Expected neighboring-key measurements');
    const validate = (rows: Report['rows']) => {
      const summary = { ...summarizeDynamicTransitions(rows), fullVelocity: report.summary.fullVelocity };
      checkPlayback({ ...report, rows, summary }, !!report.summary.fullVelocity);
    };
    if (control && historical) {
      // The original 70→71 horn jump fails the absolute adjacent-note gate.
      // Require it as a negative control. Check every old velocity sweep on
      // its own and all neighboring keys on the complete delivered bank.
      if (!steps.some(s => s.fromMidi === 70 && s.toMidi === 71 && s.monoDb >= 3)) {
        throw Error('Expected the historical horn discontinuity at MIDI 70–71');
      }
      for (const row of report.rows) validate([row]);
    } else {
      validate(report.rows);
    }
    return steps;
  };
  const previous = measure(before, true);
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
    peakHeadroomChangeDb: comparison.peakHeadroomChangeDb,
    unityHeadroomChangeDb: comparison.unityHeadroomChangeDb, channels,
  };
}

/** A ramp from u to u + w multiplies sample i by u + w t(i).
 * Integrating its square gives an independent prediction for each window.
 * A stale bank or a different take can otherwise pass every aggregate. */
export function checkKeyBalance(before: Report, after: Report, bank: Manifest) {
  if (!bank.keyBalanceDb) throw Error('No key calibration for ' + bank.id);
  checkPlan(after, bank);
  const result = checkWindows(before, after);
  let verified = 0, differentTakes = 0, maxErrorDb = 0, maxStrikeCutDb = 0;
  const fields = ['rmsDb', 'stereoRmsDb', 'attackDb', 'bodyDb'] as const;
  for (const [index, row] of after.rows.entries()) {
    const [attack, body, hard = 0] = bank.keyBalanceDb[row.midi] ?? [0, 0];
    for (const [i, point] of row.points.entries()) {
      // The prior guitar used only the Martin take. Its new quiet layer
      // changes the signal below 40. All four step gates still cover it.
      if (bank.id === 'acoustic-guitar' && point.velocity < 40) {
        differentTakes++;
        continue;
      }
      const source = before.rows[index].points[i];
      const moments = source.moments;
      if (moments?.length !== 8) throw Error('Missing ramp measurements for ' + bank.id);
      const delta = hard * Math.max(0, Math.min(1, (point.velocity - 32) / 80));
      // Independently integrate the changes across all velocity bands.
      // The runtime instead selects only the active band and its neighbor.
      const profile = bank.velocityBalanceDb;
      const cuts = profile?.roots[row.root];
      const change = (side: number) => {
        if (!profile || !cuts) return 0;
        let db = cuts[side];
        for (const [index, split] of profile.splits.entries()) {
          const width = bank.velocityCrossfade!;
          const mix = Math.min(1, Math.max(0, (point.velocity - (split + .5 - width / 2)) / width));
          const i = 2 * index + side;
          db += mix * (cuts[i + 2] - cuts[i]);
        }
        return db;
      };
      const u = 10 ** ((Math.min(0, attack + delta) + change(0)) / 20);
      const w = 10 ** ((Math.min(0, body + delta) + change(1)) / 20) - u;
      for (const [j, field] of fields.entries()) {
        const t = moments[j * 2], square = moments[j * 2 + 1];
        const a = source[field], b = point[field];
        if (field === 'bodyDb' && a === null && b === null && t === null && square === null) continue;
        if (a === null || b === null || t === null || square === null ||
            !(t >= 0 && t <= 1 && t * t <= square + 1e-10 && square <= t + 1e-10)) {
          throw Error('Invalid ramp measurements for ' + bank.id);
        }
        if (field === 'rmsDb' || field === 'stereoRmsDb') {
          maxStrikeCutDb = Math.max(maxStrikeCutDb, a - b);
          if (a - b >= 3 || b - a > tolerance) {
            throw Error('Excess whole-note correction for ' + bank.id + ' at MIDI ' + row.midi +
              ', velocity ' + point.velocity + ', ' + field);
          }
        }
        const expected = 10 * Math.log10(u * u + 2 * u * w * t + w * w * square);
        const error = Math.abs(b - a - expected);
        if (!(error <= tolerance)) throw Error('Key balance mismatch for ' + bank.id +
          ' at MIDI ' + row.midi + ', velocity ' + point.velocity + ', ' + field + ', error ' + error + ' dB');
        maxErrorDb = Math.max(maxErrorDb, error);
      }
      verified++;
    }
  }
  if (!verified) throw Error('No comparable strikes for ' + bank.id);
  return { ...result, verified, differentTakes, maxErrorDb, maxStrikeCutDb };
}

function upperWindMin(id: string) {
  if (id === 'flute') return 94;
  if (id === 'french-horn') return 70;
  throw Error('Expected complete upper wind sweeps');
}

/** Only the lower limit of an upper wind sweep differs from delivery.
 * All layers, audio files and the full calibration must remain intact. */
export function deliveredVelocitySource(bank: Manifest, winds: boolean, directory = join('public/instruments', bank.id)) {
  const { manifest, source } = snapshotVelocityBank(bank.id, directory);
  if (source.manifestSha256 !== manifestDigest(bank)) throw Error('Delivery changed during verification for ' + bank.id);
  if (!winds) return source;
  if (!manifest.playableRange) throw Error('Expected complete upper wind sweeps');
  manifest.playableRange.min = upperWindMin(bank.id);
  return { ...source, manifestSha256: manifestDigest(manifest) };
}

export function verifyRenderedSource(current: Pick<Report, 'instrumentId' | 'source'>, expected: VelocityBankSource) {
  const { instrumentId, source } = current;
  if (source?.manifestSha256 !== expected.manifestSha256) throw Error('Missing or stale rendered manifest for ' + instrumentId);
  if (!isDeepStrictEqual(source.assetsSha256, expected.assetsSha256)) throw Error('Missing or stale rendered assets for ' + instrumentId);
}

// A split sweep alone cannot compare a single-take bank to a newly layered
// one. Keep the last unchanged source in the range and match all velocities.
export function checkUpperWinds(before: Report, after: Report, delivered: Manifest) {
  const bank = structuredClone(delivered);
  const old = structuredClone(delivered);
  delete old.keyBalanceDb;
  delete old.velocityBalanceDb;
  beforeWindDynamics(old);
  const min = upperWindMin(bank.id);
  if (!bank.playableRange || !old.playableRange ||
      !before.summary.fullVelocity || !after.summary.fullVelocity) {
    throw Error('Expected complete upper wind sweeps');
  }
  bank.playableRange.min = old.playableRange.min = min;
  checkPlan(before, old);
  checkPlan(after, bank);
  return checkWindows(before, after, bank.id === 'french-horn' ? 'upper horn' : undefined);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keys = process.argv[2] === '--keys';
  const winds = process.argv[2] === '--upper-winds';
  const compare = winds || process.argv[2] === '--compare';
  const [before, after, ...ids] = process.argv.slice(keys || compare ? 3 : 2);
  if (!before || !after || !ids.length || new Set(ids).size !== ids.length || ids.some(id => !/^[a-z0-9-]+$/.test(id))) {
    throw Error('Expected BEFORE AFTER and one or more unique instrument IDs');
  }
  const reports = [];
  for (const id of ids) {
    if (!keys && !compare && !layerTrims(id)) throw Error('No layer calibration receipt for ' + id);
    const text = readFileSync(join('public/instruments', id, 'manifest.json'), 'utf8');
    // Bind the delivered bank and the reversible layer edits to their hashes.
    beforeRootTrims(id, text);
    const bank: Manifest = JSON.parse(text);
    const expected = compare ? deliveredVelocitySource(bank, winds) : undefined;
    for (const engine of ['native', 'chromium', 'webkit']) {
      for (const rate of [44100, 48000]) {
        const read = (root: string) => {
          const dense = winds || ((keys || compare) && (id === 'acoustic-guitar' || id === 'kalimba'));
          const filename = join(root, engine, id + (dense ? '-full-velocity' : '') + '-' + rate + '.json');
          const report: Report = JSON.parse(readFileSync(filename, 'utf8'));
          if (!!report.summary.fullVelocity !== dense || report.instrumentId !== id || report.sampleRate !== rate || (report.browser ?? 'native') !== engine) {
            throw Error('Wrong report in ' + filename);
          }
          return report;
        };
        const prior = read(before), current = read(after);
        if (expected) verifyRenderedSource(current, expected);
        if (winds) {
          reports.push(checkUpperWinds(prior, current, bank));
        } else if (compare) {
          checkPlan(current, bank);
          reports.push(checkWindows(prior, current));
        } else {
          reports.push((keys ? checkKeyBalance : checkLayerCalibration)(prior, current, bank));
        }
      }
    }
  }
  console.log(JSON.stringify(reports, null, 2));
}
