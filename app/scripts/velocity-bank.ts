/**
 * npm run audit:velocity-bank -- [--check] [--bank-root DIR] [--output DIR] [--compare DIR] [--browser chromium|webkit] [ID ...]
 * Use --compare with an earlier output directory to guard matched key steps
 * and peak headroom. Comparison includes --check and requires the same engine.
 * Use --midi N with one explicit ID to isolate a key and all its layer pairs.
 * Measure all local banks by default. Use one output directory per run.
 * Check the actual note gain and stereo pair. The stricter saxophone gate also
 * tests the attack and sustained body independently of sequencer volume.
 */
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { adjacentNoteSteps } from './render-dynamic-transition';
import { measureDynamicTransitions, verifyVelocitySweep } from './sample-dynamic-transition';

async function* nativeVelocityReports(banks: readonly { id: string; directory: string }[], midi?: number) {
  for (const { id, directory } of banks) {
    for (const rate of [44100, 48000]) yield await measureDynamicTransitions(id, rate, directory, midi);
  }
}

type Report = Awaited<ReturnType<typeof measureDynamicTransitions>> & { browser?: string; version?: string };
const ARC_LIMIT_RADIANS = .05;

/** Compare actual strikes. A lower total can hide a new step elsewhere or a
 * missing round-robin take. Old summary fields are never used as evidence. */
export function compareVelocityBankReports(before: Report, after: Report) {
  const label = after.instrumentId + ' at ' + after.sampleRate + ' Hz';
  if (before.instrumentId !== after.instrumentId || before.sampleRate !== after.sampleRate ||
      before.browser !== after.browser || before.version !== after.version) {
    throw Error('Different instrument, rate or engine for ' + label);
  }
  const coverage = (report: Report) => report.rows.map(row => [
    row.midi, row.root, row.split, row.neighborReference, row.variant, row.lowerVariant, row.upperVariant,
    row.points.map(p => p.velocity),
  ]);
  if (!isDeepStrictEqual(coverage(before), coverage(after))) {
    throw Error('Different key, layer, take or velocity coverage for ' + label);
  }
  const measure = ({ rows }: Report) => {
    if (rows.some(r => !Number.isFinite(r.angularExcessRadians) ||
        r.angularExcessRadians < 0 || r.angularExcessRadians >= ARC_LIMIT_RADIANS)) {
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
  const { instrumentId, sampleRate, summary } = report;
  // A missed source quantum can masquerade as a velocity reversal. Keep
  // the full report, but reject sweeps whose PCM path deviates by >= 0.05 rad.
  if (!(summary.maxAngularExcessRadians < ARC_LIMIT_RADIANS)) {
    const affected = report.rows.filter(row => !(row.angularExcessRadians < ARC_LIMIT_RADIANS));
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
      !(summary.maxAdjacentNoteStepDb !== null && summary.maxAdjacentNoteStepDb < 3)) {
    throw new Error('Neighboring note step outside limits for ' + instrumentId + ' at ' + sampleRate + ' Hz');
  }
  if (!(summary.minStepDb > 0 && summary.minStereoStepDb > 0 &&
      summary.maxStepDb < 3 && summary.maxStereoStepDb < 3 && summary.maxPeakDbfs < 0)) {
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
    },
  });
  const { 'bank-root': root, browser, output, compare } = values;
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
    ? (await import('./browser-dynamic-transition')).browserVelocityReports(browser, banks, midi)
    : nativeVelocityReports(banks, midi);
  // An isolated diagnostic must not replace the full bank's measured rows.
  const suffix = midi === undefined ? '' : '-midi-' + midi;
  const reports = [];
  const failures: string[] = [];
  for await (const report of stream) {
    const { instrumentId, sampleRate, summary } = report;
    const filename = instrumentId + suffix + '-' + sampleRate + '.json';
    let comparison;
    if (values.check || compare) {
      try {
        checkVelocityBankReport(report);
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
  if (output) writeFileSync(join(output, midi === undefined ? 'summary.json' : ids[0] + suffix + '-summary.json'), JSON.stringify(result, null, 2) + '\n');
  if (failures.length) throw Error(failures.join('\n'));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await measureVelocityBank(process.argv.slice(2)), null, 2));
}
