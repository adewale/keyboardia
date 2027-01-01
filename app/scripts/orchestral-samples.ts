/**
 * Offline reconstruction of the CC0 VSCO orchestral additions.
 * The receipt pins both sides of each encode. Rebuild outside public/.
 * Run from app with node --import tsx scripts/orchestral-samples.ts SOURCE_ROOT OUT_DIR
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import recipe from '../sample-pipeline/orchestral-sources.json';
import winds from '../sample-pipeline/wind-dynamics.json';

function extraTakes(id: string) {
  return winds.banks.find(bank => bank.id === id)?.samples ?? [];
}

const published = path.resolve(import.meta.dirname, '../public/instruments');

function verify(file: string, expected: string): void {
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (digest !== expected) throw new Error(`SHA-256 mismatch for ${file}`);
}

export function verifyOrchestralDelivery(root = published): Record<string, number> {
  const verified: Record<string, number> = {};
  for (const [id, instrument] of Object.entries(recipe.instruments)) {
    const folder = path.join(root, id);
    const manifest = path.join(folder, 'manifest.json');
    verify(manifest, instrument.manifestSha256);
    const { samples } = JSON.parse(readFileSync(manifest, 'utf8')) as {
      samples: { file: string; note: number }[];
    };
    const files = new Map(samples.map(sample => [sample.file, sample.note]));
    const extra = extraTakes(id);
    if (files.size !== samples.length || files.size !== instrument.samples.length + extra.length) {
      throw new Error(`${id} delivery coverage differs from its source receipt`);
    }
    const additions = extra.map(({ note, file, deliverySha256 }) => ({ note, file, outputSha256: deliverySha256 }));
    for (const sample of [...instrument.samples, ...additions]) {
      if (files.get(sample.file) !== sample.note) throw new Error(`${id}/${sample.file} root mismatch`);
      files.delete(sample.file);
      verify(path.join(folder, sample.file), sample.outputSha256);
      verified[id] = (verified[id] ?? 0) + 1;
    }
  }
  return verified;
}

function rebuild(sourceRoot: string, destination: string): void {
  verify(path.join(sourceRoot, recipe.licenseFile), recipe.licenseSha256);
  for (const [id, instrument] of Object.entries(recipe.instruments)) {
    const folder = path.join(destination, id);
    mkdirSync(folder); // Refuse to overwrite an existing candidate.
    const manifest = path.join(published, id, 'manifest.json');
    verify(manifest, instrument.manifestSha256);
    copyFileSync(manifest, path.join(folder, 'manifest.json'));
    // The TinySOL masters have a separate rebuild in wind-dynamics.py.
    for (const take of extraTakes(id)) {
      const source = path.join(published, id, take.file);
      verify(source, take.deliverySha256);
      copyFileSync(source, path.join(folder, take.file));
    }
    for (const sample of instrument.samples) {
      const source = path.join(sourceRoot, sample.source);
      verify(source, sample.sha256);
      // Pick a single microphone before sample rate conversion. Several high
      // flute notes cancel when the two microphones are mixed together.
      const filters = [
        `pan=mono|c0=c${sample.channel}`,
        `atrim=start_sample=${sample.startFrame}`,
        'asetpts=PTS-STARTPTS',
        `asetrate=${sample.correctedRate}`,
        'aresample=44100',
        'highpass=f=25',
        `atrim=duration=${sample.duration}`,
        'afade=t=in:d=0.001',
        `afade=t=out:st=${(sample.duration - 0.4).toFixed(3)}:d=0.4`,
        'apad=pad_dur=0.04',
        `volume=${sample.volumeDb}dB`,
      ];
      const output = path.join(folder, sample.file);
      execFileSync('ffmpeg', [
        '-v', 'error', '-nostdin', '-n', '-i', source, '-af', filters.join(','),
        '-map_metadata', '-1', '-c:a', 'aac', '-b:a', '96k', '-flags:a', '+bitexact',
        '-fflags', '+bitexact', '-movflags', '+faststart', output,
      ]);
      verify(output, sample.outputSha256);
    }
  }
  verifyOrchestralDelivery(destination);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , sourceRoot, destination] = process.argv;
  if (sourceRoot === undefined) verifyOrchestralDelivery();
  else if (destination) rebuild(sourceRoot, destination);
  else throw new Error('Expected a VSCO source root and an empty output directory');
  console.log('Orchestral manifests, MIDI roots and encoded sample hashes verified.');
}
