/** Run from app with node --import tsx scripts/check-wind-sustain.ts [BANK_ROOT]. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sampleCache } from '../src/audio/lru-sample-cache';
import { SampledInstrument, type InstrumentManifest } from '../src/audio/sampled-instrument';
import { requireOfflineAudio } from '../src/test/session-render';

// Short candidate samples passed the 650 ms velocity sweep on these roots
// but stopped playing mid-gate. Exercise the loud side of the actual split.
export const windRoots = [
  { instrument: 'french-horn', note: 74 },
  { instrument: 'french-horn', note: 77 },
  { instrument: 'flute', note: 96 },
] as const;
const velocity = 100;
const gateSeconds = 3.75;
let active = false;

function rmsDbfs(buffer: AudioBuffer, beginMs: number, endMs: number) {
  const start = Math.round(beginMs * buffer.sampleRate / 1000);
  const end = Math.round(endMs * buffer.sampleRate / 1000);
  let energy = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const pcm = buffer.getChannelData(c);
    for (let i = start; i < end; i++) energy += pcm[i] ** 2;
  }
  if (!Number.isFinite(energy)) throw new Error('Non-finite wind sample');
  return energy === 0 ? null : 10 * Math.log10(energy / ((end - start) * buffer.numberOfChannels));
}

export async function measureWindSustain(
  { instrument, note }: typeof windRoots[number],
  sampleRate: number,
  root = 'public/instruments',
) {
  const directory = join(root, instrument);
  const manifest: InstrumentManifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
  if (manifest.id !== instrument) throw new Error('Unexpected bank ' + manifest.id);
  const files = new Set(['manifest.json', ...manifest.samples.map(s => s.file)]);
  const audio = await requireOfflineAudio();
  const OfflineContext = audio.OfflineAudioContext as unknown as typeof OfflineAudioContext;
  const ctx = new OfflineContext(2, 4 * sampleRate, sampleRate);
  const voice = new SampledInstrument(instrument);
  const original = globalThis.fetch;
  if (active) throw new Error('Run wind measurements serially to isolate local fetch and sample cache');
  active = true;
  try {
    sampleCache.clear();
    globalThis.fetch = async input => {
      const url = String(input).split('?')[0];
      const file = url.slice(url.lastIndexOf('/') + 1);
      if (url !== '/instruments/' + instrument + '/' + file || !files.has(file) || !/^[\w.-]+$/.test(file)) {
        throw new Error('Unexpected asset ' + url);
      }
      return new Response(Uint8Array.from(readFileSync(join(directory, file))));
    };
    voice.initialize(ctx as unknown as AudioContext, ctx.destination);
    if (!await voice.ensureLoaded() || await voice.waitForBackgroundLoad() !== 'complete'
        || !voice.getSampleNotes().includes(note) || !voice.playNote('hold', note, 0, gateSeconds, 1, velocity)) {
      throw new Error('Failed to load or play ' + instrument + ' ' + note + ' at ' + sampleRate + ' Hz');
    }
    const buffer = await ctx.startRendering();
    const earlyDbfs = rmsDbfs(buffer, 100, 650);
    const lateDbfs = Array.from({ length: 8 }, (_, i) => rmsDbfs(buffer, 2800 + 100 * i, 2900 + 100 * i));
    return { instrument, note, sampleRate, gateSeconds, velocity, earlyDbfs, lateDbfs };
  } finally {
    globalThis.fetch = original;
    active = false;
    voice.dispose();
    sampleCache.clear();
  }
}

export function checkWindSustain(row: Awaited<ReturnType<typeof measureWindSustain>>) {
  const label = row.instrument + ' ' + row.note + ' at ' + row.sampleRate + ' Hz';
  if (row.earlyDbfs === null || !(row.earlyDbfs > -70)) throw new Error(label + ' silent onset');
  if (row.lateDbfs.some(db => db === null || !(db > -70))) throw new Error(label + ' dropped out during hold');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 3) throw new Error('Expected [BANK_ROOT]');
  const rows = [];
  for (const root of windRoots) {
    for (const rate of [44_100, 48_000]) rows.push(await measureWindSustain(root, rate, process.argv[2]));
  }
  console.log(JSON.stringify(rows, null, 2));
  rows.forEach(checkWindSustain);
}
