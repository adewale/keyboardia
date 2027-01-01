/**
 * npm run audit:velocity-bank -- [--check] [--bank-root DIR] [--output DIR] [--compare DIR] [--browser chromium|webkit] [ID ...]
 * Use --compare with an earlier output directory to guard matched key steps
 * and peak headroom. Standard sweeps include --check. Full-velocity
 * comparisons check new peak crossings outside the bypass pair unless
 * --check explicitly requests the absolute 0 dBFS gate for all strikes.
 * Use --midi N with one explicit ID to isolate a key and all its layer pairs.
 * Use --full-velocity on single-layer banks or paired single takes to render all 127 attacks.
 * Measure all local banks by default. Use one output directory per run.
 * Check the actual note gain and stereo pair. The stricter saxophone gate also
 * tests the attack and sustained body independently of sequencer volume.
 */
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { VELOCITY_FILTER_BYPASS_VELOCITY } from '../src/audio/velocity-sample-filter';
import type { VelocityBankSource } from './velocity-bank-source';
import { adjacentNoteSteps, type renderDynamicTransitions } from './render-dynamic-transition';
import { measureDynamicTransitions, verifyVelocitySweep } from './sample-dynamic-transition';

async function* nativeVelocityReports(banks: readonly { id: string; directory: string }[], midi?: number, fullVelocity = false) {
  for (const { id, directory } of banks) {
    for (const rate of [44100, 48000]) yield await measureDynamicTransitions(id, rate, directory, midi, fullVelocity);
  }
}

type Report = Awaited<ReturnType<typeof renderDynamicTransitions>> & {
  browser?: string; version?: string; source?: VelocityBankSource;
};
const ARC_LIMIT_RADIANS = .05;

// A continuously changing low-pass filter does not follow a two-take
// crossfade arc. Check every local angular step instead of its total path.
function invalidSweep(report: Report, row: Report['rows'][number]) {
  if (report.summary.fullVelocity) {
    const fade = row.fade;
    if (fade && !(Number.isInteger(fade.first) && Number.isInteger(fade.last)
        && fade.first >= 1 && fade.first < fade.last && fade.last <= 127
        && fade.excessRadians >= 0 && fade.excessRadians < ARC_LIMIT_RADIANS
        && fade.minOutsideCorrelation <= 1 + 1e-10 && fade.minOutsideCorrelation > Math.cos(ARC_LIMIT_RADIANS))) {
      return true;
    }
    return row.split !== null || row.points.length !== 127 ||
      row.points.some((point, index) => point.velocity !== index + 1) ||
      !Number.isFinite(row.minAdjacentCorrelation) || row.minAdjacentCorrelation > 1 + 1e-10 ||
      row.minAdjacentCorrelation <= (fade ? 0 : Math.cos(ARC_LIMIT_RADIANS));
  }
  return !Number.isFinite(row.angularExcessRadians) ||
    row.angularExcessRadians < 0 || row.angularExcessRadians >= ARC_LIMIT_RADIANS;
}

/** Compare actual strikes. A lower total can hide a new step elsewhere or a
 * missing round-robin take. Old summary fields are never used as evidence. */
