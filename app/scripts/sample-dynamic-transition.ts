/**
 * node --import tsx scripts/sample-dynamic-transition.ts alto-sax [BANK_DIRECTORY]
 * Report the delivered transition and per-root endpoint measurements.
 * Diagnostic only. The player computes its own calibration after decoding.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';
import { requireOfflineAudio } from '../src/test/session-render';
import { renderDynamicTransitions } from './render-dynamic-transition';

let active = false;

export function velocitySweepOptions() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { check: { type: 'boolean' } } });
  const [id, directory = join('public/instruments', id ?? '')] = positionals;
  if (!id || positionals.length > 2 || !/^[a-z0-9-]+$/.test(id)) {
    throw new Error('Expected INSTRUMENT_ID [BANK_DIRECTORY] [--check]');
  }
  return { id, directory, check: values.check };
}

/** Independent of the opt-in flag, so removing it cannot disable a check. */
export function verifyVelocitySweep(report: Awaited<ReturnType<typeof renderDynamicTransitions>>) {
  const { instrumentId, sampleRate, summary } = report;
  const minima = [summary.minStepDb, summary.minStereoStepDb, summary.minAttackStepDb, summary.minBodyStepDb, summary.minUnityStepDb];
  if (summary.silentBodySteps || !minima.every(step => step !== null && Number.isFinite(step) && step > 0)
      || !(summary.maxUnityPeakDbfs < 0) || !(summary.maxStepDb < 1)
      || (summary.maxAdjacentNoteStepDb !== null && !(summary.maxAdjacentNoteStepDb < 3))) {
    throw new Error(`Velocity sweep failed for ${instrumentId} at ${sampleRate} Hz: ${JSON.stringify(summary)}`);
  }
}

export async function measureDynamicTransitions(
  id: string,
  sampleRate: number,
  directory = join('public/instruments', id),
  midi?: number,
  fullVelocity = false,
) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Unexpected instrument id ' + id);
  const manifest: InstrumentManifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
  if (manifest.id !== id) throw new Error('Unexpected instrument id ' + manifest.id);
  const files = new Set(['manifest.json', ...manifest.samples.map(sample => sample.file)]);
  const audio = await requireOfflineAudio();
  if (active) throw new Error('Run dynamic measurements serially to isolate local fetch and sample cache');
  active = true;
  const fetch = globalThis.fetch;
  try {
    // Use the production loader, including conditioning and onset trim, against
    // this local directory only. No network access or deployed Worker.
    globalThis.fetch = async input => {
      const url = String(input).split('?')[0];
      const file = url.slice(url.lastIndexOf('/') + 1);
      if (!files.has(file) || url !== '/instruments/' + id + '/' + file || !/^[\w.-]+$/.test(file)) {
        throw new Error('Unexpected asset ' + url);
      }
      return new Response(Uint8Array.from(readFileSync(join(directory, file))));
    };
    const offline = audio.OfflineAudioContext as unknown as typeof OfflineAudioContext;
    return await renderDynamicTransitions(manifest, sampleRate, offline, undefined, midi, 'single', fullVelocity);
  } finally {
    globalThis.fetch = fetch;
    active = false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { id, directory, check } = velocitySweepOptions();
  const reports = [];
  for (const rate of [44_100, 48_000]) reports.push(await measureDynamicTransitions(id, rate, directory));
  console.log(JSON.stringify({ reports }, null, 2));
  if (check) reports.forEach(verifyVelocitySweep);
}
