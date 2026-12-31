/**
 * Verify the two added staccato roots, or rebuild them outside public/ from
 * the pinned CC0 Growlybass tree using the encoder in the receipt.
 * node --import tsx scripts/slap-bass-samples.ts [SOURCE_ROOT NEW_OUTPUT_DIR]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import recipe from '../sample-pipeline/slap-bass-sources.json';
import { sha256File } from './sample-quality-baseline-core';

const published = path.resolve(import.meta.dirname, '../public/instruments/slap-bass');

function verify(file: string, expected: string) {
  if (sha256File(file) !== expected) throw new Error(`SHA-256 mismatch for ${file}`);
}

export function verifySlapBassDelivery(root = published) {
  const manifest = path.join(root, 'manifest.json');
  verify(manifest, recipe.manifestSha256);
  const { samples } = JSON.parse(readFileSync(manifest, 'utf8')) as {
    samples: { file: string; note: number }[];
  };
  for (const sample of recipe.samples) {
    const mapping = samples.find(s => s.note === sample.note);
    if (mapping?.file !== sample.file) throw new Error(`Unexpected mapping at ${sample.note}`);
    verify(path.join(root, sample.file), sample.outputSha256);
  }
}

function rebuild(sourceRoot: string, destination: string) {
  verify(path.join(sourceRoot, 'LICENSE'), recipe.licenseSha256);
  verify(path.join(sourceRoot, 'readme.txt'), recipe.readmeSha256);
  const sfz = path.join(sourceRoot, recipe.mapping);
  verify(sfz, recipe.mappingSha256);
  const regions = readFileSync(sfz, 'utf8').replaceAll('\\', '/').split('<region>');
  mkdirSync(destination);
  for (const sample of recipe.samples) {
    if (!regions.some(region => region.includes(`sample=${sample.source}`)
      && region.includes(`pitch_keycenter=${sample.sourceKey}`))) {
      throw new Error(`Missing source mapping for ${sample.file}`);
    }
    const source = path.join(sourceRoot, sample.source);
    const output = path.join(destination, sample.file);
    verify(source, sample.sha256);
    execFileSync('ffmpeg', [
      '-v', 'error', '-nostdin', '-n', '-i', source, '-af', `volume=${sample.volumeDb}dB`,
      '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '128k',
      '-flags:a', '+bitexact', '-fflags', '+bitexact', output,
    ]);
    verify(output, sample.outputSha256);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , sourceRoot, destination] = process.argv;
  if (sourceRoot && destination) rebuild(sourceRoot, destination);
  else if (sourceRoot) throw new Error('Expected a source root and a new output directory');
  verifySlapBassDelivery();
}