export function compareVelocityBankReports(before: Report, after: Report) {
  const label = after.instrumentId + ' at ' + after.sampleRate + ' Hz';
  if (before.instrumentId !== after.instrumentId || before.sampleRate !== after.sampleRate ||
      before.browser !== after.browser || before.version !== after.version ||
      before.summary.fullVelocity !== after.summary.fullVelocity) {
    throw Error('Different instrument, rate, engine or sweep mode for ' + label);
  }
  const coverage = (report: Report) => report.rows.map(row => [
    row.midi, row.root, row.split, row.neighborReference, row.variant, row.lowerVariant, row.upperVariant,
    row.points.map(p => p.velocity),
  ]);
  if (!isDeepStrictEqual(coverage(before), coverage(after))) {
    throw Error('Different key, layer, take or velocity coverage for ' + label);
  }
  const measure = (report: Report) => {
    const { rows } = report;
    if (rows.some(r => invalidSweep(report, r))) {
      throw Error('Missing or interrupted velocity arc in comparison for ' + label);
    }
    const points = rows.flatMap(row => row.points);
    if (!points.length || points.some(p => ![p.rmsDb, p.stereoRmsDb, p.peakDbfs, p.unityPeakDbfs, p.attackDb].every(Number.isFinite)
        || (p.bodyDb !== null && !Number.isFinite(p.bodyDb)))) {
      throw Error('Invalid comparison levels for ' + label);
    }
    return {
      peak: Math.max(...points.map(p => p.peakDbfs)),
      unityPeak: Math.max(...points.map(p => p.unityPeakDbfs)),
      steps: adjacentNoteSteps(rows),
    };
  };
  const prior = measure(before);
  const current = measure(after);
  // Allow one thousandth of a dB for differences in floating-point rendering.
  const tolerance = .001;
  if (current.peak > prior.peak + tolerance || current.unityPeak > prior.unityPeak + tolerance) {
    throw Error('Reduced peak headroom for ' + label);
  }
  if (after.summary.fullVelocity) {
    for (const [i, row] of after.rows.entries()) {
      for (const [j, point] of row.points.entries()) {
        if (point.peakDbfs >= 0 && before.rows[i].points[j].peakDbfs < 0) {
          throw Error('New full-scale dry peak for ' + label + ' at MIDI ' + row.midi + ', velocity ' + point.velocity);
        }
      }
    }
  }
  // Preserve the individual crossings, even when the overall number falls.
  // A short strike may end before the body window. Track these separately.
  const compareSteps = (channel: 'monoDb' | 'stereoDb' | 'attackDb' | 'bodyDb') => {
    const old: number[] = [], next: number[] = [];
    const introduced = [];
    let removed = 0;
    for (const [i, step] of current.steps.entries()) {
      const left = prior.steps[i][channel], right = step[channel];
      if ((left === null) !== (right === null)) throw Error('Different body coverage for ' + label);
      if (left === null || right === null) continue;
      old.push(left);
      next.push(right);
      if (left >= 3 && right < 3) removed++;
      if (left < 3 && right >= 3) introduced.push({ ...step, previousDb: left });
    }
    if (channel === 'monoDb' || channel === 'stereoDb') {
      if (introduced.length) {
        throw Error('New ' + channel + ' step of at least 3 dB for ' + label + ': ' + JSON.stringify(introduced[0]));
      }
      if (Math.max(...next) > Math.max(...old) + tolerance) throw Error('Larger worst ' + channel + ' step for ' + label);
    }
    return {
      comparisons: old.length,
      previousMaxDb: old.length ? Math.max(...old) : null,
      currentMaxDb: next.length ? Math.max(...next) : null,
      previousStepsAtLeast3Db: old.filter(db => db >= 3).length,
      currentStepsAtLeast3Db: next.filter(db => db >= 3).length,
      removedStepsAtLeast3Db: removed,
      introduced,
    };
  };
  return {
    peakHeadroomChangeDb: prior.peak - current.peak,
    unityHeadroomChangeDb: prior.unityPeak - current.unityPeak,
    mono: compareSteps('monoDb'),
    stereo: compareSteps('stereoDb'),
    attack: compareSteps('attackDb'),
    body: compareSteps('bodyDb'),
  };
}

/** A three dB step doubles power in a single MIDI increment. Require both
 * the mono fold and the unfurled stereo RMS to rise at every boundary.
 * Short percussion can legitimately end before the body window starts. */
export function checkVelocityBankReport(report: Report) {
  checkPlayback(report, false);
}

export function checkPlayback(report: Report, compareFullVelocity: boolean) {
  const { instrumentId, sampleRate, summary } = report;
  // A missed source quantum can masquerade as a velocity reversal. Keep
  // the full report, but reject sweeps whose PCM path deviates by >= 0.05 rad.
  const affected = report.rows.filter(row => invalidSweep(report, row));
  if (summary.fullVelocity && affected.length) {
    throw Error('Incomplete or interrupted full velocity sweep for ' + instrumentId + ' at MIDI ' + affected[0].midi);
  }
  if (!summary.fullVelocity && (affected.length || !(summary.maxAngularExcessRadians < ARC_LIMIT_RADIANS))) {
    const locations = affected.slice(0, 5).map(row =>
      'MIDI ' + row.midi + ', split ' + row.split + ', takes ' + row.lowerVariant + '/' + row.upperVariant);
    throw new Error('Excess velocity arc for ' + instrumentId + ' at ' + sampleRate +
      ' Hz: ' + summary.maxAngularExcessRadians + ' radians. Check render integrity in ' +
      affected.length + ' sweeps. ' + locations.join(' | '));
  }
  if (instrumentId === 'alto-sax') verifyVelocitySweep(report);
  if (summary.adjacentKeyPairs !== summary.notes - 1) {
    throw new Error('Missing adjacent-key comparison for ' + instrumentId + ' at ' + sampleRate + ' Hz');
  }
  // On a single-layer bank, the same bypass velocities are available
  // on every key. Check the change between neighboring keys as well.
  if (summary.bypassSweeps === summary.sweeps && summary.notes > 1 &&
      !(summary.maxAdjacentNoteStepDb !== null && summary.maxAdjacentNoteStepDb < 3 &&
          summary.maxAdjacentStereoStepDb !== null && summary.maxAdjacentStereoStepDb < 3)) {
    throw new Error('Neighboring note step outside limits for ' + instrumentId + ' at ' + sampleRate + ' Hz');
  }
  // A dense comparison checks the usual bypass peaks absolutely and
  // rejects new full-scale crossings at other velocities against the
  // reference. A standalone --check is always absolute, even at v127.
  const peak = compareFullVelocity
    ? Math.max(...report.rows.flatMap(r => r.points.slice(VELOCITY_FILTER_BYPASS_VELOCITY - 2,
      VELOCITY_FILTER_BYPASS_VELOCITY).map(p => p.peakDbfs)))
    : summary.maxPeakDbfs;
  if (!(summary.minStepDb > 0 && summary.minStereoStepDb > 0 &&
      summary.maxStepDb < 3 && summary.maxStereoStepDb < 3 && peak < 0)) {
    throw new Error('Velocity step or peak outside limits for ' + instrumentId + ' at ' +
      sampleRate + ' Hz: ' + JSON.stringify(summary));
  }
  // For aligned unison attacks the cross term in the sum's power has
  // the sign of this correlation. A negative term indicates cancellation.
  if (!Number.isFinite(summary.minAdjacentCorrelation) || summary.minAdjacentCorrelation < 0) {
    throw new Error('Adjacent velocity cancellation for ' + instrumentId + ' at ' +
      sampleRate + ' Hz: ' + summary.minAdjacentCorrelation);
  }
}

