/**
 * Verify the additional Iowa Steinway roots, or rebuild from the pinned AIFF
 * mirror in sample-pipeline/piano-roots.json. Run from app/ with
 * node --import tsx scripts/sample-keyboard-roots.ts [MIRROR_ROOT NEW_DIRECTORY]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import recipe from '../sample-pipeline/piano-roots.json';
import { hitCorrelation } from '../src/test/audio-measures';
import { sha256File } from './sample-quality-baseline-core';

const published = path.resolve(import.meta.dirname, '../public/instruments/piano');

function verify(file: string, expected: string) {
  if (sha256File(file) !== expected) throw new Error(`SHA-256 mismatch for ${file}`);
}

export function verifyPianoRoots(directory = published): void {
  const file = path.join(directory, 'manifest.json');
  verify(file, recipe.manifestSha256);
  const { samples } = JSON.parse(readFileSync(file, 'utf8')) as {
    samples: { note: number; file: string }[];
  };
  for (const root of recipe.samples) {
    if (!samples.some(s => s.file === root.file && s.note === root.note)) {
      throw new Error(`Missing piano mapping for ${root.file}`);
    }
    verify(path.join(directory, root.file), root.outputSha256);
  }
}

function decode(args: string[]) {
  const bytes = execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', ...args, '-f', 'f32le', '-',
  ], { maxBuffer: 3_000_000 });
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

function rebuild(sourceRoot: string, destination: string): void {
  verify(path.join(sourceRoot, 'README.md'), recipe.readmeSha256);
  mkdirSync(destination);
  for (const sample of recipe.samples) {
    const input = path.join(sourceRoot, sample.source);
    const output = path.join(destination, sample.file);
    verify(input, sample.sourceSha256);
    // Filter DC before cutting the pre-roll. Keep the same seven-second
    // envelope and stereo format as the existing Iowa piano delivery.
    const filters = [
      'highpass=f=20', `atrim=start_sample=${sample.startFrame}`, 'asetpts=PTS-STARTPTS',
      `asetrate=${sample.correctedRate}`, 'aresample=44100', 'atrim=duration=7',
      'afade=t=in:d=0.002', 'afade=t=out:st=6.65:d=0.35',
    ];
    if (sample.sideGain < 1) {
      // Narrow the out-of-phase component of A1 without changing the mid.
      const a = ((1 + sample.sideGain) / 2).toFixed(4);
      const b = ((1 - sample.sideGain) / 2).toFixed(4);
      filters.push(`pan=stereo|c0=${a}*c0+${b}*c1|c1=${b}*c0+${a}*c1`);
    }
    filters.push(`volume=${sample.volumeDb.toFixed(3)}dB`);
    const args = ['-i', input, '-af', filters.join(',')];
    execFileSync('ffmpeg', [
      '-v', 'error', '-nostdin', '-n', ...args, '-map_metadata', '-1', '-c:a', 'libmp3lame',
      '-b:a', '80k', '-ar', '44100', '-flags:a', '+bitexact', '-fflags', '+bitexact', output,
    ]);
    verify(output, sample.outputSha256);
    const master = decode(args);
    const encoded = decode(['-i', output]);
    if (encoded.length !== master.length || master.length !== 7 * 44100 * 2) {
      throw new Error(`Unexpected frame count for ${sample.file}`);
    }
    for (const end of [2 * 2205, master.length]) {
      const score = hitCorrelation(master.subarray(0, end), encoded.subarray(0, end));
      if (!(score > 0.998)) throw new Error(`Encoding changed ${sample.file} (correlation ${score})`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , sourceRoot, destination] = process.argv;
  if (sourceRoot && destination) rebuild(sourceRoot, destination);
  else if (sourceRoot) throw new Error('Expected a source root and a new output directory');
  verifyPianoRoots();
}
