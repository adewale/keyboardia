/**
 * npm run audit:velocity-bank -- [--check] [--bank-root DIR] [--output DIR] [--browser chromium|webkit] [ID ...]
 * Use --midi N with one explicit ID to isolate a key and all its layer pairs.
 * Measure all local banks by default. Use one output directory per run.
 * Check the actual note gain and stereo pair. The stricter saxophone gate also
 * tests the attack and sustained body independently of sequencer volume.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { measureDynamicTransitions, verifyVelocitySweep } from './sample-dynamic-transition';

async function* nativeVelocityReports(banks: readonly { id: string; directory: string }[], midi?: number) {
  for (const { id, directory } of banks) {
    for (const rate of [44100, 48000]) yield await measureDynamicTransitions(id, rate, directory, midi);
  }
}

type Report = Awaited<ReturnType<typeof measureDynamicTransitions>>;

/** A three dB step doubles power in a single MIDI increment. Require both
 * the mono fold and the unfurled stereo RMS to rise at every boundary.
 * Short percussion can legitimately end before the body window starts. */
export function checkVelocityBankReport(report: Report) {
  const { instrumentId, sampleRate, summary } = report;
  // A missed source quantum can masquerade as a velocity reversal. Keep
  // the full report, but reject sweeps whose PCM path deviates by >= 0.05 rad.
  if (!(summary.maxAngularExcessRadians < .05)) {
    const affected = report.rows.filter(row => !(row.angularExcessRadians < .05));
    const locations = affected.slice(0, 5).map(row =>
      'MIDI ' + row.midi + ', split ' + row.split + ', takes ' + row.lowerVariant + '/' + row.upperVariant);
    throw new Error('Excess velocity arc for ' + instrumentId + ' at ' + sampleRate +
      ' Hz: ' + summary.maxAngularExcessRadians + ' radians. Check render integrity in ' +
      affected.length + ' sweeps. ' + locations.join(' | '));
  }
  if (instrumentId === 'alto-sax') verifyVelocitySweep(report);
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
      browser: { type: 'string' },
      midi: { type: 'string' },
      check: { type: 'boolean' },
    },
  });
  const { 'bank-root': root, browser, output } = values;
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
  const stream = browser
    ? (await import('./browser-dynamic-transition')).browserVelocityReports(browser, banks, midi)
    : nativeVelocityReports(banks, midi);
  // An isolated diagnostic must not replace the full bank's measured rows.
  const suffix = midi === undefined ? '' : '-midi-' + midi;
  const reports = [];
  const failures: string[] = [];
  for await (const report of stream) {
    const { instrumentId, sampleRate, summary } = report;
    reports.push({ instrumentId, sampleRate, summary });
    if (values.check) {
      try {
        checkVelocityBankReport(report);
      } catch (error) {
        failures.push(String(error));
      }
    }
    if (output) writeFileSync(join(output, instrumentId + suffix + '-' + sampleRate + '.json'), JSON.stringify(report));
  }
  const result = { engine: browser ?? 'node', reports };
  if (output) writeFileSync(join(output, midi === undefined ? 'summary.json' : ids[0] + suffix + '-summary.json'), JSON.stringify(result, null, 2) + '\n');
  if (failures.length) throw Error(failures.join('\n'));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await measureVelocityBank(process.argv.slice(2)), null, 2));
}