export async function measureVelocityBank(args: string[]) {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true, options: {
      'bank-root': { type: 'string', default: 'public/instruments' },
      output: { type: 'string' },
      compare: { type: 'string' },
      browser: { type: 'string' },
      midi: { type: 'string' },
      check: { type: 'boolean' },
      'full-velocity': { type: 'boolean', default: false },
    },
  });
  const { 'bank-root': root, browser, output, compare, 'full-velocity': fullVelocity } = values;
  if (fullVelocity && !positionals.length) throw Error('Expected explicit instrument IDs for --full-velocity');
  if (compare !== undefined && !compare.trim()) throw Error('Expected a comparison directory');
  if (browser !== undefined && browser !== 'chromium' && browser !== 'webkit') {
    throw new Error('Expected --browser chromium or --browser webkit');
  }
  const midi = values.midi === undefined ? undefined : Number(values.midi);
  if (values.midi !== undefined && (positionals.length !== 1 || !/^\d{1,3}$/.test(values.midi) || Number(values.midi) > 127)) {
    throw new Error('Expected --midi 0..127 and exactly one instrument ID');
  }
  const ids = positionals.length ? positionals : readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !/^[a-z0-9-]+$/.test(id))) {
    throw new Error('Expected one or more distinct instrument IDs');
  }
  const banks = ids.map(id => ({ id, directory: join(root, id) }));
  if (output) mkdirSync(output, { recursive: true });
  if (compare && output && realpathSync(compare) === realpathSync(output)) throw Error('Use separate comparison and output directories');
  const stream = browser
    ? (await import('./browser-dynamic-transition')).browserVelocityReports(browser, banks, midi, fullVelocity)
    : nativeVelocityReports(banks, midi, fullVelocity);
  // An isolated diagnostic must not replace the full bank's measured rows.
  const suffix = (fullVelocity ? '-full-velocity' : '') + (midi === undefined ? '' : '-midi-' + midi);
  const reports = [];
  const failures: string[] = [];
  for await (const report of stream) {
    const { instrumentId, sampleRate, summary } = report;
    const filename = instrumentId + suffix + '-' + sampleRate + '.json';
    let comparison;
    if (values.check || compare) {
      try {
        checkPlayback(report, fullVelocity && !!compare && !values.check);
        if (compare) {
          const before: Report = JSON.parse(readFileSync(join(compare, filename), 'utf8'));
          comparison = compareVelocityBankReports(before, report);
        }
      } catch (error) {
        failures.push(String(error));
      }
    }
    reports.push({ instrumentId, sampleRate, summary, ...(comparison && { comparison }) });
    if (output) writeFileSync(join(output, filename), JSON.stringify(report));
  }
  const result = { engine: browser ?? 'node', reports };
  const summaryFile = midi === undefined ? 'summary' + suffix + '.json' : ids[0] + suffix + '-summary.json';
  if (output) writeFileSync(join(output, summaryFile), JSON.stringify(result, null, 2) + '\n');
  if (failures.length) throw Error(failures.join('\n'));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await measureVelocityBank(process.argv.slice(2)), null, 2));
}
